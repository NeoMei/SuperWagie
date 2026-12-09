import { describe, expect, test } from 'bun:test';

import { createAutoUpdate, type AutoUpdateEffects } from './update.ts';

type Call = 'readEnabled' | 'readStatus' | 'checkRelease' | 'startUpdate' | 'pollJob';

/** Defaults describe a healthy idle machine with an update waiting. */
const effects = (calls: Call[], overrides: Partial<AutoUpdateEffects> = {}): AutoUpdateEffects => ({
  readEnabled: async () => { calls.push('readEnabled'); return true; },
  readStatus: async () => { calls.push('readStatus'); return { tasks: 0, managedBy: 'download' }; },
  checkRelease: async () => { calls.push('checkRelease'); return { available: true, latest: '1.1.15' }; },
  startUpdate: async () => { calls.push('startUpdate'); return { kind: 'started', jobId: 'job_1' }; },
  pollJob: async () => { calls.push('pollJob'); return 'done'; },
  ...overrides,
});

describe('createAutoUpdate.runOnce', () => {
  test('开关关闭：disabled，且不读状态、不查版本、不启动', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      readEnabled: async () => { calls.push('readEnabled'); return false; },
    }));
    expect(await auto.runOnce()).toBe('disabled');
    expect(calls).toEqual(['readEnabled']);
  });

  test('设置读不到：storage-unavailable，不查版本', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, { readEnabled: async () => null }));
    expect(await auto.runOnce()).toBe('storage-unavailable');
    expect(calls).not.toContain('checkRelease');
  });

  test('有任务运行：task-running，网络零调用', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      readStatus: async () => { calls.push('readStatus'); return { tasks: 2, managedBy: 'download' }; },
    }));
    expect(await auto.runOnce()).toBe('task-running');
    expect(calls).toEqual(['readEnabled', 'readStatus']);
  });

  test('不是扩展下载安装的 CLI：not-manageable，不查版本', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      readStatus: async () => { calls.push('readStatus'); return { tasks: 0, managedBy: 'package' }; },
    }));
    expect(await auto.runOnce()).toBe('not-manageable');
    expect(calls).not.toContain('checkRelease');
  });

  test('没有新版本：up-to-date，不启动更新', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      checkRelease: async () => { calls.push('checkRelease'); return { available: false, latest: null }; },
    }));
    expect(await auto.runOnce()).toBe('up-to-date');
    expect(calls).not.toContain('startUpdate');
  });

  test('有新版本：启动后轮询到 done 即 updated', async () => {
    const auto = createAutoUpdate(effects([]));
    expect(await auto.runOnce()).toBe('updated');
  });

  test('另一个作业在跑：another-job，不轮询', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      startUpdate: async () => { calls.push('startUpdate'); return { kind: 'busy' }; },
    }));
    expect(await auto.runOnce()).toBe('another-job');
    expect(calls).not.toContain('pollJob');
  });

  test('版本检查抛错：check-failed，不启动更新', async () => {
    const calls: Call[] = [];
    const auto = createAutoUpdate(effects(calls, {
      checkRelease: async () => { calls.push('checkRelease'); throw new Error('offline'); },
    }));
    expect(await auto.runOnce()).toBe('check-failed');
    expect(calls).not.toContain('startUpdate');
  });

  test('轮询超时：timeout', async () => {
    const auto = createAutoUpdate(effects([], {
      pollJob: async () => 'timeout',
    }));
    expect(await auto.runOnce()).toBe('timeout');
  });
});
