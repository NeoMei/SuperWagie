// The Xuangene sidebar group reads the extension's own task list and shows it
// as 璇玑 → 待办 / 运行中 / 已完成 → directory → task. Everything here is pure so
// the grouping rules are testable without a host.
import { z } from 'zod';

import type { I18nContextValue } from '@/lib/i18n/react-context';

export const XUANGENE_GUEST_ID = 'openchamber-builtin-xuangene';

export type XgSidebarTask = {
  taskId: string;
  /** The platform's issue UUID, used by the collab entry; null when the CLI omitted it. */
  issueId: string | null;
  /** The workspace the service listed this task in; null for the old-CLI fallback. */
  workspaceId: string | null;
  workspaceName: string | null;
  title: string;
  /** The platform's issue number, as text; a rework round matches on it. */
  issueNumber: string | null;
  sessionId: string | null;
  directory: string | null;
  /** ISO timestamp of the activity this row shows: created, claimed or completed. */
  time: string | null;
  /** When the platform created the task; ordering rounds needs this, never `time`. */
  createdAt: string | null;
  /** The platform's task status; `stopped` is what a finished row can say more about. */
  status: string | null;
  /** The round this task is on; every bucket has it. */
  attempt: number | null;
  /** null means the task is not linked to a project. */
  projectId: string | null;
  projectTitle: string | null;
  /** The platform's page for this run; null when the CLI omitted it. */
  runUrl: string | null;
  /** Which bucket listed this task; a flattened folder mixes buckets. */
  bucket: XgSidebarGroupId;
};

export type XgSidebarGroupId = 'pending' | 'running' | 'completed';

/** The same "just now / 3m ago" wording the sidebar rows and the arrival card use. */
export const xuangeneTimeLabel = (iso: string | null, t: I18nContextValue['t']): string => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return t('sessions.sidebar.xuangene.justNow');
  if (minutes < 60) return t('sessions.sidebar.xuangene.minutesAgo', { count: minutes });
  if (minutes < 1_440) return t('sessions.sidebar.xuangene.hoursAgo', { count: Math.floor(minutes / 60) });
  return t('sessions.sidebar.xuangene.daysAgo', { count: Math.floor(minutes / 1_440) });
};

/**
 * The right edge of a finished row: when it last moved, and whether the
 * platform stopped it. Only finished rows ask; an unfinished one shows a live
 * counter or a handoff label instead.
 */
export const xuangeneTaskMeta = (
  task: XgSidebarTask,
  t: I18nContextValue['t'],
): string => {
  const ago = xuangeneTimeLabel(task.time, t);
  if (task.status !== 'stopped') return ago;
  return ago
    ? t('sessions.sidebar.xuangene.stoppedAt', { time: ago })
    : t('sessions.sidebar.xuangene.stoppedStatus');
};

/** The menu keeps to what cannot break a task: opening and copying. */
type XuangeneTaskMenuEntry = {
  id: 'open' | 'open-run' | 'open-folder' | 'copy-session' | 'copy-task' | 'delete';
  disabled: boolean;
};

export const xuangeneTaskMenuEntries = (task: XgSidebarTask): XuangeneTaskMenuEntry[] => {
  const entries: XuangeneTaskMenuEntry[] = [{ id: 'open', disabled: task.sessionId === null }];
  // The platform omits a link it cannot build, so a missing URL hides its row.
  if (task.runUrl !== null) entries.push({ id: 'open-run', disabled: false });
  if (task.directory !== null) entries.push({ id: 'open-folder', disabled: false });
  if (task.sessionId !== null) entries.push({ id: 'copy-session', disabled: false });
  entries.push({ id: 'copy-task', disabled: false });
  // Only a finished task is safe to hide: a claimed one is still on the
  // platform and a waiting one is a queue slot.
  if (task.bucket === 'completed') entries.push({ id: 'delete', disabled: false });
  return entries;
};

type XgSidebarDirectory = { directory: string; tasks: XgSidebarTask[] };

