// Panel task view. The service payload is untrusted and may lag the panel, so
// every field degrades instead of throwing. The four running markers are local
// pipeline states, not the server's `status`.
import { jsonNumber, jsonRow, jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { TaskFailure } from './failures.ts';
import { t, type MessageKey } from './i18n.ts';

export type TaskDaemonStatus = 'online' | 'offline' | 'unbound' | 'detached' | 'unknown';

export type TaskItem = {
  taskId: string;
  /** The workspace this task was listed in; null for the single-workspace fallback. */
  workspaceId: string | null;
  workspaceName: string | null;
  issueId: string | null;
  issueNumber: string | null;
  issueTitle: string;
  nodeName: string | null;
  projectTitle: string | null;
  status: string | null;
  sessionId: string | null;
  directory: string | null;
  claimedAt: string | null;
  staleSince: string | null;
  lastAgentCommentAt: string | null;
  completedAt: string | null;
  /** RFC3339; present in all four buckets, so every row can show a time. */
  createdAt: string | null;
  promptDispatched: boolean | null;
  workflowId: string | null;
  workflowName: string | null;
  workflowUrl: string | null;
  runUrl: string | null;
  daemonName: string | null;
  runtimeName: string | null;
  /** The platform's machine state; missing is unknown (`null`), not offline. */
  machineOnline: boolean | null;
  /** The round this task is on; every bucket has it. */
  attempt: number | null;
  /** Pending only: why the task came back and the session it wants to continue. */
  reworkReason: string | null;
  resumeSessionId: string | null;
  resumeFromStatus: 'completed' | 'stopped' | null;
};

export type RoleItem = {
  /** The workspace this role belongs to; null for the single-workspace fallback. */
  workspaceId: string | null;
  workspaceName: string | null;
  workflowId: string | null;
  workflowName: string | null;
  nodeId: string | null;
  nodeName: string | null;
  runtimeId: string | null;
  runtimeName: string | null;
  workflowUrl: string | null;
  /** The project this workflow belongs to; null when it is unattached. */
  projectId: string | null;
  projectTitle: string | null;
};

export type TaskDaemon = {
  id: string | null;
  name: string | null;
  status: TaskDaemonStatus;
  lastSeenAt: string | null;
  ownerId: string | null;
  ownerName: string | null;
};

/** One entry of the service's aggregated answer; the UI groups on this. */
export type WorkspaceView = {
  /** `workspaceId`, or `default` for the old-CLI fallback entry. */
  key: string;
  workspaceId: string | null;
  workspaceName: string | null;
  workspaceSlug: string | null;
  /** The CLI code when this workspace could not be read; the group stays visible. */
  error: string | null;
  daemon: TaskDaemon;
  roles: RoleItem[];
};

export type TaskBuckets = {
  daemon: TaskDaemon;
  roles: RoleItem[];
  pending: TaskItem[];
  claimed: TaskItem[];
  running: TaskItem[];
  completed: TaskItem[];
  /** Per-workspace view for the workflow card; one entry when the CLI is old. */
  workspaces: WorkspaceView[];
};

const rows = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : []);

// Every task route answers { ok: true, payload } or { ok: false, code, message };
// the CLI JSON always sits under `payload`.
export const taskData = (reply: JsonRow): JsonRow => jsonRow(reply.payload) ?? {};

const resumeStatus = (value: JsonValue | undefined): 'completed' | 'stopped' | null => {
  const status = jsonText(value);
  return status === 'completed' || status === 'stopped' ? status : null;
};

// The round is on every bucket; the rework details exist only on pending rows,
// and the panel must not read them elsewhere.
export const normalizeTaskItem = (
  raw: JsonValue,
  pending = false,
  workspaceId: string | null = null,
  workspaceName: string | null = null,
): TaskItem | null => {
  const row = jsonRow(raw);
  if (!row) return null;
  const taskId = jsonText(row.taskId)?.trim() ?? '';
  if (!taskId) return null;
  const project = jsonRow(row.project);
  const number = jsonNumber(row.issueNumber);
  const issueNumber = number !== null ? String(number) : jsonText(row.issueNumber);
  return {
    taskId,
    workspaceId,
    workspaceName,
    issueId: jsonText(row.issueId),
    issueNumber,
    issueTitle: jsonText(row.issueTitle) ?? '',
    nodeName: jsonText(row.nodeName),
    projectTitle: project ? jsonText(project.title) : null,
    status: jsonText(row.status),
    sessionId: jsonText(row.sessionId),
    directory: jsonText(row.directory),
    claimedAt: jsonText(row.claimedAt),
    staleSince: jsonText(row.staleSince),
    lastAgentCommentAt: jsonText(row.lastAgentCommentAt),
    completedAt: jsonText(row.completedAt),
    createdAt: jsonText(row.createdAt),
    promptDispatched: row.promptDispatched === true ? true : row.promptDispatched === false ? false : null,
    workflowId: jsonText(row.workflowId),
    workflowName: jsonText(row.workflowName),
    workflowUrl: jsonText(row.workflowUrl),
    runUrl: jsonText(row.runUrl),
    daemonName: jsonText(row.daemonName),
    runtimeName: jsonText(row.runtimeName),
    machineOnline: row.machineOnline === true ? true : row.machineOnline === false ? false : null,
    attempt: jsonNumber(row.attempt),
    reworkReason: pending ? jsonText(row.reworkReason) : null,
    resumeSessionId: pending ? jsonText(row.resumeSessionId) : null,
    resumeFromStatus: pending ? resumeStatus(row.resumeFromStatus) : null,
  };
};

