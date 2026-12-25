// Long poll for the service's local `/task/events` bridge. The signal carries
// no task content: a sequence change debounces into one `autoResume` pass, and
// the 30s poll stays the fallback. Disabled/unavailable states only pace the
// next read.
import { jsonNumber, jsonRow, jsonText, type JsonRow } from '../shared/json.ts';

export const TASK_EVENTS_WAIT_MS = 8_000;
export const TASK_EVENTS_DEBOUNCE_MS = 250;
export const TASK_EVENTS_DISABLED_RECHECK_MS = 30_000;
export const TASK_EVENTS_UNAVAILABLE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const BUSY_FALLBACK_MS = 2_000;

export type TaskEventsRead =
  | { kind: 'ok'; seq: number | null; retryAfterMs: number | null }
  | { kind: 'disabled' }
  | { kind: 'unavailable' };

export type TaskEventsEffects = {
  read: (after: number | null) => Promise<TaskEventsRead>;
  wake: () => void | Promise<void>;
  schedule?: (callback: () => void, delay: number) => () => void;
};

export type TaskEventsLoop = {
  step: () => Promise<number>;
  stop: () => void;
};

const retryAfterOf = (row: JsonRow | null): number | null => {
  for (const value of [row?.retryAfterMs, row?.retry_after_ms]) {
    const number = jsonNumber(value);
    if (number !== null && number > 0) return Math.trunc(number);
  }
  return null;
};

export const taskEventsFromReply = (reply: JsonRow | null, httpStatus?: number): TaskEventsRead => {
  if (httpStatus === 429) {
    return { kind: 'ok', seq: null, retryAfterMs: (reply ? retryAfterOf(reply) : null) ?? BUSY_FALLBACK_MS };
  }
  if (!reply) return { kind: 'unavailable' };
  const retryAfterMs = retryAfterOf(reply);
  if (reply.ok !== true) {
    if (jsonText(reply.code) === 'busy' || retryAfterMs !== null) {
      return { kind: 'ok', seq: null, retryAfterMs: retryAfterMs ?? BUSY_FALLBACK_MS };
    }
    return { kind: 'unavailable' };
  }
  if (reply.disabled === true || jsonText(reply.state) === 'disabled') return { kind: 'disabled' };
  if (jsonText(reply.state) === 'unavailable') return { kind: 'unavailable' };
  const seq = jsonNumber(reply.seq);
  if (seq === null || !Number.isFinite(seq) || seq < 0) return { kind: 'unavailable' };
  return { kind: 'ok', seq: Math.trunc(seq), retryAfterMs };
};

const defaultSchedule = (callback: () => void, delay: number): (() => void) => {
  const handle = setTimeout(callback, delay);
  return () => clearTimeout(handle);
};

export const createTaskEventsLoop = (effects: TaskEventsEffects): TaskEventsLoop => {
  let after: number | null = null;
  let backoffIndex = 0;
  let stopped = false;
  let wakeCancel: (() => void) | null = null;
  const schedule = effects.schedule ?? defaultSchedule;

  const nextUnavailableDelay = (): number => {
    const index = Math.min(backoffIndex, TASK_EVENTS_UNAVAILABLE_BACKOFF_MS.length - 1);
    return TASK_EVENTS_UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
  };

  const signalWake = (): void => {
    if (stopped || wakeCancel !== null) return;
    wakeCancel = schedule(() => {
      wakeCancel = null;
      if (stopped) return;
      try {
        void Promise.resolve(effects.wake()).catch(() => {});
      } catch {
        // The next signal or the 30s poll retries resume work.
      }
    }, TASK_EVENTS_DEBOUNCE_MS);
  };

  return {
    step: async () => {
      if (stopped) return 30_000;
      let read: TaskEventsRead;
      try {
        read = await effects.read(after);
      } catch {
        read = { kind: 'unavailable' };
      }
      if (stopped) return 30_000;
      if (read.kind === 'disabled') {
        backoffIndex = 0;
        return TASK_EVENTS_DISABLED_RECHECK_MS;
      }
      if (read.kind === 'unavailable') {
        const delay = nextUnavailableDelay();
        backoffIndex += 1;
        return delay;
      }
      backoffIndex = 0;
      if (read.retryAfterMs !== null && read.retryAfterMs > 0) return Math.trunc(read.retryAfterMs);
      if (read.seq !== null) {
        const changed = after === null ? read.seq > 0 : read.seq !== after;
        after = read.seq;
        if (changed) signalWake();
      }
      return 0;
    },
    stop: () => {
      stopped = true;
      if (wakeCancel !== null) {
        wakeCancel();
        wakeCancel = null;
      }
    },
  };
};
