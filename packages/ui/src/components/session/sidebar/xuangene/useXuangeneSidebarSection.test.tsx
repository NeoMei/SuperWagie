import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { InstalledGuest } from '@/lib/guests/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useGuestsStore } from '@/lib/guests/store';
import { getXuangeneTasks, resetXuangeneTaskFeed, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';
import { installHookTestDom } from '../test-utils/testDom';
import { useXuangeneSidebarSection } from './useXuangeneSidebarSection';
import type { XgSidebarSection } from './xuangeneSidebarModel';

let statusCalls = 0;
let taskCalls = 0;

// The gate tests use the feed's default deps; this keeps the real HTTP layer
// out and counts what the feed actually asked for.
mock.module('@/lib/guests/service', () => ({
  loadGuestServiceStatus: async () => {
    statusCalls += 1;
    return { ok: true, result: { status: 'ready' } };
  },
  proxyGuestServiceRequest: async () => {
    taskCalls += 1;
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

type FeedHandles = {
  setBody: (next: string) => void;
  readAgain: () => Promise<void>;
  stop: () => void;
};

/**
 * The hook reads a module singleton, so each case seeds it with injected deps
 * before mounting; this keeps the real service out of the test.
 */
const startFeed = async (initialBody: string, service: 'ready' | 'stopped' = 'ready'): Promise<FeedHandles> => {
  let current = initialBody;
  let nextTick: (() => void) | null = null;
  const stop = subscribeXuangeneTasks(() => {}, {
    readStatus: async () => ({ ok: true, result: { status: service } }),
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
  });
  await flush();
  return {
    setBody: (next) => {
      current = next;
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

const mountProbe = async () => {
  const dom = installHookTestDom();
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
  statusCalls = 0;
  taskCalls = 0;
});

afterEach(() => {
  resetXuangeneTaskFeed();
  resetGuest();
  statusCalls = 0;
  taskCalls = 0;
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
      expect(after.groups[0].tasks[0].taskId).toBe('b');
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
    } finally {
      await probe.close();
    }
    const settled = statusCalls;
    await flush();
    expect(statusCalls).toBe(settled);
  });

  test('a stopped service line is passed through unchanged', async () => {
    installGuest();
    const feed = await startFeed(body('a'), 'stopped');
    const probe = await mountProbe();
    try {
      expect(probe.seen()).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });
    } finally {
      await probe.close();
      feed.stop();
    }
  });
});