export type XgSidebarProject = {
  /** null = 未关联项目, always listed last. */
  projectId: string | null;
  projectTitle: string | null;
  /** Only 待办 uses it; running and completed rows live in directories. */
  tasks: XgSidebarTask[];
  /** Only running and completed use it; 待办 has no directory, so it stays empty. */
  directories: XgSidebarDirectory[];
};

export type XgSidebarGroup = {
  id: XgSidebarGroupId;
  count: number;
  projects: XgSidebarProject[];
};

export type XgSidebarMessageId = 'stopped' | 'failed' | 'unbound' | 'unreachable' | 'empty';

export const XG_MESSAGE_KEY = {
  stopped: 'sessions.sidebar.xuangene.stopped',
  failed: 'sessions.sidebar.xuangene.failed',
  unbound: 'sessions.sidebar.xuangene.unbound',
  unreachable: 'sessions.sidebar.xuangene.unreachable',
  empty: 'sessions.sidebar.xuangene.empty',
} as const;

export type XgSidebarSection =
  | { kind: 'groups'; total: number; groups: XgSidebarGroup[] }
  | { kind: 'message'; total: 0; messageId: XgSidebarMessageId };

export type XgParsedTasks =
  | XgSidebarSection
  | { kind: 'not-installed' };

type XgServiceState = 'stopped' | 'starting' | 'ready' | 'failed' | null;

/**
 * What one poll tick may do. A runtime that is not ready gets a line, never a
 * `/tasks` request: that would fail every 30 seconds and fill the console.
 */
export const xuangeneTickPlan = (service: XgServiceState): (
  | { readTasks: true; messageId: null }
  | { readTasks: false; messageId: XgSidebarMessageId }
) => (
  service === 'ready'
    ? { readTasks: true, messageId: null }
    : { readTasks: false, messageId: service === 'failed' ? 'failed' : 'stopped' }
);

/** Windows paths differ by case and separator but point at one directory. */
const normalizeXuangeneDirectory = (directory: string): string => (
  directory.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
);

/** One key per folder; the collapse store keeps this key. */
export const xuangeneFolderKey = (directory: string): string => `xuangene:folder:${normalizeXuangeneDirectory(directory)}`;

/** The directory label shown on a folder row until its project has a label. */
export const xuangeneDirectoryLabel = (directory: string, fallback: string): string => {
  if (!directory) return fallback;
  const parts = directory.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/') || directory;
};

export const XUANGENE_HEADER_KEY = 'xuangene:header';

// The service forwards the CLI's JSON untouched, so the shape is parsed here
// once and every row below works on a typed task.
const taskSchema = z.object({
  taskId: z.string(),
  issueId: z.string().nullish(),
  issueTitle: z.string().nullish(),
  issueNumber: z.union([z.number(), z.string()]).nullish(),
  status: z.string().nullish(),
  attempt: z.number().nullish(),
  sessionId: z.string().nullish(),
  directory: z.string().nullish(),
  createdAt: z.string().nullish(),
  claimedAt: z.string().nullish(),
  lastAgentCommentAt: z.string().nullish(),
  completedAt: z.string().nullish(),
  runUrl: z.string().nullish(),
  project: z.object({
    id: z.string().nullish(),
    title: z.string().nullish(),
  }).passthrough().nullish(),
}).passthrough();
type RawTask = z.infer<typeof taskSchema>;

const bucketSchema = z.array(taskSchema).optional();

const workspaceSchema = z.object({
  workspaceId: z.string().nullish(),
  workspaceName: z.string().nullish(),
  workspaceSlug: z.string().nullish(),
  /** A workspace the service could not read; the row stays with empty buckets. */
  error: z.string().nullish(),
  daemon: z.object({ status: z.string().nullish() }).passthrough().optional(),
  pending: bucketSchema,
  claimed: bucketSchema,
  running: bucketSchema,
  completed: bucketSchema,
}).passthrough();

