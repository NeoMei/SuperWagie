import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { GuestRequestProxyResult } from '@/lib/guests/oauth';
import type { RuntimeEndpointChangedDetail } from '@/lib/runtime-switch';

import {
  getXuangeneGroupInvites, resetXuangeneGroupInvitesForTests, subscribeXuangeneGroupInvites,
  takeXuangeneGroupInviteArrivals,
} from './groupInviteFeed';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

type InviteRow = {
  memberId: string;
  memberName?: string;
  duty?: string;
  groupId: string;
  groupName?: string;
  workspaceId: string;
  workspaceName?: string;
};

const inviteRow = (memberId: string, overrides: Partial<InviteRow> = {}): InviteRow => ({
  memberId,
  memberName: '小李',
  duty: '开发',
  groupId: 'grp-1',
  groupName: '项目组一',
  workspaceId: 'ws-1',
  workspaceName: '工作区一',
  ...overrides,
});

type FakeFeed = {
  readInvites: () => Promise<GuestRequestProxyResult>;
  schedule: (callback: () => void, delay: number) => () => void;
  onVisible: (listener: () => void) => () => void;
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
  setInvites: (rows: unknown[]) => void;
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
    readInvites: async () => {
      reads += 1;
      if (answer === 'network') return { ok: false, code: 'HOST_REJECTED', message: 'failed' };
      if (answer === 'disabled') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, disabled: true }) } };
      }
      if (answer === 'body') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: false, code: 'daemon-unavailable', message: 'x' }) } };
      }
      if (answer === 'garbage') return { ok: true, result: { status: 200, body: 'not json' } };
      return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, payload: { invites: rows } }) } };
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
    setInvites: (next) => {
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
  const off = subscribeXuangeneGroupInvites(listener, deps);
  unsubscribe = off;
  return off;
};

beforeEach(() => {
  fake = createFakeFeed();
  resetXuangeneGroupInvitesForTests();
  unsubscribe = null;
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
  resetXuangeneGroupInvitesForTests();
});

