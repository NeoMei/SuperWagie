import { createSessionActivityProbe } from '../opencode/session-activity.js';
import { isLoopbackBindHost } from '../security/bind-host.js';
import { isRecord } from '../shared/guards.js';

const RECHECK_MS = 15_000;
const WORK_STREAM_HEARTBEAT_MS = 5_000;
const WORK_STREAM_HEARTBEAT = Buffer.from([3]);
const RECONCILE_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

const createActiveSessionReadiness = ({
  readStatuses,
  isConnected,
  adoptRunning,
  onReconciled = () => {},
}) => {
  let generation = 0;
  let reconciled = false;
  let inFlight = null;
  let failedReads = 0;
  let retry = null;

  const cancelRetry = () => {
    if (retry) clearTimeout(retry);
    retry = null;
  };

  const retryLater = (current) => {
    const delay = RECONCILE_RETRY_MS[Math.min(failedReads, RECONCILE_RETRY_MS.length - 1)];
    failedReads += 1;
    cancelRetry();
    retry = setTimeout(() => {
      retry = null;
      if (current === generation && isConnected() && !reconciled && !inFlight) void connect();
    }, delay);
    retry.unref?.();
  };

  const reconcile = async () => {
    const current = ++generation;
    reconciled = false;
    const readAt = Date.now();
    const statuses = await readStatuses();
    if (current !== generation || !isConnected()) return;
    if (!statuses) {
      retryLater(current);
      return;
    }
    failedReads = 0;
    adoptRunning(Object.keys(statuses), readAt);
    reconciled = true;
    onReconciled();
  };

  const connect = () => {
    if (inFlight) return inFlight;
    cancelRetry();
    const run = reconcile().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };

  return {
    disconnect: () => {
      generation += 1;
      reconciled = false;
      inFlight = null;
      failedReads = 0;
      cancelRetry();
    },
    connect,
    isReady: () => reconciled,
  };
};

export function createDesktopWork({
  connected,
  reconcileSessions,
  hasRunnableSession,
  hasRunnableWorkflow,
  readJobs,
  watchJobs,
  hasUnconfirmedSession = (ids) => ids.size > 0,
}) {
  const listeners = new Set();
  let connection;
  let unconfirmedSessions = null;
  let jobs = null;
  let last = null;
  let readingJobs = false;
  let jobsChanged = false;
  let retryJobs;
  let retrySessions;
  let unwatchJobs;

  const current = () => {
    if (jobs === true || hasRunnableWorkflow(unconfirmedSessions)) return true;
    if (!unconfirmedSessions) return null;
    if (hasRunnableSession(unconfirmedSessions)) return true;
    return hasUnconfirmedSession(unconfirmedSessions) ? null : jobs;
  };

  const changed = () => {
    if (!listeners.size) return;
    const next = current();
    if (next === last) return;
    last = next;
    for (const listener of listeners) listener(next);
  };

  const reset = () => {
    connection?.abort();
    connection = undefined;
    clearTimeout(retryJobs);
    clearTimeout(retrySessions);
    unconfirmedSessions = null;
    readingJobs = false;
    jobsChanged = false;
    jobs = null;
  };

  const refreshJobs = async () => {
    const signal = connection?.signal;
    if (!signal) return;
    if (readingJobs) {
      jobsChanged = true;
      return;
    }
    clearTimeout(retryJobs);
    readingJobs = true;
    const result = await readJobs(signal).catch(() => null);
    if (signal.aborted) return;
    readingJobs = false;
    if (jobsChanged) {
      jobsChanged = false;
      void refreshJobs();
      return;
    }
    jobs = result === null ? null : Boolean(result?.some((job) => job.kind !== 'subagent'));
    changed();
    if (jobs !== false) retryJobs = setTimeout(refreshJobs, RECHECK_MS);
  };

  const refreshSessions = async (signal) => {
    const unconfirmed = await reconcileSessions(signal).catch(() => null);
    if (signal.aborted) return;
    unconfirmedSessions = unconfirmed;
    changed();
    if (!unconfirmed || unconfirmed.size) retrySessions = setTimeout(() => void refreshSessions(signal), RECHECK_MS);
  };

  const attach = () => {
    if (!listeners.size || !connected()) return;
    connection = new AbortController();
    void refreshSessions(connection.signal);
    void refreshJobs();
  };

  const reconnect = () => {
    reset();
    changed();
    attach();
  };

  const disconnect = () => {
    reset();
    changed();
  };

  const subscribe = (listener) => {
    const first = listeners.size === 0;
    listeners.add(listener);
    if (first) {
      last = current();
      unwatchJobs = watchJobs?.(() => void refreshJobs());
      attach();
    }
    listener(last);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        unwatchJobs?.();
        unwatchJobs = undefined;
        reset();
      }
    };
  };

  return { subscribe, changed, reconnect, disconnect, refreshJobs };
}