const successSchema = z.object({
  ok: z.literal(true),
  payload: z.object({
    workspaces: z.array(workspaceSchema).optional(),
    // The old-CLI fallback body carries no identity; listed so both members of
    // the `workspaces ?? [payload]` union have the same field types.
    workspaceId: z.string().nullish(),
    workspaceName: z.string().nullish(),
    daemon: z.object({ status: z.string().nullish() }).passthrough().optional(),
    pending: bucketSchema,
    claimed: bucketSchema,
    running: bucketSchema,
    completed: bucketSchema,
  }).passthrough(),
}).passthrough();

const failureSchema = z.object({ ok: z.literal(false), code: z.string().optional() }).passthrough();

const text = (value: string | null | undefined): string | null => (
  value !== null && value !== undefined && value.trim() !== '' ? value : null
);

const timeOf = (value: string | null): number => {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
};

const newestFirst = (tasks: XgSidebarTask[]): XgSidebarTask[] => [...tasks].sort((left, right) => {
  const diff = timeOf(right.time) - timeOf(left.time);
  return Number.isFinite(diff) ? diff : 0;
});

const toTask = (
  row: RawTask,
  groupId: XgSidebarGroupId,
  workspaceId: string | null,
  workspaceName: string | null,
): XgSidebarTask => {
  const issueNumber = row.issueNumber === null || row.issueNumber === undefined ? null : String(row.issueNumber);
  const time = groupId === 'completed'
    ? text(row.completedAt) ?? text(row.createdAt)
    : groupId === 'running'
      ? text(row.claimedAt) ?? text(row.lastAgentCommentAt) ?? text(row.createdAt)
      : text(row.createdAt);
  const issueTitle = text(row.issueTitle);
  const title = issueTitle ?? (issueNumber ? `#${issueNumber}` : row.taskId);
  const project = row.project;
  return {
    taskId: row.taskId,
    issueId: text(row.issueId),
    workspaceId,
    workspaceName,
    bucket: groupId,
    // Same composition as the panel's taskRowTitle: two rows with one title are
    // indistinguishable, so the issue number leads whenever there is one; a
    // task without a title keeps the number alone.
    title: issueNumber && issueTitle ? `#${issueNumber} ${issueTitle}` : title,
    issueNumber,
    sessionId: text(row.sessionId),
    directory: text(row.directory),
    time,
    createdAt: text(row.createdAt),
    status: text(row.status),
    attempt: row.attempt ?? null,
    projectId: text(project?.id),
    projectTitle: text(project?.title),
    runUrl: text(row.runUrl),
  };
};

const tasksOf = (
  rows: RawTask[] | undefined,
  groupId: XgSidebarGroupId,
  workspaceId: string | null,
  workspaceName: string | null,
): XgSidebarTask[] => (
  newestFirst((rows ?? [])
    .filter((row) => row.taskId.trim() !== '')
    .map((row) => toTask(row, groupId, workspaceId, workspaceName)))
);

/**
 * Groups one bucket's tasks (already newest first) into projects, keeping the
 * order each project, directory and task first appeared in. A project keeps the
 * first non-empty title of its own rows. The unattached project always goes
 * last and only appears when some row has no project id.
 */
const groupTasks = (tasks: XgSidebarTask[], groupId: XgSidebarGroupId): XgSidebarProject[] => {
  const byProject = new Map<string | null, XgSidebarProject>();
  const directoryByKey = new Map<XgSidebarProject, Map<string, XgSidebarDirectory>>();
  for (const task of tasks) {
    let project = byProject.get(task.projectId);
    if (!project) {
      project = { projectId: task.projectId, projectTitle: task.projectTitle, tasks: [], directories: [] };
      byProject.set(task.projectId, project);
    } else if (project.projectTitle === null && task.projectTitle !== null) {
      project.projectTitle = task.projectTitle;
    }
    if (groupId === 'pending') {
      project.tasks.push(task);
      continue;
    }
    const directory = task.directory ?? '';
    const directories = directoryByKey.get(project) ?? new Map<string, XgSidebarDirectory>();
    directoryByKey.set(project, directories);
    const existing = directories.get(directory);
    if (existing) existing.tasks.push(task);
    else {
      const created = { directory, tasks: [task] };
      directories.set(directory, created);
      project.directories.push(created);
    }
  }
  const attached = [...byProject.values()].filter((project) => project.projectId !== null);
  const unattached = byProject.get(null);
  return unattached ? [...attached, unattached] : attached;
};

