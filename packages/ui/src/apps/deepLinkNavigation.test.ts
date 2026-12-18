import { describe, expect, test } from 'bun:test';

import { createDeepLinkQueue } from './deepLinkNavigation';

type TestIntent =
  | { type: 'session'; sessionId: string }
  | { type: 'settings'; section?: string }
  | { type: 'new-session' };

describe('createDeepLinkQueue', () => {
  test('opens a queued session link as soon as readiness becomes connected', () => {
    const opened: string[] = [];
    const queue = createDeepLinkQueue<TestIntent>((intent) => {
      if (intent.type === 'session') opened.push(intent.sessionId);
      return true;
    });

    queue.setReady('offline');
    queue.apply({ type: 'session', sessionId: 'ses-cold' });
    expect(opened).toEqual([]);
    expect(queue.hasPendingSession()).toBe(true);

    queue.setReady('connected');
    expect(opened).toEqual(['ses-cold']);
    expect(queue.hasPendingSession()).toBe(false);

    queue.setReady('initialized');
    expect(opened).toEqual(['ses-cold']);
  });

  test('keeps non-session links waiting until readiness becomes initialized', () => {
    const opened: string[] = [];
    const queue = createDeepLinkQueue<TestIntent>((intent) => {
      if (intent.type === 'settings') opened.push(intent.section ?? 'root');
      return true;
    });

    queue.setReady('connected');
    queue.apply({ type: 'settings', section: 'notifications' });
    expect(queue.hasPendingSession()).toBe(false);
    expect(opened).toEqual([]);

    queue.setReady('initialized');
    expect(opened).toEqual(['notifications']);
  });

  test('re-stashes an intent whose handler is not yet ready and replays on flush', () => {
    let handlerReady = false;
    const opened: string[] = [];
    const queue = createDeepLinkQueue<TestIntent>((intent) => {
      if (!handlerReady) return false;
      if (intent.type === 'new-session') opened.push('new-session');
      return true;
    });

    queue.setReady('initialized');
    queue.apply({ type: 'new-session' });
    expect(opened).toEqual([]);

    handlerReady = true;
    queue.flush();
    expect(opened).toEqual(['new-session']);
  });
});
