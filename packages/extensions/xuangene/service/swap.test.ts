// The side-effect chain of an upgrade: stop -> replace -> start -> record.
// Every case here injects the failure at one step and asserts the world after
// it, because the review findings only appear when step N fails after N-1 worked.
import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { InstallError, acquireInstallLock, swapInstalledBinary, untrustedStatus, type DaemonRun } from './install.ts';

const tempDir = async (): Promise<string> => fs.mkdtemp(path.join(os.tmpdir(), 'xg-swap-'));

const ok = (): Promise<DaemonRun> => Promise.resolve({ code: 0, timedOut: false });
const bad = (timedOut = false): Promise<DaemonRun> => Promise.resolve({ code: timedOut ? -1 : 1, timedOut });

const codeOf = async <T>(run: () => Promise<T>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    // SAFETY: every throw path here is InstallError.
    return (error as InstallError).code;
  }
  return '';
};

describe('swapInstalledBinary', () => {
  test('daemon 没在跑：不 stop 不 start，只替换再写记录', async () => {
    const order: string[] = [];
    await swapInstalledBinary({
      daemon: null,
      replace: async () => { order.push('replace'); },
      record: async () => { order.push('record'); },
    });
    expect(order).toEqual(['replace', 'record']);
  });

  test('全成功：顺序是 stop → replace → start → record', async () => {
    const order: string[] = [];
    await swapInstalledBinary({
      daemon: {
        stop: () => { order.push('stop'); return ok(); },
        restart: () => { order.push('restart'); return ok(); },
        start: () => { order.push('start'); return ok(); },
      },
      replace: async () => { order.push('replace'); },
      record: async () => { order.push('record'); },
      onStart: () => { order.push('phase-start'); },
    });
    expect(order).toEqual(['stop', 'replace', 'phase-start', 'start', 'record']);
  });

  test('停不下来（非超时）→ daemon-error，不替换', async () => {
    let replaced = false;
    const code = await codeOf(() => swapInstalledBinary({
      daemon: { stop: () => bad(), restart: ok, start: ok },
      replace: async () => { replaced = true; },
      record: async () => {},
    }));
    expect(code).toBe('daemon-error');
    expect(replaced).toBe(false);
  });

  test('停不下来（超时）→ daemon-timeout，与 daemonAction 同口径', async () => {
    const code = await codeOf(() => swapInstalledBinary({
      daemon: { stop: () => bad(true), restart: ok, start: ok },
      replace: async () => {},
      record: async () => {},
    }));
    expect(code).toBe('daemon-timeout');
  });

  test('替换失败后恢复也失败 → 原错误码不变，但带出「daemon 没起来」', async () => {
    let thrown: InstallError | null = null;
    try {
      await swapInstalledBinary({
        daemon: {
          stop: ok,
          restart: () => Promise.resolve({ code: 1, timedOut: false }),
          start: ok,
        },
        replace: () => Promise.reject(new InstallError('checksum-mismatch', 'x')),
        record: async () => {},
      });
    } catch (error) {
      // SAFETY: swapInstalledBinary only rethrows InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('checksum-mismatch');
    expect(thrown?.note).toBe('daemon-recovery-failed');
  });

  test('恢复成功 → 不带附加信息', async () => {
    let thrown: InstallError | null = null;
    try {
      await swapInstalledBinary({
        daemon: { stop: ok, restart: ok, start: ok },
        replace: () => Promise.reject(new InstallError('checksum-mismatch', 'x')),
        record: async () => {},
      });
    } catch (error) {
      // SAFETY: swapInstalledBinary only rethrows InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('checksum-mismatch');
    expect(thrown?.note).toBe(undefined);
  });

  test('替换失败 → 用旧二进制把 daemon 拉回来，原错误不被覆盖', async () => {
    let restarted = 0;
    let startedNew = 0;
    const code = await codeOf(() => swapInstalledBinary({
      daemon: {
        stop: ok,
        restart: () => { restarted += 1; return ok(); },
        start: () => { startedNew += 1; return ok(); },
      },
      replace: () => Promise.reject(new InstallError('checksum-mismatch', 'x')),
      record: async () => {},
    }));
    expect(code).toBe('checksum-mismatch');
    expect(restarted).toBe(1);
    expect(startedNew).toBe(0);
  });

  test('替换失败且恢复也失败 → 报的仍然是替换的原因', async () => {
    const code = await codeOf(() => swapInstalledBinary({
      daemon: {
        stop: ok,
        restart: () => Promise.reject(new Error('restart exploded')),
        start: ok,
      },
      replace: () => Promise.reject(new InstallError('binary-locked', 'x')),
      record: async () => {},
    }));
    expect(code).toBe('binary-locked');
  });

  test('回滚失败 + 恢复失败 → 两个事实都在（组合 note）', async () => {
    let thrown: InstallError | null = null;
    try {
      await swapInstalledBinary({
        daemon: {
          stop: ok,
          restart: () => bad(),
          start: ok,
        },
        replace: () => Promise.reject(new InstallError('version-mismatch', 'x', 'rollback-failed')),
        record: async () => {},
      });
    } catch (error) {
      // SAFETY: swapInstalledBinary only throws InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('version-mismatch');
    expect(thrown?.note).toBe('rollback-and-recovery-failed');
  });

  test('新二进制装好了但起不来 → daemon-restart-failed，不回滚、不写记录', async () => {
    let restarted = 0;
    let recorded = false;
    const code = await codeOf(() => swapInstalledBinary({
      daemon: {
        stop: ok,
        restart: () => { restarted += 1; return ok(); },
        start: () => bad(true),
      },
      replace: async () => {},
      record: async () => { recorded = true; },
    }));
    expect(code).toBe('daemon-restart-failed');
    expect(restarted).toBe(0);
    expect(recorded).toBe(false);
  });

  test('记录写失败 → 不回滚已装好的二进制，报 record-not-written', async () => {
    let restarted = 0;
    let thrown: InstallError | null = null;
    try {
      await swapInstalledBinary({
        daemon: {
          stop: ok,
          restart: () => { restarted += 1; return ok(); },
          start: ok,
        },
        replace: async () => {},
        record: () => Promise.reject(new Error('EROFS')),
      });
    } catch (error) {
      // SAFETY: swapInstalledBinary only throws InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('install-failed');
    expect(thrown?.note).toBe('record-not-written');
    expect(restarted).toBe(0);
  });
});

describe('untrustedStatus', () => {
  test('探测失败不能读成「已停止」', () => {
    expect(untrustedStatus({ ok: false, code: 'daemon-timeout' })).toBe('daemon-timeout');
    expect(untrustedStatus({ ok: false })).toBe('daemon-probe-failed');
    expect(untrustedStatus({ ok: true, running: { state: 'running' } })).toBe(null);
  });

  test('ok:true 但没有 running / state 是 unknown，同样是不可信', () => {
    expect(untrustedStatus({ ok: true })).toBe('daemon-probe-failed');
    expect(untrustedStatus({ ok: true, running: { state: 'unknown' } })).toBe('daemon-probe-failed');
    expect(untrustedStatus({ ok: true, running: { state: 'stopped' } })).toBe(null);
  });
});

describe('acquireInstallLock', () => {
  test('同一目标只能占一个，第二个报 busy', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const release = await acquireInstallLock(target);
    const second = await codeOf(() => acquireInstallLock(target));
    expect(second).toBe('busy');
    await release();
    const third = await acquireInstallLock(target);
    await third();
  });

  test('mtime 超时但持有者还活着 → 仍然 busy（慢下载不能被抢）', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    await fs.writeFile(lock, `${process.pid}:slow-download`);
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    expect(await codeOf(() => acquireInstallLock(target))).toBe('busy');
  });

  test('mtime 超时且持有者进程已退出 → 接管', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const deadPid = child.pid ?? 0;
    await new Promise<void>((resolve) => { child.on('exit', () => resolve()); });
    await fs.writeFile(lock, `${deadPid}:crashed`);
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    const release = await acquireInstallLock(target);
    await release();
    expect(await fs.access(lock).then(() => true, () => false)).toBe(false);
  });

  test('锁内容读不出来（旧格式 / 空文件）按 mtime 接管，不卡死', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    await fs.writeFile(lock, '');
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    const release = await acquireInstallLock(target);
    await release();
  });

  test('release 只删自己写的锁', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    const release = await acquireInstallLock(target);
    await fs.writeFile(lock, 'someone-else:token');
    await release();
    expect(await fs.access(lock).then(() => true, () => false)).toBe(true);
  });
});
