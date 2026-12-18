import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { createOpenCodeLifecycleRuntime } from './lifecycle.js';
import { darwinProcessLeaseCommand, spawnDarwinLeasedProcess } from './darwin-process-lease.js';
import { readLinuxProcessIdentity } from './managed-process-registry.js';

const alive = (pid) => {
  if (process.platform === 'linux' && readLinuxProcessIdentity(pid)?.exited) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
};

it.skipIf(process.platform !== 'darwin')('a killed macOS owner stops its own group and leaves detached or foreign groups alone', async () => {
  const worker = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e',
      "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    child.unref();
    setInterval(() => {}, 1000);
  `;
  const escapedWorker = `
    const detached = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
      { detached: true, stdio: 'ignore' });
    console.log('escaped:' + detached.pid);
    detached.unref();
    ${worker}
  `;
  const launch = darwinProcessLeaseCommand(process.execPath, ['-e', escapedWorker]);
  const owner = spawn(process.execPath, ['-e', `
    const launch = ${JSON.stringify(launch)};
    require('node:child_process').spawn(launch.binary, launch.args, {
      detached: true, stdio: ['pipe', 'inherit', 'inherit'],
    });
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ownerExited = once(owner, 'exit');
  const lines = createInterface({ input: owner.stdout });
  const second = spawnDarwinLeasedProcess(process.execPath, ['-e', worker], {});
  const secondClosed = once(second, 'close');
  let escaped;
  const pids = (async () => {
    let descendant;
    for await (const line of lines) {
      if (line.startsWith('escaped:')) escaped = Number(line.slice(8));
      else descendant = Number(line);
      if (escaped && descendant) return descendant;
    }
    throw new Error('Fixture did not start both descendants');
  })();
  try {
    const [descendant, [unrelated]] = await Promise.all([pids, once(second.stdout, 'data')]);
    owner.kill('SIGKILL');
    expect((await ownerExited)[1]).toBe('SIGKILL');
    await expect.poll(() => alive(descendant), { timeout: 3000 }).toBe(false);
    expect(alive(escaped)).toBe(true);
    expect(alive(Number(unrelated))).toBe(true);
  } finally {
    owner.kill('SIGKILL');
    lines.close();
    if (escaped && alive(escaped)) process.kill(escaped, 'SIGKILL');
    second.stdin.destroy();
    await Promise.all([ownerExited, secondClosed]);
  }
}, 10_000);

it.skipIf(process.platform !== 'darwin')('tears down the launch group when waitid fails after spawn', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-waitid-failure-'));
  // Make only the process observation fail. The supervisor still forks and
  // receives a real SIGCHLD from the fixture worker.
  await fs.writeFile(path.join(root, 'fiddle.rb'), `
module Fiddle
  TYPE_INT = TYPE_VOIDP = 0
  Handle = Struct.new(:unused)
  Handle::DEFAULT = Hash.new(0)
  Function = Class.new do
    def initialize(*args); end
    def call(*args); -1; end
  end
  def self.last_error; Errno::EINVAL::Errno; end
end
`);
  const leased = spawnDarwinLeasedProcess(process.execPath, ['-e', `
    require('node:child_process').spawn(process.execPath, ['-e',
      "console.log(process.pid); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'pipe', 'ignore'] }).stdout.once('data', (pid) => {
        process.stdout.write(pid, () => process.exit(0));
      });
  `], { env: { ...process.env, RUBYLIB: root } });
  const closed = once(leased, 'close');
  let descendant;
  try {
    descendant = Number((await once(leased.stdout, 'data'))[0]);
    expect((await closed)[0]).toBe(125);
    await expect.poll(() => alive(descendant), { timeout: 3000 }).toBe(false);
  } finally {
    leased.stdin.destroy();
    if (descendant && alive(descendant)) process.kill(descendant, 'SIGKILL');
    await closed;
    await fs.rm(root, { recursive: true, force: true });
  }
}, 10_000);

it.skipIf(process.platform !== 'darwin')('forwards the parent IPC channel across the macOS process lease when requested', async () => {
  const leased = spawnDarwinLeasedProcess(process.execPath, ['-e', `
    process.on('message', (msg) => {
      if (msg && msg.type === 'ping') {
        process.send({ type: 'pong', value: msg.value }, () => process.exit(0));
      }
    });
    process.send({ type: 'ready' });
  `], { env: { ...process.env }, ipc: true });
  const closed = once(leased, 'close');
  try {
    const [ready] = await once(leased, 'message');
    expect(ready).toEqual({ type: 'ready' });
    const pong = once(leased, 'message');
    leased.send({ type: 'ping', value: 42 });
    expect((await pong)[0]).toEqual({ type: 'pong', value: 42 });
    expect((await closed)[0]).toBe(0);
  } finally {
    leased.stdin.destroy();
    await closed;
  }
}, 10_000);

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

it.skipIf(process.platform !== 'darwin')('starts OpenCode directly when Fiddle is unavailable and retains its registry record', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-without-fiddle-'));
  const previousRegistry = process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY;
  const registry = path.join(root, 'registry');
  process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY = registry;
  const state = { openCodeWorkingDirectory: root, useWslForOpencode: false };
  try {
    await fs.writeFile(path.join(root, 'fiddle.rb'), 'raise LoadError, "fixture: Fiddle missing"\n');
    const runtime = createRuntime(async () => true, state, {
      getUserEnvironment: () => ({ RUBYLIB: root }),
      resolveManagedOpenCodeLaunchSpec: (binary) => ({
        binary, args: ['-e', 'console.log("server listening on http://127.0.0.1:45678"); setInterval(() => {}, 1000)', '--'],
      }),
    });
    const server = await runtime.startOpenCode();
    const [record] = await fs.readdir(registry);
    expect(record).toMatch(new RegExp(`^${server.pid}-[0-9a-f-]+\\.json$`));
    const recordPath = path.join(registry, record);
    expect(JSON.parse(await fs.readFile(recordPath, 'utf8'))).toMatchObject({ darwinDirect: true });
    await server.close();
    expect(alive(server.pid)).toBe(false);
    expect(JSON.parse(await fs.readFile(recordPath, 'utf8'))).toMatchObject({ darwinDirect: true });
  } finally {
    state.isShuttingDown = true;
    await state.openCodeProcess?.close();
    if (previousRegistry === undefined) delete process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY;
    else process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY = previousRegistry;
    await fs.rm(root, { recursive: true, force: true });
  }
}, 10_000);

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
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'commonjs' }));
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
        }, state, failure === 'shutdown-during-startup' ? { managedStartupTimeoutMs: 5000 } : {});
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
        const records = await fs.readdir(path.join(root, 'registry')).catch(() => []);
        if (process.platform === 'darwin') expect(records).toHaveLength(pids.length / 2);
        else expect(records).toEqual([]);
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
