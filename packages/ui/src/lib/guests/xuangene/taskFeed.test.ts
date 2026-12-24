import { afterEach, describe, expect, test } from 'bun:test';

import type { HostRequestErrorCode, ServiceStatus } from '@openchamber/sdk';
import type { RuntimeEndpointChangedDetail } from '@/lib/runtime-switch';
import type { GuestRequestProxyResult } from '@/lib/guests/oauth';
import { xuangeneGroupTasks } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';

import {
  getXuangeneTasks, resetXuangeneTaskFeed, subscribeXuangeneTasks, takeXuangeneArrivals,
  takeXuangeneResumeNotices, type TaskEventsFeedRead,
} from './taskFeed';

type StatusAnswer =
  | { ok: true; result: { status: ServiceStatus } }
  | { ok: false; code: HostRequestErrorCode; message: string };

type Buckets = {
  pending?: RawTask[];
  claimed?: RawTask[];
  running?: RawTask[];
  completed?: RawTask[];
  workspaces?: Array<Buckets & { workspaceId?: string; workspaceName?: string }>;
};

type RawTask = {
  taskId: string;
  issueTitle: string;
  issueNumber?: number;
  status?: string | null;
  directory: string;
  createdAt: string;
  completedAt?: string;
  sessionId?: string;
  attempt?: number;
};

type FakeFeed = {
  readStatus: () => Promise<StatusAnswer>;
  readTasks: () => Promise<GuestRequestProxyResult>;
  schedule: (callback: () => void, delay: number) => () => void;
  isHidden: () => boolean;
  onVisible: (listener: () => void) => () => void;
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
  abortSession: (sessionId: string, directory: string | null) => Promise<boolean>;
  sessionActivity: (sessionId: string) => 'unknown' | 'idle' | 'active';
  aborts: () => Array<{ sessionId: string; directory: string | null }>;
  setActivity: (value: 'unknown' | 'idle' | 'active') => void;
  setAbortFailure: (failure: boolean) => void;
  setAbortResult: (result: boolean) => void;
  setStatus: (status: ServiceStatus) => void;
  setTasks: (buckets: Buckets) => void;
  failTasks: () => void;
  garbageTasks: () => void;
  failCli: () => void;
  cliNotInstalled: () => void;
  setHidden: (hidden: boolean) => void;
  holdTasks: () => void;
  releaseTasks: () => void;
  fireVisible: () => void;
  fireRuntimeChange: (detail: RuntimeEndpointChangedDetail) => void;
  taskReads: () => number;
  delays: () => number[];
  scheduled: () => number;
  runNext: () => Promise<void>;
  readTaskEvents?: (after: number | null) => Promise<TaskEventsFeedRead>;
  scheduleEventRetry?: (callback: () => void, delay: number) => () => void;
  eventAfters: () => Array<number | null>;
  pendingEvents: () => number;
  resolveEvent: (read: TaskEventsFeedRead) => void;
  eventTimerDelays: () => number[];
  eventTimers: () => number;
  runEventTimer: () => void;
};

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

const rawTask = (taskId: string, overrides: Partial<RawTask> = {}): RawTask => ({
  taskId,
  issueTitle: taskId,
  directory: '/repo',
  createdAt: '2026-12-02T00:00:00Z',
  ...overrides,
});

const envelope = (buckets: Buckets): string => JSON.stringify({
  ok: true,
  payload: { daemon: { status: 'online' }, ...buckets },
});

const switchingFrom = (from: string, to: string): RuntimeEndpointChangedDetail => ({
  apiBaseUrl: `http://${to}.test`,
  previousApiBaseUrl: `http://${from}.test`,
  runtimeKey: `url:${to}.test`,
  previousRuntimeKey: `url:${from}.test`,
});

const sameEndpoint = (key: string): RuntimeEndpointChangedDetail => ({
  apiBaseUrl: `http://${key}.test`,
  previousApiBaseUrl: `http://${key}.test`,
  runtimeKey: `url:${key}.test`,
  previousRuntimeKey: `url:${key}.test`,
});