const list = (
  value: JsonValue | undefined,
  pending = false,
  workspaceId: string | null = null,
  workspaceName: string | null = null,
): TaskItem[] => rows(value)
  .map((row) => normalizeTaskItem(row, pending, workspaceId, workspaceName))
  .filter((item): item is TaskItem => item !== null);

const daemonStatus = (value: JsonValue | undefined): TaskDaemonStatus => {
  const status = jsonText(value);
  return status === 'online' || status === 'offline' || status === 'unbound' || status === 'detached' ? status : 'unknown';
};

const emptyDaemon = (): TaskDaemon => ({
  id: null, name: null, status: 'unknown', lastSeenAt: null, ownerId: null, ownerName: null,
});

const daemonOf = (value: JsonValue | undefined): TaskDaemon => {
  const daemon = jsonRow(value) ?? {};
  return {
    id: jsonText(daemon.id),
    name: jsonText(daemon.name),
    status: daemonStatus(daemon.status),
    lastSeenAt: jsonText(daemon.lastSeenAt),
    ownerId: jsonText(daemon.ownerId),
    ownerName: jsonText(daemon.ownerName),
  };
};

const rolesOf = (
  value: JsonValue | undefined,
  workspaceId: string | null,
  workspaceName: string | null,
): RoleItem[] => rows(value)
  .map((rawRole): RoleItem | null => {
    const role = jsonRow(rawRole);
    if (!role) return null;
    return {
      workspaceId,
      workspaceName,
      workflowId: jsonText(role.workflowId),
      workflowName: jsonText(role.workflowName),
      nodeId: jsonText(role.nodeId),
      nodeName: jsonText(role.nodeName),
      runtimeId: jsonText(role.runtimeId),
      runtimeName: jsonText(role.runtimeName),
      workflowUrl: jsonText(role.workflowUrl),
      // The service omits both keys when the workflow is unattached; a blank
      // string is treated the same way, because the panel does not trust it.
      projectId: jsonText(role.projectId)?.trim() || null,
      projectTitle: jsonText(role.projectTitle)?.trim() || null,
    };
  })
  .filter((role): role is RoleItem => role !== null);

/**
 * The service answers `{ workspaces: [...] }`; a body without that key is read
 * as one unnamed workspace, which is both the old-CLI fallback shape and the
 * tolerance a mismatched service needs. Daemon facts are machine-wide: the
 * first online entry wins, otherwise the first entry.
 */
export const normalizeWorkspaces = (raw: JsonValue | undefined): TaskBuckets => {
  const value = jsonRow(raw) ?? {};
  const entries = Array.isArray(value.workspaces)
    ? value.workspaces.map(jsonRow).filter((entry): entry is JsonRow => entry !== null)
    : [value];
  const workspaces: WorkspaceView[] = [];
  const pending: TaskItem[] = [];
  const claimed: TaskItem[] = [];
  const running: TaskItem[] = [];
  const completed: TaskItem[] = [];
  for (const entry of entries) {
    const workspaceId = jsonText(entry.workspaceId)?.trim() || null;
    const workspaceName = jsonText(entry.workspaceName)?.trim() || null;
    const workspaceSlug = jsonText(entry.workspaceSlug)?.trim() || null;
    const roles = rolesOf(entry.roles, workspaceId, workspaceName);
    workspaces.push({
      key: workspaceId ?? 'default',
      workspaceId,
      workspaceName,
      workspaceSlug,
      error: jsonText(entry.error),
      daemon: daemonOf(entry.daemon),
      roles,
    });
    pending.push(...list(entry.pending, true, workspaceId, workspaceName));
    claimed.push(...list(entry.claimed, false, workspaceId, workspaceName));
    running.push(...list(entry.running, false, workspaceId, workspaceName));
    completed.push(...list(entry.completed, false, workspaceId, workspaceName));
  }
  const daemon = workspaces.find((workspace) => workspace.daemon.status === 'online')?.daemon
    ?? workspaces[0]?.daemon
    ?? emptyDaemon();
  return {
    daemon,
    roles: workspaces.flatMap((workspace) => workspace.roles),
    pending,
    claimed,
    running,
    completed,
    workspaces,
  };
};

