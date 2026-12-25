// Task-change long poll to the local daemon `/kf/task/events`. The daemon owns
// `taskSeq`; this client only reads `{seq}` and the service hub turns growth
// into a cache invalidation and a local wake-up for every waiting consumer.
import path from 'node:path';

import { jsonNumber, jsonRow, jsonText, parseJson, type JsonRow } from '../shared/json.ts';
import {
  parseLoopbackBase, readTeamEventsToken, teamEventsHttpRequest,
  type TeamEventsHttpReply, type TeamEventsRequest,
} from './teamEvents.ts';

export const TASK_EVENTS_DAEMON_MAX_WAIT_MS = 10_000;
export const TASK_EVENTS_DAEMON_WAIT_MS = 8_000;
export const TASK_EVENTS_SERVICE_MAX_WAIT_MS = 8_000;
export const TASK_EVENTS_SERVICE_DEFAULT_WAIT_MS = 8_000;
export const TASK_EVENTS_DISABLED_RECHECK_MS = 30_000;
export const TASK_EVENTS_UNAVAILABLE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const TASK_EVENTS_PATH = '/kf/task/events';
const TASK_EVENTS_TIMEOUT_EXTRA_MS = 2_500;
const BUSY_RETRY_MS = 2_000;
const BUSY_JITTER_MS = 3_000;

export type TaskEventsConfig =
  | { state: 'ok'; baseUrl: URL; tokenFile: string }
  | { state: 'disabled' | 'unavailable' };

export const interpretTaskEventsStatus = (status: JsonRow | null): TaskEventsConfig => {
  if (!status) return { state: 'disabled' };
  const payload = jsonRow(status.payload);
  const raw = jsonRow(status.task_events) ?? jsonRow(payload?.task_events);
  if (!raw) return { state: 'disabled' };
  const stateText = jsonText(raw.state);
  if (stateText === 'disabled') return { state: 'disabled' };
  if (stateText === 'unavailable') return { state: 'unavailable' };
  if (raw.enabled !== true) return { state: 'disabled' };
  if (stateText !== 'ok') return { state: 'unavailable' };
  const rawUrl = jsonText(raw.url)?.trim() ?? '';
  const tokenFile = jsonText(raw.token_file)?.trim() ?? '';
  const baseUrl = parseLoopbackBase(rawUrl);
  if (!baseUrl || !tokenFile || !path.isAbsolute(tokenFile)) return { state: 'unavailable' };
  return { state: 'ok', baseUrl, tokenFile };
};

export const clampDaemonWait = (raw: string | number | null | undefined): number => {
  if (raw === null || raw === undefined) return TASK_EVENTS_DAEMON_WAIT_MS;
  const text = String(raw).trim();
  if (!text) return TASK_EVENTS_DAEMON_WAIT_MS;
  const value = Number(text);
  if (!Number.isFinite(value)) return TASK_EVENTS_DAEMON_WAIT_MS;
  return Math.min(TASK_EVENTS_DAEMON_MAX_WAIT_MS, Math.max(0, Math.trunc(value)));
};

export const clampServiceWait = (raw: string | number | null | undefined): number => {
  if (raw === null || raw === undefined) return TASK_EVENTS_SERVICE_DEFAULT_WAIT_MS;
  const text = String(raw).trim();
  if (!text) return TASK_EVENTS_SERVICE_DEFAULT_WAIT_MS;
  const value = Number(text);
  if (!Number.isFinite(value)) return TASK_EVENTS_SERVICE_DEFAULT_WAIT_MS;
  return Math.min(TASK_EVENTS_SERVICE_MAX_WAIT_MS, Math.max(0, Math.trunc(value)));
};

export const parseTaskEventsAfter = (raw: string | null | undefined): number => {
  const text = raw?.trim() ?? '';
  const value = Number(text);
  if (!text || !Number.isFinite(value) || value < 0) return 0;
  return Math.trunc(value);
};

export type TaskEventsDaemonPoll =
  | { kind: 'ok'; seq: number }
  | { kind: 'retry'; retryAfterMs: number }
  | { kind: 'disabled' }
  | { kind: 'unavailable' };

export type TaskEventsDaemonDeps = {
  readStatus: () => Promise<JsonRow | null>;
  readToken?: (file: string) => Promise<string | null>;
  request?: TeamEventsRequest;
  random?: () => number;
};

