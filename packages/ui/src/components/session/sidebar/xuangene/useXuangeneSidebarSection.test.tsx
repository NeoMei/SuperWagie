import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { InstalledGuest } from '@/lib/guests/types';
import * as runtimeSwitch from '@/lib/runtime-switch';
import { getRuntimeKey, type RuntimeEndpointChangedDetail } from '@/lib/runtime-switch';
import { useGuestsStore } from '@/lib/guests/store';
import { getXuangeneTasks, resetXuangeneTaskFeed, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';
import { installHookTestDom } from '../test-utils/testDom';
import { STORAGE_KEY } from './xuangeneDismissedTasks';
import { useXuangeneSidebarSection } from './useXuangeneSidebarSection';
import type { XgSidebarSection } from './xuangeneSidebarModel';
import { xuangeneGroupTasks } from './xuangeneSidebarModel';

let statusCalls = 0;
let taskCalls = 0;
let eventCalls = 0;
let taskGate: Promise<void> | null = null;
let openTaskGate: (() => void) | null = null;

const holdTaskRead = (): void => {
  taskGate = new Promise((resolve) => {
    openTaskGate = resolve;
  });
};

const releaseTaskRead = (): void => {
  const open = openTaskGate;
  openTaskGate = null;
  taskGate = null;
  open?.();
};

// The gate tests use the feed's default deps; this keeps the real HTTP layer
// out and counts what the feed actually asked for.
mock.module('@/lib/guests/service', () => ({
  loadGuestServiceStatus: async () => {
    statusCalls += 1;
    return { ok: true, result: { status: 'ready' } };
  },
  proxyGuestServiceRequest: async (_guestId: string, request: { path?: string }) => {
    if (request?.path?.startsWith('/task/events')) {
      eventCalls += 1;
      return {
        ok: true,
        result: { status: 200, body: JSON.stringify({ ok: true, disabled: true }) },
      };
    }
    taskCalls += 1;
    const held = taskGate;
    if (held) await held;
    return {
      ok: true,
      result: {
        status: 200,
        body: JSON.stringify({ ok: true, payload: {
          daemon: { status: 'online' },
          pending: [{ taskId: 'mock', issueTitle: 'mock', directory: '/repo', createdAt: '2026-12-02T00:00:00Z' }],
        } }),
      },
    };
  },
}));

// Keep the runtime subscription observable: a feed that forgets to unsubscribe
// leaves a handler behind and keeps receiving events after unmount.
const runtimeHandlers = new Set<(detail: RuntimeEndpointChangedDetail) => void>();

mock.module('@/lib/runtime-switch', () => ({
  ...runtimeSwitch,
  subscribeRuntimeEndpointChanged: (handler: (detail: RuntimeEndpointChangedDetail) => void) => {
    runtimeHandlers.add(handler);
    return () => {
      runtimeHandlers.delete(handler);
    };
  },
}));

const fireRuntimeChange = (detail: RuntimeEndpointChangedDetail): void => {
  for (const handler of [...runtimeHandlers]) handler(detail);
};

const switchingRuntime = (): RuntimeEndpointChangedDetail => ({
  apiBaseUrl: 'http://new.test',
  previousApiBaseUrl: 'http://old.test',
  runtimeKey: 'url:new.test',
  previousRuntimeKey: 'url:old.test',
});

const guest: InstalledGuest = {
  id: 'openchamber-builtin-xuangene',
  name: 'Xuangene',
  icon: 'sparkle',
  source: 'bundled',
  capabilities: { requested: [], granted: [] },
  service: { runtime: 'host', granted: true },
};

const body = (taskId: string): string => JSON.stringify({
  ok: true,
  payload: {
    daemon: { status: 'online' },
    pending: [{ taskId, issueTitle: taskId, directory: '/repo', createdAt: '2026-12-02T00:00:00Z' }],
  },
});

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

type MemoryStorage = Storage & { writes: number };

const memoryStorage = (): MemoryStorage => {
  const data = new Map<string, string>();
  const storage = {
    writes: 0,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      storage.writes += 1;
      data.set(key, value);
    },
  };
  // SAFETY: the stub carries every Storage member the store reads or writes.
  return storage as MemoryStorage;
};

