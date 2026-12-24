import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import {
  createTaskEventsLoop, TASK_EVENTS_DEBOUNCE_MS, TASK_EVENTS_DISABLED_RECHECK_MS,
  TASK_EVENTS_UNAVAILABLE_BACKOFF_MS, TASK_EVENTS_WAIT_MS, taskEventsFromReply,
  type TaskEventsRead,
} from './taskEvents.ts';

describe('taskEventsFromReply', () => {
  test('ok 响应解析非负 seq；带 retryAfterMs 透传', () => {
    expect(taskEventsFromReply({ ok: true, seq: 0 })).toEqual({ kind: 'ok', seq: 0, retryAfterMs: null });
    expect(taskEventsFromReply({ ok: true, seq: 12, retryAfterMs: 3400 })).toEqual({
      kind: 'ok', seq: 12, retryAfterMs: 3400,
    });
    expect(TASK_EVENTS_WAIT_MS).toBe(8000);
  });

  test('disabled / 缺失 disabled:true 互映；state unavailable 映射不可用', () => {
    expect(taskEventsFromReply({ ok: true, disabled: true })).toEqual({ kind: 'disabled' });
    expect(taskEventsFromReply({ ok: true, state: 'disabled' })).toEqual({ kind: 'disabled' });
    expect(taskEventsFromReply({ ok: true, state: 'unavailable' })).toEqual({ kind: 'unavailable' });
  });

  test('busy/retry_after_ms 兼容；坏响应/错误/负 seq 为 unavailable', () => {
    expect(taskEventsFromReply({ ok: false, code: 'busy', retry_after_ms: 2100 })).toEqual({
      kind: 'ok', seq: null, retryAfterMs: 2100,
    });
    expect(taskEventsFromReply({ ok: false, code: 'busy' }, 429)).toEqual({
      kind: 'ok', seq: null, retryAfterMs: 2000,
    });
    expect(taskEventsFromReply({ ok: false, code: 'failed' })).toEqual({ kind: 'unavailable' });
    expect(taskEventsFromReply({ ok: true })).toEqual({ kind: 'unavailable' });
    expect(taskEventsFromReply({ ok: true, seq: -1 })).toEqual({ kind: 'unavailable' });
    expect(taskEventsFromReply({ ok: true, seq: '1' })).toEqual({ kind: 'unavailable' });
    expect(taskEventsFromReply(null)).toEqual({ kind: 'unavailable' });
  });
});

