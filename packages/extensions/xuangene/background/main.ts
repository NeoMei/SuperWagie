// The extension's always-on background entry: one silent poll that resumes a
// reworked task on the session the platform says it came from. No UI, no toast,
// no panel bundle — when nothing is configured every read fails quietly.
import { connectHost } from '@openchamber/sdk';

import { readAutoUpdate } from '../shared/auto-update.ts';
import { jsonNumber, jsonRow, jsonText, parseJson, type JsonRow } from '../shared/json.ts';
import { taskSessionRequest } from '../panel/handoff.ts';
import { taskData } from '../panel/tasks.ts';
import {
  createAutoResume, type BindInput, type BindOutcome, type ClaimOutcome, type PromptOutcome, type ResumeEffects,
} from './resume.ts';
import {
  createDeliveries, deliveriesFromReply, type DeliveryAck, type DeliveryEffects,
} from './deliveries.ts';
import {
  createTeamEventsLoop, teamEventsFromReply, TEAM_EVENTS_WAIT_MS, UNAVAILABLE_BACKOFF_MS,
  type TeamEventsEffects,
} from './teamEvents.ts';
import {
  createTaskEventsLoop, taskEventsFromReply, TASK_EVENTS_WAIT_MS,
  type TaskEventsEffects,
} from './taskEvents.ts';
import { ackGroupDeliveryBody, readGroupDeliveries, readGroupEvents } from './group.ts';
import { createAutoUpdate, type AutoUpdateEffects } from './update.ts';
import {
  createAutoInstall, type AutoInstallEffects, type AutoInstallOutcome,
} from './auto-install.ts';
import {
  createIdentitySync, SYNC_FAILURE_RETRY_MS,
  type CliIdentity, type HostIdentity, type IdentitySyncEffects, type IdentitySyncOutcome, type SyncStatus,
} from './identity-sync.ts';

const host = connectHost();

const postJson = async (path: string, body: JsonRow): Promise<JsonRow> => {
  const result = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
  const parsed = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

const getJson = async (path: string): Promise<JsonRow | null> => {
  try {
    const result = await host.serviceRequest({ method: 'GET', path });
    return jsonRow(result.body ? parseJson(result.body) : null);
  } catch {
    return null;
  }
};

const readTasks: ResumeEffects['readTasks'] = async () => {
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/tasks' });
    const parsed = result.body ? parseJson(result.body) : null;
    const reply = jsonRow(parsed);
    if (!reply || reply.ok !== true) return null;
    return taskData(reply);
  } catch {
    return null;
  }
};

const claim: ResumeEffects['claim'] = async (taskId, workspaceId): Promise<ClaimOutcome> => {
  try {
    const body: JsonRow = { taskId };
    if (workspaceId) body.workspaceId = workspaceId;
    const reply = await postJson('/task/claim', body);
    if (reply.ok === true) return { kind: 'ok', issueId: jsonText(taskData(reply).issueId) };
    const code = jsonText(reply.code);
    // 404 means it left this machine, 409 that it was taken here. Both are
    // final for this listing; the loop keeps the id out until the list changes.
    return code === 'not-found' || code === 'conflict' ? { kind: 'gone' } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
};

const directoryUsable: ResumeEffects['directoryUsable'] = async (directory) => {
  try {
    const reply = await postJson('/fs/stat', { path: directory });
    return jsonText(reply.kind) === 'directory';
  } catch {
    return false;
  }
};

const prompt: ResumeEffects['prompt'] = async (sessionId, text): Promise<PromptOutcome> => {  try {
    const result = await host.sessionPrompt({ sessionId, text });
    if (result.sent === 'sent') return 'sent';
    return result.code === 'NOT_OWNED' || result.code === 'NOT_FOUND' || result.code === 'LOCATION_MISSING'
      ? 'unavailable'
      : 'failed';
  } catch {
    return 'failed';
  }
};

const startSession: ResumeEffects['startSession'] = async (task, text) => {
  const directory = task.directory?.trim();
  if (!directory) return { sessionId: null, sent: false, directory: null };
  try {
    const started = await host.startSession(taskSessionRequest(task, text, directory, null));
    return { sessionId: started.sessionId, sent: started.sent === 'sent', directory: started.directory ?? directory };
  } catch {
    return { sessionId: null, sent: false, directory };
  }
};

const bind: ResumeEffects['bind'] = async (input: BindInput): Promise<BindOutcome> => {
  try {
    // Never rebind: this is a normal bind, and the TTL retry re-binds what the
    // platform recycled. `rebind` would mean replacing a session someone else
    // just bound.
    const body: JsonRow = {
      taskId: input.taskId,
      session: input.sessionId,
      directory: input.directory,
      promptDispatched: input.promptDispatched,
    };
    if (input.workspaceId) body.workspaceId = input.workspaceId;
    const reply = await postJson('/task/bind', body);
    if (reply.ok !== false) return 'ok';
    return jsonText(reply.code) === 'conflict' ? 'conflict' : 'failed';
  } catch {
    return 'failed';
  }
};

const auto = createAutoResume({ readTasks, claim, directoryUsable, prompt, startSession, bind });

const readDeliveries: DeliveryEffects['readDeliveries'] = async () => {
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/deliveries' });
    return deliveriesFromReply(jsonRow(result.body ? parseJson(result.body) : null));
  } catch {
    return { kind: 'skip' };
  }
};

