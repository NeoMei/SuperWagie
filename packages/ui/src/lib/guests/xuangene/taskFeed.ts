import {
  XUANGENE_GUEST_ID, newArrivals, parseXuangeneTasks, xuangeneStopTargets, xuangeneTickPlan, xuangeneVisibleSection,
  type XgSidebarMessageId, type XgSidebarSection, type XgSidebarTask,
} from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { opencodeClient } from '@/lib/opencode/client';
import { loadGuestServiceStatus, proxyGuestServiceRequest } from '@/lib/guests/service';
import {
  isSameRuntimeEndpoint, subscribeRuntimeEndpointChanged, type RuntimeEndpointChangedDetail,
} from '@/lib/runtime-switch';
import { getSessionLiveActivity } from '@/sync/session-actions';

type XgTasksSnapshot = {
  /** What the sidebar renders; null while no list has been read yet. */
  section: XgSidebarSection | null;
  /** Last good pending count: a failed read must not empty the badge. */
  pending: number;
  /** Bumped whenever a new snapshot is published. */
  revision: number;
};

type StatusAnswer = Awaited<ReturnType<typeof loadGuestServiceStatus>>;
type TasksAnswer = Awaited<ReturnType<typeof proxyGuestServiceRequest>>;

/** A return round that started; `restarted` means its waiting session was gone. */
type XgResumeNotice = {
  taskId: string;
  attempt: number;
  kind: 'resumed' | 'restarted';
};

type FeedDeps = {
  readStatus: () => Promise<StatusAnswer>;
  readTasks: () => Promise<TasksAnswer>;
  /** Schedules the next tick and returns the way to cancel it. */
  schedule: (callback: () => void, delay: number) => () => void;
  isHidden: () => boolean;
  /** Calls the listener when the window becomes visible again. */
  onVisible: (listener: () => void) => () => void;
  /** Calls the listener when the app switches to another runtime. */
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
  /** Interrupts the session's current turn; false means nothing was running. */
  abortSession: (sessionId: string, directory: string | null) => Promise<boolean>;
  sessionActivity: (sessionId: string) => 'unknown' | 'idle' | 'active';
};

// Two independent 5s readers (sidebar + workspace panel) still drift by up to
// one interval; that is the floor without push. Each read spawns the CLI
// (~105ms), so this rate is the cost of arrivals showing up promptly.
const VISIBLE_INTERVAL_MS = 5_000;
// Differs from VISIBLE only while hidden: an open session keeps the 5-second
// rate, and anything else falls back to the 60-second hidden read.
const OPEN_WORK_INTERVAL_MS = 5_000;
// A hidden tab keeps polling: the arrival card and the OS notification are fed
// from here, so stopping while hidden would lose every arrival. This is the
// opposite of status-view polling on purpose.
const HIDDEN_INTERVAL_MS = 60_000;
// On cold start the extension's host service starts lazily via its always-on
// background frame. Keep the drawer hidden until `/tasks` confirms whether the
// CLI is installed, and check briefly so machines that do have Xuangene don't
// wait a full 5-second cycle to show it.
const STARTUP_CHECK_INTERVAL_MS = 2_000;
const MAX_STARTUP_CHECKS = 5;

type XgInstallationState = 'unknown' | 'installed' | 'not-installed';
type XgServiceStatus = 'stopped' | 'starting' | 'ready' | 'failed' | null;