const createFakeFeed = (options: { events?: boolean } = {}): FakeFeed => {
  let status: ServiceStatus = 'ready';
  let tasksBody = envelope({});
  let answer: 'ok' | 'failed' | 'garbage' | 'cli' | 'not-installed' = 'ok';
  let hidden = false;
  let reads = 0;
  let nextTimer = 1;
  let gate: Promise<void> | null = null;
  let openGate: (() => void) | null = null;
  let activity: 'unknown' | 'idle' | 'active' = 'active';
  const aborts: Array<{ sessionId: string; directory: string | null }> = [];
  let abortFailure = false;
  let abortResult = true;
  const jobs = new Map<number, () => void>();
  const delays: number[] = [];
  const visibleListeners = new Set<() => void>();
  const runtimeListeners = new Set<(detail: RuntimeEndpointChangedDetail) => void>();
  const eventAfters: Array<number | null> = [];
  const pendingEvents: Array<{ after: number | null; resolve: (read: TaskEventsFeedRead) => void }> = [];
  const eventTimers = new Map<number, () => void>();
  const eventDelays: number[] = [];
  let nextEventTimer = 1;
  const fake: FakeFeed = {
    readStatus: async (): Promise<StatusAnswer> => ({ ok: true, result: { status } }),
    readTasks: async (): Promise<GuestRequestProxyResult> => {
      reads += 1;
      const held = gate;
      if (held) await held;
      if (answer === 'failed') return { ok: false, code: 'HOST_REJECTED', message: 'failed' };
      if (answer === 'not-installed') {
        return { ok: true, result: { status: 200, body: JSON.stringify({ ok: false, code: 'cli-not-installed', message: 'no xuangene binary to run task commands' }) } };
      }
      if (answer === 'cli') return { ok: true, result: { status: 200, body: JSON.stringify({ ok: false, code: 'cli-failed' }) } };
      return { ok: true, result: { status: 200, body: answer === 'garbage' ? 'not json' : tasksBody } };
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
    isHidden: () => hidden,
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
    abortSession: async (sessionId, directory) => {
      aborts.push({ sessionId, directory });
      if (abortFailure) throw new Error('abort failed');
      return abortResult;
    },
    sessionActivity: () => activity,
    aborts: () => aborts,
    setActivity: (value) => {
      activity = value;
    },
    setAbortFailure: (failure) => {
      abortFailure = failure;
    },
    setAbortResult: (result) => {
      abortResult = result;
    },
    setStatus: (next) => {
      status = next;
    },
    setTasks: (buckets) => {
      tasksBody = envelope(buckets);
      answer = 'ok';
    },
    failTasks: () => {
      answer = 'failed';
    },
    garbageTasks: () => {
      answer = 'garbage';
    },
    failCli: () => {
      answer = 'cli';
    },
    cliNotInstalled: () => {
      answer = 'not-installed';
    },
    setHidden: (next) => {
      hidden = next;
    },
    holdTasks: () => {
      gate = new Promise((resolve) => {
        openGate = resolve;
      });
    },
    releaseTasks: () => {
      const open = openGate;
      openGate = null;
      gate = null;
      open?.();
    },
    fireVisible: () => {
      for (const listener of [...visibleListeners]) listener();
    },
    fireRuntimeChange: (detail) => {
      for (const listener of [...runtimeListeners]) listener(detail);
    },
    taskReads: () => reads,
    delays: () => delays,
    scheduled: () => jobs.size,
    runNext: async () => {
      const first = jobs.entries().next();
      if (first.done) throw new Error('no scheduled tick');
      const [id, callback] = first.value;
      jobs.delete(id);
      callback();
      await flush();
    },
    eventAfters: () => [...eventAfters],
    pendingEvents: () => pendingEvents.length,
    resolveEvent: (read) => {
      const pending = pendingEvents.shift();
      if (!pending) throw new Error('no pending task event read');
      pending.resolve(read);
    },
    eventTimerDelays: () => [...eventDelays],
    eventTimers: () => eventTimers.size,
    runEventTimer: () => {
      const first = eventTimers.entries().next();
      if (first.done) throw new Error('no event timer');
      const [id, callback] = first.value;
      eventTimers.delete(id);
      callback();
    },
  };
  if (options.events) {
    fake.readTaskEvents = (after) => {
      eventAfters.push(after);
      return new Promise((resolve) => {
        pendingEvents.push({ after, resolve });
      });
    };
    fake.scheduleEventRetry = (callback, delay) => {
      const id = nextEventTimer;
      nextEventTimer += 1;
      eventDelays.push(delay);
      eventTimers.set(id, callback);
      return () => { eventTimers.delete(id); };
    };
  }
  return fake;
};

const subscribe = (fake: FakeFeed): (() => void) => (
  subscribeXuangeneTasks(() => {}, fake)
);

afterEach(() => {
  resetXuangeneTaskFeed();
});

describe('xuangene task feed', () => {
  test('the first successful read only builds the baseline', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a'), rawTask('b'), rawTask('c')] });
    const unsubscribe = subscribe(fake);
    await flush();

    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(3);
    expect(fake.taskReads()).toBe(1);
    expect(takeXuangeneArrivals()).toEqual([]);
    unsubscribe();
  });

  test('a task that appears later is an arrival once', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a'), rawTask('b'), rawTask('c')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(takeXuangeneArrivals()).toEqual([]);

    fake.setTasks({ pending: [rawTask('a'), rawTask('b'), rawTask('c'), rawTask('d')] });
    await fake.runNext();
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['d']);
    expect(takeXuangeneArrivals()).toEqual([]);

    await fake.runNext();
    expect(takeXuangeneArrivals()).toEqual([]);
    unsubscribe();
  });

  test('a failed read keeps the last good pending count', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a'), rawTask('b'), rawTask('c')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(getXuangeneTasks().pending).toBe(3);

    fake.failTasks();
    await fake.runNext();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(3);

    fake.garbageTasks();
    await fake.runNext();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(3);

    fake.failCli();
    await fake.runNext();
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'unreachable' });
    expect(getXuangeneTasks().pending).toBe(3);
    unsubscribe();
  });

  test('a not-ready service never requests /tasks and stays hidden until CLI installation is confirmed', async () => {
    const fake = createFakeFeed();
    fake.setStatus('stopped');
    const unsubscribe = subscribe(fake);
    await flush();

    expect(fake.taskReads()).toBe(0);
    expect(getXuangeneTasks().section).toBe(null);

    fake.setStatus('failed');
    await fake.runNext();
    expect(fake.taskReads()).toBe(0);
    expect(getXuangeneTasks().section).toBe(null);

    fake.setStatus('ready');
    await fake.runNext();
    expect(fake.taskReads()).toBe(1);
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'empty' });

    fake.setStatus('stopped');
    await fake.runNext();
    expect(fake.taskReads()).toBe(1);
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });

    fake.setStatus('failed');
    await fake.runNext();
    expect(fake.taskReads()).toBe(1);
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'failed' });
    unsubscribe();
  });

  test('hides the section when the Xuangene CLI is not installed', async () => {
    const fake = createFakeFeed();
    fake.cliNotInstalled();
    const unsubscribe = subscribe(fake);
    await flush();

    expect(fake.taskReads()).toBe(1);
    expect(getXuangeneTasks().section).toBe(null);
    expect(getXuangeneTasks().pending).toBe(0);

    // Subsequent service stops or transport blips must not resurrect the drawer.
    fake.setStatus('stopped');
    await fake.runNext();
    expect(getXuangeneTasks().section).toBe(null);

    fake.setStatus('ready');
    fake.failTasks();
    await fake.runNext();
    expect(getXuangeneTasks().section).toBe(null);
    unsubscribe();
  });

  test('clears the section when the CLI is uninstalled and re-baselines if installed later', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a'), rawTask('b')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(2);

    fake.cliNotInstalled();
    await fake.runNext();
    expect(getXuangeneTasks().section).toBe(null);
    expect(getXuangeneTasks().pending).toBe(0);

    // Installing later restores the drawer with a fresh baseline (no arrival replay).
    fake.setTasks({ pending: [rawTask('a'), rawTask('c')] });
    await fake.runNext();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(2);
    expect(takeXuangeneArrivals()).toEqual([]);
    unsubscribe();
  });

  test('retries briefly while the service boots before settling to 5 seconds', async () => {
    const fake = createFakeFeed();
    fake.setStatus('stopped');
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.delays()).toEqual([2_000]);

    for (let index = 0; index < 4; index += 1) {
      await fake.runNext();
    }
    expect(fake.delays()).toEqual([2_000, 2_000, 2_000, 2_000, 2_000]);

    await fake.runNext();
    expect(fake.delays()).toEqual([2_000, 2_000, 2_000, 2_000, 2_000, 5_000]);
    expect(getXuangeneTasks().section).toBe(null);
    unsubscribe();
  });

  test('one task listed in two buckets arrives once', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();
    expect(takeXuangeneArrivals()).toEqual([]);

    fake.setTasks({ pending: [rawTask('x')], running: [rawTask('x')] });
    await fake.runNext();
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['x']);
    unsubscribe();
  });

  test('an unchanged body keeps the same snapshot object', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a')] });
    const unsubscribe = subscribe(fake);
    await flush();
    const first = getXuangeneTasks();

    await fake.runNext();
    expect(getXuangeneTasks()).toBe(first);
    unsubscribe();
  });

  test('a hidden tab polls at 60 seconds and keeps polling', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.delays()).toEqual([5_000]);

    fake.setHidden(true);
    await fake.runNext();
    expect(fake.delays()).toEqual([5_000, 60_000]);

    await fake.runNext();
    expect(fake.delays()).toEqual([5_000, 60_000, 60_000]);
    unsubscribe();
  });

  test('the same new task twice in one pending list arrives once', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();
    takeXuangeneArrivals();

    fake.setTasks({ pending: [rawTask('x'), rawTask('x')] });
    await fake.runNext();
    expect(takeXuangeneArrivals()).toHaveLength(1);
    unsubscribe();
  });

  test('two subscribers share one timer and the last one stops it', async () => {
    const fake = createFakeFeed();
    const first = subscribeXuangeneTasks(() => {}, fake);
    const second = subscribeXuangeneTasks(() => {}, fake);
    await flush();
    expect(fake.scheduled()).toBe(1);

    first();
    expect(fake.scheduled()).toBe(1);

    await fake.runNext();
    expect(fake.scheduled()).toBe(1);
    second();
    expect(fake.scheduled()).toBe(0);
  });

  test('a read that lands after the last unsubscribe neither publishes nor reschedules', async () => {
    const fake = createFakeFeed();
    fake.holdTasks();
    let published = 0;
    const unsubscribe = subscribeXuangeneTasks(() => { published += 1; }, fake);
    await flush();
    expect(fake.scheduled()).toBe(0);

    unsubscribe();
    fake.releaseTasks();
    await flush();
    expect(published).toBe(0);
    expect(fake.scheduled()).toBe(0);
  });

  test('the same body after a stopped message goes back to the list', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(getXuangeneTasks().section?.kind).toBe('groups');

    fake.setStatus('stopped');
    await fake.runNext();
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });

    fake.setStatus('ready');
    await fake.runNext();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    unsubscribe();
  });

  test('returning to the foreground refreshes before the hidden delay elapses', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.delays()).toEqual([5_000]);

    fake.setHidden(true);
    await fake.runNext();
    expect(fake.delays()).toEqual([5_000, 60_000]);
    const readsBefore = fake.taskReads();

    fake.setHidden(false);
    fake.fireVisible();
    await flush();
    expect(fake.taskReads()).toBe(readsBefore + 1);
    expect(fake.delays()).toEqual([5_000, 60_000, 5_000]);
    unsubscribe();
  });

  test('a first failed read still shows a line', async () => {
    const fake = createFakeFeed();
    fake.failTasks();
    const unsubscribe = subscribe(fake);
    await flush();

    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'unreachable' });
    unsubscribe();
  });

  test('a runtime switch drops the old snapshot and baselines the new runtime', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('old')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(getXuangeneTasks().pending).toBe(1);

    fake.setTasks({ pending: [rawTask('new-one'), rawTask('new-two')] });
    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await flush();

    expect(getXuangeneTasks().section?.kind).toBe('groups');
    expect(getXuangeneTasks().pending).toBe(2);
    expect(takeXuangeneArrivals()).toEqual([]);
    unsubscribe();
  });

  test('a failed first read after a runtime switch does not keep the old tasks', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('old')] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(getXuangeneTasks().pending).toBe(1);

    fake.failTasks();
    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await flush();

    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'unreachable' });
    expect(getXuangeneTasks().pending).toBe(0);
    unsubscribe();
  });

  test('a same-runtime event keeps the baseline and does not re-read', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a')] });
    const unsubscribe = subscribe(fake);
    await flush();
    takeXuangeneArrivals();
    const reads = fake.taskReads();

    fake.fireRuntimeChange(sameEndpoint('x'));
    await flush();
    expect(fake.taskReads()).toBe(reads);
    expect(getXuangeneTasks().pending).toBe(1);

    fake.setTasks({ pending: [rawTask('a'), rawTask('b')] });
    await fake.runNext();
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['b']);
    unsubscribe();
  });

  test('clearing on a runtime switch notifies the subscribers before the read lands', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('old')] });
    let notifications = 0;
    const unsubscribe = subscribeXuangeneTasks(() => { notifications += 1; }, fake);
    await flush();
    const before = notifications;

    fake.setTasks({ pending: [rawTask('new')] });
    fake.holdTasks();
    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await flush();

    expect(notifications).toBe(before + 1);
    expect(getXuangeneTasks().section).toBe(null);
    expect(getXuangeneTasks().pending).toBe(0);

    fake.releaseTasks();
    await flush();
    expect(getXuangeneTasks().section?.kind).toBe('groups');
    unsubscribe();
  });

  test('a listener that unsubscribes during a runtime clear does not leave the feed polling', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('old')] });
    let armed = false;
    let unsubscribe: (() => void) | null = null;
    unsubscribe = subscribeXuangeneTasks(() => {
      if (!armed) return;
      armed = false;
      unsubscribe?.();
      unsubscribe = null;
    }, fake);
    await flush();
    expect(fake.taskReads()).toBe(1);

    const reads = fake.taskReads();
    armed = true;
    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await flush();

    expect(fake.taskReads()).toBe(reads);
    expect(fake.scheduled()).toBe(0);
  });

  test('a listener that throws does not keep the others from updating', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ pending: [rawTask('a')] });
    let good = 0;
    const failures: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      failures.push(args);
    };
    try {
      const unsubscribeBad = subscribeXuangeneTasks(() => { throw new Error('boom'); }, fake);
      const unsubscribeGood = subscribeXuangeneTasks(() => { good += 1; }, fake);
      await flush();
      expect(good).toBe(1);
      expect(failures).toHaveLength(1);
      unsubscribeBad();
      unsubscribeGood();
    } finally {
      console.error = original;
    }
  });
});