const ackDelivery: DeliveryEffects['ack'] = async (input: DeliveryAck) => {
  const body: JsonRow = {
    messageId: input.messageId,
    workspaceId: input.workspaceId,
    leaseToken: input.leaseToken,
    status: input.status,
  };
  if (input.status === 'failed') {
    if (input.code) body.code = input.code;
    if (input.error) body.error = input.error;
    if (input.retryable !== undefined) body.retryable = input.retryable;
  }
  await postJson('/deliveries/ack', body);
};

const autoDeliveries = createDeliveries({
  readDeliveries,
  // runtimeKey and directory stay omitted: the host resolves the session from
  // its id alone, including sessions in a directory other than the current one.
  prompt: (sessionId, text) => host.sessionPrompt({ sessionId, text }),
  ack: ackDelivery,
});

const readTeamEvents: TeamEventsEffects['read'] = async (cursor) => {
  const query = new URLSearchParams({ wait: String(TEAM_EVENTS_WAIT_MS) });
  if (cursor) query.set('after', cursor);
  try {
    const result = await host.serviceRequest({ method: 'GET', path: `/team/events?${query.toString()}` });
    const parsed = result.body ? parseJson(result.body) : null;
    return teamEventsFromReply(jsonRow(parsed), result.status);
  } catch {
    return { kind: 'unavailable' };
  }
};

const teamEvents = createTeamEventsLoop({
  read: readTeamEvents,
  wake: (events) => { void autoDeliveries.wake(events).catch(() => {}); },
});

const autoGroupDeliveries = createDeliveries({
  readDeliveries: () => readGroupDeliveries((path) => host.serviceRequest({ method: 'GET', path })),
  prompt: (sessionId, text) => host.sessionPrompt({ sessionId, text }),
  ack: async (input) => {
    await postJson('/group/deliveries/ack', ackGroupDeliveryBody(input));
  },
});

const groupEvents = createTeamEventsLoop({
  read: readGroupEvents((path) => host.serviceRequest({ method: 'GET', path }), TEAM_EVENTS_WAIT_MS),
  wake: (events) => { void autoGroupDeliveries.wake(events).catch(() => {}); },
});

const readTaskEvents: TaskEventsEffects['read'] = async (after) => {
  const query = new URLSearchParams({ wait: String(TASK_EVENTS_WAIT_MS) });
  if (after !== null) query.set('after', String(after));
  try {
    const result = await host.serviceRequest({ method: 'GET', path: `/task/events?${query.toString()}` });
    const parsed = result.body ? parseJson(result.body) : null;
    return taskEventsFromReply(jsonRow(parsed), result.status);
  } catch {
    return { kind: 'unavailable' };
  }
};