const defaultFeedDeps: FeedDeps = {
  readStatus: () => loadGuestServiceStatus(XUANGENE_GUEST_ID),
  readTasks: () => proxyGuestServiceRequest(XUANGENE_GUEST_ID, { method: 'GET', path: '/tasks' }),
  schedule: (callback, delay) => {
    const handle = globalThis.setTimeout(callback, delay);
    return () => globalThis.clearTimeout(handle);
  },
  isHidden: () => document.visibilityState === 'hidden',
  onVisible: (listener) => {
    const handler = (): void => {
      if (document.visibilityState === 'hidden') return;
      listener();
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  },
  runtimeChanges: (listener) => subscribeRuntimeEndpointChanged(listener),
  // The session's own directory, never the one the UI happens to show.
  abortSession: (sessionId, directory) => opencodeClient.abortSession(sessionId, directory ?? undefined),
  sessionActivity: (sessionId) => getSessionLiveActivity(sessionId),
};

let snapshot: XgTasksSnapshot = { section: null, pending: 0, revision: 0 };
let installation: XgInstallationState = 'unknown';
let startupChecks = 0;
let lastServiceStatus: XgServiceStatus = null;
let seen = new Set<string>();
let baselined = false;
let arrivals: XgSidebarTask[] = [];
// Task ids already reported as a return round, so one round says it once.
let noticed = new Set<string>();
// Task ids already interrupted, so one stopped round is stopped once. Keyed by
// task, not session: the next round on the same session is a new stop.
let stoppedTaskIds = new Set<string>();
let notices: XgResumeNotice[] = [];
let lastBody: string | null = null;
let listeners = new Set<() => void>();
let active = false;
let generation = 0;
let timer: (() => void) | null = null;
let visibilityOff: (() => void) | null = null;
let runtimeOff: (() => void) | null = null;

export const getXuangeneTasks = (): XgTasksSnapshot => snapshot;

const notify = (): void => {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      // One listener failing must not hide the update from the others.
      console.error('Xuangene task feed listener failed', error);
    }
  }
};

const publish = (section: XgSidebarSection, pending: number): void => {
  snapshot = { section, pending, revision: snapshot.revision + 1 };
  notify();
};

const applyMessage = (messageId: XgSidebarMessageId): void => {
  if (snapshot.section?.kind === 'message' && snapshot.section.messageId === messageId) return;
  // The next list read must publish even when its body matches the one from
  // before this message.
  lastBody = null;
  publish({ kind: 'message', total: 0, messageId }, snapshot.pending);
};

const applyNotInstalled = (): void => {
  installation = 'not-installed';
  startupChecks = 0;
  seen = new Set();
  baselined = false;
  arrivals = [];
  notices = [];
  noticed = new Set();
  stoppedTaskIds = new Set();
  lastBody = null;
  if (snapshot.section === null && snapshot.pending === 0) return;
  snapshot = { section: null, pending: 0, revision: snapshot.revision + 1 };
  notify();
};

const queueArrivals = (fresh: XgSidebarTask[]): void => {
  // A handoff can list one task in two buckets for a moment; one card is enough.
  const queued = new Set(arrivals.map((task) => task.taskId));
  for (const task of fresh) {
    if (queued.has(task.taskId)) continue;
    queued.add(task.taskId);
    arrivals.push(task);
  }
};

/**
 * A running return round says how it started, from this one snapshot: the
 * previous round is a completed task with the same issue and the round before,
 * and its session tells whether this round continued it. No memory of an
 * earlier pending frame: the background can claim before the next poll.
 */
const noticeResume = (runningTasks: XgSidebarTask[], completedTasks: XgSidebarTask[]): void => {
  for (const task of runningTasks) {
    const attempt = task.attempt;
    if (attempt === null || attempt <= 1 || noticed.has(task.taskId)) continue;
    if (task.issueNumber === null) continue;
    const previous = completedTasks.find((row) => row.workspaceId === task.workspaceId
      && row.issueNumber === task.issueNumber
      && row.attempt === attempt - 1
      && row.sessionId !== null);
    // Without the previous round there is nothing to compare; stay silent.
    if (!previous) continue;
    noticed.add(task.taskId);
    notices.push({
      taskId: task.taskId,
      attempt,
      kind: task.sessionId === previous.sessionId ? 'resumed' : 'restarted',
    });
  }
};

const stopTerminalRounds = async (
  section: XgSidebarSection,
  deps: FeedDeps,
  runGeneration: number,
): Promise<void> => {
  for (const target of xuangeneStopTargets(section)) {
    if (!active || runGeneration !== generation) return;
    if (stoppedTaskIds.has(target.taskId)) continue;
    if (deps.sessionActivity(target.sessionId) !== 'active') continue;
    try {
      await deps.abortSession(target.sessionId, target.directory);
    } catch {
      // Not recorded: the next poll asks again.
      continue;
    }
    // A runtime switch during the request makes this record belong to a machine
    // that is no longer the one being shown.
    if (!active || runGeneration !== generation) return;
    stoppedTaskIds.add(target.taskId);
  }
};

