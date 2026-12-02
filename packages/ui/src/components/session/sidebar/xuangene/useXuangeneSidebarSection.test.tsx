import { afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { InstalledGuest } from '@/lib/guests/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useGuestsStore } from '@/lib/guests/store';
import { installHookTestDom } from '../test-utils/testDom';
import { useXuangeneSidebarSection } from './useXuangeneSidebarSection';
import type { XgSidebarSection } from './xuangeneSidebarModel';

let service: 'stopped' | 'starting' | 'ready' | 'failed' = 'stopped';
let statusCalls = 0;
let taskCalls = 0;

mock.module('@/lib/guests/service', () => ({
  loadGuestServiceStatus: async () => {
    statusCalls += 1;
    return { ok: true, result: { status: service } };
  },
  proxyGuestServiceRequest: async () => {
    taskCalls += 1;
    return {
      ok: true,
      result: {
        status: 200,
        body: JSON.stringify({ ok: true, payload: {
          daemon: { status: 'online' },
          pending: [{ taskId: 't1', issueTitle: 'T', directory: null, createdAt: '2026-12-02T00:00:00Z' }],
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

const mountProbe = async () => {
  const dom = installHookTestDom();
  const root = createRoot(dom.container);
  let seen: XgSidebarSection | null = null;
  const Probe: React.FC = () => {
    seen = useXuangeneSidebarSection();
    return null;
  };
  await act(async () => root.render(<Probe />));
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) {
      await act(async () => { await Promise.resolve(); });
    }
  };
  return {
    settle,
    seen: (): XgSidebarSection | null => seen,
    close: async () => {
      await act(async () => root.unmount());
      dom.restore();
    },
  };
};

afterEach(() => {
  service = 'stopped';
  statusCalls = 0;
  taskCalls = 0;
  useGuestsStore.getState().resetForRuntimeSwitch(getRuntimeKey());
});

const installGuest = (): void => {
  const runtime = getRuntimeKey();
  useGuestsStore.getState().resetForRuntimeSwitch(runtime);
  useGuestsStore.getState().replaceCatalog([guest], runtime);
};

describe('useXuangeneSidebarSection', () => {
  test('a stopped runtime never reads /tasks', async () => {
    installGuest();
    const probe = await mountProbe();
    try {
      await probe.settle();
      expect(statusCalls).toBeGreaterThanOrEqual(1);
      expect(taskCalls).toBe(0);
      expect(probe.seen()).toEqual({ kind: 'message', total: 0, messageId: 'stopped' });
    } finally {
      await probe.close();
    }
  });

  test('a failed runtime shows its own line and still never reads /tasks', async () => {
    installGuest();
    service = 'failed';
    const probe = await mountProbe();
    try {
      await probe.settle();
      expect(taskCalls).toBe(0);
      expect(probe.seen()).toEqual({ kind: 'message', total: 0, messageId: 'failed' });
    } finally {
      await probe.close();
    }
  });

  test('a ready runtime reads /tasks once and shows the groups', async () => {
    installGuest();
    service = 'ready';
    const probe = await mountProbe();
    try {
      await probe.settle();
      expect(taskCalls).toBe(1);
      const section = probe.seen();
      if (!section || section.kind !== 'groups') throw new Error('expected groups');
      expect(section.total).toBe(1);
      expect(section.groups[0].tasks[0].taskId).toBe('t1');
    } finally {
      await probe.close();
    }
  });
});