describe('return-round notices', () => {
  const previousRound = (attempt: number, sessionId = 'ses_old'): RawTask => (
    rawTask(`prev-${attempt}`, { issueNumber: 93, attempt, sessionId, completedAt: '2026-12-03T10:00:00Z' })
  );

  test('a running round that continues the previous session is reported once', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    // One snapshot: the running round and the completed round before it.
    fake.setTasks({
      completed: [previousRound(1)],
      running: [rawTask('r', { issueNumber: 93, attempt: 2, sessionId: 'ses_old' })],
    });
    await fake.runNext();
    expect(takeXuangeneResumeNotices()).toEqual([{ taskId: 'r', attempt: 2, kind: 'resumed' }]);

    // The task stays in flight; the same task is never reported again.
    await fake.runNext();
    expect(takeXuangeneResumeNotices()).toEqual([]);
    unsubscribe();
  });

  test('a different session means the round moved to a new one', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      completed: [previousRound(2)],
      running: [rawTask('r', { issueNumber: 93, attempt: 3, sessionId: 'ses_new' })],
    });
    await fake.runNext();

    expect(takeXuangeneResumeNotices()).toEqual([{ taskId: 'r', attempt: 3, kind: 'restarted' }]);
    unsubscribe();
  });

  test('without the previous round it stays silent', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      completed: [previousRound(1, 'ses_old')],
      running: [rawTask('r', { issueNumber: 93, attempt: 3, sessionId: 'ses_new' })],
    });
    await fake.runNext();
    expect(takeXuangeneResumeNotices()).toEqual([]);

    // No issue number is not enough to tell two tasks apart.
    fake.setTasks({ completed: [previousRound(1)], running: [rawTask('x', { attempt: 2 })] });
    await fake.runNext();
    expect(takeXuangeneResumeNotices()).toEqual([]);
    unsubscribe();
  });

  test('a first round is not a return round', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({ completed: [previousRound(1)], running: [rawTask('r', { issueNumber: 93, attempt: 1 })] });
    await fake.runNext();
    expect(takeXuangeneResumeNotices()).toEqual([]);
    unsubscribe();
  });

  test('a previous round in another workspace does not count', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      workspaces: [
        { workspaceId: 'ws_1', workspaceName: '崔强的空间', completed: [previousRound(1)] },
        {
          workspaceId: 'ws_2', workspaceName: 'inceribali',
          running: [rawTask('r', { issueNumber: 93, attempt: 2, sessionId: 'ses_old' })],
        },
      ],
    });
    await fake.runNext();
    // Two workspaces both have a #93 round; the ids alone must not pair them.
    expect(takeXuangeneResumeNotices()).toEqual([]);
    unsubscribe();
  });
});

