// Handoff pipeline. Claim happens on confirm, never when the dialog opens:
// opening is a read-only `task show` so several people can look at the same
// task without turning that into a race.
import type { StartSessionRequest, StartSessionResult } from '@openchamber/sdk';

import { jsonNumber, jsonRow, jsonText, type JsonValue } from '../shared/json.ts';
import type { TaskFailure } from './failures.ts';
import type { MessageKey } from './i18n.ts';
import { reworkPrompt } from './prompt.ts';
import { normalizeTaskItem, taskTitle, type TaskBuckets, type TaskItem } from './tasks.ts';

export type AttachmentView = { id: string | null; name: string; sizeBytes: number | null };
export type RepoView = { url: string; fullName: string | null };

export type HandoffDetail = {
  task: TaskItem;
  context: string;
  truncated: boolean;
  attachments: AttachmentView[];
  repos: RepoView[];
};

const attachmentRows = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : []);

const normalizeAttachment = (raw: JsonValue): AttachmentView | null => {
  const row = jsonRow(raw);
  if (!row) return null;
  const name = jsonText(row.name)?.trim() ?? '';
  if (!name) return null;
  return { id: jsonText(row.id), name, sizeBytes: jsonNumber(row.sizeBytes) };
};

const normalizeRepo = (raw: JsonValue): RepoView | null => {
  const row = jsonRow(raw);
  if (!row) return null;
  const url = jsonText(row.url)?.trim() ?? '';
  if (!url) return null;
  return { url, fullName: jsonText(row.fullName) };
};

export const normalizeHandoffDetail = (raw: JsonValue | undefined): HandoffDetail | null => {
  const task = raw === undefined ? null : normalizeTaskItem(raw);
  if (!task) return null;
  const row = jsonRow(raw) ?? {};
  const context = jsonRow(row.context) ?? {};
  return {
    task,
    context: jsonText(context.text) ?? '',
    truncated: context.truncated === true,
    attachments: attachmentRows(row.attachments)
      .map(normalizeAttachment)
      .filter((item): item is AttachmentView => item !== null),
    repos: attachmentRows(row.repos)
      .map(normalizeRepo)
      .filter((item): item is RepoView => item !== null),
  };
};

export const SHOW_ATTACHMENTS_MAX = 3;

export const attachmentPreview = (items: AttachmentView[]) => ({
  shown: items.slice(0, SHOW_ATTACHMENTS_MAX),
  more: Math.max(0, items.length - SHOW_ATTACHMENTS_MAX),
});

