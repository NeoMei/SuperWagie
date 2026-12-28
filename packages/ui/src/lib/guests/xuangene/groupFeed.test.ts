import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { GuestRequestProxyResult } from '@/lib/guests/oauth';
import type { RuntimeEndpointChangedDetail } from '@/lib/runtime-switch';

import {
  findXuangeneGroupBindingForSession, getXuangeneGroupBindings, resetXuangeneGroupBindingsForTests,
  subscribeXuangeneGroupBindings,
} from './groupFeed';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

type BindingRow = {
  groupId: string;
  groupName?: string;
  memberId: string;
  memberName?: string;
  workspaceId: string;
  sessionId: string;
  sessionTitle?: string;
  directory?: string;
  joinedAt?: string;
};

const bindingRow = (sessionId: string, overrides: Partial<BindingRow> = {}): BindingRow => ({
  groupId: 'grp-1',
  groupName: '项目组一',
  memberId: 'mem-1',
  memberName: '小王',
  workspaceId: 'ws-1',
  sessionId,
  sessionTitle: '标题',
  directory: '/repo/a',
  joinedAt: '2026-12-25T08:00:00Z',
  ...overrides,
});

type FakeFeed = {
  readBindings: () => Promise<GuestRequestProxyResult>;
  schedule: (callback: () => void, delay: number) => () => void;
  onVisible: (listener: () => void) => () => void;
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
  setBindings: (rows: unknown[]) => void;
  setDisabled: () => void;
  failNetwork: () => void;
  failBody: () => void;
  garbageBody: () => void;
  reads: () => number;
  delays: () => number[];
  fireVisible: () => void;
  fireRuntimeChange: (detail: RuntimeEndpointChangedDetail) => void;
  timers: () => number;
  runNext: () => Promise<void>;
};

const switchingFrom = (from: string, to: string): RuntimeEndpointChangedDetail => ({
  apiBaseUrl: `http://${to}.test`,
  previousApiBaseUrl: `http://${from}.test`,
  runtimeKey: `url:${to}.test`,
  previousRuntimeKey: `url:${from}.test`,
});

const createFakeFeed = (): FakeFeed => {
  let answer: 'ok' | 'disabled' | 'network' | 'body' | 'garbage' = 'ok';
  let rows: unknown[] = [];
  let reads = 0;
  let nextTimer = 1;
  const jobs = new Map<number, () => void>();
  const delays: number[] = [];
  const visibleListeners = new Set<() => void>();
  const runtimeListeners = new Set<(detail: RuntimeEndpointChangedDetail) => void>();
  return {
    readBindings: async () => {
      reads += 1;
      if (answer === 'network') return { ok: false, code: 'HOST_REJECTED', message: 'failed' };
      if (answer === 'disabled') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, disabled: true }) } };
      }
      if (answer === 'body') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: false, code: 'daemon-unavailable', message: 'x' }) } };
      }
      if (answer === 'garbage') return { ok: true, result: { status: 200, body: 'not json' } };
      return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, payload: { bindings: rows } }) } };
    },
    schedule: (callback, delay) => {
      const id = nextTimer;
      nextTimer += 1;
      delays.push(delay);
      jobs.set(id, callback);
      return () => {
        jobs.delete(id);
      };
    },
    onVisible: (listener) => {
      visibleListeners.add(listener);
      return () => {
        visibleListeners.delete(listener);
      };
    },
    runtimeChanges: (listener) => {
      runtimeListeners.add(listener);
      return () => {
        runtimeListeners.delete(listener);
      };
    },
    setBindings: (next) => {
      answer = 'ok';
      rows = next;
    },
    setDisabled: () => {
      answer = 'disabled';
    },
    failNetwork: () => {
      answer = 'network';
    },
    failBody: () => {
      answer = 'body';
    },
    garbageBody: () => {
      answer = 'garbage';
    },
    reads: () => reads,
    delays: () => delays,
    fireVisible: () => {
      for (const listener of [...visibleListeners]) listener();
    },
    fireRuntimeChange: (detail) => {
      for (const listener of [...runtimeListeners]) listener(detail);
    },
    timers: () => jobs.size,
    runNext: async () => {
      const first = jobs.entries().next().value;
      if (!first) return;
      const [id, callback] = first;
      jobs.delete(id);
      callback();
      await flush();
    },
  };
};

let fake: FakeFeed;
let unsubscribe: (() => void) | null = null;

const subscribe = (deps: FakeFeed, listener: () => void = () => {}): (() => void) => {
  const off = subscribeXuangeneGroupBindings(listener, deps);
  unsubscribe = off;
  return off;
};

