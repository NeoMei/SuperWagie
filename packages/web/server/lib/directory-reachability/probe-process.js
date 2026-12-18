import { spawn } from 'node:child_process';
import os from 'node:os';
import readline from 'node:readline';

import { isString } from '../shared/guards.js';

const PROBE_THREADS = '256';

const STOP_WITH_PARENT = `
const end = () => process.kill(process.pid, 'SIGKILL');
const fromParent = require('readline').createInterface({ input: process.stdin }).on('close', end);
process.stdout.on('error', end);
`;

const PROBE_PROGRAM = `
const fs = require('fs');
fromParent.on('line', (line) => {
  const { id, path } = JSON.parse(line);
  const answer = (error) => process.stdout.write(JSON.stringify({ id, code: error ? error.code || 'UNKNOWN' : null }) + '\\n');
  fs.promises.opendir(path, { bufferSize: 1 }).then(async (directory) => {
    try { await directory.read(); } finally { await directory.close(); }
  }).then(() => answer(null), (error) => (error.code === 'ENOTDIR' ? fs.stat(path, answer) : answer(error)));
});
`;

export const startFilesProcess = (program, args, cwd, env = {}) => {
  const child = spawn(process.execPath, ['-e', STOP_WITH_PARENT + program, ...args], {
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', BUN_OPTIONS: '', ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  child.unref();
  child.stdin?.on('error', () => {});
  return child;
};

export const parseProbeAnswer = (line) => {
  try {
    const { id, code } = JSON.parse(line);
    if (!Number.isSafeInteger(id) || id <= 0 || (code !== null && !isString(code))) return null;
    return { id, code };
  } catch {
    return null;
  }
};

export const startProbeProcess = (onExit) => {
  const pending = new Map();
  let nextId = 1;
  let stopped = false;
  const child = startFilesProcess(PROBE_PROGRAM, [], os.tmpdir(), { UV_THREADPOOL_SIZE: PROBE_THREADS });
  const killWithParent = () => { child.kill('SIGKILL'); };
  process.once('exit', killWithParent);

  const finish = (failed) => {
    if (stopped) return;
    stopped = true;
    process.off('exit', killWithParent);
    for (const resolve of pending.values()) resolve(undefined);
    pending.clear();
    onExit(failed);
  };
  child.on('error', () => finish(true));
  child.on('exit', () => finish(true));
  if (child.stdout) readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const answer = parseProbeAnswer(line);
    if (!answer) return;
    pending.get(answer.id)?.(answer.code);
    pending.delete(answer.id);
  });

  return {
    touch: (path) => new Promise((resolve) => {
      if (stopped) {
        resolve(undefined);
        return;
      }
      const id = nextId;
      nextId += 1;
      pending.set(id, resolve);
      child.stdin?.write(`${JSON.stringify({ id, path })}\n`);
    }),
    stop: () => {
      child.kill('SIGKILL');
      finish(false);
    },
  };
};