describe('one sidebar row per session', () => {
  const completedIds = (): string[] => {
    const section = getXuangeneTasks().section;
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const group = section.groups.find((entry) => entry.id === 'completed');
    return group ? xuangeneGroupTasks(group).map((entry) => entry.taskId) : [];
  };

  test('a running session hides its old completed row, and the notice still fires', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      completed: [rawTask('a1', { issueNumber: 109, attempt: 1, sessionId: 'ses_old', completedAt: '2026-12-03T10:00:00Z' })],
      running: [rawTask('a2', { issueNumber: 109, attempt: 2, sessionId: 'ses_old' })],
    });
    await fake.runNext();

    // The row that proves "resumed" was filtered out of what the sidebar sees.
    expect(completedIds()).toEqual([]);
    expect(takeXuangeneResumeNotices()).toEqual([{ taskId: 'a2', attempt: 2, kind: 'resumed' }]);
    unsubscribe();
  });

  test('a claimed round without a session hides the finished round it answers', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      claimed: [rawTask('a2', { issueNumber: 109, attempt: 2 })],
      completed: [rawTask('a1', { issueNumber: 109, attempt: 1, sessionId: 'ses_old', completedAt: '2026-12-03T10:00:00Z' })],
    });
    await fake.runNext();

    expect(completedIds()).toEqual([]);
    const section = getXuangeneTasks().section;
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const running = section.groups.find((entry) => entry.id === 'running');
    expect(running ? xuangeneGroupTasks(running).map((entry) => entry.taskId) : []).toEqual(['a2']);
    unsubscribe();
  });

  test('a finished session publishes only its newest round', async () => {
    const fake = createFakeFeed();
    const unsubscribe = subscribe(fake);
    await flush();

    fake.setTasks({
      completed: [
        rawTask('a1', { issueNumber: 109, attempt: 1, sessionId: 'ses_old', completedAt: '2026-12-03T10:00:00Z' }),
        rawTask('a2', { issueNumber: 109, attempt: 2, sessionId: 'ses_old', completedAt: '2026-12-03T11:00:00Z' }),
      ],
    });
    await fake.runNext();

    expect(completedIds()).toEqual(['a2']);
    const section = getXuangeneTasks().section;
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.total).toBe(1);
    unsubscribe();
  });
});

