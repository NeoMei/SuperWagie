import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { createOpenCodeWatcherRuntime } from './watcher.js';

function createSseResponse({ blocks = [], signal, holdOpen = false }) {
  const encoder = new TextEncoder();
  let index = 0;

  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (index < blocks.length) {
              return { value: encoder.encode(blocks[index++]), done: false };
            }

            if (!holdOpen) {
              return { value: undefined, done: true };
            }

            return new Promise((_resolve, reject) => {
              const onAbort = () => {
                signal.removeEventListener('abort', onAbort);
                const error = new Error('Aborted');
                error.name = 'AbortError';
                reject(error);
              };
              signal.addEventListener('abort', onAbort, { once: true });
            });
          },
        };
      },
    },
  };
}

describe('createOpenCodeWatcherRuntime', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits for OpenCode readiness and forwards unwrapped global SSE payloads', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const payloads = [];
    const fetchCalls = [];

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
      onPayload(payload) {
        payloads.push(payload);
        watcher.stop();
      },
      fetchImpl: async (url, options) => {
        fetchCalls.push({ url, headers: options.headers });
        return createSseResponse({
          signal: options.signal,
          blocks: [
            'data: {"directory":"/tmp/project","payload":{"id":"evt-1","type":"session.renamed","location":{"directory":"/tmp/project"},"data":{"sessionID":"ses_1","title":"New"}}}\n\n',
          ],
        });
      },
    });

    await watcher.start();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(fetchCalls).toEqual([
      {
        url: 'http://127.0.0.1:4096/api/event',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          Authorization: 'Bearer test-token',
        },
      },
    ]);
    // The watcher hands its consumers the server's own vocabulary, translated
    // from the v2 wire event.
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      type: 'session.updated',
      properties: { sessionID: 'ses_1', info: { id: 'ses_1', title: 'New' } },
    });
  });

  it('resumes watcher reconnects with Last-Event-ID after a stalled upstream stream', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fetchLastEventIds = [];
    const payloads = [];
    let attempt = 0;
    let receivedUpdate;
    const update = new Promise((resolve) => { receivedUpdate = resolve; });

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      onPayload(payload) {
        payloads.push(payload.type);
        if (payload.type === 'session.updated') {
          watcher.stop();
          receivedUpdate();
        }
      },
      fetchImpl: async (_url, options) => {
        fetchLastEventIds.push(options.headers['Last-Event-ID'] ?? null);
        attempt += 1;

        if (attempt === 1) {
          return createSseResponse({
            signal: options.signal,
            holdOpen: true,
            blocks: [
              'data: {"id":"evt-1","type":"server.connected","data":{}}\n\n',
            ],
          });
        }

        return createSseResponse({
          signal: options.signal,
          blocks: [
            'data: {"id":"evt-2","type":"session.renamed","location":{"directory":"/tmp/project"},"data":{"sessionID":"ses_1","title":"New"}}\n\n',
          ],
        });
      },
      upstreamStallTimeoutMs: 10,
      upstreamReconnectDelayMs: 0,
    });

    await watcher.start();
    await update;

    expect(payloads).toEqual(['server.connected', 'session.updated']);
    expect(fetchLastEventIds.slice(0, 2)).toEqual([null, 'evt-1']);
  });

  it('subscribes to a shared global event hub instead of opening its own upstream stream', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const payloads = [];
    let hubFetchCalls = 0;
    let watcherFetchCalls = 0;

    const globalEventHub = createGlobalMessageStreamHub({
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      upstreamReconnectDelayMs: 0,
      fetchImpl: async (_url, options) => {
        hubFetchCalls += 1;
        return createSseResponse({
          signal: options.signal,
          holdOpen: true,
          blocks: [
            'data: {"payload":{"id":"evt-1","type":"session.renamed","location":{"directory":"/tmp/project"},"data":{"sessionID":"ses_1","title":"New"}}}\n\n',
          ],
        });
      },
    });

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      globalEventHub,
      onPayload(payload) {
        payloads.push(payload);
        watcher.stop();
      },
      fetchImpl: async () => {
        watcherFetchCalls += 1;
        throw new Error('watcher fetch should not be called');
      },
    });

    await watcher.start();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(hubFetchCalls).toBe(1);
    expect(watcherFetchCalls).toBe(0);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      type: 'session.updated',
      properties: { sessionID: 'ses_1', info: { id: 'ses_1', title: 'New' } },
    });
  });

  it('hands an event of an isolated space on with the space\'s id, and the host\'s without one', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const received = [];

    const globalEventHub = createGlobalMessageStreamHub({
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      upstreamReconnectDelayMs: 0,
      fetchImpl: async (_url, options) => createSseResponse({
        signal: options.signal,
        holdOpen: true,
        blocks: [
          'data: {"payload":{"id":"evt-1","type":"session.renamed","location":{"directory":"/tmp/project"},"data":{"sessionID":"ses_host","title":"Host"}}}\n\n',
        ],
      }),
    });

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      globalEventHub,
      onPayload(payload, context) {
        received.push({ sessionID: payload.properties?.sessionID, spaceId: context.spaceId });
      },
    });

    await watcher.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    globalEventHub.injectEvent({
      payload: { id: 'evt-2', type: 'session.renamed', location: { directory: '/spaces/abc/project' }, data: { sessionID: 'ses_space', title: 'Space' } },
      directory: '/spaces/abc/project',
      spaceId: 'abc',
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    watcher.stop();
    globalEventHub.stop();

    expect(received).toEqual([
      { sessionID: 'ses_host', spaceId: null },
      { sessionID: 'ses_space', spaceId: 'abc' },
    ]);
  });

  it('does not stop a shared global event hub when the watcher stops', async () => {
    const events = new Set();
    const statuses = new Set();
    let startCalls = 0;
    let stopCalls = 0;

    const globalEventHub = {
      start() {
        startCalls += 1;
      },
      stop() {
        stopCalls += 1;
      },
      isConnected: () => false,
      subscribeEvent(subscriber) {
        events.add(subscriber);
        return () => {
          events.delete(subscriber);
        };
      },
      subscribeStatus(subscriber) {
        statuses.add(subscriber);
        return () => {
          statuses.delete(subscriber);
        };
      },
    };

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      globalEventHub,
      onPayload() {},
    });

    await watcher.start();
    watcher.stop();

    expect(startCalls).toBe(1);
    expect(stopCalls).toBe(0);
    expect(events.size).toBe(0);
    expect(statuses.size).toBe(0);
  });
  it('reports each connect of the shared hub, including one made before it subscribed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const statuses = new Set();
    const globalEventHub = {
      start() {},
      stop() {},
      isConnected: () => true,
      subscribeEvent: () => () => {},
      subscribeStatus(subscriber) {
        statuses.add(subscriber);
        return () => statuses.delete(subscriber);
      },
    };
    const onConnect = vi.fn();
    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      globalEventHub,
      onPayload() {},
      onConnect,
    });

    await watcher.start();
    for (const subscriber of statuses) subscriber({ type: 'connect' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    watcher.stop();

    expect(onConnect).toHaveBeenCalledTimes(2);
  });

  it('invokes onDisconnect when the shared hub disconnects or errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const statuses = new Set();
    const globalEventHub = {
      start() {},
      stop() {},
      isConnected: () => false,
      subscribeEvent: () => () => {},
      subscribeStatus(subscriber) {
        statuses.add(subscriber);
        return () => statuses.delete(subscriber);
      },
    };
    const onDisconnect = vi.fn();
    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      globalEventHub,
      onPayload() {},
      onDisconnect,
    });

    await watcher.start();
    for (const subscriber of statuses) subscriber({ type: 'disconnect', reason: 'closed' });
    for (const subscriber of statuses) subscriber({ type: 'error', error: new Error('lost') });
    watcher.stop();

    expect(onDisconnect).toHaveBeenCalledTimes(2);
  });

  it('does not subscribe or deliver events when stopped while waiting for readiness on a shared hub', async () => {
    const gate = Promise.withResolvers();
    const events = new Set();
    const statuses = new Set();
    let hubStartCalls = 0;
    const onPayload = vi.fn();
    const onConnect = vi.fn();

    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: () => gate.promise,
      buildOpenCodeUrl: () => {
        throw new Error('No network is needed');
      },
      getOpenCodeAuthHeaders: () => ({}),
      onPayload,
      onConnect,
      globalEventHub: {
        start() { hubStartCalls += 1; },
        isConnected: () => true,
        subscribeEvent(listener) { events.add(listener); return () => events.delete(listener); },
        subscribeStatus(listener) { statuses.add(listener); return () => statuses.delete(listener); },
      },
    });

    const starting = watcher.start();
    watcher.stop();
    await starting;
    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    for (const receive of events) receive({ payload: { type: 'fixture.event' } });

    expect(events.size).toBe(0);
    expect(statuses.size).toBe(0);
    expect(hubStartCalls).toBe(0);
    expect(onPayload).not.toHaveBeenCalled();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it('ignores a late readiness rejection after stop and restarts cleanly', async () => {
    const firstGate = Promise.withResolvers();
    const secondGate = Promise.withResolvers();
    let waitCalls = 0;
    const events = new Set();
    const statuses = new Set();
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const watcher = createOpenCodeWatcherRuntime({
        waitForOpenCodePort: () => {
          waitCalls += 1;
          return waitCalls === 1 ? firstGate.promise : secondGate.promise;
        },
        buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
        getOpenCodeAuthHeaders: () => ({}),
        onPayload: vi.fn(),
        globalEventHub: {
          start() {},
          isConnected: () => false,
          subscribeEvent(listener) { events.add(listener); return () => events.delete(listener); },
          subscribeStatus(listener) { statuses.add(listener); return () => statuses.delete(listener); },
        },
      });
      const firstStart = watcher.start();
      watcher.stop();
      const secondStart = watcher.start();
      firstGate.reject(new Error('late timeout'));
      await firstStart;
      expect(events.size).toBe(0);
      secondGate.resolve();
      await secondStart;
      expect(waitCalls).toBe(2);
      expect(events.size).toBe(1);
      expect(statuses.size).toBe(1);
      watcher.stop();
      expect(events.size).toBe(0);
      expect(statuses.size).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('suppresses deferred onConnect after stop', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const statuses = new Set();
    const onConnect = vi.fn();
    const watcher = createOpenCodeWatcherRuntime({
      waitForOpenCodePort: async () => {},
      buildOpenCodeUrl: (path) => `http://127.0.0.1:4096${path}`,
      getOpenCodeAuthHeaders: () => ({}),
      onPayload: vi.fn(),
      onConnect,
      globalEventHub: {
        start() {},
        isConnected: () => false,
        subscribeEvent: () => () => {},
        subscribeStatus(listener) { statuses.add(listener); return () => statuses.delete(listener); },
      },
    });
    await watcher.start();
    for (const listener of statuses) listener({ type: 'connect' });
    watcher.stop();
    await Promise.resolve();
    expect(onConnect).not.toHaveBeenCalled();
  });
});
