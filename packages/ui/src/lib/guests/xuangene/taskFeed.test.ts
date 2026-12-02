import { afterEach, describe, expect, test } from 'bun:test';

import type { HostRequestErrorCode, ServiceStatus } from '@openchamber/sdk';
import type { GuestRequestProxyResult } from '@/lib/guests/oauth';

import {
  getXuangeneTasks, resetXuangeneTaskFeed, subscribeXuangeneTasks, takeXuangeneArrivals,
} from './taskFeed';

type StatusAnswer =
  | { ok: true; result: { status: ServiceStatus } }
  | { ok: false; code: HostRequestErrorCode; message: string };

type Buckets = { pending?: RawTask[]; running?: RawTask[] };

type RawTask = {
  taskId: string;
  issueTitle: string;
  directory: string;
  createdAt: string;
};

type FakeFeed = {
  readStatus: () => Promise<StatusAnswer>;
  readTasks: () => Promise<GuestRequestProxyResult>;
  schedule: (callback: () => void, delay: number) => () => void;
  isHidden: () => boolean;
  setStatus: (status: ServiceStatus) => void;
  setTasks: (buckets: Buckets) => void;
  failTasks: () => void;
  garbageTasks: () => void;
  failCli: () => void;
  setHidden: (hidden: boolean) => void;
  taskReads: () => number;
  delays: () => number[];
  runNext: () => Promise<void>;
};

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

const rawTask = (taskId: string): RawTask => ({
  taskId,
  issueTitle: taskId,
  directory: '/repo',
  createdAt: '2026-12-02T00:00:00Z',
});

const envelope = (buckets: Buckets): string => JSON.stringify({
  ok: true,
  payload: { daemon: { status: 'online' }, ...buckets },
});

const createFakeFeed = (): FakeFeed => {
  let status: ServiceStatus = 'ready';
  let tasksBody = envelope({});
  let answer: 'ok' | 'failed' | 'garbage' | 'cli' = 'ok';
  let hidden = false;
  let reads = 0;
  let nextTimer = 1;
  const jobs = new Map<number, () => void>();
  const delays: number[] = [];

  return {
    readStatus: async (): Promise<StatusAnswer> => ({ ok: true, result: { status } }),
    readTasks: async (): Promise<GuestRequestProxyResult> => {
      reads += 1;
      if (answer === 'failed') return { ok: false, code: 'HOST_REJECTED', message: 'failed' };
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
    setHidden: (next) => {
      hidden = next;
    },
    taskReads: () => reads,
    delays: () => delays,
    runNext: async () => {
      const first = jobs.entries().next();
      if (first.done) throw new Error('no scheduled tick');
      const [id, callback] = first.value;
      jobs.delete(id);
      callback();
      await flush();
    },
  };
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

  test('a not-ready service never requests /tasks', async () => {
    const fake = createFakeFeed();
    fake.setStatus('stopped');
    const unsubscribe = subscribe(fake);
    await flush();

    expect(fake.taskReads()).toBe(0);
    expect(getXuangeneTasks().section).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });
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
    expect(fake.delays()).toEqual([30_000]);

    fake.setHidden(true);
    await fake.runNext();
    expect(fake.delays()).toEqual([30_000, 60_000]);

    await fake.runNext();
    expect(fake.delays()).toEqual([30_000, 60_000, 60_000]);
    unsubscribe();
  });
});
