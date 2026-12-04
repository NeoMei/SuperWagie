import { describe, expect, test } from 'bun:test';

import type { InstallError } from './install.ts';
import { CLI_UPDATE_TIMEOUT_MS, cliUpdate } from './update.ts';

const run = (overrides: Partial<{ code: number; stdout: string; stderr: string; timedOut: boolean }> = {}) => ({
  code: 0, stdout: '', stderr: '', timedOut: false, ...overrides,
});

const errorOf = async (fn: () => Promise<void>): Promise<InstallError> => {
  try {
    await fn();
  } catch (error) {
    // SAFETY: cliUpdate only throws InstallError.
    return error as InstallError;
  }
  throw new Error('expected cliUpdate to throw');
};

describe('cliUpdate', () => {
  test('更新成功且不需要重启 → 只调用一次 runUpdate', async () => {
    let updates = 0;
    let restarts = 0;
    await cliUpdate({
      runUpdate: async () => { updates += 1; return run(); },
      restart: false,
      onPhase: () => {},
      restartDaemon: async () => { restarts += 1; return run(); },
    });
    expect(updates).toBe(1);
    expect(restarts).toBe(0);
  });

  test('更新成功后重启 → 先 onPhase(start) 再 restartDaemon，各一次', async () => {
    const events: string[] = [];
    await cliUpdate({
      runUpdate: async () => { events.push('update'); return run(); },
      restart: true,
      onPhase: (phase) => { events.push(`phase:${phase}`); },
      restartDaemon: async () => { events.push('restart'); return run(); },
    });
    expect(events).toEqual(['update', 'phase:start', 'restart']);
  });

  test('重启失败 → cli-updated-daemon-down，而不是 cli-update-failed', async () => {
    const error = await errorOf(() => cliUpdate({
      runUpdate: async () => run(),
      restart: true,
      onPhase: () => {},
      restartDaemon: async () => run({ code: 1, stderr: 'daemon is not running\n' }),
    }));
    expect(error.code).toBe('cli-updated-daemon-down');
    expect(error.message).toBe('daemon is not running');
  });

  test('update 退出码非 0 → cli-update-failed，message 是 stderr 尾行，且不重启', async () => {
    let restarts = 0;
    const error = await errorOf(() => cliUpdate({
      runUpdate: async () => run({ code: 3, stderr: 'line one\nlast line: boom\n\n' }),
      restart: true,
      onPhase: () => {},
      restartDaemon: async () => { restarts += 1; return run(); },
    }));
    expect(error.code).toBe('cli-update-failed');
    expect(error.message).toBe('last line: boom');
    expect(restarts).toBe(0);
  });

  test('stderr 为空 → message 带退出码', async () => {
    const error = await errorOf(() => cliUpdate({
      runUpdate: async () => run({ code: 7 }),
      restart: false,
      onPhase: () => {},
      restartDaemon: async () => run(),
    }));
    expect(error.message).toBe('xuangene update 退出码 7');
  });

  test('超时优先于退出码', async () => {
    const error = await errorOf(() => cliUpdate({
      runUpdate: async () => run({ code: 1, timedOut: true, stderr: 'slow' }),
      restart: false,
      onPhase: () => {},
      restartDaemon: async () => run(),
    }));
    expect(error.code).toBe('cli-update-timeout');
  });

  test('超时常量是 5 分钟', () => {
    expect(CLI_UPDATE_TIMEOUT_MS).toBe(5 * 60_000);
  });
});
