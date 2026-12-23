// Event-loop client for the service's `/team/events` long poll. The cursor is
// memory only; events are already claimed by the daemon and go straight to the
// delivery worker. Busy, disabled and unavailable states only pace the next read.
import { jsonNumber, jsonRow, jsonText, type JsonRow } from '../shared/json.ts';
import { deliveryFromRow, type Delivery } from './deliveries.ts';

export const TEAM_EVENTS_WAIT_MS = 8_000;
export const DISABLED_RECHECK_MS = 30_000;
export const UNAVAILABLE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const BUSY_FALLBACK_MS = 2_000;

export type TeamEventsRead =
  | { kind: 'ok'; cursor: string | null; events: Delivery[]; retryAfterMs: number | null }
  | { kind: 'disabled' }
  | { kind: 'unavailable' };

export type TeamEventsEffects = {
  read: (cursor: string | null) => Promise<TeamEventsRead>;
  wake: (events: Delivery[]) => void | Promise<void>;
};

export type TeamEventsLoop = { step: () => Promise<number> };

const retryAfterOf = (row: JsonRow | null): number | null => {
  for (const value of [row?.retryAfterMs, row?.retry_after_ms]) {
    const number = jsonNumber(value);
    if (number !== null && number > 0) return Math.trunc(number);
  }
  return null;
};

const cursorOf = (row: JsonRow | null): string | null => {
  const text = jsonText(row?.cursor);
  if (text) return text;
  const number = jsonNumber(row?.cursor);
  return number === null ? null : String(number);
};

export const teamEventsFromReply = (reply: JsonRow | null, httpStatus?: number): TeamEventsRead => {
  if (httpStatus === 429) {
    const retryAfterMs = (reply ? retryAfterOf(reply) : null) ?? BUSY_FALLBACK_MS;
    return { kind: 'ok', cursor: reply ? cursorOf(reply) : null, events: [], retryAfterMs };
  }
  if (!reply) return { kind: 'unavailable' };
  const retryAfterMs = retryAfterOf(reply);
  if (reply.ok !== true) {
    if (jsonText(reply.code) === 'busy' || retryAfterMs !== null) {
      return { kind: 'ok', cursor: null, events: [], retryAfterMs: retryAfterMs ?? BUSY_FALLBACK_MS };
    }
    return { kind: 'unavailable' };
  }
  const state = jsonText(reply.state);
  if (state === 'disabled') return { kind: 'disabled' };
  if (state === 'unavailable') return { kind: 'unavailable' };
  if (state !== null && state !== 'ok') return { kind: 'unavailable' };
  if (!Array.isArray(reply.events)) {
    if (retryAfterMs !== null) return { kind: 'ok', cursor: cursorOf(reply), events: [], retryAfterMs };
    return { kind: 'unavailable' };
  }
  const events: Delivery[] = [];
  for (const raw of reply.events) {
    const delivery = deliveryFromRow(raw);
    if (delivery) events.push(delivery);
  }
  return { kind: 'ok', cursor: cursorOf(reply), events, retryAfterMs };
};

export const createTeamEventsLoop = (effects: TeamEventsEffects): TeamEventsLoop => {
  let cursor: string | null = null;
  let backoffIndex = 0;
  const nextUnavailableDelay = (): number => {
    const index = Math.min(backoffIndex, UNAVAILABLE_BACKOFF_MS.length - 1);
    return UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
  };
  return {
    step: async () => {
      let read: TeamEventsRead;
      try {
        read = await effects.read(cursor);
      } catch {
        read = { kind: 'unavailable' };
      }
      if (read.kind === 'disabled') {
        backoffIndex = 0;
        return DISABLED_RECHECK_MS;
      }
      if (read.kind === 'unavailable') {
        const delay = nextUnavailableDelay();
        backoffIndex += 1;
        return delay;
      }
      backoffIndex = 0;
      if (read.cursor !== null && read.cursor !== '') cursor = read.cursor;
      if (read.retryAfterMs !== null && read.retryAfterMs > 0) return Math.trunc(read.retryAfterMs);
      if (read.events.length > 0) {
        try {
          await effects.wake(read.events);
        } catch {
          // A failed wake must not stop the long poll; the next event or 12s poll retries work.
        }
      }
      return 0;
    },
  };
};