const taskEvents = createTaskEventsLoop({
  read: readTaskEvents,
  wake: () => { void auto.runOnce(); },
});

const UPDATE_FIRST_MS = 60_000;
const UPDATE_EVERY_MS = 30 * 60_000;
const UPDATE_JOB_POLL_MS = 5_000;
// Longer than the service's 5-minute update timeout plus its daemon restart.
const UPDATE_JOB_LIMIT_MS = 15 * 60_000;

const autoUpdateEffects: AutoUpdateEffects = {
  readEnabled: () => readAutoUpdate(host.storage),
  readStatus: async () => {
    const answer = await getJson('/status');
    if (!answer || answer.ok !== true) return null;
    const running = jsonRow(answer.running);
    const binary = jsonRow(answer.binary);
    return { tasks: jsonNumber(running?.tasks) ?? 0, managedBy: jsonText(binary?.managedBy) };
  },
  checkRelease: async () => {
    const answer = await getJson('/release/check');
    if (!answer || answer.ok !== true) return null;
    return { available: answer.update_available === true, latest: jsonText(answer.latest) };
  },
  startUpdate: async () => {
    try {
      const reply = await postJson('/update', {});
      if (reply.ok === true) {
        const jobId = jsonText(reply.jobId);
        return jobId ? { kind: 'started', jobId } : { kind: 'failed' };
      }
      return jsonText(reply.code) === 'busy' ? { kind: 'busy' } : { kind: 'failed' };
    } catch {
      return { kind: 'failed' };
    }
  },
  pollJob: async (jobId) => {
    const deadline = Date.now() + UPDATE_JOB_LIMIT_MS;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, UPDATE_JOB_POLL_MS));
      if (Date.now() > deadline) return 'timeout';
      const answer = await getJson(`/job/${encodeURIComponent(jobId)}`);
      if (!answer) continue;
      if (answer.ok === false) return 'failed';
      const state = jsonText(answer.state);
      if (state === 'done') return 'done';
      if (state === 'failed' || state === 'cancelled') return 'failed';
    }
  },
};

const autoUpdate = createAutoUpdate(autoUpdateEffects);

const INSTALL_FIRST_MS = 30_000;
const INSTALL_RETRY_IDLE_MS = 60_000;
const INSTALL_RETRY_FAIL_MS = 5 * 60_000;
const INSTALL_JOB_POLL_MS = 5_000;
// Longer than the service's 15-minute install script timeout.
const INSTALL_JOB_LIMIT_MS = 20 * 60_000;

let installTimer: ReturnType<typeof setTimeout> | null = null;
let installSleepTimer: ReturnType<typeof setTimeout> | null = null;
let installSleepResolve: (() => void) | null = null;
let installStarted = false;
let installDisposed = false;

const sleepInstall = (ms: number): Promise<void> => new Promise((resolve) => {
  if (installDisposed) {
    resolve();
    return;
  }
  installSleepResolve = resolve;
  installSleepTimer = setTimeout(() => {
    installSleepTimer = null;
    installSleepResolve = null;
    resolve();
  }, ms);
});

const wakeInstallSleep = (): void => {
  if (installSleepTimer !== null) clearTimeout(installSleepTimer);
  installSleepTimer = null;
  const resolveSleep = installSleepResolve;
  installSleepResolve = null;
  resolveSleep?.();
};

const readInstallStatus: AutoInstallEffects['readStatus'] = async () => {
  const answer = await getJson('/status');
  if (!answer || answer.ok === false) return null;
  return {
    ok: answer.ok === true,
    hasBinary: jsonRow(answer.binary) !== null,
    busy: jsonRow(answer.busy) !== null,
    installAvailable: answer.installAvailable === true,
    probing: answer.probing === true,
  };
};