export type TaskEventsDaemonClient = {
  poll: (input: { after: number | null; wait: number }) => Promise<TaskEventsDaemonPoll>;
};

const retryAfterOf = (body: string): number | null => {
  const row = jsonRow(parseJson(body));
  const reported = jsonNumber(row?.retry_after_ms);
  if (reported !== null && reported > 0) return Math.trunc(reported);
  return null;
};

const parseSeq = (body: string): number | null => {
  const row = jsonRow(parseJson(body));
  if (!row || row.ok !== true) return null;
  const seq = jsonNumber(row.seq);
  if (seq === null || !Number.isFinite(seq) || seq < 0) return null;
  return Math.trunc(seq);
};

export const createTaskEventsDaemonClient = (deps: TaskEventsDaemonDeps): TaskEventsDaemonClient => {
  const readToken = deps.readToken ?? readTeamEventsToken;
  const request = deps.request ?? teamEventsHttpRequest;
  const random = deps.random ?? Math.random;
  let cached: { baseUrl: URL; tokenFile: string } | null = null;

  const resolveConfig = async (refresh: boolean): Promise<TaskEventsConfig> => {
    if (!refresh && cached) return { state: 'ok', ...cached };
    let status: JsonRow | null;
    try {
      status = await deps.readStatus();
    } catch {
      status = null;
    }
    const config = interpretTaskEventsStatus(status);
    if (config.state !== 'ok') {
      cached = null;
      return config;
    }
    cached = { baseUrl: config.baseUrl, tokenFile: config.tokenFile };
    return config;
  };

  const tokenOf = async (file: string): Promise<string> => {
    try {
      return (await readToken(file))?.trim() ?? '';
    } catch {
      return '';
    }
  };

  const send = (
    baseUrl: URL,
    token: string,
    after: number | null,
    wait: number,
  ): Promise<TeamEventsHttpReply> => {
    const target = new URL(TASK_EVENTS_PATH, baseUrl);
    if (after !== null) target.searchParams.set('after', String(after));
    target.searchParams.set('wait', String(wait));
    return request(target, { Authorization: `Bearer ${token}`, Accept: 'application/json' }, wait + TASK_EVENTS_TIMEOUT_EXTRA_MS);
  };

  const sendSafely = async (
    baseUrl: URL,
    token: string,
    after: number | null,
    wait: number,
  ): Promise<TeamEventsHttpReply> => {
    try {
      return await send(baseUrl, token, after, wait);
    } catch {
      return { kind: 'network' };
    }
  };

  const poll: TaskEventsDaemonClient['poll'] = async ({ after, wait }) => {
    const boundedWait = clampDaemonWait(wait);
    const config = await resolveConfig(false);
    if (config.state !== 'ok') return { kind: config.state };
    const token = await tokenOf(config.tokenFile);
    if (!token) return { kind: 'unavailable' };

    let reply = await sendSafely(config.baseUrl, token, after, boundedWait);
    if (reply.kind === 'response' && reply.status === 401) {
      const refreshed = await resolveConfig(true);
      if (refreshed.state !== 'ok') return { kind: refreshed.state };
      const refreshedToken = await tokenOf(refreshed.tokenFile);
      if (!refreshedToken) {
        cached = null;
        return { kind: 'unavailable' };
      }
      reply = await sendSafely(refreshed.baseUrl, refreshedToken, after, boundedWait);
      if (reply.kind === 'response' && reply.status === 401) {
        cached = null;
        return { kind: 'unavailable' };
      }
    }

    if (reply.kind !== 'response') {
      cached = null;
      return { kind: 'unavailable' };
    }
    if (reply.status === 200) {
      const seq = parseSeq(reply.body);
      if (seq === null) {
        cached = null;
        return { kind: 'unavailable' };
      }
      return { kind: 'ok', seq };
    }
    if (reply.status === 429) {
      const jitter = Math.min(1, Math.max(0, random()));
      const retryAfterMs = retryAfterOf(reply.body) ?? BUSY_RETRY_MS + Math.floor(jitter * BUSY_JITTER_MS);
      return { kind: 'retry', retryAfterMs };
    }
    cached = null;
    return { kind: 'unavailable' };
  };

  return { poll };
};