/** Every task of a group, whichever level (project or directory) holds it. */
export const xuangeneGroupTasks = (group: XgSidebarGroup): XgSidebarTask[] => (
  group.projects.flatMap((project) => [
    ...project.tasks,
    ...project.directories.flatMap((directory) => directory.tasks),
  ])
);

/** One directory of the flattened sidebar, whatever group or project listed its tasks. */
type XgSidebarFolder = {
  /** The collapse key; case and separators that name one directory share it. */
  key: string;
  /** The directory as the first task listed it; empty for tasks without one. */
  directory: string;
  tasks: XgSidebarTask[];
  /** The Xuangene projects its tasks belong to, once each, in first-appearance order; null for an untitled project. */
  projectTitles: readonly (string | null)[];
};

const folderRank = (tasks: readonly XgSidebarTask[]): 0 | 1 => (
  tasks.some((task) => task.bucket !== 'completed') ? 0 : 1
);

const newestTime = (tasks: readonly XgSidebarTask[]): number => tasks.reduce(
  (best, task) => Math.max(best, timeOf(task.time)),
  Number.NEGATIVE_INFINITY,
);

/** Newest first; a time that cannot be read goes after every real one. */
const compareNewest = (left: number, right: number): number => {
  if (left === right) return 0;
  if (!Number.isFinite(left)) return 1;
  if (!Number.isFinite(right)) return -1;
  return right - left;
};

/** Unfinished first, then newest first; an unreadable time sorts after every real one. */
const folderTaskOrder = (left: XgSidebarTask, right: XgSidebarTask): number => {
  const leftRank = left.bucket === 'completed' ? 1 : 0;
  const rightRank = right.bucket === 'completed' ? 1 : 0;
  if (leftRank !== rightRank) return leftRank - rightRank;
  return compareNewest(timeOf(left.time), timeOf(right.time));
};

/**
 * 待办 never lists a directory, so the flattened sidebar only has to merge the
 * running and completed buckets. A directory under two projects, or listed by
 * two workspaces, is one folder: the label keeps the first task's text and the
 * projects are collected by id. Folders holding unfinished work come first,
 * then the newest activity; a folder's tasks put unfinished work first too.
 */
export const xuangeneFolders = (section: XgSidebarSection): XgSidebarFolder[] => {
  if (section.kind === 'message') return [];
  const tasks = section.groups
    .filter((group) => group.id !== 'pending')
    .flatMap((group) => xuangeneGroupTasks(group));
  const byKey = new Map<string, {
    directory: string;
    tasks: XgSidebarTask[];
    projects: Map<string, string | null>;
  }>();
  for (const task of tasks) {
    const key = xuangeneFolderKey(task.directory ?? '');
    const existing = byKey.get(key);
    if (existing) {
      existing.tasks.push(task);
      if (task.projectId !== null && !existing.projects.has(task.projectId)) {
        existing.projects.set(task.projectId, task.projectTitle);
      }
      continue;
    }
    byKey.set(key, {
      directory: task.directory ?? '',
      tasks: [task],
      projects: new Map(task.projectId === null ? [] : [[task.projectId, task.projectTitle]]),
    });
  }
  const folders = [...byKey].map(([key, folder]) => {
    const folderTasks = [...folder.tasks].sort(folderTaskOrder);
    return {
      key,
      directory: folder.directory,
      tasks: folderTasks,
      projectTitles: Object.freeze([...folder.projects.values()]),
      rank: folderRank(folderTasks),
      time: newestTime(folderTasks),
    };
  });
  folders.sort((left, right) => {
    if (left.rank !== right.rank) return left.rank - right.rank;
    return compareNewest(left.time, right.time);
  });
  return folders.map(({ key, directory, tasks: folderTasks, projectTitles }) => ({
    key, directory, tasks: folderTasks, projectTitles,
  }));
};