describe('createTaskEventsLoop', () => {
  test('基线不唤醒；seq 增长防抖 250ms 合并为一次 wake；after 跟随已读 seq', async () => {
    const reads: (number | null)[] = [];
    const timers: { callback: () => void; delay: number; cancelled: boolean }[] = [];
    const replies: TaskEventsRead[] = [
      { kind: 'ok', seq: 0, retryAfterMs: null },
      { kind: 'ok', seq: 1, retryAfterMs: null },
      { kind: 'ok', seq: 2, retryAfterMs: null },
      { kind: 'ok', seq: 3, retryAfterMs: null },
    ];
    let wakes = 0;
    const loop = createTaskEventsLoop({
      read: async (after) => {
        reads.push(after);
        return replies.shift() ?? { kind: 'ok', seq: 3, retryAfterMs: null };
      },
      wake: () => { wakes += 1; },
      schedule: (callback, delay) => {
        const timer = { callback, delay, cancelled: false };
        timers.push(timer);
        return () => { timer.cancelled = true; };
      },
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.delay).toBe(TASK_EVENTS_DEBOUNCE_MS);
    expect(wakes).toBe(0);
    timers[0]?.callback();
    expect(wakes).toBe(1);
    expect(await loop.step()).toBe(0);
    expect(reads).toEqual([null, 0, 1, 2]);
    expect(timers).toHaveLength(2);
    expect(timers[1]?.delay).toBe(250);

    loop.stop();
    expect(timers[1]?.cancelled).toBe(true);
    timers[1]?.callback();
    expect(wakes).toBe(1);
  });

  test('disabled → 30s 重查并重置退避；unavailable → 1→2→5→10→30s；恢复重置', async () => {
    const sequence: TaskEventsRead[] = [
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'disabled' },
      { kind: 'unavailable' },
      { kind: 'ok', seq: 1, retryAfterMs: null },
      { kind: 'unavailable' },
    ];
    let wakes = 0;
    let fireWake: (() => void) | null = null;
    const loop = createTaskEventsLoop({
      read: async () => sequence.shift() ?? { kind: 'ok', seq: 1, retryAfterMs: null },
      wake: () => { wakes += 1; },
      schedule: (callback) => {
        fireWake = callback;
        return () => {};
      },
    });
    const delays: number[] = [];
    for (let index = 0; index < 6; index += 1) delays.push(await loop.step());
    expect(delays).toEqual([1000, 2000, TASK_EVENTS_DISABLED_RECHECK_MS, 1000, 0, 1000]);
    expect(TASK_EVENTS_UNAVAILABLE_BACKOFF_MS).toEqual([1_000, 2_000, 5_000, 10_000, 30_000]);
    fireWake?.();
    expect(wakes).toBe(1);
  });

  test('unavailable 退避封顶 30s；读取抛错不弹出并走 unavailable', async () => {
    let calls = 0;
    const loop = createTaskEventsLoop({
      read: async () => {
        calls += 1;
        if (calls === 1) throw new Error('service down');
        return { kind: 'unavailable' };
      },
      wake: () => {},
    });
    const delays = [await loop.step(), await loop.step(), await loop.step(), await loop.step(), await loop.step(), await loop.step()];
    expect(delays).toEqual([1000, 2000, 5000, 10000, 30000, 30000]);
  });

  test('retryAfterMs 透传延迟，不推进 after 不唤醒；wake 抛错/拒绝被隔离', async () => {
    const reads: (number | null)[] = [];
    const replies: TaskEventsRead[] = [
      { kind: 'ok', seq: 0, retryAfterMs: null },
      { kind: 'ok', seq: null, retryAfterMs: 2345 },
      { kind: 'ok', seq: 1, retryAfterMs: null },
    ];
    const pending: (() => void)[] = [];
    let attempts = 0;
    const loop = createTaskEventsLoop({
      read: async (after) => {
        reads.push(after);
        return replies.shift() ?? { kind: 'ok', seq: 1, retryAfterMs: null };
      },
      wake: () => {
        attempts += 1;
        if (attempts === 1) throw new Error('wake failed');
        return Promise.reject(new Error('rejected'));
      },
      schedule: (callback) => {
        pending.push(callback);
        return () => {};
      },
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(2345);
    expect(await loop.step()).toBe(0);
    expect(reads).toEqual([null, 0, 0]);
    expect(() => pending.shift()?.()).not.toThrow();
    await Promise.resolve();
    expect(attempts).toBe(1);
  });

  test('stop 取消挂起的 wake、之后不再读取；未唤醒信号不产生定时器', async () => {
    let reads = 0;
    let wakes = 0;
    let scheduled = 0;
    const cancels: boolean[] = [];
    const loop = createTaskEventsLoop({
      read: async () => {
        reads += 1;
        return { kind: 'ok', seq: 5, retryAfterMs: null };
      },
      wake: () => { wakes += 1; },
      schedule: () => {
        scheduled += 1;
        return () => { cancels.push(true); };
      },
    });
    expect(await loop.step()).toBe(0);
    expect(scheduled).toBe(1);
    expect(wakes).toBe(0);
    loop.stop();
    expect(cancels).toEqual([true]);
    expect(await loop.step()).toBe(30_000);
    expect(reads).toBe(1);
    expect(wakes).toBe(0);
  });
});