const autoInstallEffects: AutoInstallEffects = {
  readStatus: readInstallStatus,
  readHostSignedIn: async () => {
    try {
      const result = await host.request({ method: 'GET', path: '/api/xuangene/cli-identity' });
      if (result.status !== 200) return null;
      const payload = jsonRow(result.body ? parseJson(result.body) : null);
      const status = jsonText(payload?.status);
      if (status === 'signed-in') return true;
      if (status === 'signed-out' || status === 'unsupported') return false;
      return null;
    } catch {
      return null;
    }
  },
  fetchHandoff: async () => {
    try {
      const result = await host.request({ method: 'POST', path: '/api/xuangene/cli-handoff' });
      if (result.status !== 200) return { kind: 'unavailable' };
      const payload = jsonRow(result.body ? parseJson(result.body) : null);
      const code = jsonText(payload?.handoffCode)?.trim();
      return code ? { kind: 'code', code } : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  },
  startInstall: async () => {
    try {
      const reply = await postJson('/install', {});
      if (reply.ok === true) {
        const jobId = jsonText(reply.jobId);
        return jobId ? { kind: 'started', jobId } : { kind: 'failed' };
      }
      return jsonText(reply.code) === 'busy' ? { kind: 'busy' } : { kind: 'failed' };
    } catch {
      return { kind: 'failed' };
    }
  },
  startSetup: async (handoffCode) => {
    try {
      const reply = await postJson('/setup', { handoffCode });
      if (reply.ok === true) {
        const jobId = jsonText(reply.jobId);
        return jobId ? { kind: 'started', jobId } : { kind: 'failed' };
      }
      return jsonText(reply.code) === 'busy' ? { kind: 'busy' } : { kind: 'failed' };
    } catch {
      return { kind: 'failed' };
    }
  },
  pollJob: async (jobId) => {
    const deadline = Date.now() + INSTALL_JOB_LIMIT_MS;
    for (;;) {
      await sleepInstall(INSTALL_JOB_POLL_MS);
      if (installDisposed) return 'cancelled';
      if (Date.now() > deadline) return 'timeout';
      const answer = await getJson(`/job/${encodeURIComponent(jobId)}`);
      if (!answer) continue;
      if (answer.ok === false) return 'failed';
      const state = jsonText(answer.state);
      if (state === 'done') return 'done';
      if (state === 'cancelled') return 'cancelled';
      if (state !== 'running') return 'failed';
    }
  },
  hasBinaryNow: async () => {
    const answer = await getJson('/status');
    return jsonRow(answer?.binary) !== null;
  },
  readCliAuthenticated: async () => {
    const answer = await getJson('/identity');
    if (!answer || answer.ok !== true) return null;
    return answer.authenticated === true;
  },
};

const autoInstall = createAutoInstall(autoInstallEffects);

const nextInstallDelay = (outcome: AutoInstallOutcome): number | null => {
  if (outcome === 'installed' || outcome === 'already-installed' || outcome === 'cancelled' || outcome === 'gave-up') {
    return null;
  }
  return outcome === 'failed' ? INSTALL_RETRY_FAIL_MS : INSTALL_RETRY_IDLE_MS;
};

const runAutoInstall = async (): Promise<void> => {
  const outcome = await autoInstall.runOnce();
  if (installDisposed) return;
  const delay = nextInstallDelay(outcome);
  if (delay === null) return;
  installTimer = setTimeout(() => {
    installTimer = null;
    void runAutoInstall();
  }, delay);
};

const SYNC_FIRST_MS = 45_000;
const SYNC_EVERY_MS = 60_000;
const SYNC_STOP_POLL_MS = 2_000;
const SYNC_STOP_ATTEMPTS = 4;

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncSleepTimer: ReturnType<typeof setTimeout> | null = null;
let syncSleepResolve: (() => void) | null = null;
let syncStarted = false;
let syncDisposed = false;

const sleepSync = (ms: number): Promise<void> => new Promise((resolve) => {
  if (syncDisposed) {
    resolve();
    return;
  }
  syncSleepResolve = resolve;
  syncSleepTimer = setTimeout(() => {
    syncSleepTimer = null;
    syncSleepResolve = null;
    resolve();
  }, ms);
});

const wakeSyncSleep = (): void => {
  if (syncSleepTimer !== null) clearTimeout(syncSleepTimer);
  syncSleepTimer = null;
  const resolveSleep = syncSleepResolve;
  syncSleepResolve = null;
  resolveSleep?.();
};

const readHostIdentity: IdentitySyncEffects['readHostIdentity'] = async (): Promise<HostIdentity> => {
  try {
    const result = await host.request({ method: 'GET', path: '/api/xuangene/cli-identity' });
    if (result.status !== 200) return { kind: 'other' };
    const payload = jsonRow(result.body ? parseJson(result.body) : null);
    const centralUserId = jsonText(payload?.centralUserId)?.trim() ?? '';
    if (jsonText(payload?.status) !== 'signed-in' || !centralUserId) return { kind: 'other' };
    return { kind: 'signed-in', centralUserId, serverUrl: jsonText(payload?.serverUrl) ?? '' };
  } catch {
    return { kind: 'other' };
  }
};

const readSyncStatus: IdentitySyncEffects['readStatus'] = async (): Promise<SyncStatus | null> => {
  const answer = await getJson('/status');
  if (!answer) return null;
  const run = jsonRow(answer.running);
  return {
    ok: answer.ok !== false,
    hasBinary: jsonRow(answer.binary) !== null,
    busy: jsonRow(answer.busy) !== null,
    running: run?.running === true,
    state: jsonText(run?.state) ?? '',
    activeTasks: jsonNumber(run?.activeTasks),
  };
};

const readCliIdentity: IdentitySyncEffects['readCliIdentity'] = async (): Promise<CliIdentity> => {
  const answer = await getJson('/identity');
  if (!answer || answer.ok !== true) return { kind: 'unknown' };
  if (answer.authenticated === true) {
    return {
      kind: 'authenticated',
      unihubUserId: jsonText(answer.unihubUserId),
      serverUrl: jsonText(answer.serverUrl) ?? '',
    };
  }
  return { kind: 'unauthenticated', code: jsonText(answer.code) ?? '' };
};

const identitySyncEffects: IdentitySyncEffects = {
  readHostIdentity,
  readStatus: readSyncStatus,
  readCliIdentity,
  stopDaemon: async () => {
    try {
      const reply = await postJson('/daemon/stop', {});
      return reply.ok === true;
    } catch {
      return false;
    }
  },
  confirmStopped: async () => {
    for (let attempt = 0; attempt < SYNC_STOP_ATTEMPTS; attempt += 1) {
      await sleepSync(SYNC_STOP_POLL_MS);
      if (syncDisposed) return false;
      const answer = await getJson('/status');
      const run = jsonRow(answer?.running);
      if (run?.running === false && jsonText(run.state) === 'stopped') return true;
    }
    return false;
  },
  fetchHandoff: autoInstallEffects.fetchHandoff,
  loginIdentity: async (input) => {
    try {
      const reply = await postJson('/identity/login', {
        handoffCode: input.handoffCode,
        expectedUserId: input.expectedUserId,
        expectedServerUrl: input.expectedServerUrl,
      });
      if (reply.ok === true) return { ok: true };
      return { ok: false, code: jsonText(reply.code) ?? 'login_failed' };
    } catch {
      return { ok: false, code: 'login_failed' };
    }
  },
  startDaemon: async (expected) => {
    try {
      const body: JsonRow = expected
        ? { expectedUserId: expected.expectedUserId, expectedServerUrl: expected.expectedServerUrl }
        : {};
      const reply = await postJson('/daemon/start', body);
      return reply.ok === true;
    } catch {
      return false;
    }
  },
};

const identitySync = createIdentitySync(identitySyncEffects);

const nextSyncDelay = (outcome: IdentitySyncOutcome): number => (
  outcome === 'failed' || outcome === 'cooldown' ? SYNC_FAILURE_RETRY_MS : SYNC_EVERY_MS
);

const runIdentitySync = async (): Promise<void> => {
  const outcome = await identitySync.runOnce();
  if (syncDisposed) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void runIdentitySync();
  }, nextSyncDelay(outcome));
};