/** A folder may leave the sidebar only when nothing in it is unfinished or holds a session. */
export const xuangeneFolderDeletable = (tasks: readonly XgSidebarTask[]): boolean => (
  tasks.length > 0 && tasks.every((task) => task.bucket === 'completed' && task.sessionId === null)
);

/** More than five folders would bury the projects below, so the first stays open. */
export const xuangeneDefaultCollapsedFolders = (folders: readonly XgSidebarFolder[]): string[] => (
  folders.length > 5 ? folders.slice(1).map((folder) => folder.key) : []
);

const message = (messageId: XgSidebarMessageId): XgSidebarSection => ({ kind: 'message', total: 0, messageId });

/**
 * The sidebar lists sessions, not tasks. A running session hides its finished
 * rows; a finished session keeps only its newest round. A claimed round has no
 * session until bind, so it hides the finished round it answers instead. A
 * completed row without a session has nothing to open, so it is left out. A
 * different session is a different conversation even for the same issue, so
 * those keep a row each.
 */
export const xuangeneVisibleSection = (section: XgSidebarSection): XgSidebarSection => {
  if (section.kind === 'message') return section;
  const flatten = (id: XgSidebarGroupId): XgSidebarTask[] => {
    const group = section.groups.find((entry) => entry.id === id);
    return group ? xuangeneGroupTasks(group) : [];
  };
  const inFlight = new Set(flatten('running').flatMap((task) => (task.sessionId === null ? [] : [task.sessionId])));
  // A just-claimed round has no session yet, so it cannot match by session.
  // Its previous round is the completed row with the same issue one attempt
  // earlier in the same workspace; issue numbers are not unique across
  // workspaces, so the workspace is part of the key.
  const roundKey = (task: XgSidebarTask, attempt: number | null): string => (
    `${task.workspaceId ?? ''}\u0000${task.issueNumber ?? ''}\u0000${attempt}`
  );
  const answered = new Set(flatten('running').flatMap((task) => (
    task.sessionId === null && task.issueNumber !== null && task.attempt !== null && task.attempt > 1
      ? [roundKey(task, task.attempt - 1)]
      : []
  )));
  const kept: XgSidebarTask[] = [];
  // A session already settled: kept once, or hidden because its round is in
  // flight. Either way an older round of the same session stays hidden.
  const settledSessions = new Set<string>();
  for (const task of newestFirst(flatten('completed'))) {
    // A completed row without a session has nothing to open in the sidebar:
    // cancelled/stopped tasks that were never claimed stay out.
    if (task.sessionId === null) continue;
    if (answered.has(roundKey(task, task.attempt))) {
      settledSessions.add(task.sessionId);
      continue;
    }
    if (inFlight.has(task.sessionId) || settledSessions.has(task.sessionId)) continue;
    settledSessions.add(task.sessionId);
    kept.push(task);
  }
  const groups = section.groups.map((group) => (
    group.id === 'completed'
      ? { ...group, count: kept.length, projects: groupTasks(kept, 'completed') }
      : group
  ));
  return { kind: 'groups', total: groups.reduce((sum, group) => sum + group.count, 0), groups };
};

/** Drop locally deleted tasks; a directory or project left with none disappears with them. */
export const withoutDismissedTasks = (
  section: XgSidebarSection,
  dismissed: ReadonlySet<string>,
): XgSidebarSection => {
  if (section.kind !== 'groups' || dismissed.size === 0) return section;
  const groups = section.groups.map((group) => {
    const projects = group.projects
      .map((project) => {
        const tasks = project.tasks.filter((task) => !dismissed.has(task.taskId));
        const directories = project.directories
          .map((directory) => ({
            ...directory,
            tasks: directory.tasks.filter((task) => !dismissed.has(task.taskId)),
          }))
          .filter((directory) => directory.tasks.length > 0);
        return { ...project, tasks, directories };
      })
      .filter((project) => project.tasks.length > 0 || project.directories.length > 0);
    const count = projects.reduce(
      (sum, project) => sum + project.tasks.length
        + project.directories.reduce((directorySum, directory) => directorySum + directory.tasks.length, 0),
      0,
    );
    return { ...group, count, projects };
  });
  return { kind: 'groups', total: groups.reduce((sum, group) => sum + group.count, 0), groups };
};

