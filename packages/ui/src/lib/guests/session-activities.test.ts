import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { GUEST_SESSION_ACTIVITIES_MAX, HostRequestError } from '@openchamber/sdk';
import { useBackgroundShellsStore } from '@/sync/background-shells';
import { getSessionTurnActivity, useGlobalSessionStatusStore } from '@/sync/global-session-status';
import { useWorkflowActivityStore } from '@/sync/workflow-activity';
import { observeGuestSessionActivities, readGuestSessionActivities } from './session-activities';

const reset = (): void => {
  useGlobalSessionStatusStore.setState({ activeSessionIds: new Set() });
  useWorkflowActivityStore.setState({ runningSessionIds: new Set() });
  useBackgroundShellsStore.setState({ sessionIds: new Set() });
};

beforeEach(reset);
afterEach(reset);

describe('extension session activities', () => {
  test('only active requested ids appear, in the shared turn-activity vocabulary', () => {
    useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['run']) });
    useWorkflowActivityStore.setState({ runningSessionIds: new Set(['flow', 'run']) });
    useBackgroundShellsStore.setState({ sessionIds: new Set(['shell', 'flow', 'run', 'other']) });
    const snapshot = readGuestSessionActivities(['run', 'flow', 'shell', 'idle', 'run']);
    expect(snapshot).toEqual({
      kind: 'session-activities',
      activities: { run: 'running', flow: 'workflow', shell: 'shell' },
    });
  });

  test('matches getSessionTurnActivity, so the host and panel share one definition', () => {
    useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['a']) });
    useWorkflowActivityStore.setState({ runningSessionIds: new Set(['b']) });
    useBackgroundShellsStore.setState({ sessionIds: new Set(['c']) });
    expect(getSessionTurnActivity('a')).toBe('running');
    expect(getSessionTurnActivity('b')).toBe('workflow');
    expect(getSessionTurnActivity('c')).toBe('shell');
    expect(getSessionTurnActivity('none')).toBeNull();
    expect(readGuestSessionActivities(['a', 'b', 'c', 'none'])).toEqual({
      kind: 'session-activities',
      activities: { a: 'running', b: 'workflow', c: 'shell' },
    });
  });

  test('rejects an empty or oversized id list', () => {
    for (const ids of [[], Array.from({ length: GUEST_SESSION_ACTIVITIES_MAX + 1 }, (_, index) => `s${index}`)]) {
      try {
        observeGuestSessionActivities(ids, () => {});
        throw new Error('expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(HostRequestError);
        if (error instanceof HostRequestError) expect(error.code).toBe('HOST_REJECTED');
      }
    }
  });

  test('observers replay, filter unrelated ids, and publish only real changes', async () => {
    const seen: Array<Record<string, string>> = [];
    const stop = observeGuestSessionActivities(['a', 'b'], (snapshot) => seen.push(snapshot.activities));
    try {
      expect(seen).toEqual([{}]);

      useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['unrelated']) });
      useWorkflowActivityStore.setState({ runningSessionIds: new Set(['unrelated']) });
      useBackgroundShellsStore.setState({ sessionIds: new Set(['unrelated']) });
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([{}]);

      useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['a', 'unrelated']) });
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([{}, { a: 'running' }]);

      // Same activity for the viewed id, plus a new id: only the real change lands.
      useBackgroundShellsStore.setState({ sessionIds: new Set(['b']) });
      await Promise.resolve();
      useBackgroundShellsStore.setState({ sessionIds: new Set(['b', 'a']) });
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([{}, { a: 'running' }, { a: 'running', b: 'shell' }]);
      expect(seen).toHaveLength(3);

      useBackgroundShellsStore.setState({ sessionIds: new Set(['b']) });
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toHaveLength(3);

      useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['unrelated']) });
      await Promise.resolve();
      await Promise.resolve();
      expect(seen.at(-1)).toEqual({ b: 'shell' });
    } finally {
      stop();
    }
  });

  test('stopping the last listener disposes the shared observer', async () => {
    let first = 0;
    const stopFirst = observeGuestSessionActivities(['a'], () => { first += 1; });
    let second = 0;
    const stopSecond = observeGuestSessionActivities(['a'], () => { second += 1; });
    expect(first).toBe(1);
    expect(second).toBe(1);

    stopFirst();
    useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['a']) });
    await Promise.resolve();
    await Promise.resolve();
    expect(first).toBe(1);
    expect(second).toBe(2);

    stopSecond();
    useGlobalSessionStatusStore.setState({ activeSessionIds: new Set() });
    await Promise.resolve();
    await Promise.resolve();
    expect(second).toBe(2);
  });
});
