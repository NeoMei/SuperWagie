import { describe, expect, test } from 'bun:test';

import {
  clearOpenTaskIntent, setOpenTaskIntent, subscribeOpenTaskIntent, takeOpenTaskIntent,
} from './openTaskIntent';

describe('openTaskIntent', () => {
  test('an intent is consumed once', () => {
    setOpenTaskIntent({ taskId: 'tsk_1', directory: '/repo' });
    expect(takeOpenTaskIntent()).toEqual({ taskId: 'tsk_1', directory: '/repo' });
    expect(takeOpenTaskIntent()).toBeNull();
  });

  test('the workspace id rides with the intent', () => {
    setOpenTaskIntent({ taskId: 'tsk_2', directory: null, workspaceId: 'ws_2' });
    expect(takeOpenTaskIntent()).toEqual({ taskId: 'tsk_2', directory: null, workspaceId: 'ws_2' });
  });

  test('a runtime switch drops an intent parked for the old one', () => {
    setOpenTaskIntent({ taskId: 'tsk_old', directory: '/old/machine' });
    clearOpenTaskIntent();
    expect(takeOpenTaskIntent()).toBeNull();
  });

  test('a listener is woken once per intent and stops when released', () => {
    let woken = 0;
    const stop = subscribeOpenTaskIntent(() => { woken += 1; });

    setOpenTaskIntent({ taskId: 'tsk_1', directory: null });
    setOpenTaskIntent({ taskId: 'tsk_2', directory: '/repo' });
    expect(woken).toBe(2);

    stop();
    setOpenTaskIntent({ taskId: 'tsk_3', directory: null });
    expect(woken).toBe(2);
  });
});