export const formatSize = (bytes: number | null): string | null => {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export type DirectoryStatus = 'unknown' | 'ok' | 'missing';
export type ModelStatus = 'default' | 'ok' | 'missing';

export type HandoffChoice = {
  directory: string;
  /** `missing` blocks at once; `unknown` is verified against the service on submit. */
  directoryStatus: DirectoryStatus;
  /** `providerID/modelID`, or null to keep the host default. */
  model: string | null;
  modelStatus: ModelStatus;
};

export type SubmitBlock = 'no-directory' | 'directory-missing' | 'model-missing';

export const submitBlock = (choice: HandoffChoice): SubmitBlock | null => {
  if (!choice.directory.trim()) return 'no-directory';
  if (choice.directoryStatus === 'missing') return 'directory-missing';
  if (choice.model && choice.modelStatus === 'missing') return 'model-missing';
  return null;
};

/** Server-side task status, echoed by a claim conflict. */
export type TaskStatus = 'pending' | 'claimed' | 'running' | 'completed' | 'stopped' | 'unknown';

export type ConflictInfo = { taskStatus: TaskStatus };

export type BindResult = { ok: boolean; code: string | null; message: string | null };

export const HANDOFF_DIAGNOSTIC_MAX = 300;

/** Parenthesised `code: message` suffix for handoff failures; empty message adds nothing. */
export const handoffDiagnostic = (code: string | null, message: string | null): string => {
  const trimmed = message?.trim() ?? '';
  if (!trimmed) return '';
  const detail = trimmed.length > HANDOFF_DIAGNOSTIC_MAX ? trimmed.slice(0, HANDOFF_DIAGNOSTIC_MAX) : trimmed;
  return `（${code ? `${code}: ` : ''}${detail}）`;
};

export type HandoffError =
  | { kind: 'show-failed' }
  | { kind: 'claim-failed'; code: string | null; message: string | null }
  | { kind: 'submit-failed' }
  | { kind: 'directory-missing' }
  | { kind: 'prompt-not-sent'; failure: TaskFailure }
  | { kind: 'conflict'; conflict: ConflictInfo }
  | { kind: 'create-failed'; failure: TaskFailure; released: boolean }
  | { kind: 'bind-failed'; failure: TaskFailure; sessionId: string };

export type HandoffPhase = 'loading' | 'shown' | 'claiming' | 'creating' | 'binding' | 'failed';

export type HandoffView = {
  phase: HandoffPhase;
  taskId: string;
  /** The task's workspace; the show/claim/bind calls must carry it. */
  workspaceId: string | null;
  detail: HandoffDetail | null;
  error: HandoffError | null;
};

export const beginHandoff = (taskId: string, workspaceId: string | null = null): HandoffView => ({
  phase: 'loading',
  taskId,
  workspaceId,
  detail: null,
  error: null,
});

export const detailLoaded = (view: HandoffView, detail: HandoffDetail): HandoffView => (
  view.phase === 'loading' ? { ...view, phase: 'shown', detail, error: null } : view
);

export const detailFailed = (view: HandoffView): HandoffView => (
  view.phase === 'loading' ? { ...view, phase: 'failed', error: { kind: 'show-failed' } } : view
);

/** A dialog that is not submitting can always be closed, including after show failed. */
export const canCancel = (view: HandoffView): boolean => (
  view.phase !== 'claiming' && view.phase !== 'creating' && view.phase !== 'binding'
);

export const taskStatusFrom = (value: JsonValue | undefined): TaskStatus => {
  const status = jsonText(value);
  return status === 'pending' || status === 'claimed' || status === 'running'
    || status === 'completed' || status === 'stopped' ? status : 'unknown';
};

/**
 * The conflict's taskStatus is fresher than the row we rendered, so the copy
 * follows it. Every branch speaks from this machine: the task either is not
 * ours any more (not-found, handled before this) or our own state forbids it.
 */
export const conflictKey = (info: ConflictInfo): MessageKey => {
  switch (info.taskStatus) {
    case 'running': return 'handoff.conflictRunning';
    // Claimed, or moved between our show and our claim: refresh and look again.
    case 'claimed':
    case 'pending': return 'handoff.conflictStale';
    case 'completed': return 'handoff.conflictCompleted';
    case 'stopped': return 'handoff.conflictStopped';
    case 'unknown': return 'handoff.conflictUnknown';
  }
};

export type HandoffEffects = {
  claim: (
    taskId: string,
    workspaceId: string | null,
  ) => Promise<
    | { ok: true; issueId: string | null }
    | { ok: false; conflict: ConflictInfo; code: string | null }
    | { ok: false; conflict: null; code: string | null; message: string | null }
  >;
  /** True only for an existing directory; a failed check is not usable. */
  directoryUsable: (path: string) => Promise<boolean>;
  create: (input: {
    taskId: string;
    detail: HandoffDetail;
    directory: string;
    model: string | null;
    /** The first prompt, or null when the claim carried no issueId. */
    text: string | null;
  }) => Promise<StartSessionResult>;
  bind: (input: {
    taskId: string;
    sessionId: string;
    directory: string;
    promptDispatched: boolean;
    rebind: boolean;
    workspaceId: string | null;
  }) => Promise<BindResult>;
  release: (taskId: string, workspaceId: string | null) => Promise<boolean>;
  saveFailure: (taskId: string, failure: TaskFailure) => Promise<void>;
  clearFailure: (taskId: string) => Promise<void>;
  now: () => number;
  messages: { createFailed: string; modelNotApplied: string; bindFailed: string; promptNotSent: string };
  onStep?: (phase: 'claiming' | 'creating' | 'binding') => void;
};

export type HandoffOutcome =
  | { ok: true; sessionId: string; directory: string }
  | { ok: false; error: HandoffError };

/** The session a handoff creates; the background fallback creates the same one. */
export const taskSessionRequest = (
  task: TaskItem,
  text: string | null,
  directory: string,
  model: string | null,
): StartSessionRequest => {
  const request: StartSessionRequest = {
    providerId: 'xuangene',
    id: task.taskId,
    title: taskTitle(task),
    // start-session only accepts http(s); the task has no page URL of its own.
    url: `https://xuangene.local/task/${encodeURIComponent(task.taskId)}`,
    directory,
    navigation: 'preserve',
    metadata: { openchamber: { xuangene: { taskId: task.taskId } } },
  };
  if (model) request.model = model;
  if (text) request.text = text;
  return request;
};

export const runHandoff = async (
  input: { taskId: string; detail: HandoffDetail; choice: HandoffChoice; workspaceId?: string | null },
  effects: HandoffEffects,
): Promise<HandoffOutcome> => {
  const { taskId, choice } = input;
  const workspaceId = input.workspaceId ?? null;
  const directory = choice.directory.trim();
  // Claim has no way back: a directory the engine cannot enter would leave the
  // task claimed with a session nobody can use. Verify before claiming; a check
  // that fails is not a yes.
  const usable = await effects.directoryUsable(directory).catch(() => false);
  if (!usable) return { ok: false, error: { kind: 'directory-missing' } };
  // Claim is idempotent for this daemon: re-claiming refreshes the TTL, so
  // every attempt claims again, including retries of a task we already hold.
  effects.onStep?.('claiming');
  const claimed = await effects.claim(taskId, workspaceId);
  if (!claimed.ok) {
    return {
      ok: false,
      error: claimed.conflict
        ? { kind: 'conflict', conflict: claimed.conflict }
        : { kind: 'claim-failed', code: claimed.code, message: claimed.message },
    };
  }

  effects.onStep?.('creating');
  // The first prompt comes from the claim, not the row: `issue get` knows issue
  // ids, and the template must point at one that exists.
  const text = reworkPrompt({
    issueId: claimed.issueId,
    issueNumber: input.detail.task.issueNumber,
    issueTitle: input.detail.task.issueTitle,
    nodeName: input.detail.task.nodeName,
    attempt: input.detail.task.attempt,
    reworkReason: input.detail.task.reworkReason,
    // From the caller, not the show response: `/task/show` carries no workspace.
    workspaceId,
  });
  const started = await effects.create({ taskId, detail: input.detail, directory, model: choice.model, text });
  if (started.sessionId === null) {
    const modelFailed = started.failure === 'model-not-applied';
    const failure: TaskFailure = {
      code: started.failure,
      message: modelFailed ? effects.messages.modelNotApplied : effects.messages.createFailed,
      at: effects.now(),
    };
    // A create that cannot be released keeps its reason; a released task goes
    // back to pending, where an old reason would be about a different attempt.
    const released = await effects.release(taskId, workspaceId);
    if (released) await effects.clearFailure(taskId);
    else await effects.saveFailure(taskId, failure);
    return { ok: false, error: { kind: 'create-failed', failure, released } };
  }

  const sessionId = started.sessionId;
  const sessionDirectory = started.directory ?? directory;
  // A session that never received its prompt looks busy forever. Binding it
  // would hand the platform a task nobody can recover; leave it claimed, where
  // the platform's TTL returns it to pending.
  if (started.sent !== 'sent') {
    const failure: TaskFailure = {
      code: 'prompt-not-sent',
      message: effects.messages.promptNotSent,
      at: effects.now(),
      sessionId,
      directory: sessionDirectory,
      promptDispatched: false,
    };
    await effects.saveFailure(taskId, failure);
    return { ok: false, error: { kind: 'prompt-not-sent', failure } };
  }

  effects.onStep?.('binding');
  const bound = await effects.bind({
    taskId,
    sessionId,
    directory: sessionDirectory,
    promptDispatched: true,
    rebind: false,
    workspaceId,
  });
  if (!bound.ok) {
    // The server has no session row yet, so it cannot tell the user which
    // directory to retry with; keep the bind arguments with the reason.
    const failure: TaskFailure = {
      code: 'bind-failed',
      message: `${effects.messages.bindFailed}${handoffDiagnostic(bound.code, bound.message)}`,
      at: effects.now(),
      sessionId,
      directory: sessionDirectory,
      promptDispatched: true,
    };
    await effects.saveFailure(taskId, failure);
    return { ok: false, error: { kind: 'bind-failed', failure, sessionId } };
  }
  await effects.clearFailure(taskId);
  return { ok: true, sessionId, directory: sessionDirectory };
};

/** Retrying a bind for a session this panel already created. */
export const retryBind = async (
  input: { taskId: string; sessionId: string; directory: string; promptDispatched: boolean; workspaceId: string | null },
  effects: Pick<HandoffEffects, 'bind' | 'clearFailure'>,
): Promise<boolean> => {
  const bound = await effects.bind({ ...input, rebind: true });
  if (bound.ok) await effects.clearFailure(input.taskId);
  return bound.ok;
};

export type RetryDirectoryEffects = Pick<
  HandoffEffects,
  'directoryUsable' | 'bind' | 'clearFailure' | 'saveFailure' | 'now'
> & {
  startSession: (
    task: TaskItem,
    text: string,
    directory: string,
  ) => Promise<{ sessionId: string | null; sent: boolean; directory: string | null }>;
  messages: Pick<HandoffEffects['messages'], 'createFailed' | 'bindFailed' | 'promptNotSent'>;
};

/**
 * The only way out of a task already bound to a session whose first prompt
 * never arrived: create a session in a directory that exists, deliver the
 * prompt, then move the binding onto it. `rebind` is what makes that legal
 * while the task is running. Nothing is bound until the prompt was sent.
 */
export const retryInNewDirectory = async (
  input: { task: TaskItem; directory: string },
  effects: RetryDirectoryEffects,
): Promise<HandoffOutcome> => {
  const { task } = input;
  const directory = input.directory.trim();
  const usable = await effects.directoryUsable(directory).catch(() => false);
  if (!usable) return { ok: false, error: { kind: 'directory-missing' } };

  const text = reworkPrompt({
    issueId: task.issueId,
    issueNumber: task.issueNumber,
    issueTitle: task.issueTitle,
    nodeName: task.nodeName,
    attempt: task.attempt,
    reworkReason: task.reworkReason,
    workspaceId: task.workspaceId,
  });
  if (!text) return { ok: false, error: { kind: 'submit-failed' } };

  const started = await effects.startSession(task, text, directory);
  if (!started.sessionId) {
    const failure: TaskFailure = {
      code: 'create-failed',
      message: effects.messages.createFailed,
      at: effects.now(),
    };
    await effects.saveFailure(task.taskId, failure);
    return { ok: false, error: { kind: 'create-failed', failure, released: false } };
  }
  const sessionId = started.sessionId;
  const sessionDirectory = started.directory ?? directory;
  if (!started.sent) {
    const failure: TaskFailure = {
      code: 'prompt-not-sent',
      message: effects.messages.promptNotSent,
      at: effects.now(),
      sessionId,
      directory: sessionDirectory,
      promptDispatched: false,
    };
    await effects.saveFailure(task.taskId, failure);
    return { ok: false, error: { kind: 'prompt-not-sent', failure } };
  }

  const bound = await effects.bind({
    taskId: task.taskId,
    sessionId,
    directory: sessionDirectory,
    promptDispatched: true,
    rebind: true,
    workspaceId: task.workspaceId,
  });
  if (!bound.ok) {
    const failure: TaskFailure = {
      code: 'bind-failed',
      message: `${effects.messages.bindFailed}${handoffDiagnostic(bound.code, bound.message)}`,
      at: effects.now(),
      sessionId,
      directory: sessionDirectory,
      promptDispatched: true,
    };
    await effects.saveFailure(task.taskId, failure);
    return { ok: false, error: { kind: 'bind-failed', failure, sessionId } };
  }
  await effects.clearFailure(task.taskId);
  return { ok: true, sessionId, directory: sessionDirectory };
};

export type RetryBindInput = {
  taskId: string;
  sessionId: string;
  directory: string;
  promptDispatched: boolean;
  workspaceId: string | null;
};

/**
 * What retry-confirm needs. A failed bind never reached the server, so the task
 * row has neither a directory nor a delivered flag; the failure record is the
 * only copy of them.
 */
export const retryConfirmInput = (
  task: Pick<TaskItem, 'taskId' | 'workspaceId' | 'directory' | 'promptDispatched'>,
  failure: TaskFailure | undefined,
  sessionId: string | null,
): RetryBindInput | null => {
  const directory = task.directory ?? failure?.directory ?? '';
  if (!sessionId || !directory) return null;
  return {
    taskId: task.taskId,
    workspaceId: task.workspaceId,
    sessionId,
    directory,
    // Our own record of the attempt outranks the row, which still says false
    // because the bind that would have set it is the one that failed.
    promptDispatched: failure?.promptDispatched ?? task.promptDispatched === true,
  };
};

/** `bind --session=` puts the task back in pending; that also retires its failure. */
export const returnToTodo = async (
  taskId: string,
  workspaceId: string | null,
  effects: Pick<HandoffEffects, 'release' | 'clearFailure'>,
): Promise<boolean> => {
  const released = await effects.release(taskId, workspaceId);
  if (released) await effects.clearFailure(taskId);
  return released;
};

/**
 * A task back in pending has been handed off or released elsewhere; an old
 * failure reason would describe an attempt nobody can act on.
 */
export const failuresToClear = (
  pending: TaskItem[],
  failures: ReadonlyMap<string, TaskFailure>,
): string[] => pending.filter((task) => failures.has(task.taskId)).map((task) => task.taskId);

export type HydratePlan = { retire: string[]; restore: string[] };

/**
 * Which stored failure records a fresh list should look up. One in a claimed or
 * running row is still actionable and comes back; one whose task is pending
 * describes an attempt that ended and must be retired. Each task is asked once
 * per panel session.
 */
export const hydratePlan = (
  view: Pick<TaskBuckets, 'pending' | 'claimed' | 'running'>,
  checked: ReadonlySet<string>,
): HydratePlan => ({
  retire: view.pending.filter((task) => !checked.has(task.taskId)).map((task) => task.taskId),
  restore: [...view.claimed, ...view.running]
    .filter((task) => !checked.has(task.taskId))
    .map((task) => task.taskId),
});
