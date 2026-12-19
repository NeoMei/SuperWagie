import { createUpstreamSseReader } from '../event-stream/upstream-reader.js';
import { translateWireEvent } from '../event-stream/translate-v2.js';

export const createOpenCodeWatcherRuntime = (deps) => {
  const {
    waitForOpenCodePort,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    onPayload,
    onConnect = null,
    onDisconnect = null,
    fetchImpl = fetch,
    upstreamStallTimeoutMs,
    upstreamReconnectDelayMs = 1000,
    globalEventHub = null,
  } = deps;

  let abortController = null;
  let startPromise = null;
  let reader = null;
  let unsubscribeEvent = null;
  let unsubscribeStatus = null;

  // `onPayload` consumers speak the server's own event vocabulary, so the v2
  // wire payload is translated here rather than in each consumer. An event of
  // an isolated space keeps the space's id beside it: its session lives in that
  // space's OpenCode, never in the host's.
  const emitTranslated = (payload, isActive, spaceId = null) => {
    if (!isActive()) return;
    for (const translated of translateWireEvent(payload)) {
      if (!isActive()) return;
      onPayload(translated, { spaceId });
    }
  };

  // A failed read on connect must not break the stream it reacts to.
  const notifyConnected = (isActive) => {
    if (!onConnect || !isActive()) return;
    void Promise.resolve().then(() => {
      if (!isActive()) return;
      return onConnect();
    }).catch((error) => {
      console.warn('[PushWatcher] reading running sessions failed:', error?.message ?? error);
    });
  };

  const notifyDisconnected = (isActive) => {
    if (!onDisconnect || !isActive()) return;
    try {
      onDisconnect();
    } catch (error) {
      console.warn('[PushWatcher] disconnect handler failed:', error?.message ?? error);
    }
  };

  const unwrapGlobalEventPayload = (eventData) => {
    if (!eventData || typeof eventData !== 'object') {
      return null;
    }

    if (eventData.payload && typeof eventData.payload === 'object') {
      return eventData.payload;
    }

    return eventData;
  };

  const waitForReadiness = (signal) => new Promise((resolve, reject) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    let settled = false;
    const settle = (finish) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = () => settle(resolve);
    signal.addEventListener('abort', onAbort, { once: true });

    let readiness;
    try {
      readiness = Promise.resolve(waitForOpenCodePort());
    } catch (error) {
      settle(() => reject(error));
      return;
    }

    readiness.then(
      () => settle(resolve),
      (error) => settle(() => reject(error)),
    );
  });

  const start = () => {
    if (startPromise) {
      return startPromise;
    }
    if (abortController) {
      return Promise.resolve();
    }

    const controller = new AbortController();
    const signal = controller.signal;
    abortController = controller;
    const isActive = () => abortController === controller && !signal.aborted;

    const run = (async () => {
      try {
        await waitForReadiness(signal);
        if (!isActive()) {
          return;
        }

        if (globalEventHub) {
          // The events of isolated spaces feed this watcher too, so live status, unread marks and
          // notifications work for a space's sessions as for the host's.
          unsubscribeEvent = globalEventHub.subscribeEvent((event) => {
            if (!isActive()) {
              return;
            }
            const payload = unwrapGlobalEventPayload(event.payload);
            if (!payload || typeof payload !== 'object') {
              return;
            }
            emitTranslated(payload, isActive, event.spaceId ?? null);
          }, { spaces: true });
          unsubscribeStatus = globalEventHub.subscribeStatus((status) => {
            if (!isActive()) {
              return;
            }
            if (status.type === 'connect') {
              console.log('[PushWatcher] connected');
              notifyConnected(isActive);
              return;
            }
            if (status.type === 'disconnect') {
              notifyDisconnected(isActive);
              return;
            }
            if (status.type === 'error' || status.type === 'initial-error') {
              notifyDisconnected(isActive);
              console.warn('[PushWatcher] disconnected', status.error?.error?.message ?? status.error?.message ?? status.error);
            }
          });
          globalEventHub.start();
          // A hub a browser already started announced its connect before this subscription.
          if (isActive() && globalEventHub.isConnected()) notifyConnected(isActive);
          return;
        }

        reader = createUpstreamSseReader({
          signal,
          buildUrl: () => buildOpenCodeUrl('/api/event', ''),
          getHeaders: getOpenCodeAuthHeaders,
          fetchImpl,
          stallTimeoutMs: upstreamStallTimeoutMs,
          reconnectDelayMs: upstreamReconnectDelayMs,
          onConnect() {
            if (!isActive()) {
              return;
            }
            console.log('[PushWatcher] connected');
            notifyConnected(isActive);
          },
          onDisconnect() {
            notifyDisconnected(isActive);
          },
          onEvent(event) {
            if (!isActive()) {
              return;
            }
            const payload = unwrapGlobalEventPayload(event.payload);
            if (!payload || typeof payload !== 'object') {
              return;
            }
            emitTranslated(payload, isActive);
          },
          onError(error) {
            if (!isActive()) {
              return;
            }
            notifyDisconnected(isActive);
            console.warn('[PushWatcher] disconnected', error?.error?.message ?? error?.message ?? error);
          },
        });

        void reader.start();
      } catch (error) {
        if (isActive()) {
          stop();
        }
        throw error;
      } finally {
        if (abortController === controller) {
          startPromise = null;
        }
      }
    })();

    if (isActive()) {
      startPromise = run;
    }
    return run;
  };

  const stop = () => {
    if (!abortController) {
      return;
    }
    const currentController = abortController;
    const currentReader = reader;
    const currentUnsubscribeEvent = unsubscribeEvent;
    const currentUnsubscribeStatus = unsubscribeStatus;

    abortController = null;
    startPromise = null;
    reader = null;
    unsubscribeEvent = null;
    unsubscribeStatus = null;

    for (const cleanup of [
      () => currentController.abort(),
      () => currentReader?.stop(),
      () => currentUnsubscribeEvent?.(),
      () => currentUnsubscribeStatus?.(),
    ]) {
      try {
        cleanup();
      } catch {
        continue;
      }
    }
  };

  return {
    start,
    stop,
  };
};
