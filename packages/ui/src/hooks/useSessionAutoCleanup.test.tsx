import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import type { Session } from '@/lib/opencode/model';
import { switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { useSessionUIStore } from '@/sync/session-ui-store';
import * as retention from '@/sync/session-retention';
import { useSessionAutoCleanup } from './useSessionAutoCleanup';

const now = Date.now();
const day = 86_400_000;

let dom: ReturnType<typeof installHookTestDom>;
let root: Root;
let run: ReturnType<typeof spyOn<typeof retention, 'runSessionRetentionCleanup'>>;

const clearRetentionClocks = () => {
  const storage = getSafeStorage();
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith('openchamber.sessionRetention.')) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
};

beforeEach(() => {
  dom = installHookTestDom();
  root = createRoot(dom.container);
  spyOn(Date, 'now').mockImplementation(() => now);
  clearRetentionClocks();
  run = spyOn(retention, 'runSessionRetentionCleanup').mockImplementation(async () => {
    useUIStore.setState({ autoDeleteLastRunAt: Date.now() });
    return { completedIds: [], failedIds: [], action: 'delete' };
  });
  useGlobalSessionsStore.setState({ status: 'ready', hasLoaded: true });
  useSessionUIStore.setState({ isLoading: false });
  useUIStore.setState({ autoDeleteEnabled: true, autoDeleteAfterDays: 3, autoDeleteLastRunAt: now - 2 * day });
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.restore();
  mock.restore();
});

test('the count shown in Settings leaves out sessions of other machines', async () => {
  const session = (id: string, directory: string, age: number): Session => ({
    id, directory, projectID: 'project', title: id, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: now - 90 * day, updated: now - age * day },
  });
  const own = Array.from({ length: 6 }, (_, index) => session(`own-${index}`, '/project', 40 + index));
  useGlobalSessionsStore.getState().applySnapshot(
    [...own, session('other', '/nodes/0123456789ab/project', 60)], [],
  );
  useUIStore.setState({ autoDeleteEnabled: false, sessionRetentionOnlyArchived: false, autoDeleteAfterDays: 30 });
  let counted: string[] = [];
  const Count = () => { counted = useSessionAutoCleanup({ autoRun: false }).candidates; return null; };
  await act(async () => root.render(<Count />));
  expect(counted).toEqual(['own-5']);
});

test('runs after a switch to a host that is due', async () => {
  const connect = (key: string) => switchRuntimeEndpoint({ apiBaseUrl: `https://${key}.test`, runtimeKey: key });
  connect('host-b');
  retention.recordRetentionRun({ ranAt: now - 2 * day, absences: [], cutoffDays: 3 });
  connect('host-a');
  retention.recordRetentionRun({ ranAt: now, absences: [], cutoffDays: 3 });
  run.mockImplementation(async () => {
    retention.recordRetentionRun({ ranAt: Date.now(), absences: [], cutoffDays: 3 });
    useUIStore.setState({ autoDeleteLastRunAt: Date.now() });
    return { completedIds: [], failedIds: [], action: 'delete' };
  });
  const Probe = () => { useSessionAutoCleanup(); return null; };
  await act(async () => root.render(<Probe />));
  expect(run).toHaveBeenCalledTimes(0);

  await act(async () => {
    connect('host-b');
    useGlobalSessionsStore.setState({ status: 'loading' });
  });
  await act(async () => useGlobalSessionsStore.setState({ status: 'ready' }));
  expect(run).toHaveBeenCalledTimes(1);
});