export const normalizeTaskList = (raw: JsonValue | undefined): TaskBuckets => normalizeWorkspaces(raw);

/** `online` is the only state that promises a fresh list. Everything else keeps the last one. */
export type TaskAvailability = 'online' | 'offline' | 'not-bound' | 'not-found' | 'unknown';

export const taskAvailability = (view: TaskBuckets): TaskAvailability => {
  switch (view.daemon.status) {
    case 'online': return 'online';
    case 'offline': return 'offline';
    case 'unbound': return 'not-bound';
    case 'detached': return 'not-found';
    default: return 'unknown';
  }
};

/** Whether the queue gained a task since the last read. */
export const hasNewPending = (previousIds: ReadonlySet<string>, pending: readonly TaskItem[]): boolean =>
  pending.some((task) => !previousIds.has(task.taskId));

export const taskTitle = (task: TaskItem): string => (
  task.issueTitle || (task.issueNumber ? `#${task.issueNumber}` : task.taskId)
);

/**
 * A row title carries the issue number: real queues hold several tasks with the
 * same title and a reader cannot tell them apart. Without a title the number is
 * the whole title, not a number in front of itself.
 */
export const taskRowTitle = (task: TaskItem): string => (
  task.issueNumber
    ? `#${task.issueNumber}${task.issueTitle ? ` ${task.issueTitle}` : ''}`
    : taskTitle(task)
);

/** What to call the task in copy: the issue number when there is one. */
export const issueRef = (task: TaskItem): string => (
  task.issueNumber ? `#${task.issueNumber}` : taskTitle(task)
);

/**
 * The dialog exists so a person can read the description before taking the task.
 * The CLI's 2000 default truncates that silently; `0` means the whole text.
 */
export const HANDOFF_MAX_CHARS = 0;

export const taskShowPath = (taskId: string, maxChars: number, workspaceId: string | null = null): string => (
  `/task/show?taskId=${encodeURIComponent(taskId)}&maxChars=${maxChars}`
  + (workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : '')
);

/**
 * A pending row says `false` because nobody has a session yet. Only a session
 * that exists can be missing its first prompt.
 */
export const promptNotDispatched = (task: TaskItem): boolean => (
  task.promptDispatched === false && task.sessionId !== null
);

const timeValue = (iso: string | null): number => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
};

const newestFirst = <T>(items: T[], timeOf: (item: T) => string | null): T[] => [...items].sort((left, right) => {
  const diff = timeValue(timeOf(right)) - timeValue(timeOf(left));
  return Number.isFinite(diff) ? diff : 0;
});

export type TaskGroup<T> = { directory: string | null; items: T[] };

/** Groups keep the order they first appear in; rows inside a group are newest first. */
export const groupByDirectory = <T>(
  items: T[],
  directoryOf: (item: T) => string | null,
  timeOf: (item: T) => string | null,
): TaskGroup<T>[] => {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const key = directoryOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].map(([directory, group]) => ({ directory, items: newestFirst(group, timeOf) }));
};

/**
 * Windows paths differ by case and separator but point at one directory. Used
 * for dedupe only; the label and the submitted value keep the original text.
 */
export const normalizeDirectory = (directory: string): string => (
  directory.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
);

const lastTouched = (task: TaskItem): string | null => {
  let latest: string | null = null;
  for (const at of [task.claimedAt, task.lastAgentCommentAt, task.completedAt, task.createdAt]) {
    if (at && timeValue(at) > timeValue(latest)) latest = at;
  }
  return latest;
};

/**
 * Shortcuts for the directory field: registered projects first, then
 * directories from earlier tasks, newest activity first. The text field stays
 * the primary input, so the value already typed is never repeated as an option.
 */
