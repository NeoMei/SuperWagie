// The platform cannot delete a task, so deleting one here only hides its row:
// the id lives in this browser's storage and the platform is never touched.
const STORAGE_KEY = 'oc.xuangene.dismissedTasks';
const MAX_DISMISSED = 500;

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cached: Set<string> = new Set();

const rawValue = (): string | null => {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
};

import { z } from 'zod';

// The stored shape, checked at the I/O boundary; anything else reads as empty.
const dismissedList = z.array(z.string());

const parse = (value: string | null): Set<string> => {
  if (!value) return new Set();
  try {
    const parsed = dismissedList.safeParse(JSON.parse(value));
    return new Set(parsed.success ? parsed.data : []);
  } catch {
    return new Set();
  }
};

/**
 * The current list, stable between reads so `useSyncExternalStore` does not
 * loop. The storage value is still compared first, so a cleared or rewritten
 * store is noticed.
 */
export const readDismissedTasks = (): Set<string> => {
  const value = rawValue();
  if (value !== cachedRaw) {
    cachedRaw = value;
    cached = parse(value);
  }
  return cached;
};

const write = (ids: Set<string>): void => {
  cached = ids;
  const value = JSON.stringify([...ids]);
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, value);
    cachedRaw = value;
  } catch {
    // Storage can be full or blocked; the in-memory list still applies.
  }
  for (const listener of listeners) listener();
};

/** Keeping the newest ids means a re-dismissed task stays while old ones fall off. */
const keepNewest = (ids: Set<string>): Set<string> => (
  ids.size <= MAX_DISMISSED ? ids : new Set([...ids].slice(ids.size - MAX_DISMISSED))
);

export const dismissXuangeneTask = (taskId: string): void => {
  const next = new Set(readDismissedTasks());
  // Deleting first moves an already-present id to the end, so it counts as recent.
  next.delete(taskId);
  next.add(taskId);
  write(keepNewest(next));
};

/** One write for the whole list: a task that came back is no longer deleted. */
export const restoreXuangeneTasks = (taskIds: Iterable<string>): void => {
  const next = new Set(readDismissedTasks());
  let changed = false;
  for (const taskId of taskIds) {
    if (next.delete(taskId)) changed = true;
  }
  if (!changed) return;
  write(next);
};

export const restoreXuangeneTask = (taskId: string): void => {
  restoreXuangeneTasks([taskId]);
};

export const subscribeXuangeneTasksDismissed = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export { STORAGE_KEY };