const applyTasks = async (
  section: XgSidebarSection,
  body: string,
  deps: FeedDeps,
  runGeneration: number,
): Promise<void> => {
  const groups = section.kind === 'groups' ? section.groups : [];
  const pendingTasks = groups.find((group) => group.id === 'pending')?.tasks ?? [];
  const runningTasks = groups.find((group) => group.id === 'running')?.directories.flatMap((directory) => directory.tasks) ?? [];
  const completedTasks = groups.find((group) => group.id === 'completed')?.directories.flatMap((directory) => directory.tasks) ?? [];
  noticeResume(runningTasks, completedTasks);
  // A task that moved straight into claimed/running before the next poll is
  // still an arrival; a handoff can also list it in both buckets for a moment.
  const fresh = newArrivals(seen, [...pendingTasks, ...runningTasks]);
  for (const task of [...pendingTasks, ...runningTasks]) seen.add(task.taskId);
  // The first list is the baseline, so a cold start does not replay what was
  // already waiting. A failure message is not a list read.
  const isList = section.kind === 'groups' || (section.kind === 'message' && section.messageId === 'empty');
  if (baselined) queueArrivals(fresh);
  if (isList) baselined = true;
  // A CLI failure arrives as a message, not as a malformed body; like a failed
  // request it must not empty the badge.
  const pendingCount = section.kind === 'message' && section.messageId !== 'empty'
    ? snapshot.pending
    : pendingTasks.length;
  if (body !== lastBody || pendingCount !== snapshot.pending) {
    lastBody = body;
    // notice/arrivals read the raw section above; the sidebar gets one row per session.
    publish(xuangeneVisibleSection(section), pendingCount);
  }
  // The refreshed list lands first; an interrupt can outlast the poll. An
  // unchanged body still gets here so a failed abort can retry.
  await stopTerminalRounds(section, deps, runGeneration);
};

/** A task the platform has not finished whose session may still be working. */
const hasOpenSessionTask = (): boolean => {
  const section = snapshot.section;
  if (!section || section.kind !== 'groups') return false;
  // Only the waiting and running buckets can hold open work. A completed row
  // with a missing status must not keep the poll at 5 seconds forever.
  return section.groups
    .filter((group) => group.id === 'pending' || group.id === 'running')
    .some((group) => (
      group.id === 'pending' ? group.tasks : group.directories.flatMap((directory) => directory.tasks)
    ).some((task) => task.sessionId !== null && task.status !== 'stopped'
      && task.status !== 'failed' && task.status !== 'completed'));
};

const nextDelay = (deps: FeedDeps): number => {
  if (hasOpenSessionTask()) return OPEN_WORK_INTERVAL_MS;
  if (deps.isHidden()) return HIDDEN_INTERVAL_MS;
  if (
    installation === 'unknown'
    && (lastServiceStatus === 'stopped' || lastServiceStatus === 'starting')
    && startupChecks <= MAX_STARTUP_CHECKS
  ) {
    return STARTUP_CHECK_INTERVAL_MS;
  }
  return VISIBLE_INTERVAL_MS;
};

const scheduleNext = (deps: FeedDeps, runGeneration: number): void => {
  if (!active || runGeneration !== generation) return;
  timer = deps.schedule(() => { void tick(deps, runGeneration); }, nextDelay(deps));
};