const POLL_MS = 30_000;
const DELIVERY_FIRST_MS = 4_000;
const DELIVERY_EVERY_MS = 12_000;
let timer: ReturnType<typeof setInterval> | null = null;
let deliveryTimer: ReturnType<typeof setTimeout> | null = null;
let deliveryLoop: ReturnType<typeof setInterval> | null = null;
let updateTimer: ReturnType<typeof setTimeout> | null = null;
let updateLoop: ReturnType<typeof setInterval> | null = null;
let teamEventsStarted = false;
let teamEventsStopped = false;
let teamEventsTimer: ReturnType<typeof setTimeout> | null = null;
let teamEventsSleepResolve: (() => void) | null = null;
let groupEventsStarted = false;
let groupEventsStopped = false;
let groupEventsTimer: ReturnType<typeof setTimeout> | null = null;
let groupEventsSleepResolve: (() => void) | null = null;
let taskEventsStarted = false;
let taskEventsStopped = false;
let taskEventsTimer: ReturnType<typeof setTimeout> | null = null;
let taskEventsSleepResolve: (() => void) | null = null;

const sleepTeamEvents = (ms: number): Promise<void> => new Promise((resolve) => {
  if (teamEventsStopped) {
    resolve();
    return;
  }
  teamEventsSleepResolve = resolve;
  teamEventsTimer = setTimeout(() => {
    teamEventsTimer = null;
    teamEventsSleepResolve = null;
    resolve();
  }, ms);
});