const idsOf = (section: XgSidebarSection | null): string[] => (
  section?.kind === 'groups'
    ? section.groups.flatMap((group) => xuangeneGroupTasks(group).map((task) => task.taskId))
    : []
);

type FeedHandles = {
  setBody: (next: string) => void;
  setService: (next: 'ready' | 'stopped') => void;
  readAgain: () => Promise<void>;
  stop: () => void;
};

/**
 * The hook reads a module singleton, so each case seeds it with injected deps
 * before mounting; this keeps the real service out of the test.
 */
const startFeed = async (initialBody: string, service: 'ready' | 'stopped' = 'ready'): Promise<FeedHandles> => {
  let current = initialBody;
  let currentService: 'ready' | 'stopped' = service;
  let nextTick: (() => void) | null = null;
  const stop = subscribeXuangeneTasks(() => {}, {
    readStatus: async () => ({ ok: true, result: { status: currentService } }),
    readTasks: async () => ({ ok: true, result: { status: 200, body: current } }),
    schedule: (callback) => {
      nextTick = callback;
      return () => {
        if (nextTick === callback) nextTick = null;
      };
    },
    isHidden: () => false,
    onVisible: () => () => {},
    runtimeChanges: () => () => {},
    abortSession: async () => false,
    sessionActivity: () => 'unknown',
  });
  await flush();
  return {
    setBody: (next) => {
      current = next;
    },
    setService: (next) => {
      currentService = next;
    },
    readAgain: async () => {
      const run = nextTick;
      nextTick = null;
      run?.();
      await flush();
    },
    stop,
  };
};

const mountProbe = async (storage?: Storage) => {
  const dom = installHookTestDom(storage);
  const root = createRoot(dom.container);
  let seen: XgSidebarSection | null = null;
  const Probe: React.FC = () => {
    seen = useXuangeneSidebarSection();
    return null;
  };
  await act(async () => root.render(<Probe />));
  return {
    seen: (): XgSidebarSection | null => seen,
    close: async () => {
      await act(async () => root.unmount());
      dom.restore();
    },
  };
};

const installGuest = (): void => {
  const runtime = getRuntimeKey();
  useGuestsStore.getState().resetForRuntimeSwitch(runtime);
  useGuestsStore.getState().replaceCatalog([guest], runtime);
};

const resetGuest = (): void => {
  useGuestsStore.getState().resetForRuntimeSwitch(getRuntimeKey());
};

beforeEach(() => {
  resetXuangeneTaskFeed();
  resetGuest();
  releaseTaskRead();
  statusCalls = 0;
  taskCalls = 0;
  eventCalls = 0;
  runtimeHandlers.clear();
});

afterEach(() => {
  resetXuangeneTaskFeed();
  resetGuest();
  releaseTaskRead();
  statusCalls = 0;
  taskCalls = 0;
  eventCalls = 0;
  runtimeHandlers.clear();
});