/**
 * `/tasks` answers `{ ok: true, payload: { daemon, pending, claimed, running,
 * completed } }`, or `{ ok: false, code }` when the CLI could not run. A
 * missing CLI (`cli-not-installed`) returns `{ kind: 'not-installed' }` so the
 * feed hides the sidebar drawer instead of showing an error line. A malformed
 * answer is null, so the caller can keep its previous snapshot.
 * Every task keeps a row here; `xuangeneVisibleSection` collapses sessions
 * before the sidebar publishes them.
 */
export const parseXuangeneTasks = (body: string | null): XgParsedTasks | null => {
  if (!body) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const failure = failureSchema.safeParse(parsed);
  if (failure.success) {
    if (failure.data.code === 'cli-not-installed') return { kind: 'not-installed' };
    return message(failure.data.code === 'daemon-unavailable' ? 'unbound' : 'unreachable');
  }
  const success = successSchema.safeParse(parsed);
  if (!success.success) return null;
  const payload = success.data.payload;
  // A body without `workspaces` is the old-CLI fallback: one unnamed workspace.
  const entries = payload.workspaces ?? [payload];
  // A just-claimed task has no session until bind, so it is counted as work
  // in flight but matches nothing by session yet; a stale claim can still
  // carry the session it held before.
  const runningTasks = entries.flatMap((entry) => (
    tasksOf(entry.running, 'running', text(entry.workspaceId), text(entry.workspaceName))
  ));
  // The CLI can also list one task in both buckets for a moment; as with
  // 待办, the running copy is the current truth, so the claimed one goes.
  const runningIds = new Set(runningTasks.map((task) => task.taskId));
  const claimed = entries.flatMap((entry) => (
    tasksOf(entry.claimed, 'running', text(entry.workspaceId), text(entry.workspaceName))
  )).filter((task) => !runningIds.has(task.taskId));
  const running = newestFirst([...claimed, ...runningTasks]);
  // The CLI can list the same task in both buckets for a moment; the running
  // copy is the current truth, so the waiting row must not also appear.
  const inFlight = new Set(running.map((task) => task.taskId));
  const pending = entries.flatMap((entry) => (
    tasksOf(entry.pending, 'pending', text(entry.workspaceId), text(entry.workspaceName))
  )).filter((task) => !inFlight.has(task.taskId));
  const completed = entries.flatMap((entry) => (
    tasksOf(entry.completed, 'completed', text(entry.workspaceId), text(entry.workspaceName))
  ));
  const total = pending.length + running.length + completed.length;
  const daemon = entries.find((entry) => entry.daemon?.status === 'online')?.daemon
    ?? entries[0]?.daemon
    ?? payload.daemon;
  if (total === 0) {
    return message(daemon?.status === 'unbound' ? 'unbound' : 'empty');
  }
  return {
    kind: 'groups',
    total,
    groups: [
      { id: 'pending', count: pending.length, projects: groupTasks(pending, 'pending') },
      { id: 'running', count: running.length, projects: groupTasks(running, 'running') },
      { id: 'completed', count: completed.length, projects: groupTasks(completed, 'completed') },
    ],
  };
};

/** The ids of the tasks waiting for a run, in the order they were listed. */
export const pendingTaskIds = (tasks: XgSidebarTask[]): string[] => tasks.map((task) => task.taskId);

/**
 * The task behind a Xuangene session, for session-level entries such as the
 * collab button. A live round beats an older finished one; ties go to the
 * latest activity (falling back to `createdAt` when `time` is unreadable).
 */