const stopTeamEvents = (): void => {
  teamEventsStopped = true;
  if (teamEventsTimer !== null) clearTimeout(teamEventsTimer);
  teamEventsTimer = null;
  const resolveSleep = teamEventsSleepResolve;
  teamEventsSleepResolve = null;
  resolveSleep?.();
};

const runTeamEvents = async (): Promise<void> => {
  let errorBackoff = 0;
  while (!teamEventsStopped) {
    let delay = 0;
    try {
      delay = await teamEvents.step();
      errorBackoff = 0;
    } catch {
      const index = Math.min(errorBackoff, UNAVAILABLE_BACKOFF_MS.length - 1);
      delay = UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
      errorBackoff += 1;
    }
    if (teamEventsStopped) return;
    if (delay > 0) await sleepTeamEvents(delay);
  }
};

const startTeamEvents = (): void => {
  if (teamEventsStarted) return;
  teamEventsStarted = true;
  void runTeamEvents();
};

const sleepGroupEvents = (ms: number): Promise<void> => new Promise((resolve) => {
  if (groupEventsStopped) {
    resolve();
    return;
  }
  groupEventsSleepResolve = resolve;
  groupEventsTimer = setTimeout(() => {
    groupEventsTimer = null;
    groupEventsSleepResolve = null;
    resolve();
  }, ms);
});

const stopGroupEvents = (): void => {
  groupEventsStopped = true;
  if (groupEventsTimer !== null) clearTimeout(groupEventsTimer);
  groupEventsTimer = null;
  const resolveSleep = groupEventsSleepResolve;
  groupEventsSleepResolve = null;
  resolveSleep?.();
};

const runGroupEvents = async (): Promise<void> => {
  let errorBackoff = 0;
  while (!groupEventsStopped) {
    let delay = 0;
    try {
      delay = await groupEvents.step();
      errorBackoff = 0;
    } catch {
      const index = Math.min(errorBackoff, UNAVAILABLE_BACKOFF_MS.length - 1);
      delay = UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
      errorBackoff += 1;
    }
    if (groupEventsStopped) return;
    if (delay > 0) await sleepGroupEvents(delay);
  }
};

const startGroupEvents = (): void => {
  if (groupEventsStarted) return;
  groupEventsStarted = true;
  void runGroupEvents();
};

const sleepTaskEvents = (ms: number): Promise<void> => new Promise((resolve) => {
  if (taskEventsStopped) {
    resolve();
    return;
  }
  taskEventsSleepResolve = resolve;
  taskEventsTimer = setTimeout(() => {
    taskEventsTimer = null;
    taskEventsSleepResolve = null;
    resolve();
  }, ms);
});

