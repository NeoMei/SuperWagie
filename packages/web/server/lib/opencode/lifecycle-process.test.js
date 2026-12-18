import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { createOpenCodeLifecycleRuntime } from './lifecycle.js';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

const createRuntime = (waitForReady, state, overrides = {}) => createOpenCodeLifecycleRuntime({
  state,
  env: { ENV_CONFIGURED_OPENCODE_PORT: 45678, ENV_CONFIGURED_OPENCODE_HOSTNAME: '127.0.0.1' },
  syncToHmrState() {}, syncFromHmrState() {},
  checkOpenCodeBinary: async () => '2.0.14',
  ensureOpencodeCliEnv: () => process.execPath,
  applyOpencodeBinaryFromSettings: async () => {},
  ensureLocalOpenCodeServerPassword: async () => 'fixture-only',
  resolveManagedOpenCodeLaunchSpec: (binary) => ({ binary, args: [] }),
  topUpV1SessionMigration: () => ({ status: 'skipped', missing: 0, revisited: 0, reason: 'no-database' }),
  normalizeApiPrefix: (value) => value,
  setOpenCodePort() {}, setDetectedOpenCodeApiPrefix() {},
  waitForReady,
  managedStartupTimeoutMs: 1500,
  ...overrides,
});

describe('managed process lifecycle with real children', () => {
  for (const failure of ['invalid-readiness', 'health-error', 'startup-timeout', 'shutdown-during-startup', 'none', 'stdio-readiness']) {
    it(`reaps the server and its child after ${failure}`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-process-'));
      const previousRegistry = process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY;
      process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY = path.join(root, 'registry');
      const marker = path.join(root, 'pids');
      const childScript = `process.on('SIGTERM', () => {}); require('node:fs').appendFileSync(${JSON.stringify(marker)}, process.pid + '\\n'); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);`;
      let readinessMessage = 'server listening on http://127.0.0.1:45678\n';
      // A line that looks like the readiness line but carries no URL is noise,
      // not readiness: the start must time out rather than connect to nothing.
      if (failure === 'invalid-readiness') readinessMessage = 'server listening without a URL\n';
      // What `serve --stdio`, the Windows launch, prints instead.
      if (failure === 'stdio-readiness') readinessMessage = '{"url":"http://127.0.0.1:45678"}\n';
      if (failure === 'startup-timeout' || failure === 'shutdown-during-startup') readinessMessage = '';
      // Node is an isolated stand-in for the native OpenCode binary. Lifecycle
      // still launches its real `serve --hostname ... --port ...` command.
      await fs.writeFile(path.join(root, 'serve'), `
        const fs = require('node:fs');
        fs.appendFileSync(${JSON.stringify(marker)}, process.pid + '\\n');
        const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: ['ignore', 'pipe', 'ignore'] });
        child.stdout.once('data', () => {
          process.stdout.write(${JSON.stringify(readinessMessage)});
        });
        setInterval(() => {}, 1000);
      `);
      try {
        const state = { openCodeWorkingDirectory: root, useWslForOpencode: false };
        const runtime = createRuntime(async () => {
          if (failure === 'health-error') throw new Error('fixture health failure');
          return true;
        }, state);
        if (failure === 'none' || failure === 'stdio-readiness') {
          const server = await runtime.startOpenCode();
          expect(server.url).toBe('http://127.0.0.1:45678');
          await Promise.all([server.close(), server.close()]);
        } else if (failure === 'shutdown-during-startup') {
          const starting = runtime.startOpenCode();
          const rejected = expect(starting).rejects.toThrow('exited before serving');
          await expect.poll(async () => (await fs.readFile(marker, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length).toBe(2);
          state.isShuttingDown = true;
          await state.openCodeProcess.close();
          await rejected;
        } else if (failure === 'startup-timeout' || failure === 'invalid-readiness') {
          await expect(runtime.startOpenCode()).rejects.toThrow('Timeout waiting for OpenCode');
        } else {
          await expect(runtime.startOpenCode()).rejects.toThrow('fixture health failure');
        }
        const pids = (await fs.readFile(marker, 'utf8')).trim().split('\n').map(Number);
        expect(pids).toHaveLength(['none', 'stdio-readiness', 'shutdown-during-startup'].includes(failure) ? 2 : 4);
        await expect.poll(() => pids.filter(alive), { timeout: 3000 }).toEqual([]);
        expect(await fs.readdir(path.join(root, 'registry')).catch(() => [])).toEqual([]);
      } finally {
        const pids = (await fs.readFile(marker, 'utf8').catch(() => '')).trim().split('\n').map(Number).filter((pid) => pid > 0);
        for (const pid of pids.reverse()) {
          if (!alive(pid)) continue;
          try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
        }
        if (previousRegistry === undefined) delete process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY;
        else process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY = previousRegistry;
        await fs.rm(root, { recursive: true, force: true });
      }
    }, 15_000);
  }
});

describe.skipIf(process.platform === 'win32')('managed OpenCode restart', () => {
  it.each(['connected client', 'replacement listener'])('leaves a %s on the fixed port running', async (peerKind) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-port-'));
    const worker = path.join(root, 'opencode-fixture.cjs');
    await fs.writeFile(worker, `
      const port = Number(process.argv.at(-1));
      require('node:net').createServer().listen(port, '127.0.0.1', () => console.log('server listening on http://127.0.0.1:' + port));
    `);
    const within = () => ({ signal: AbortSignal.timeout(5_000) });
    const state = { openCodeWorkingDirectory: root, openCodePort: null };
    const reservation = createServer();
    let peer;
    let peerExit;
    let peerLines;
    try {
      reservation.listen(0, '127.0.0.1');
      await once(reservation, 'listening', within());
      const port = reservation.address().port;
      await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
      const runtime = createRuntime(async () => true, state, {
        env: { ENV_CONFIGURED_OPENCODE_PORT: port, ENV_CONFIGURED_OPENCODE_HOSTNAME: '127.0.0.1' },
        resolveManagedOpenCodeLaunchSpec: () => ({ binary: process.execPath, args: [worker] }),
        setOpenCodePort: (value) => { state.openCodePort = value; },
      });
      const managed = await runtime.startOpenCode();
      const listener = peerKind === 'replacement listener';
      const startPeer = async () => {
        peer = spawn(process.execPath, ['-e', `
          const net = require('node:net');
          const options = { port: ${port}, host: '127.0.0.1' };
          const splitWrite = (stream, message, finish) => {
            stream.write(message.slice(0, 1));
            setTimeout(() => finish.call(stream, message.slice(1)), 20);
          };
          const ready = () => {
            process.stdin.on('data', () => splitWrite(process.stdout, process.pid + '\\n', process.stdout.write));
            splitWrite(process.stdout, 'ready\\n', process.stdout.write);
          };
          if (${listener}) net.createServer((socket) => splitWrite(socket, String(process.pid), socket.end)).listen(options, ready);
          else net.connect({ ...options, allowHalfOpen: true }, ready);
        `], { stdio: ['pipe', 'pipe', 'inherit'] });
        peer.stdin.on('error', () => {});
        peerExit = new Promise((resolve) => peer.once('close', resolve));
        peerLines = createInterface({ input: peer.stdout });
        expect((await once(peerLines, 'line', within()))[0]).toBe('ready');
        await checkPeer();
      };
      const checkPeer = async () => {
        expect(alive(peer.pid)).toBe(true);
        const response = once(peerLines, 'line', within());
        peer.stdin.write('\n');
        expect((await response)[0]).toBe(String(peer.pid));
        if (listener) {
          const socket = connect({ port, host: '127.0.0.1', ...within() });
          try {
            socket.setEncoding('utf8');
            let reply = '';
            for await (const chunk of socket) reply += chunk;
            expect(reply).toBe(String(peer.pid));
          } finally {
            socket.destroy();
          }
        }
      };

      if (listener) {
        await expect(runtime.restartOpenCode('test-port-conflict', { whileStopped: startPeer })).rejects.toThrow('EADDRINUSE');
      } else {
        // Keep the socket half-open so the old by-port sweep would find this client.
        await startPeer();
        await runtime.restartOpenCode();
        expect(state.openCodeProcess.pid).not.toBe(managed.pid);
      }
      expect(alive(managed.pid)).toBe(false);
      await checkPeer();
      // Keep the additional evidence where lsof is installed. All other errors are test failures.
      try {
        const matches = execFileSync('lsof', ['-ti', `:${port}`], { encoding: 'utf8' });
        expect(matches.split('\n')).toContain(String(peer.pid));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    } finally {
      state.isShuttingDown = true;
      reservation.close();
      peerLines?.close();
      peer?.kill('SIGKILL');
      try {
        await peerExit;
        await state.openCodeProcess?.close();
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }
  }, 30_000);
});
