import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { GuestRequestProxyResult } from '@/lib/guests/oauth';
import type { RuntimeEndpointChangedDetail } from '@/lib/runtime-switch';

import {
  getXuangeneWorkspaceInvites, resetXuangeneWorkspaceInvitesForTests, subscribeXuangeneWorkspaceInvites,
  takeXuangeneWorkspaceInviteArrivals,
} from './workspaceInviteFeed';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

type InviteRow = {
  id: string;
  workspaceId?: string;
  workspaceName?: string;
  inviterName?: string;
  inviterEmail?: string;
  role?: string;
  expiresAt?: string;
};

const inviteRow = (id: string, overrides: Partial<InviteRow> = {}): InviteRow => ({
  id,
  workspaceId: 'ws-1',
  workspaceName: '工作区一',
  inviterName: '小王',
  inviterEmail: 'wang@example.com',
  role: 'member',
  expiresAt: '2027-01-07T00:00:00Z',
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
  failHttp: () => void;
  failMissing: () => void;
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
  let answer: 'ok' | 'disabled' | 'network' | 'body' | 'garbage' | 'http' | 'missing' = 'ok';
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
      if (answer === 'http') {
        return { ok: true, result: { status: 500, body: JSON.stringify({ ok: true, payload: { invitations: rows } }) } };
      }
      if (answer === 'missing') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, payload: {} }) } };
      }
      if (answer === 'garbage') return { ok: true, result: { status: 200, body: 'not json' } };
      return { ok: true, result: { status: 200, body: JSON.stringify({ ok: true, payload: { invitations: rows } }) } };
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
    failHttp: () => {
      answer = 'http';
    },
    failMissing: () => {
      answer = 'missing';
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
  const off = subscribeXuangeneWorkspaceInvites(listener, deps);
  unsubscribe = off;
  return off;
};

beforeEach(() => {
  fake = createFakeFeed();
  resetXuangeneWorkspaceInvitesForTests();
  unsubscribe = null;
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
  resetXuangeneWorkspaceInvitesForTests();
});

