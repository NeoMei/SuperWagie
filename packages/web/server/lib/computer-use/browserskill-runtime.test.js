import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createBrowserSkillRuntime } from './browserskill-runtime.js';

const setup = (onTestFinished) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-bsk-'));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, process.platform === 'win32' ? 'bsk.exe' : 'bsk'), '', { mode: 0o755 });
  const child = Object.assign(new EventEmitter(), { pid: 101, exitCode: null, signalCode: null });
  child.kill = vi.fn((signal) => {
    child.signalCode = signal;
    child.emit('exit', null, signal);
  });
  const probe = vi.fn(async () => ({ stdout: JSON.stringify({ pid: child.pid }) }));
  const runtime = createBrowserSkillRuntime({
    openchamberDataDir: root,
    env: { HOME: root, OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: root, BSK_HOME: root },
    spawnImpl: () => child,
    execFileImpl: probe,
  });
  return { child, probe, runtime };
};

it('only signals the live foreground child on automatic shutdown', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  await runtime.startDaemon();
  probe.mockClear();
  await runtime.stopDaemon({ onlyIfOwned: true });
  await runtime.stopDaemon({ onlyIfOwned: true });
  expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
  expect(probe).not.toHaveBeenCalled();
});

it('leaves a replacement alone after exit but honors an explicit stop', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  await runtime.startDaemon();
  child.exitCode = 0;
  child.emit('exit', 0);
  probe.mockClear();
  expect((await runtime.stopDaemon({ onlyIfOwned: true })).skipped).toBe(true);
  expect(probe).not.toHaveBeenCalled();
  expect(child.kill).not.toHaveBeenCalled();
  await runtime.stopDaemon();
  expect(probe.mock.calls[0][1]).toEqual(['daemon', 'stop']);
});

it('does not claim another PID that answered during startup', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  probe.mockResolvedValue({ stdout: '{"pid":202}' });
  expect((await runtime.startDaemon()).pid).toBe(202);
  expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  expect((await runtime.stopDaemon({ onlyIfOwned: true })).skipped).toBe(true);
  expect(probe).toHaveBeenCalledTimes(1);
});

it('releases the handle on spawn error even when the status probe completes later', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  const starting = runtime.startDaemon();
  child.emit('error', new Error('spawn failed'));
  await expect(starting).rejects.toThrow('spawn failed');
  expect((await runtime.stopDaemon({ onlyIfOwned: true })).skipped).toBe(true);
  expect(probe).toHaveBeenCalledTimes(1);
});

it('rechecks a live child after a slow first probe exhausts the startup window', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  vi.useFakeTimers();
  try {
    probe.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      throw new Error('probe timed out');
    });
    const starting = runtime.startDaemon();
    await vi.advanceTimersByTimeAsync(4200);
    expect((await starting).pid).toBe(child.pid);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(child.kill).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('releases only the supervised child when the final probe also fails', async ({ onTestFinished }) => {
  const { runtime, child, probe } = setup(onTestFinished);
  vi.useFakeTimers();
  try {
    probe.mockRejectedValue(new Error('unavailable'));
    const starting = expect(runtime.startDaemon()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(5000);
    await starting;
    expect((await runtime.stopDaemon({ onlyIfOwned: true })).skipped).toBe(true);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    expect(probe.mock.calls.every(([, args]) => args[0] === 'status')).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
