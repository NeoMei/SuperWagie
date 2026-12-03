import type { GuestStorageOptions, JsonValue } from '@openchamber/sdk';

import { jsonNumber, jsonRow, jsonText } from '../shared/json.ts';

/** What the task panel remembers about a handoff that failed. */
export type TaskFailure = {
  code: string;
  message: string;
  at: number;
  /** Set only for `bind-failed`: the session this panel already created. */
  sessionId?: string;
  /** Also only for `bind-failed`: the bind arguments, since the server has none yet. */
  directory?: string;
  promptDispatched?: boolean;
};

export type FailureStorage = {
  get: (key: string, options?: GuestStorageOptions) => Promise<JsonValue | undefined>;
  set: (key: string, value: JsonValue, options?: GuestStorageOptions) => Promise<void>;
  delete: (key: string, options?: GuestStorageOptions) => Promise<void>;
};

export const failureKey = (taskId: string): string => `fail:${taskId}`;

/** Longest message kept; one record stays far below the host's 64 KiB value ceiling. */
export const FAILURE_MESSAGE_MAX = 2000;

const DEVICE = { scope: 'device' } as const;

const parseFailure = (value: JsonValue | undefined): TaskFailure | null => {
  const row = jsonRow(value);
  if (row === null) return null;
  const code = jsonText(row.code);
  const message = jsonText(row.message);
  const at = jsonNumber(row.at);
  if (code === null || message === null || at === null) return null;
  const failure: TaskFailure = { code, message, at };
  const sessionId = jsonText(row.sessionId);
  if (sessionId !== null) failure.sessionId = sessionId;
  const directory = jsonText(row.directory);
  if (directory !== null) failure.directory = directory;
  if (row.promptDispatched === true || row.promptDispatched === false) {
    failure.promptDispatched = row.promptDispatched;
  }
  return failure;
};

/**
 * Failure reasons are panel state: the guest's device storage holds them across
 * panel reloads, and this panel session's memory is authoritative once written.
 * A host without device storage, or a full namespace, keeps working in memory.
 */
export const createFailureStore = (storage: FailureStorage) => {
  const memory = new Map<string, TaskFailure>();
  // A cleared task stays cleared for this panel session even when the delete
  // failed; otherwise the next read would bring the old reason back.
  const cleared = new Set<string>();

  return {
    async read(taskId: string): Promise<TaskFailure | null> {
      if (cleared.has(taskId)) return null;
      const cached = memory.get(taskId);
      if (cached) return cached;
      try {
        const stored = await storage.get(failureKey(taskId), DEVICE);
        const failure = parseFailure(stored);
        if (failure) {
          memory.set(taskId, failure);
          return failure;
        }
      } catch {
        // Device storage is optional; an unreachable store reads as none.
      }
      return null;
    },

    async write(taskId: string, failure: TaskFailure): Promise<void> {
      const record: TaskFailure = { ...failure, message: failure.message.slice(0, FAILURE_MESSAGE_MAX) };
      cleared.delete(taskId);
      memory.set(taskId, record);
      try {
        await storage.set(failureKey(taskId), record, DEVICE);
      } catch {
        // The in-memory copy is enough for this session.
      }
    },

    async clear(taskId: string): Promise<void> {
      cleared.add(taskId);
      memory.delete(taskId);
      try {
        await storage.delete(failureKey(taskId), DEVICE);
      } catch {
        // The tombstone keeps it hidden here; a reload sees whatever the store has.
      }
    },
  };
};