function createLocalPendingRequestReader(client) {
  return async (ids, signal, formsOnly) => {
    const result = new Map();
    if (!ids.length) return result;
    const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) };
    const opencode = client();
    await Promise.all(ids.map(async (sessionID) => {
      try {
        const [permissions, forms] = await Promise.all([
          formsOnly.has(sessionID) ? [] : opencode.permission.list({ sessionID }, options),
          opencode.session.form.list({ sessionID }, options),
        ]);
        result.set(sessionID, { permissions, forms });
      } catch {
        return;
      }
    }));
    return result;
  };
}

export function createDesktopActivity({
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  hub,
  isLocalOpenCode,
  client,
  sessions,
  workflows,
  onReconciled = () => {},
}) {
  const createProbe = (signal) => createSessionActivityProbe({ buildOpenCodeUrl, getOpenCodeAuthHeaders, signal });
  const readPending = createLocalPendingRequestReader(client);
  const readiness = createActiveSessionReadiness({
    readStatuses: () => createProbe().fetchActiveSessionStatuses(),
    isConnected: hub.isConnected,
    adoptRunning: (ids, readAt) => sessions.adoptRunningSessions(ids, readAt),
    onReconciled,
  });
  const isReady = () => hub.isConnected() && readiness.isReady();
  const work = createDesktopWork({
    connected: hub.isConnected,
    reconcileSessions: async (signal) => {
      if (!isLocalOpenCode()) return new Set();
      await readiness.connect();
      if (!isReady() || signal.aborted) return null;
      return sessions.reconcileLocalPendingRequests(readPending, signal);
    },
    hasRunnableSession: (unconfirmed) => isLocalOpenCode() && sessions.hasRunnableSession(unconfirmed),
    hasUnconfirmedSession: sessions.hasActiveLocalSessionIn,
    hasRunnableWorkflow: (unconfirmed) => workflows?.hasRunnableWork((id) =>
      unconfirmed !== null && !unconfirmed.has(id) && isLocalOpenCode() && sessions.canContinueLocalSession(id)) ?? false,
    readJobs: (signal) => (isLocalOpenCode()
      ? createProbe(signal).fetchAllRunningBackgroundJobs({ includeSubagents: false })
      : Promise.resolve([])),
    watchJobs: (changed) => hub.subscribeEvent(({ payload }) => {
      if (!isRecord(payload)) return;
      const event = isRecord(payload.payload) ? payload.payload : payload;
      if (event.type === 'experimental.job.updated') changed();
    }),
  });

  return {
    connect: () => {
      const ready = readiness.connect();
      work.reconnect();
      return ready;
    },
    disconnect: () => {
      readiness.disconnect();
      work.disconnect();
    },
    subscribe: work.subscribe,
    changed: work.changed,
    registerRoute: (app, { hasDesktopRuntimeConfig, isAuthorized, isDirectLocal }) => {
      if (!hasDesktopRuntimeConfig && process.env.OPENCHAMBER_ELECTRON_DEV !== '1') return;
      app.get('/api/desktop/work', async (req, res) => {
        const directLocal = isLoopbackBindHost(req.socket?.remoteAddress ?? '')
          && !req.headers?.['x-openchamber-relay-connection']
          && (!isDirectLocal || isDirectLocal(req));
        const authorized = directLocal && await isAuthorized(req, res);
        if (!authorized) return res.sendStatus(403);
        if (res.destroyed) return;
        res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform' });
        const unsubscribe = work.subscribe((working) => res.write(Buffer.from([working === null ? 2 : Number(working)])));
        const heartbeat = setInterval(() => res.write(WORK_STREAM_HEARTBEAT), WORK_STREAM_HEARTBEAT_MS);
        res.on('close', () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
      });
    },
  };
}
