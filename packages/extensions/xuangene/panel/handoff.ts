// Handoff pipeline. Claim happens on confirm, never when the dialog opens:
// opening is a read-only `task show` so several people can look at the same
// task without turning that into a race.
import type { StartSessionResult } from '@openchamber/sdk';

import { jsonNumber, jsonRow, jsonText, type JsonValue } from '../shared/json.ts';
import type { TaskFailure } from './failures.ts';
import { normalizeTaskItem, type TaskItem } from './tasks.ts';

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
  /** `unknown` still submits: the engine is the real check. `missing` blocks. */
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

export type HandoffError =
  | { kind: 'show-failed' }
  | { kind: 'claim-failed' }
  | { kind: 'conflict'; node: string | null }
  | { kind: 'create-failed'; failure: TaskFailure; released: boolean }
  | { kind: 'bind-failed'; failure: TaskFailure; sessionId: string };

export type HandoffPhase = 'loading' | 'shown' | 'claiming' | 'creating' | 'binding' | 'failed';

export type HandoffView = {
  phase: HandoffPhase;
  taskId: string;
  detail: HandoffDetail | null;
  error: HandoffError | null;
};

export const beginHandoff = (taskId: string): HandoffView => ({
  phase: 'loading',
  taskId,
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

export type HandoffEffects = {
  claim: (taskId: string) => Promise<{ ok: true } | { ok: false; conflict: { node: string | null } | null }>;
  create: (input: {
    taskId: string;
    detail: HandoffDetail;
    directory: string;
    model: string | null;
  }) => Promise<StartSessionResult>;
  bind: (input: {
    taskId: string;
    sessionId: string;
    directory: string;
    promptDispatched: boolean;
    rebind: boolean;
  }) => Promise<boolean>;
  release: (taskId: string) => Promise<boolean>;
  saveFailure: (taskId: string, failure: TaskFailure) => Promise<void>;
  clearFailure: (taskId: string) => Promise<void>;
  now: () => number;
  messages: { createFailed: string; modelNotApplied: string; bindFailed: string };
  onStep?: (phase: 'claiming' | 'creating' | 'binding') => void;
};

export type HandoffOutcome =
  | { ok: true; sessionId: string; directory: string }
  | { ok: false; error: HandoffError };

export const runHandoff = async (
  input: { taskId: string; detail: HandoffDetail; choice: HandoffChoice; alreadyClaimed?: boolean },
  effects: HandoffEffects,
): Promise<HandoffOutcome> => {
  const { taskId, choice } = input;
  const directory = choice.directory.trim();
  if (!input.alreadyClaimed) {
    effects.onStep?.('claiming');
    const claimed = await effects.claim(taskId);
    if (!claimed.ok) {
      return {
        ok: false,
        error: claimed.conflict ? { kind: 'conflict', node: claimed.conflict.node } : { kind: 'claim-failed' },
      };
    }
  }

  effects.onStep?.('creating');
  const started = await effects.create({ taskId, detail: input.detail, directory, model: choice.model });
  if (started.sessionId === null) {
    const modelFailed = started.failure === 'model-not-applied';
    const failure: TaskFailure = {
      code: started.failure,
      message: modelFailed ? effects.messages.modelNotApplied : effects.messages.createFailed,
      at: effects.now(),
    };
    // A create that cannot be released keeps its reason; a released task goes
    // back to pending, where an old reason would be about a different attempt.
    const released = await effects.release(taskId);
    if (released) await effects.clearFailure(taskId);
    else await effects.saveFailure(taskId, failure);
    return { ok: false, error: { kind: 'create-failed', failure, released } };
  }

  effects.onStep?.('binding');
  const sessionId = started.sessionId;
  const sessionDirectory = started.directory ?? directory;
  const bound = await effects.bind({
    taskId,
    sessionId,
    directory: sessionDirectory,
    promptDispatched: started.sent === 'sent',
    rebind: false,
  });
  if (!bound) {
    const failure: TaskFailure = {
      code: 'bind-failed',
      message: effects.messages.bindFailed,
      at: effects.now(),
      sessionId,
    };
    await effects.saveFailure(taskId, failure);
    return { ok: false, error: { kind: 'bind-failed', failure, sessionId } };
  }
  await effects.clearFailure(taskId);
  return { ok: true, sessionId, directory: sessionDirectory };
};

/** Retrying a bind for a session this panel already created. */
export const retryBind = async (
  input: { taskId: string; sessionId: string; directory: string; promptDispatched: boolean },
  effects: Pick<HandoffEffects, 'bind' | 'clearFailure'>,
): Promise<boolean> => {
  const bound = await effects.bind({ ...input, rebind: true });
  if (bound) await effects.clearFailure(input.taskId);
  return bound;
};

/** `bind --session=` puts the task back in pending; that also retires its failure. */
export const returnToTodo = async (
  taskId: string,
  effects: Pick<HandoffEffects, 'release' | 'clearFailure'>,
): Promise<boolean> => {
  const released = await effects.release(taskId);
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