describe('groupInviteFeed', () => {
  test('parses GET /group/invites into normalized invites and drops invalid rows', async () => {
    fake.setInvites([
      inviteRow('mem-1'),
      inviteRow('mem-2', { groupId: 'grp-2', workspaceId: 'ws-2', duty: undefined, workspaceName: undefined }),
      { memberId: '', groupId: 'grp-x', workspaceId: 'ws-x' },
      'not-a-row',
    ]);
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);
    expect(getXuangeneGroupInvites().invites).toEqual([
      {
        memberId: 'mem-1', memberName: '小李', duty: '开发', groupId: 'grp-1', groupName: '项目组一',
        workspaceId: 'ws-1', workspaceName: '工作区一',
      },
      {
        memberId: 'mem-2', memberName: '小李', duty: '', groupId: 'grp-2', groupName: '项目组一',
        workspaceId: 'ws-2', workspaceName: '',
      },
    ]);
    // The first successful list is only the baseline.
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);
    expect(fake.delays()).toEqual([5_000]);
  });

  test('keeps the same snapshot reference and notifies only when the list changes', async () => {
    fake.setInvites([inviteRow('mem-1')]);
    let notifications = 0;
    subscribe(fake, () => { notifications += 1; });
    await flush();
    const first = getXuangeneGroupInvites();
    expect(first.invites).toHaveLength(1);
    expect(notifications).toBe(1);

    await fake.runNext();
    expect(getXuangeneGroupInvites()).toBe(first);
    expect(notifications).toBe(1);
  });

  test('queues each new invite once after the baseline and drops the count when it disappears', async () => {
    fake.setInvites([inviteRow('mem-1')]);
    subscribe(fake);
    await flush();
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('mem-1'), inviteRow('mem-2', { groupId: 'grp-2' })]);
    await fake.runNext();
    expect(takeXuangeneGroupInviteArrivals().map((invite) => invite.memberId)).toEqual(['mem-2']);
    expect(getXuangeneGroupInvites().invites).toHaveLength(2);

    // Polling the same list again neither notifies nor enqueues a duplicate.
    const snapshot = getXuangeneGroupInvites();
    await fake.runNext();
    expect(getXuangeneGroupInvites()).toBe(snapshot);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('mem-2', { groupId: 'grp-2' })]);
    await fake.runNext();
    expect(getXuangeneGroupInvites().invites.map((invite) => invite.memberId)).toEqual(['mem-2']);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);
  });

  test('the same invite on different workspaces or groups is a separate key', async () => {
    fake.setInvites([inviteRow('mem-1')]);
    subscribe(fake);
    await flush();
    fake.setInvites([
      inviteRow('mem-1'),
      inviteRow('mem-1', { groupId: 'grp-2' }),
      inviteRow('mem-1', { workspaceId: 'ws-2' }),
    ]);
    await fake.runNext();
    expect(takeXuangeneGroupInviteArrivals().map((invite) => `${invite.workspaceId}/${invite.groupId}`))
      .toEqual(['ws-1/grp-2', 'ws-2/grp-1']);
  });

  test('failures keep the last good list and count, and do not set the baseline', async () => {
    fake.failNetwork();
    subscribe(fake);
    await flush();
    expect(getXuangeneGroupInvites().invites).toEqual([]);
    // The first successful list is still the baseline, not an arrival replay.
    fake.setInvites([inviteRow('mem-1')]);
    await fake.runNext();
    expect(getXuangeneGroupInvites().invites).toHaveLength(1);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);

    const good = getXuangeneGroupInvites();
    for (const breakIt of [() => fake.failNetwork(), () => fake.failBody(), () => fake.garbageBody()]) {
      breakIt();
      await fake.runNext();
      expect(getXuangeneGroupInvites()).toBe(good);
      expect(takeXuangeneGroupInviteArrivals()).toEqual([]);
    }
  });

  test('disabled is an empty list, and the first disabled list still baselines', async () => {
    fake.setDisabled();
    subscribe(fake);
    await flush();
    expect(getXuangeneGroupInvites().invites).toEqual([]);

    fake.setInvites([inviteRow('mem-1')]);
    await fake.runNext();
    expect(takeXuangeneGroupInviteArrivals().map((invite) => invite.memberId)).toEqual(['mem-1']);
    expect(getXuangeneGroupInvites().invites).toHaveLength(1);

    fake.setDisabled();
    await fake.runNext();
    expect(getXuangeneGroupInvites().invites).toEqual([]);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);

    // Already seen on this runtime, so it is not queued again.
    fake.setInvites([inviteRow('mem-1')]);
    await fake.runNext();
    expect(getXuangeneGroupInvites().invites).toHaveLength(1);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);
  });

  test('no subscriber means no request, and unsubscribing stops polling', async () => {
    expect(getXuangeneGroupInvites().invites).toEqual([]);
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

  test('becoming visible reads immediately, and a runtime switch clears and re-baselines', async () => {
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);

    fake.setInvites([inviteRow('mem-1')]);
    fake.fireVisible();
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneGroupInvites().invites).toHaveLength(1);

    // A credential refresh for the same endpoint keeps the snapshot.
    fake.fireRuntimeChange(switchingFrom('a', 'a'));
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneGroupInvites().invites).toHaveLength(1);

    fake.setInvites([inviteRow('mem-1'), inviteRow('mem-2')]);
    fake.fireRuntimeChange(switchingFrom('a', 'b'));
    await flush();
    expect(fake.reads()).toBe(3);
    // The old runtime's invites and baseline are dropped; the new runtime's
    // first list is only its baseline.
    expect(getXuangeneGroupInvites().invites.map((invite) => invite.memberId)).toEqual(['mem-1', 'mem-2']);
    expect(takeXuangeneGroupInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('mem-1'), inviteRow('mem-2'), inviteRow('mem-3')]);
    await fake.runNext();
    expect(takeXuangeneGroupInviteArrivals().map((invite) => invite.memberId)).toEqual(['mem-3']);
  });
});