export type TaskEventsServiceReply = { ok: true; seq: number } | { ok: true; disabled: true };
export type TaskEventsHubState = 'starting' | 'ok' | 'disabled' | 'unavailable';

type HubWaiter = {
  after: number;
  resolve: (reply: TaskEventsServiceReply) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type TaskEventsHub = {
  state: () => TaskEventsHubState;
  wait: (after: number, waitMs: number) => Promise<TaskEventsServiceReply>;
  apply: (outcome: TaskEventsDaemonPoll) => void;
  stop: () => void;
};

export const createTaskEventsHub = (effects: { invalidate: () => void }): TaskEventsHub => {
  let state: TaskEventsHubState = 'starting';
  let seq = 0;
  let daemonSeq: number | null = null;
  const waiters = new Set<HubWaiter>();

  const settle = (waiter: HubWaiter, reply: TaskEventsServiceReply): void => {
    clearTimeout(waiter.timer);
    waiters.delete(waiter);
    waiter.resolve(reply);
  };

  const settleAll = (reply: TaskEventsServiceReply): void => {
    for (const waiter of [...waiters]) settle(waiter, reply);
  };

  const settleReady = (): void => {
    for (const waiter of [...waiters]) {
      if (seq > waiter.after) settle(waiter, { ok: true, seq });
    }
  };

  return {
    state: () => state,
    wait: (after, waitMs) => {
      if (state !== 'ok') return Promise.resolve({ ok: true, disabled: true });
      if (seq > after) return Promise.resolve({ ok: true, seq });
      return new Promise((resolve) => {
        const waiter: HubWaiter = {
          after,
          resolve,
          timer: setTimeout(() => settle(waiter, { ok: true, seq }), waitMs),
        };
        waiters.add(waiter);
      });
    },
    apply: (outcome) => {
      if (outcome.kind === 'disabled' || outcome.kind === 'unavailable') {
        state = outcome.kind;
        settleAll({ ok: true, disabled: true });
        return;
      }
      if (outcome.kind === 'retry') return;
      if (state !== 'ok') {
        state = 'ok';
        daemonSeq = outcome.seq;
        return;
      }
      if (daemonSeq === null) {
        daemonSeq = outcome.seq;
        return;
      }
      if (outcome.seq > daemonSeq) {
        daemonSeq = outcome.seq;
        // Consumers must never see the new local sequence before the stale
        // cached task list has been dropped.
        effects.invalidate();
        seq += 1;
        settleReady();
        return;
      }
      if (outcome.seq < daemonSeq) daemonSeq = outcome.seq;
    },
    stop: () => {
      state = 'disabled';
      settleAll({ ok: true, disabled: true });
    },
  };
};

export type TaskEventsLoop = { step: () => Promise<number> };

export const createTaskEventsLoop = (effects: {
  client: TaskEventsDaemonClient;
  hub: TaskEventsHub;
}): TaskEventsLoop => {
  let after: number | null = null;
  let backoffIndex = 0;
  const nextUnavailableDelay = (): number => {
    const index = Math.min(backoffIndex, TASK_EVENTS_UNAVAILABLE_BACKOFF_MS.length - 1);
    return TASK_EVENTS_UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
  };
  return {
    step: async () => {
      let outcome: TaskEventsDaemonPoll;
      try {
        outcome = await effects.client.poll({
          after,
          // The very first read only establishes the daemon baseline; waiting
          // for an event there would stall the first service request.
          wait: after === null ? 0 : TASK_EVENTS_DAEMON_WAIT_MS,
        });
      } catch {
        outcome = { kind: 'unavailable' };
      }
      if (outcome.kind === 'disabled') {
        backoffIndex = 0;
        effects.hub.apply(outcome);
        return TASK_EVENTS_DISABLED_RECHECK_MS;
      }
      if (outcome.kind === 'unavailable') {
        const delay = nextUnavailableDelay();
        backoffIndex += 1;
        effects.hub.apply(outcome);
        return delay;
      }
      if (outcome.kind === 'retry') {
        backoffIndex = 0;
        return outcome.retryAfterMs;
      }
      backoffIndex = 0;
      after = outcome.seq;
      effects.hub.apply(outcome);
      return 0;
    },
  };
};
