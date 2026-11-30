// The install button must not be enabled just because a base URL is compiled in.
// The probe is cached and never blocks /status, so these cases drive it with a
// stub and a fake clock instead of a server.
import { describe, expect, test } from 'bun:test';

import { createChannelProbe } from './channel.ts';

const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('createChannelProbe', () => {
  test('首次读取立刻返回 probing，不阻塞等待', async () => {
    let release: (value: boolean) => void = () => {};
    const gate = new Promise<boolean>((resolve) => { release = resolve; });
    const read = createChannelProbe(() => gate);
    expect(read()).toEqual({ ok: false, probing: true });
    release(true);
    await tick();
    expect(read()).toEqual({ ok: true, probing: false });
  });

  test('失败后 5 分钟内不重试，超时才再打一次', async () => {
    let clock = 0;
    let calls = 0;
    const read = createChannelProbe(async () => { calls += 1; return false; }, { now: () => clock });
    expect(read().probing).toBe(true);
    await tick();
    expect(read()).toEqual({ ok: false, probing: false });
    clock = 4 * 60_000;
    expect(read()).toEqual({ ok: false, probing: false });
    expect(calls).toBe(1);
    clock = 6 * 60_000;
    expect(read().probing).toBe(true);
    expect(calls).toBe(2);
  });

  test('成功之后不再探测（进程生命周期内）', async () => {
    let clock = 0;
    let calls = 0;
    const read = createChannelProbe(async () => { calls += 1; return true; }, { now: () => clock });
    read();
    await tick();
    clock = 24 * 60 * 60_000;
    expect(read()).toEqual({ ok: true, probing: false });
    expect(calls).toBe(1);
  });

  test('探针抛错按失败处理，不把异常漏给 /status', async () => {
    const read = createChannelProbe(async () => { throw new Error('offline'); });
    expect(() => read()).not.toThrow();
    await tick();
    expect(read()).toEqual({ ok: false, probing: false });
  });
});
