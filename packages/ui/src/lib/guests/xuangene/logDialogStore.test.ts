import { afterEach, describe, expect, test } from 'bun:test';

import { useXuangeneLogDialogStore } from './logDialogStore.ts';

afterEach(() => {
  useXuangeneLogDialogStore.getState().close();
});

describe('xuangene log dialog store', () => {
  test('opens and closes, and keeps no log text of its own', () => {
    useXuangeneLogDialogStore.getState().open();
    expect(useXuangeneLogDialogStore.getState().isOpen).toBe(true);
    expect(Object.keys(useXuangeneLogDialogStore.getState()).sort()).toEqual(['close', 'isOpen', 'open']);
    useXuangeneLogDialogStore.getState().close();
    expect(useXuangeneLogDialogStore.getState().isOpen).toBe(false);
  });
});