beforeEach(() => {
  fake = createFakeFeed();
  resetXuangeneGroupBindingsForTests();
  unsubscribe = null;
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
  resetXuangeneGroupBindingsForTests();
});

describe('groupFeed', () => {
  test('parses GET /group/bindings into normalized bindings and finds one by sessionId', async () => {
    fake.setBindings([
      bindingRow('ses_1'),
      bindingRow('ses_2', { groupId: 'grp-2', memberId: 'mem-2', workspaceId: 'ws-2', directory: undefined, groupName: undefined }),
      { groupId: 'grp-x', sessionId: 'ses_bad', memberId: '' },
      'not-a-row',
    ]);
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);
    const snapshot = getXuangeneGroupBindings();
    expect(snapshot).toEqual([
      {
        groupId: 'grp-1', groupName: '项目组一', memberId: 'mem-1', memberName: '小王', workspaceId: 'ws-1',
        sessionId: 'ses_1', sessionTitle: '标题', directory: '/repo/a', joinedAt: '2026-12-25T08:00:00Z',
      },
      {
        groupId: 'grp-2', groupName: '', memberId: 'mem-2', memberName: '小王', workspaceId: 'ws-2',
        sessionId: 'ses_2', sessionTitle: '标题', directory: '', joinedAt: '2026-12-25T08:00:00Z',
      },
    ]);
    expect(findXuangeneGroupBindingForSession(snapshot, 'ses_2')?.groupId).toBe('grp-2');
    expect(findXuangeneGroupBindingForSession(snapshot, 'ses_missing')).toBeNull();
    expect(findXuangeneGroupBindingForSession(snapshot, null)).toBeNull();
    expect(fake.delays()).toEqual([5_000]);
  });

  test('keeps the same snapshot reference (and does not notify) when a poll returns identical rows', async () => {
    fake.setBindings([bindingRow('ses_1')]);
    let notifications = 0;
    subscribe(fake, () => { notifications += 1; });
    await flush();
    const first = getXuangeneGroupBindings();
    expect(first).toHaveLength(1);
    expect(notifications).toBe(1);

    await fake.runNext();
    const second = getXuangeneGroupBindings();
    expect(second).toBe(first);
    expect(notifications).toBe(1);

    fake.setBindings([bindingRow('ses_1'), bindingRow('ses_2')]);
    await fake.runNext();
    expect(getXuangeneGroupBindings()).not.toBe(first);
    expect(getXuangeneGroupBindings()).toHaveLength(2);
    expect(notifications).toBe(2);
  });

  test('keeps the last good snapshot on failed/network/garbage replies', async () => {
    fake.setBindings([bindingRow('ses_1')]);
    subscribe(fake);
    await flush();
    const good = getXuangeneGroupBindings();
    expect(good).toHaveLength(1);

    for (const breakIt of [() => fake.failNetwork(), () => fake.failBody(), () => fake.garbageBody()]) {
      breakIt();
      await fake.runNext();
      expect(getXuangeneGroupBindings()).toBe(good);
    }
  });

  test('disabled clears the snapshot to an empty list', async () => {
    fake.setBindings([bindingRow('ses_1')]);
    subscribe(fake);
    await flush();
    expect(getXuangeneGroupBindings()).toHaveLength(1);

    fake.setDisabled();
    await fake.runNext();
    expect(getXuangeneGroupBindings()).toEqual([]);

    // Still disabled: the empty list stays the same reference.
    const empty = getXuangeneGroupBindings();
    await fake.runNext();
    expect(getXuangeneGroupBindings()).toBe(empty);
  });

  test('no subscriber means no request, and unsubscribing stops polling and listeners', async () => {
    expect(getXuangeneGroupBindings()).toEqual([]);
    expect(fake.reads()).toBe(0);

    const off = subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);
    expect(fake.timers()).toBe(1);

    off();
    unsubscribe = null;
    expect(fake.timers()).toBe(0);
    fake.fireVisible();
    await flush();
    expect(fake.reads()).toBe(1);
  });

  test('becoming visible reads immediately, and a runtime switch clears and reads the new runtime', async () => {
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);

    fake.setBindings([bindingRow('ses_1')]);
    fake.fireVisible();
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneGroupBindings()).toHaveLength(1);

    // A credential refresh for the same endpoint keeps the snapshot.
    fake.fireRuntimeChange(switchingFrom('a', 'a'));
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneGroupBindings()).toHaveLength(1);

    fake.failBody();
    fake.fireRuntimeChange(switchingFrom('a', 'b'));
    await flush();
    expect(fake.reads()).toBe(3);
    // The old runtime's rows are dropped; the failed read of the new runtime does not bring them back.
    expect(getXuangeneGroupBindings()).toEqual([]);
  });
});