export const directoryCandidates = (input: {
  projects: { name: string; directory: string }[];
  tasks: TaskItem[];
  current: string;
}): { directory: string; label: string; source: 'project' | 'task' }[] => {
  const typed = input.current.trim() ? normalizeDirectory(input.current) : null;
  const seen = new Set<string>();
  const candidates: { directory: string; label: string; source: 'project' | 'task' }[] = [];
  const add = (directory: string, label: string, source: 'project' | 'task'): void => {
    if (!directory.trim()) return;
    const key = normalizeDirectory(directory);
    if (key === typed || seen.has(key)) return;
    seen.add(key);
    candidates.push({ directory, label, source });
  };
  for (const project of input.projects) add(project.directory, `${project.name} — ${project.directory}`, 'project');
  for (const task of newestFirst(input.tasks, lastTouched)) {
    if (task.directory) add(task.directory, t('handoff.directoryUsed', { path: task.directory }), 'task');
  }
  return candidates;
};

const PATH_ELLIPSIS = '…';

/**
 * A 320px panel cannot show a deep path. Keep the drive (or root) and the last
 * two segments: the drive says which disk, the tail says which project, and the
 * middle is the part the eye skips.
 */
/** The last `keep` segments of a path, for the directory tag. */
export const pathTail = (path: string, keep = 2): string => {
  const separator = path.includes('\\') ? '\\' : '/';
  return path.split(/[\\/]/).filter((part) => part !== '').slice(-keep).join(separator);
};

/**
 * Directory tag text per visible directory. Same last two segments would read
 * as one directory, so clashing ones grow a segment at a time; a full path is
 * unique, so the loop always ends.
 */
export const directoryTails = (directories: string[]): Map<string, string> => {
  const unique = [...new Set(directories)];
  const depth = new Map(unique.map((directory) => [directory, 2]));
  const tails = () => new Map(unique.map((directory) => [directory, pathTail(directory, depth.get(directory))]));
  let current = tails();
  for (;;) {
    const seen = new Map<string, string[]>();
    for (const directory of unique) {
      const tail = current.get(directory) ?? '';
      seen.set(tail, [...(seen.get(tail) ?? []), directory]);
    }
    const clash = [...seen.values()].find((group) => group.length > 1);
    if (!clash) return current;
    for (const directory of clash) depth.set(directory, (depth.get(directory) ?? 2) + 1);
    current = tails();
  }
};

export const shortenPath = (path: string, max = 40): string => {
  if (path.length <= max) return path;
  const separator = path.includes('\\') ? '\\' : '/';
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  if (parts.length <= 3) return path;
  const head = path.startsWith(separator) ? separator : `${parts[0]}${separator}`;
  return `${head}${PATH_ELLIPSIS}${separator}${pathTail(path)}`;
};

import type { GuestSessionTurnActivity } from '@openchamber/sdk';
export type RunningKind = 'confirmed' | 'preparing' | 'unconfirmed-session' | 'unconfirmed-none' | 'create-failed' | 'prompt-missing' | 'completed-busy';

export type TaskAction = 'open-session' | 'retry-confirm' | 'return-todo' | 'retry-handoff' | 'retry-directory' | 'take';

export type RunningRow = {
  task: TaskItem;
  kind: RunningKind;
  failure: TaskFailure | null;
  actions: TaskAction[];
};

export type PendingWork = {
  actions: TaskAction[];
  /** Overrides the take action's label; null keeps「接手」. */
  label: MessageKey | null;
  /** The `.w` warning line, when the row cannot start by itself. */
  note: MessageKey | null;
};

/**
 * Who starts a waiting task mirrors the background's auto-resume candidate: a
 * later round with its earlier session and a usable directory belongs to the
 * background, so the row offers nothing. Everything the background cannot start
 * leaves a person one repair action and says why.
 */
export const pendingWork = (task: TaskItem, directoryUsable: boolean | null): PendingWork => {
  if (task.attempt === null || task.attempt <= 1) return { actions: ['take'], label: null, note: null };
  if (!task.resumeSessionId) return { actions: ['take'], label: null, note: 'tasks.reworkNoSession' };
  // The background needs a directory too; without one it will never resume.
  const usable = task.directory?.trim() ? directoryUsable : false;
  if (usable === false) {
    return { actions: ['take'], label: 'tasks.action.retryDirectory', note: 'tasks.reworkDirectoryGone' };
  }
  // true (background can start it) or null (the check failed): wait for it.
  return { actions: [], label: null, note: null };
};

/**
 * `claimed` is a server bucket; which of its three markers shows depends on
 * what this panel session knows: an in-flight create, a created session, or a
 * recorded failure. A row in `running` has its bind receipt and needs no marker.
 */
