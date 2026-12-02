import { afterEach, describe, expect, test } from 'bun:test';

import { XUANGENE_TASK_DETAIL_BODY_MAX, useXuangeneTaskDetailStore } from './taskDetailStore.ts';

afterEach(() => {
  useXuangeneTaskDetailStore.getState().close();
});

describe('xuangene task detail store', () => {
  test('opens with the detail the panel sent and closes to nothing', () => {
    useXuangeneTaskDetailStore.getState().open({ taskId: 'tsk_1', title: 'Issue', body: '**bold**' });
    expect(useXuangeneTaskDetailStore.getState().detail).toEqual({ taskId: 'tsk_1', title: 'Issue', body: '**bold**' });
    useXuangeneTaskDetailStore.getState().close();
    expect(useXuangeneTaskDetailStore.getState().detail).toBe(null);
  });

  test('trims a body longer than the dialog will render', () => {
    const body = 'x'.repeat(XUANGENE_TASK_DETAIL_BODY_MAX + 25);
    useXuangeneTaskDetailStore.getState().open({ taskId: 'tsk_1', title: 'Issue', body });
    expect(useXuangeneTaskDetailStore.getState().detail?.body).toHaveLength(XUANGENE_TASK_DETAIL_BODY_MAX);
  });
});
