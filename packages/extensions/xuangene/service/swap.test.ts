// The side-effect chain of an upgrade: stop -> replace -> start -> record.
// Every case here injects the failure at one step and asserts the world after
// it, because the review findings only appear when step N fails after N-1 worked.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { InstallError, acquireInstallLock, swapInstalledBinary, type DaemonRun } from './install.ts';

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

  test('停不下来 → binary-locked，不替换', async () => {
    let replaced = false;
    const code = await codeOf(() => swapInstalledBinary({
      daemon: { stop: () => bad(), restart: ok, start: ok },
      replace: async () => { replaced = true; },
      record: async () => {},
    }));
    expect(code).toBe('binary-locked');
    expect(replaced).toBe(false);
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

  test('超过 10 分钟的锁视为崩溃残留，可以接管', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    await fs.writeFile(lock, '');
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    const release = await acquireInstallLock(target);
    await release();
    expect(await fs.access(lock).then(() => true, () => false)).toBe(false);
  });
});