const tick = async (deps: FeedDeps, runGeneration: number): Promise<void> => {
  timer = null;
  if (!active || runGeneration !== generation) return;
  try {
    const status = await deps.readStatus();
    if (!active || runGeneration !== generation) return;
    const serviceStatus: XgServiceStatus = status.ok ? status.result.status : null;
    lastServiceStatus = serviceStatus;
    const plan = xuangeneTickPlan(serviceStatus);
    if (!plan.readTasks) {
      if (installation === 'installed') {
        applyMessage(plan.messageId);
      } else if (installation === 'unknown' && (serviceStatus === 'stopped' || serviceStatus === 'starting')) {
        startupChecks += 1;
      }
      return;
    }
    startupChecks = 0;
    const answer = await deps.readTasks();
    if (!active || runGeneration !== generation) return;
    if (answer.ok && answer.result.status < 400) {
      const next = parseXuangeneTasks(answer.result.body);
      if (next === null) {
        // A malformed answer keeps the last good snapshot.
        showFirstFailure();
      } else if (next.kind === 'not-installed') {
        applyNotInstalled();
      } else {
        installation = 'installed';
        await applyTasks(next, answer.result.body, deps, runGeneration);
      }
    } else {
      // A failed refresh keeps the last good snapshot; with no snapshot at all,
      // the sidebar still needs a line instead of staying blank.
      showFirstFailure();
    }
  } finally {
    // A listener that throws must not break the polling chain for good.
    scheduleNext(deps, runGeneration);
  }
};

const showFirstFailure = (): void => {
  if (installation === 'not-installed' || snapshot.section !== null) return;
  publish({ kind: 'message', total: 0, messageId: 'unreachable' }, snapshot.pending);
};

const clearFeedState = (): void => {
  snapshot = { section: null, pending: 0, revision: snapshot.revision + 1 };
  installation = 'unknown';
  startupChecks = 0;
  lastServiceStatus = null;
  seen = new Set();
  baselined = false;
  arrivals = [];
  notices = [];
  noticed = new Set();
  stoppedTaskIds = new Set();
  lastBody = null;
  // The empty snapshot is a real update: a mounted sidebar must stop drawing
  // the previous runtime's tasks while the new read is in flight.
  notify();
};

const teardownSubscriptions = (): void => {
  if (visibilityOff !== null) {
    visibilityOff();
    visibilityOff = null;
  }
  if (runtimeOff !== null) {
    runtimeOff();
    runtimeOff = null;
  }
};

const beginRun = (deps: FeedDeps): void => {
  teardownSubscriptions();
  active = true;
  startupChecks = 0;
  generation += 1;
  const runGeneration = generation;
  // Coming back to the foreground reads now; otherwise a 60s hidden timer
  // would keep the sidebar stale after the window is visible again.
  visibilityOff = deps.onVisible(() => {
    if (!active || runGeneration !== generation || timer === null) return;
    timer();
    timer = null;
    void tick(deps, runGeneration);
  });
  // Tasks and the baseline belong to the previous machine: drop both and read
  // the new runtime at once, so its first list is only a baseline. A credential
  // refresh for the same endpoint is not a switch and must keep the baseline.
  runtimeOff = deps.runtimeChanges((detail) => {
    if (!active || runGeneration !== generation || isSameRuntimeEndpoint(detail)) return;
    clearFeedState();
    // A listener can unsubscribe while the cleared snapshot is delivered, which
    // stops the run; do not restart it from here.
    if (!active || runGeneration !== generation) return;
    if (timer !== null) {
      timer();
      timer = null;
    }
    beginRun(deps);
  });
  void tick(deps, runGeneration);
};

const stop = (): void => {
  active = false;
  generation += 1;
  teardownSubscriptions();
  if (timer !== null) {
    timer();
    timer = null;
  }
};

/**
 * The whole app reads `/tasks` through this one feed. The first subscriber
 * starts it and the last one stops it; the snapshot stays valid in between so
 * a remounting sidebar does not blank out or re-baseline.
 */
export const subscribeXuangeneTasks = (
  listener: () => void,
  deps: FeedDeps = defaultFeedDeps,
): (() => void) => {
  listeners.add(listener);
  if (!active) beginRun(deps);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
};

/** Takes the queued arrivals and empties the queue. */
export const takeXuangeneArrivals = (): XgSidebarTask[] => {
  const taken = arrivals;
  arrivals = [];
  return taken;
};

/** Takes the queued return-round notices and empties the queue. */
export const takeXuangeneResumeNotices = (): XgResumeNotice[] => {
  const taken = notices;
  notices = [];
  return taken;
};

/** Test-only: drops the snapshot, the baseline and the queue. */
export const resetXuangeneTaskFeed = (): void => {
  stop();
  listeners = new Set();
  clearFeedState();
};
