import { spawn } from 'node:child_process';
import path from 'node:path';

const ENV_MARKER = '__OPENCHAMBER_ENV__';
const ENV_END_MARKER = '__OPENCHAMBER_ENV_END__';
const ENV_END_BOUNDARY = `\0${ENV_END_MARKER}\n`;
const ENV_COMMAND = `echo ${ENV_MARKER}; env -0 && echo ${ENV_END_MARKER}`;
const KILL_SIGNAL = 'SIGKILL';

const executeShell = (shell, args, { timeout, ...options }) => new Promise((resolve, reject) => {
  const child = spawn(shell, args, { ...options, killSignal: KILL_SIGNAL, stdio: ['ignore', 'pipe', 'ignore'] });
  const output = [];
  let bytes = 0;
  let processError;
  let exitedCleanly = false;
  let settled = false;

  const finish = (stdout) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    child.stdout.removeListener('data', collect);
    // Keep draining output from profile jobs while the app runs. Closing the
    // pipe would break writes in those jobs, and unref lets the app quit.
    child.stdout.resume();
    child.stdout.unref();
    if (stdout) resolve({ stdout });
    else reject(processError ?? new Error('Shell environment probe failed'));
  };
  const finishIfComplete = () => {
    if (!exitedCleanly) return;
    const stdout = Buffer.concat(output, bytes);
    if (stdout.includes(ENV_END_BOUNDARY)) finish(stdout);
  };
  const killOrFinish = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(KILL_SIGNAL);
    else finish();
  };
  const collect = (chunk) => {
    // Match the previous 1 MiB limit without buffering shell stderr.
    if (bytes + chunk.length > 1024 * 1024) {
      processError = new Error('Shell environment probe exceeded its output limit');
      killOrFinish();
      return;
    }
    output.push(chunk);
    bytes += chunk.length;
    finishIfComplete();
  };

  const deadline = setTimeout(killOrFinish, timeout);
  child.stdout.on('error', () => {});
  child.stdout.on('data', collect);
  child.once('error', (error) => {
    processError = error;
    if (exitedCleanly) finish();
  });
  child.once('exit', (code) => {
    if (code !== 0 || processError || child.killed) {
      finish();
      return;
    }
    exitedCleanly = true;
    finishIfComplete();
  });
  child.once('close', (code) => {
    finish(code === 0 && !processError && !child.killed ? Buffer.concat(output, bytes) : undefined);
  });
});

// Shell startup files may write banners before env and exit hooks may write
// after it. Parse only the environment between the probe's markers.
const stripShellStartupOutput = (text) => {
  const startMarker = `${ENV_MARKER}\n`;
  const start = text.lastIndexOf(startMarker);
  if (start === -1) return text;
  const end = text.indexOf(ENV_END_BOUNDARY, start + startMarker.length);
  return text.slice(start + startMarker.length, end === -1 ? text.length : end);
};

const parseShellEnv = (stdout) => {
  const env = {};
  for (const entry of stripShellStartupOutput(stdout.toString('utf8')).split('\0')) {
    const separator = entry.indexOf('=');
    if (separator <= 0) continue;
    env[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return Object.keys(env).length > 0 ? env : null;
};

// Concurrent startup callers must all await the same probe, including its
// fallback. Cache a failed probe too, so an unavailable shell is tried once.
export const createShellEnvironmentLoader = ({
  loadWindowsEnv,
  platform = process.platform,
  env = process.env,
  execute = executeShell,
  timeoutMs = 5_000,
  signal,
}) => {
  let pending;

  const probe = async (shell, mode) => {
    try {
      const { stdout } = await execute(shell, [mode, '-c', ENV_COMMAND], {
        timeout: timeoutMs,
        windowsHide: true,
        signal,
      });
      signal?.throwIfAborted();
      return parseShellEnv(stdout);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  };

  const load = async () => {
    signal?.throwIfAborted();
    if (platform === 'win32') return loadWindowsEnv();
    const shell = env.SHELL || '/bin/sh';
    const name = path.basename(shell).toLowerCase();
    if (name === 'nu' || name === 'nu.exe') return null;
    return await probe(shell, '-il') || await probe(shell, '-l');
  };

  return () => {
    pending ??= load();
    return pending;
  };
};