describe('workspaceInviteFeed', () => {
  test('parses GET /workspace/invites into normalized invites and drops invalid rows', async () => {
    fake.setInvites([
      inviteRow('inv-1'),
      inviteRow('inv-2', { workspaceId: 'ws-2', inviterName: undefined, inviterEmail: undefined, role: undefined, expiresAt: undefined }),
      { id: '' },
      { id: '   ', workspaceName: 'blank id' },
      { workspaceId: 'ws-x' },
      'not-a-row',
    ]);
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);
    expect(getXuangeneWorkspaceInvites().invites).toEqual([
      {
        id: 'inv-1', workspaceId: 'ws-1', workspaceName: '工作区一', inviterName: '小王', inviterEmail: 'wang@example.com',
        role: 'member', expiresAt: '2027-01-07T00:00:00Z',
      },
      {
        id: 'inv-2', workspaceId: 'ws-2', workspaceName: '工作区一', inviterName: '', inviterEmail: '',
        role: '', expiresAt: '',
      },
    ]);
    // The first successful list is only the baseline.
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);
    expect(fake.delays()).toEqual([15_000]);
  });

  test('keeps the same snapshot reference and notifies only when the list changes', async () => {
    fake.setInvites([inviteRow('inv-1')]);
    let notifications = 0;
    subscribe(fake, () => { notifications += 1; });
    await flush();
    const first = getXuangeneWorkspaceInvites();
    expect(first.invites).toHaveLength(1);
    expect(notifications).toBe(1);

    await fake.runNext();
    expect(getXuangeneWorkspaceInvites()).toBe(first);
    expect(notifications).toBe(1);
  });

  test('queues each new invite once after the baseline and drops the count when it disappears', async () => {
    fake.setInvites([inviteRow('inv-1')]);
    subscribe(fake);
    await flush();
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('inv-1'), inviteRow('inv-2')]);
    await fake.runNext();
    expect(takeXuangeneWorkspaceInviteArrivals().map((invite) => invite.id)).toEqual(['inv-2']);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(2);

    // Polling the same list again neither notifies nor enqueues a duplicate.
    const snapshot = getXuangeneWorkspaceInvites();
    await fake.runNext();
    expect(getXuangeneWorkspaceInvites()).toBe(snapshot);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('inv-2')]);
    await fake.runNext();
    expect(getXuangeneWorkspaceInvites().invites.map((invite) => invite.id)).toEqual(['inv-2']);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);
  });

  test('failures keep the last good list and count, and do not set the baseline', async () => {
    fake.failNetwork();
    subscribe(fake);
    await flush();
    expect(getXuangeneWorkspaceInvites().invites).toEqual([]);
    // The first successful list is still the baseline, not an arrival replay.
    fake.setInvites([inviteRow('inv-1')]);
    await fake.runNext();
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);

    const good = getXuangeneWorkspaceInvites();
    for (const breakIt of [
      () => fake.failNetwork(),
      () => fake.failBody(),
      () => fake.failHttp(),
      () => fake.failMissing(),
      () => fake.garbageBody(),
    ]) {
      breakIt();
      await fake.runNext();
      expect(getXuangeneWorkspaceInvites()).toBe(good);
      expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);
    }
  });

  test('disabled is an empty list, and the first disabled list still baselines', async () => {
    fake.setDisabled();
    subscribe(fake);
    await flush();
    expect(getXuangeneWorkspaceInvites().invites).toEqual([]);

    fake.setInvites([inviteRow('inv-1')]);
    await fake.runNext();
    expect(takeXuangeneWorkspaceInviteArrivals().map((invite) => invite.id)).toEqual(['inv-1']);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);

    fake.setDisabled();
    await fake.runNext();
    expect(getXuangeneWorkspaceInvites().invites).toEqual([]);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);

    // Already seen on this runtime, so it is not queued again.
    fake.setInvites([inviteRow('inv-1')]);
    await fake.runNext();
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);
  });

  test('an empty first list is still the baseline', async () => {
    subscribe(fake);
    await flush();
    expect(getXuangeneWorkspaceInvites().invites).toEqual([]);

    fake.setInvites([inviteRow('inv-1')]);
    await fake.runNext();
    expect(takeXuangeneWorkspaceInviteArrivals().map((invite) => invite.id)).toEqual(['inv-1']);
  });

  test('no subscriber means no request, and resubscribing does not replay the baseline invites', async () => {
    expect(getXuangeneWorkspaceInvites().invites).toEqual([]);
    expect(fake.reads()).toBe(0);

    fake.setInvites([inviteRow('inv-1')]);
    const off = subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);
    expect(fake.timers()).toBe(1);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);

    off();
    unsubscribe = null;
    expect(fake.timers()).toBe(0);
    fake.fireVisible();
    await flush();
    expect(fake.reads()).toBe(1);

    // The baseline and seen ids survive the unsubscribe: a language switch
    // resubscribes without replaying what was already there.
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);
  });

  test('becoming visible reads immediately, and a runtime switch clears and re-baselines', async () => {
    subscribe(fake);
    await flush();
    expect(fake.reads()).toBe(1);

    fake.setInvites([inviteRow('inv-1')]);
    fake.fireVisible();
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);

    // A credential refresh for the same endpoint keeps the snapshot.
    fake.fireRuntimeChange(switchingFrom('a', 'a'));
    await flush();
    expect(fake.reads()).toBe(2);
    expect(getXuangeneWorkspaceInvites().invites).toHaveLength(1);

    fake.setInvites([inviteRow('inv-1'), inviteRow('inv-2')]);
    fake.fireRuntimeChange(switchingFrom('a', 'b'));
    await flush();
    expect(fake.reads()).toBe(3);
    // The old runtime's invites and baseline are dropped; the new runtime's
    // first list is only its baseline.
    expect(getXuangeneWorkspaceInvites().invites.map((invite) => invite.id)).toEqual(['inv-1', 'inv-2']);
    expect(takeXuangeneWorkspaceInviteArrivals()).toEqual([]);

    fake.setInvites([inviteRow('inv-1'), inviteRow('inv-2'), inviteRow('inv-3')]);
    await fake.runNext();
    expect(takeXuangeneWorkspaceInviteArrivals().map((invite) => invite.id)).toEqual(['inv-3']);
  });
});