describe('useXuangeneSidebarSection', () => {
  test('an inactive guest gets null even when the feed has a section', async () => {
    const feed = await startFeed(body('a'));
    const probe = await mountProbe();
    try {
      expect(getXuangeneTasks().section?.kind).toBe('groups');
      expect(probe.seen()).toBe(null);
    } finally {
      await probe.close();
      feed.stop();
    }
  });

  test('an active guest gets the feed section unchanged', async () => {
    installGuest();
    const feed = await startFeed(body('a'));
    const probe = await mountProbe();
    try {
      expect(probe.seen()).toBe(getXuangeneTasks().section);
    } finally {
      await probe.close();
      feed.stop();
    }
  });

  test('a new snapshot re-renders the section', async () => {
    installGuest();
    const feed = await startFeed(body('a'));
    const probe = await mountProbe();
    try {
      const before = probe.seen();
      expect(before?.kind).toBe('groups');

      feed.setBody(body('b'));
      await act(async () => {
        await feed.readAgain();
      });

      const after = probe.seen();
      expect(after).not.toBe(before);
      if (!after || after.kind !== 'groups') throw new Error('expected groups');
      expect(after.groups[0].projects[0].tasks[0].taskId).toBe('b');
    } finally {
      await probe.close();
      feed.stop();
    }
  });

  test('an inactive guest does not start the feed', async () => {
    const probe = await mountProbe();
    try {
      await flush();
      expect(probe.seen()).toBe(null);
      expect(statusCalls).toBe(0);
      expect(taskCalls).toBe(0);
    } finally {
      await probe.close();
    }
  });

  test('an active guest starts the feed and unmounting stops it', async () => {
    installGuest();
    const probe = await mountProbe();
    try {
      await flush();
      expect(statusCalls).toBeGreaterThanOrEqual(1);
      expect(taskCalls).toBe(1);
      expect(eventCalls).toBe(1);
    } finally {
      await probe.close();
    }
    const settled = statusCalls;
    const settledTasks = taskCalls;
    const settledEvents = eventCalls;
    await flush();
    expect(statusCalls).toBe(settled);
    expect(taskCalls).toBe(settledTasks);
    expect(eventCalls).toBe(settledEvents);
  });

  test('returns null when the Xuangene CLI is not installed or not yet confirmed', async () => {
    installGuest();
    const coldFeed = await startFeed(body('a'), 'stopped');
    const probe = await mountProbe();
    try {
      expect(probe.seen()).toBe(null);

      coldFeed.setService('ready');
      coldFeed.setBody(JSON.stringify({ ok: false, code: 'cli-not-installed', message: 'no xuangene binary' }));
      await act(async () => {
        await coldFeed.readAgain();
      });
      expect(probe.seen()).toBe(null);
    } finally {
      await probe.close();
      coldFeed.stop();
    }
  });

  test('a stopped service line is passed through unchanged after CLI installation is confirmed', async () => {
    installGuest();
    const feed = await startFeed(body('a'), 'ready');
    const probe = await mountProbe();
    try {
      expect(probe.seen()?.kind).toBe('groups');
      feed.setService('stopped');
      await act(async () => {
        await feed.readAgain();
      });
      expect(probe.seen()).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });
    } finally {
      await probe.close();
      feed.stop();
    }
  });

  test('a runtime switch clears the section before the new read lands', async () => {
    installGuest();
    const probe = await mountProbe();
    try {
      await flush();
      expect(probe.seen()?.kind).toBe('groups');

      holdTaskRead();
      await act(async () => {
        fireRuntimeChange(switchingRuntime());
        await flush();
      });
      expect(probe.seen()).toBe(null);

      releaseTaskRead();
      await act(async () => {
        await flush();
      });
      expect(probe.seen()?.kind).toBe('groups');
    } finally {
      releaseTaskRead();
      await probe.close();
    }
  });

  test('unmounting unsubscribes the runtime listener', async () => {
    installGuest();
    const probe = await mountProbe();
    try {
      await flush();
      expect(runtimeHandlers.size).toBe(1);
    } finally {
      await probe.close();
    }
    expect(runtimeHandlers.size).toBe(0);

    const settled = statusCalls;
    fireRuntimeChange(switchingRuntime());
    await flush();
    expect(statusCalls).toBe(settled);
  });

  test('a deleted task that comes back to the queue is shown again, and one write clears it', async () => {
    installGuest();
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, JSON.stringify(['a']));
    const feed = await startFeed(body('a'));
    const probe = await mountProbe(storage);
    try {
      expect(idsOf(probe.seen())).toEqual(['a']);
      expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]')).toEqual([]);

      // Polling the same list again must not write storage a second time.
      const writes = storage.writes;
      await act(async () => {
        await feed.readAgain();
      });
      expect(storage.writes).toBe(writes);
    } finally {
      await probe.close();
      feed.stop();
    }
  });

  test('a deleted finished task stays hidden and storage keeps its id', async () => {
    installGuest();
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, JSON.stringify(['a']));
    const feed = await startFeed(JSON.stringify({
      ok: true,
      payload: {
        daemon: { status: 'online' },
        completed: [{
          taskId: 'a', issueTitle: 'a', directory: '/repo',
          createdAt: '2026-12-02T00:00:00Z', completedAt: '2026-12-02T01:00:00Z',
        }],
      },
    }));
    const probe = await mountProbe(storage);
    try {
      expect(idsOf(probe.seen())).toEqual([]);
      expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]')).toEqual(['a']);
    } finally {
      await probe.close();
      feed.stop();
    }
  });
});