export const findXuangeneTaskForSession = (
  section: XgSidebarSection | null,
  sessionId: string | null,
): XgSidebarTask | null => {
  if (!section || section.kind !== 'groups' || !sessionId) return null;
  const activity = (task: XgSidebarTask): number => {
    const primary = timeOf(task.time);
    return primary !== Number.NEGATIVE_INFINITY ? primary : timeOf(task.createdAt);
  };
  let best: XgSidebarTask | null = null;
  for (const group of section.groups) {
    for (const task of xuangeneGroupTasks(group)) {
      if (task.sessionId !== sessionId) continue;
      if (!best) {
        best = task;
        continue;
      }
      const bestFinished = best.bucket === 'completed' ? 1 : 0;
      const taskFinished = task.bucket === 'completed' ? 1 : 0;
      if (taskFinished !== bestFinished ? taskFinished < bestFinished : activity(task) > activity(best)) {
        best = task;
      }
    }
  }
  return best;
};

/** The tasks the caller has not listed before, in the order they were listed. */
export const newArrivals = (seen: ReadonlySet<string>, tasks: XgSidebarTask[]): XgSidebarTask[] => (
  tasks.filter((task) => !seen.has(task.taskId))
);

type XgStopTarget = { taskId: string; sessionId: string; directory: string | null };

/** The platform's creation time; an unreadable one sorts before every real time. */
const createdAtMs = (task: XgSidebarTask): number => {
  const at = task.createdAt ? Date.parse(task.createdAt) : Number.NaN;
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
};

const stoppedOrFailed = (task: XgSidebarTask): boolean => task.status === 'stopped' || task.status === 'failed';

/** A later round that has not used the session yet, so the older round is stale. */
const mayHaveLeftTheSession = (status: string | null): boolean => (
  status === 'pending' || status === 'stopped' || status === 'failed'
);

/**
 * Rounds the platform stopped or failed while their session may still be
 * running, one per session. A later round with a session of its own (claimed,
 * running, completed) means the old round already let go; a later round that
 * is still waiting or terminal does not, so the session's work is stale.
 *
 * Ordering uses `createdAt`, never `attempt`: attempt resets to 1 on a new run.
 */
export const xuangeneStopTargets = (section: XgSidebarSection): XgStopTarget[] => {
  if (section.kind === 'message') return [];
  const rounds = section.groups.flatMap((group) => xuangeneGroupTasks(group));
  const bySession = new Map<string, XgSidebarTask[]>();
  for (const task of rounds) {
    if (task.sessionId === null) continue;
    const list = bySession.get(task.sessionId);
    if (list) list.push(task);
    else bySession.set(task.sessionId, [task]);
  }
  const targets: XgStopTarget[] = [];
  for (const [sessionId, sessionRounds] of bySession) {
    // A single round has nothing to compare; with more, an unreadable time
    // could hide the newer round, and killing a working session is worse than
    // letting this stop wait for the next poll.
    if (sessionRounds.length > 1 && sessionRounds.some((round) => !Number.isFinite(createdAtMs(round)))) continue;
    const stopped = sessionRounds.filter(stoppedOrFailed);
    if (stopped.length === 0) continue;
    const latest = stopped.reduce((best, round) => (
      createdAtMs(round) > createdAtMs(best) ? round : best
    ));
    const latestAt = createdAtMs(latest);
    const newer = sessionRounds
      .filter((round) => round !== latest && createdAtMs(round) > latestAt)
      .reduce<XgSidebarTask | null>((best, round) => (
        best === null || createdAtMs(round) > createdAtMs(best) ? round : best
      ), null);
    if (newer !== null && !mayHaveLeftTheSession(newer.status)) continue;
    // clientFor(undefined) would interrupt whatever instance the client
    // defaults to; waiting for the next poll beats stopping another session.
    if (latest.directory === null) continue;
    targets.push({ taskId: latest.taskId, sessionId, directory: latest.directory });
  }
  return targets;
};