const stopTaskEvents = (): void => {
  taskEventsStopped = true;
  taskEvents.stop();
  if (taskEventsTimer !== null) clearTimeout(taskEventsTimer);
  taskEventsTimer = null;
  const resolveSleep = taskEventsSleepResolve;
  taskEventsSleepResolve = null;
  resolveSleep?.();
};

const runTaskEvents = async (): Promise<void> => {
  let errorBackoff = 0;
  while (!taskEventsStopped) {
    let delay = 0;
    try {
      delay = await taskEvents.step();
      errorBackoff = 0;
    } catch {
      const index = Math.min(errorBackoff, UNAVAILABLE_BACKOFF_MS.length - 1);
      delay = UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
      errorBackoff += 1;
    }
    if (taskEventsStopped) return;
    if (delay > 0) await sleepTaskEvents(delay);
  }
};

const startTaskEvents = (): void => {
  if (taskEventsStarted) return;
  taskEventsStarted = true;
  void runTaskEvents();
};

host.onReady(() => {
  if (timer !== null) return;
  void auto.runOnce();
  timer = setInterval(() => { void auto.runOnce(); }, POLL_MS);
});

// The 12s delivery loop starts at 4s, so its ticks (4 + 12k) never coincide
// with the 30s resume poll or the 60s+30min update loop (multiples of 6).
host.onReady(() => {
  if (deliveryTimer !== null || deliveryLoop !== null) return;
  deliveryTimer = setTimeout(() => {
    deliveryTimer = null;
    void autoDeliveries.runOnce();
    void autoGroupDeliveries.runOnce();
    startTeamEvents();
    startGroupEvents();
    startTaskEvents();
    deliveryLoop = setInterval(() => {
      void autoDeliveries.runOnce();
      void autoGroupDeliveries.runOnce();
    }, DELIVERY_EVERY_MS);
  }, DELIVERY_FIRST_MS);
});

// A separately timed loop: the resume poll is 30s, the release check is not.
// The first check waits for the daemon to come up, then the interval starts so
// the two timers never fire together.
host.onReady(() => {
  if (updateTimer !== null || updateLoop !== null) return;
  updateTimer = setTimeout(() => {
    updateTimer = null;
    void autoUpdate.runOnce();
    updateLoop = setInterval(() => { void autoUpdate.runOnce(); }, UPDATE_EVERY_MS);
  }, UPDATE_FIRST_MS);
});

// First install runs once per app session; a self-scheduling timeout chain
// waits for the service to come up and retries at a slower pace after failures.
host.onReady(() => {
  if (installStarted || installDisposed) return;
  installStarted = true;
  installTimer = setTimeout(() => {
    installTimer = null;
    void runAutoInstall();
  }, INSTALL_FIRST_MS);
});

// Identity guard starts after the first-install attempt so both never race on
// the service at startup, then follows the same self-scheduling chain.
host.onReady(() => {
  if (syncStarted || syncDisposed) return;
  syncStarted = true;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void runIdentitySync();
  }, SYNC_FIRST_MS);
});

window.addEventListener('pagehide', () => {
  stopTeamEvents();
  stopGroupEvents();
  stopTaskEvents();
  if (timer !== null) clearInterval(timer);
  timer = null;
  if (deliveryTimer !== null) clearTimeout(deliveryTimer);
  deliveryTimer = null;
  if (deliveryLoop !== null) clearInterval(deliveryLoop);
  deliveryLoop = null;
  if (updateTimer !== null) clearTimeout(updateTimer);
  updateTimer = null;
  if (updateLoop !== null) clearInterval(updateLoop);
  updateLoop = null;
  installDisposed = true;
  if (installTimer !== null) clearTimeout(installTimer);
  installTimer = null;
  wakeInstallSleep();
  syncDisposed = true;
  if (syncTimer !== null) clearTimeout(syncTimer);
  syncTimer = null;
  wakeSyncSleep();
  host.dispose();
});