describe('stopping a terminal task', () => {
  const stoppedTask = (overrides: Partial<RawTask> = {}): RawTask => rawTask('t1', {
    status: 'stopped',
    sessionId: 'ses_1',
    directory: '/repo/one',
    completedAt: '2026-12-02T01:05:00Z',
    ...overrides,
  });

  const delayFor = async (buckets: Buckets): Promise<number> => {
    const fake = createFakeFeed();
    fake.setTasks(buckets);
    const unsubscribe = subscribe(fake);
    await flush();
    const delays = fake.delays();
    unsubscribe();
    return delays[delays.length - 1] ?? -1;
  };

  test('a stopped task with an active session is interrupted with its own directory', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ completed: [stoppedTask()] });
    const unsubscribe = subscribe(fake);
    await flush();

    expect(fake.aborts()).toEqual([{ sessionId: 'ses_1', directory: '/repo/one' }]);
    unsubscribe();
  });

  test('the same stopped task is interrupted once across polls', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ completed: [stoppedTask()] });
    const unsubscribe = subscribe(fake);
    await flush();

    await fake.runNext();
    expect(fake.aborts()).toHaveLength(1);
    unsubscribe();
  });

  test('a second round on the same session is interrupted again', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ completed: [stoppedTask({ taskId: 't1' })] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.aborts()).toHaveLength(1);

    fake.setTasks({
      completed: [stoppedTask({ taskId: 't1' }), stoppedTask({ taskId: 't2', createdAt: '2026-12-02T02:00:00Z' })],
    });
    await fake.runNext();

    expect(fake.aborts()).toEqual([
      { sessionId: 'ses_1', directory: '/repo/one' },
      { sessionId: 'ses_1', directory: '/repo/one' },
    ]);
    unsubscribe();
  });

  test('an idle or unknown session is not touched', async () => {
    for (const value of ['idle', 'unknown'] as const) {
      const fake = createFakeFeed();
      fake.setActivity(value);
      fake.setTasks({ completed: [stoppedTask()] });
      const unsubscribe = subscribe(fake);
      await flush();
      expect(fake.aborts()).toEqual([]);
      unsubscribe();
    }
  });

  test('a thrown abort retries next poll, and a false answer is recorded', async () => {
    const fake = createFakeFeed();
    fake.setAbortFailure(true);
    fake.setTasks({ completed: [stoppedTask()] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.aborts()).toHaveLength(1);

    fake.setAbortFailure(false);
    await fake.runNext();
    expect(fake.aborts()).toHaveLength(2);

    await fake.runNext();
    expect(fake.aborts()).toHaveLength(2);
    unsubscribe();

    const answered = createFakeFeed();
    answered.setAbortResult(false);
    answered.setTasks({ completed: [stoppedTask({ taskId: 't2' })] });
    const off = subscribe(answered);
    await flush();
    expect(answered.aborts()).toHaveLength(1);
    await answered.runNext();
    expect(answered.aborts()).toHaveLength(1);
    off();
  });

  test('a runtime switch forgets which tasks were already interrupted', async () => {
    const fake = createFakeFeed();
    fake.setTasks({ completed: [stoppedTask()] });
    const unsubscribe = subscribe(fake);
    await flush();
    expect(fake.aborts()).toHaveLength(1);

    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await flush();
    expect(fake.aborts()).toHaveLength(2);
    unsubscribe();
  });

  test('a visible list polls at 5 seconds with or without an open session', async () => {
    expect(await delayFor({ running: [rawTask('r1', { status: 'running', sessionId: 'ses_1' })] })).toBe(5_000);
    expect(await delayFor({ claimed: [rawTask('c1', { status: 'claimed', sessionId: 'ses_1' })] })).toBe(5_000);
    expect(await delayFor({ claimed: [rawTask('c1', { status: 'claimed' })] })).toBe(5_000);
    expect(await delayFor({ completed: [rawTask('d1', { status: 'stopped', sessionId: 'ses_1' })] })).toBe(5_000);
  });

  test('a completed row with a missing status still polls at 5 seconds', async () => {
    expect(await delayFor({ completed: [rawTask('dn', { status: null, sessionId: 'ses_1' })] })).toBe(5_000);
  });
});