export const runningRows = (
  view: TaskBuckets,
  preparing: ReadonlySet<string>,
  failures: ReadonlyMap<string, TaskFailure>,
): RunningRow[] => {
  const entries: RunningRow[] = [];
  for (const task of view.running) {
    const failure = failures.get(task.taskId) ?? null;
    // A running task whose first prompt never landed has a session nobody can
    // use; it cannot go back to the queue, so replacing the directory is the
    // only way out.
    if (promptNotDispatched(task) || failure?.code === 'prompt-not-sent') {
      entries.push({ task, kind: 'prompt-missing', failure, actions: ['retry-directory'] });
      continue;
    }
    entries.push({
      task,
      kind: 'confirmed',
      failure,
      actions: task.sessionId ? ['open-session'] : [],
    });
  }
  for (const task of view.claimed) {
    const failure = failures.get(task.taskId) ?? null;
    if (failure?.code === 'prompt-not-sent') {
      // Nothing was bound, so the platform's TTL returns this to pending; there
      // is no session worth opening until then.
      entries.push({ task, kind: 'prompt-missing', failure, actions: [] });
    } else if (preparing.has(task.taskId)) {
      entries.push({ task, kind: 'preparing', failure, actions: [] });
    } else if (task.sessionId || failure?.sessionId) {
      // A bind failure already has a session; retrying the bind is the only
      // safe move. Treating it as "no session" would create a second one.
      entries.push({ task, kind: 'unconfirmed-session', failure, actions: ['retry-confirm', 'open-session'] });
    } else if (failure) {
      entries.push({ task, kind: 'create-failed', failure, actions: ['retry-handoff'] });
    } else {
      entries.push({ task, kind: 'unconfirmed-none', failure, actions: ['return-todo'] });
    }
  }
  return entries;
};

/**
 * Completed tasks whose session is still active: a collaboration message woke
 * the session up again, so it belongs in 运行中 with only its open-session
 * button. A session already shown by running/claimed is not repeated.
 */
export const completedBusyRows = (
  view: TaskBuckets,
  activities: Readonly<Record<string, GuestSessionTurnActivity>>,
): RunningRow[] => {
  const shown = new Set<string>();
  for (const task of [...view.running, ...view.claimed]) {
    if (task.sessionId) shown.add(task.sessionId);
  }
  const entries: RunningRow[] = [];
  for (const task of newestFirst(view.completed, (item) => item.completedAt)) {
    const sessionId = task.sessionId;
    if (!sessionId || shown.has(sessionId) || !Object.hasOwn(activities, sessionId)) continue;
    shown.add(sessionId);
    entries.push({ task, kind: 'completed-busy', failure: null, actions: ['open-session'] });
  }
  return entries;
};

/** Session ids to watch: completed rows' sessions, newest completedAt first, capped. */
export const watchedSessionIds = (view: TaskBuckets, limit: number): string[] => {
  const shown = new Set<string>();
  for (const task of [...view.running, ...view.claimed]) {
    if (task.sessionId) shown.add(task.sessionId);
  }
  const ids: string[] = [];
  for (const task of newestFirst(view.completed, (item) => item.completedAt)) {
    if (!task.sessionId || shown.has(task.sessionId)) continue;
    shown.add(task.sessionId);
    ids.push(task.sessionId);
    if (ids.length >= limit) break;
  }
  return ids;
};

export type Ago =
  | { kind: 'now' }
  | { kind: 'minutes' | 'hours' | 'days'; value: number }
  | { kind: 'yesterday'; clock: string };

const pad = (value: number): string => String(value).padStart(2, '0');

/** Relative time for a row tag. Invalid or missing input has no tag. */
export const agoFrom = (iso: string | null, now: number): Ago | null => {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  // A server clock ahead of this machine must read "just now", not "-2 min".
  const elapsed = now - at;
  if (elapsed < 60_000) return { kind: 'now' };
  if (elapsed < 3_600_000) return { kind: 'minutes', value: Math.floor(elapsed / 60_000) };
  if (elapsed < 86_400_000) return { kind: 'hours', value: Math.floor(elapsed / 3_600_000) };
  const date = new Date(at);
  const yesterday = new Date(now - 86_400_000);
  if (date.getFullYear() === yesterday.getFullYear()
    && date.getMonth() === yesterday.getMonth()
    && date.getDate() === yesterday.getDate()) {
    return { kind: 'yesterday', clock: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
  }
  return { kind: 'days', value: Math.floor(elapsed / 86_400_000) };
};

/** The platform opens the run page with the flow graph expanded when `focus=flow`. */
export const withXuangeneRunFocus = (url: string): string => {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('focus', 'flow');
    return parsed.toString();
  } catch {
    return url;
  }
};
