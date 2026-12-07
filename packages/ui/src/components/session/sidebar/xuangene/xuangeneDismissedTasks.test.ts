import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import {
  STORAGE_KEY, dismissXuangeneTask, readDismissedTasks, restoreXuangeneTask, subscribeXuangeneTasksDismissed,
} from './xuangeneDismissedTasks';

const browser = new Window({ width: 400, height: 300 });
Object.defineProperty(globalThis, 'localStorage', {
  value: browser.localStorage,
  configurable: true,
  writable: true,
});

beforeEach(() => {
  browser.localStorage.clear();
});

describe('xuangeneDismissedTasks', () => {
  test('dismiss writes the id and restore takes it back out', () => {
    dismissXuangeneTask('a');
    dismissXuangeneTask('b');
    expect([...readDismissedTasks()].sort()).toEqual(['a', 'b']);
    expect(JSON.parse(browser.localStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual(['a', 'b']);

    restoreXuangeneTask('a');
    expect([...readDismissedTasks()]).toEqual(['b']);
  });

  test('broken storage reads as an empty list', () => {
    browser.localStorage.setItem(STORAGE_KEY, '{not json');
    expect(readDismissedTasks().size).toBe(0);
  });

  test('keeps only the 500 newest ids', () => {
    for (let index = 0; index < 501; index += 1) dismissXuangeneTask(`t${index}`);
    const ids = readDismissedTasks();
    expect(ids.size).toBe(500);
    expect(ids.has('t0')).toBe(false);
    expect(ids.has('t1')).toBe(true);
    expect(ids.has('t500')).toBe(true);
  });

  test('subscribers hear dismiss and restore, and stop after unsubscribing', () => {
    let calls = 0;
    const off = subscribeXuangeneTasksDismissed(() => {
      calls += 1;
    });
    dismissXuangeneTask('x');
    restoreXuangeneTask('x');
    off();
    dismissXuangeneTask('y');
    expect(calls).toBe(2);
  });
});