describe('xuangene task event long poll', () => {
  const settleFeed = async (): Promise<void> => {
    for (let index = 0; index < 4; index += 1) await flush();
  };

  const startEvents = async (fake: FakeFeed): Promise<() => void> => {
    fake.setTasks({ pending: [rawTask('a')] });
    const off = subscribe(fake);
    await settleFeed();
    expect(fake.taskReads()).toBe(1);
    expect(fake.eventAfters()).toEqual([null]);
    fake.resolveEvent({ kind: 'ok', seq: 0, retryAfterMs: null });
    await settleFeed();
    expect(fake.eventAfters()).toEqual([null, 0]);
    expect(fake.pendingEvents()).toBe(1);
    return off;
  };

  test('a wake reads tasks immediately (skipping the 5s timer) and keeps the arrival behavior', async () => {
    const evented = createFakeFeed({ events: true });
    const off = await startEvents(evented);
    evented.setTasks({ pending: [rawTask('a'), rawTask('b')] });
    evented.resolveEvent({ kind: 'ok', seq: 1, retryAfterMs: null });
    await settleFeed();
    expect(evented.taskReads()).toBe(2);
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['b']);
    expect(evented.eventAfters()).toEqual([null, 0, 1]);
    expect(evented.scheduled()).toBe(1);
    off();
  });

  test('hidden keeps long polling and updates arrivals before the 60s fallback', async () => {
    const fake = createFakeFeed({ events: true });
    fake.setHidden(true);
    const off = await startEvents(fake);
    expect(fake.delays()).toContain(60_000);
    fake.setTasks({ pending: [rawTask('a'), rawTask('h2')] });
    fake.resolveEvent({ kind: 'ok', seq: 1, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(2);
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['h2']);
    expect(fake.eventAfters()).toEqual([null, 0, 1]);
    off();
  });

  test('disabled backs off 30s, unavailable backs off 1s→2s, and recovery resets backoff', async () => {
    const fake = createFakeFeed({ events: true });
    const off = await startEvents(fake);

    fake.resolveEvent({ kind: 'disabled' });
    await settleFeed();
    expect(fake.pendingEvents()).toBe(0);
    expect(fake.eventTimerDelays()).toEqual([30_000]);
    expect(fake.eventTimers()).toBe(1);
    expect(fake.scheduled()).toBe(1);
    expect(fake.taskReads()).toBe(1);

    fake.runEventTimer();
    await settleFeed();
    expect(fake.eventAfters()).toEqual([null, 0, 0]);
    fake.resolveEvent({ kind: 'unavailable' });
    await settleFeed();
    expect(fake.eventTimerDelays()).toEqual([30_000, 1_000]);
    expect(fake.eventTimers()).toBe(1);

    fake.runEventTimer();
    await settleFeed();
    expect(fake.eventAfters()).toEqual([null, 0, 0, 0]);
    fake.resolveEvent({ kind: 'unavailable' });
    await settleFeed();
    expect(fake.eventTimerDelays()).toEqual([30_000, 1_000, 2_000]);

    fake.runEventTimer();
    await settleFeed();
    fake.setTasks({ pending: [rawTask('a'), rawTask('recovered')] });
    fake.resolveEvent({ kind: 'ok', seq: 1, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(2);
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['recovered']);
    expect(fake.eventAfters()).toEqual([null, 0, 0, 0, 0, 1]);

    fake.resolveEvent({ kind: 'unavailable' });
    await settleFeed();
    expect(fake.eventTimerDelays().at(-1)).toBe(1_000);
    off();
  });

  test('a wake during an in-flight tick marks one pending rerun instead of overlapping', async () => {
    const fake = createFakeFeed({ events: true });
    const off = await startEvents(fake);

    fake.holdTasks();
    fake.fireVisible();
    await settleFeed();
    expect(fake.taskReads()).toBe(2);
    expect(fake.scheduled()).toBe(0);

    fake.resolveEvent({ kind: 'ok', seq: 1, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(2);

    fake.setTasks({ pending: [rawTask('a'), rawTask('after-flight')] });
    fake.releaseTasks();
    await settleFeed();
    await settleFeed();
    expect(fake.taskReads()).toBe(3);
    expect(takeXuangeneArrivals().map((task) => task.taskId)).toEqual(['after-flight']);
    off();
  });

  test('a runtime switch rebuilds the subscription and ignores the old in-flight reply; teardown ignores late replies', async () => {
    const fake = createFakeFeed({ events: true });
    const off = await startEvents(fake);
    expect(fake.taskReads()).toBe(1);

    fake.fireRuntimeChange(switchingFrom('old', 'new'));
    await settleFeed();
    expect(fake.taskReads()).toBe(2);
    expect(fake.eventAfters()).toEqual([null, 0, null]);
    expect(fake.pendingEvents()).toBe(2);

    fake.resolveEvent({ kind: 'ok', seq: 5, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(2);

    fake.resolveEvent({ kind: 'ok', seq: 1, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(3);
    expect(fake.eventAfters()).toEqual([null, 0, null, 1]);

    off();
    expect(fake.pendingEvents()).toBe(1);
    fake.resolveEvent({ kind: 'ok', seq: 2, retryAfterMs: null });
    await settleFeed();
    expect(fake.taskReads()).toBe(3);
  });
});
