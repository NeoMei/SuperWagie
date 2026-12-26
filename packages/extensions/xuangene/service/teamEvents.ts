// Local daemon long-poll client. The daemon owns claiming; this module only
// discovers the loopback endpoint, reads its private token file, and relays the
// delivery items it returns. Tokens stay in memory and request headers only.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { jsonNumber, jsonRow, jsonText, parseJson, type JsonRow } from '../shared/json.ts';
import type { ManagedBy, RunResult } from './cli.ts';

export const TEAM_EVENTS_MAX_WAIT_MS = 10_000;
export const TEAM_EVENTS_DEFAULT_WAIT_MS = 10_000;
const TEAM_EVENTS_PATH = '/kf/team/events';
const TEAM_EVENTS_TIMEOUT_EXTRA_MS = 2_500;
const STATUS_TIMEOUT_MS = 3_000;
const BUSY_RETRY_MS = 2_000;
const BUSY_JITTER_MS = 3_000;

export type TeamEventsState = 'ok' | 'disabled' | 'unavailable';

export type TeamEventsDelivery = {
  messageId: string;
  workspaceId: string;
  leaseToken: string;
  sessionId: string | null;
  injectText: string | null;
};

export type TeamEventsReplyBody = JsonRow & {
  ok: true;
  cursor: string | null;
  events: TeamEventsDelivery[];
  state: TeamEventsState;
  retryAfterMs?: number;
};

export type TeamEventsPollOutcome = { busy: true } | { busy: false; body: TeamEventsReplyBody };

export type TeamEventsHttpReply =
  | { kind: 'response'; status: number; headers: Record<string, string | string[] | undefined>; body: string }
  | { kind: 'timeout' }
  | { kind: 'network' };

export type TeamEventsRequest = (
  url: URL,
  headers: Record<string, string>,
  timeoutMs: number,
) => Promise<TeamEventsHttpReply>;

export type TeamEventsDeps = {
  readStatus: () => Promise<JsonRow | null>;
  readToken?: (file: string) => Promise<string | null>;
  request?: TeamEventsRequest;
  random?: () => number;
};

export type TeamEventsClientOptions = {
  statusKey?: 'team_events' | 'group_events';
  path?: string;
};

export type TeamEventsClient = {
  poll: (input: { after: string | null; wait: number }) => Promise<TeamEventsPollOutcome>;
};

export type TeamEventsConfig =
  | { state: 'ok'; baseUrl: URL; tokenFile: string }
  | { state: 'disabled' | 'unavailable' };

export const clampWait = (raw: string | number | null | undefined): number => {
  if (raw === null || raw === undefined) return TEAM_EVENTS_DEFAULT_WAIT_MS;
  const text = String(raw).trim();
  if (!text) return TEAM_EVENTS_DEFAULT_WAIT_MS;
  const value = Number(text);
  if (!Number.isFinite(value)) return TEAM_EVENTS_DEFAULT_WAIT_MS;
  return Math.min(TEAM_EVENTS_MAX_WAIT_MS, Math.max(0, Math.trunc(value)));
};

const loopbackHost = (hostname: string): boolean => (
  hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'
);

export const parseLoopbackBase = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:') return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (!loopbackHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
};

export const interpretTeamEventsStatus = (
  status: JsonRow | null,
  key: 'team_events' | 'group_events' = 'team_events',
): TeamEventsConfig => {
  if (!status) return { state: 'disabled' };
  const payload = jsonRow(status.payload);
  const raw = jsonRow(status[key]) ?? jsonRow(payload?.[key]);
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

export const readTeamEventsToken = async (file: string): Promise<string | null> => {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const token = raw.replace(/^\uFEFF/, '').trim();
    return token || null;
  } catch {
    return null;
  }
};

export const teamEventsHttpRequest: TeamEventsRequest = (url, headers, timeoutMs) => new Promise((resolve) => {
  let settled = false;
  const finish = (reply: TeamEventsHttpReply): void => {
    if (settled) return;
    settled = true;
    resolve(reply);
  };
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const req = http.request({
    hostname,
    port: url.port || 80,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    headers,
    // Explicitly no agent and no proxy: the endpoint is loopback only.
    agent: false,
  }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk) => {
      // SAFETY: IncomingMessage without setEncoding yields Buffers.
      chunks.push(chunk as Buffer);
    });
    res.on('end', () => {
      finish({
        kind: 'response',
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
    });
    res.on('error', () => finish({ kind: 'network' }));
  });
  req.setTimeout(timeoutMs, () => {
    req.destroy();
    finish({ kind: 'timeout' });
  });
  req.on('error', () => finish({ kind: 'network' }));
  req.end();
});

export type DaemonStatusDeps = {
  resolveBinary: () => string | null;
  managedByOf: (binary: string) => Promise<ManagedBy>;
  runCli: (binary: string, args: string[], timeoutMs: number, managedBy: ManagedBy) => Promise<RunResult>;
};

export const readDaemonStatus = async (deps: DaemonStatusDeps): Promise<JsonRow | null> => {
  const binary = deps.resolveBinary();
  if (!binary) return null;
  try {
    const managedBy = await deps.managedByOf(binary);
    const run = await deps.runCli(binary, ['daemon', 'status', '--output', 'json'], STATUS_TIMEOUT_MS, managedBy);
    if (run.timedOut || run.code !== 0) return null;
    return jsonRow(parseJson(run.stdout));
  } catch {
    return null;
  }
};

const parseTeamEventsBody = (body: string): { cursor: string; events: TeamEventsDelivery[] } | null => {
  const row = jsonRow(parseJson(body));
  if (!row || !Array.isArray(row.events)) return null;
  const cursorNumber = jsonNumber(row.cursor);
  const cursor = jsonText(row.cursor) ?? (cursorNumber === null ? null : String(cursorNumber));
  if (!cursor) return null;
  const events: TeamEventsDelivery[] = [];
  for (const raw of row.events) {
    const item = jsonRow(raw);
    const messageId = jsonText(item?.messageId)?.trim() ?? '';
    const workspaceId = jsonText(item?.workspaceId)?.trim() ?? '';
    const leaseToken = jsonText(item?.leaseToken)?.trim() ?? '';
    if (!messageId || !workspaceId || !leaseToken) continue;
    const sessionId = jsonText(item?.sessionId)?.trim() || null;
    const injectText = jsonText(item?.injectText) || null;
    events.push({ messageId, workspaceId, leaseToken, sessionId, injectText });
  }
  return { cursor, events };
};

const retryAfterOf = (body: string): number | null => {
  const row = jsonRow(parseJson(body));
  const reported = jsonNumber(row?.retry_after_ms);
  if (reported !== null && reported > 0) return Math.trunc(reported);
  return null;
};

const stateBody = (state: TeamEventsState, cursor: string | null): TeamEventsReplyBody => ({
  ok: true, cursor, events: [], state,
});

export const createTeamEventsClient = (
  deps: TeamEventsDeps,
  options: TeamEventsClientOptions = {},
): TeamEventsClient => {
  const readToken = deps.readToken ?? readTeamEventsToken;
  const request = deps.request ?? teamEventsHttpRequest;
  const random = deps.random ?? Math.random;
  const statusKey = options.statusKey ?? 'team_events';
  const eventsPath = options.path ?? TEAM_EVENTS_PATH;
  let cached: { baseUrl: URL; tokenFile: string } | null = null;
  let inFlight = false;

  const resolveConfig = async (refresh: boolean): Promise<TeamEventsConfig> => {
    if (!refresh && cached) return { state: 'ok', ...cached };
    let status: JsonRow | null;
    try {
      status = await deps.readStatus();
    } catch {
      status = null;
    }
    const config = interpretTeamEventsStatus(status, statusKey);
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
    after: string | null,
    wait: number,
  ): Promise<TeamEventsHttpReply> => {
    const target = new URL(eventsPath, baseUrl);
    if (after !== null && after !== '') target.searchParams.set('after', after);
    target.searchParams.set('wait', String(wait));
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    return request(target, headers, wait + TEAM_EVENTS_TIMEOUT_EXTRA_MS);
  };

  const sendSafely = async (
    baseUrl: URL,
    token: string,
    after: string | null,
    wait: number,
  ): Promise<TeamEventsHttpReply> => {
    try {
      return await send(baseUrl, token, after, wait);
    } catch {
      return { kind: 'network' };
    }
  };

  const poll: TeamEventsClient['poll'] = async ({ after, wait }) => {
    if (inFlight) return { busy: true };
    inFlight = true;
    try {
      const cursor = after ?? null;
      const boundedWait = clampWait(wait);
      const config = await resolveConfig(false);
      if (config.state !== 'ok') return { busy: false, body: stateBody(config.state, cursor) };
      const token = await tokenOf(config.tokenFile);
      if (!token) return { busy: false, body: stateBody('unavailable', cursor) };

      let reply = await sendSafely(config.baseUrl, token, cursor, boundedWait);
      if (reply.kind === 'response' && reply.status === 401) {
        const refreshed = await resolveConfig(true);
        if (refreshed.state !== 'ok') {
          return { busy: false, body: stateBody(refreshed.state, cursor) };
        }
        const refreshedToken = await tokenOf(refreshed.tokenFile);
        if (!refreshedToken) {
          cached = null;
          return { busy: false, body: stateBody('unavailable', cursor) };
        }
        reply = await sendSafely(refreshed.baseUrl, refreshedToken, cursor, boundedWait);
        if (reply.kind === 'response' && reply.status === 401) {
          cached = null;
          return { busy: false, body: stateBody('unavailable', cursor) };
        }
      }

      if (reply.kind !== 'response') {
        cached = null;
        return { busy: false, body: stateBody('unavailable', cursor) };
      }
      if (reply.status === 200) {
        const parsed = parseTeamEventsBody(reply.body);
        if (!parsed) {
          cached = null;
          return { busy: false, body: stateBody('unavailable', cursor) };
        }
        return {
          busy: false,
          body: { ok: true, cursor: parsed.cursor, events: parsed.events, state: 'ok' },
        };
      }
      if (reply.status === 429) {
        const jitter = Math.min(1, Math.max(0, random()));
        const retryAfterMs = retryAfterOf(reply.body) ?? BUSY_RETRY_MS + Math.floor(jitter * BUSY_JITTER_MS);
        return {
          busy: false,
          body: { ok: true, cursor, events: [], state: 'ok', retryAfterMs },
        };
      }
      cached = null;
      return { busy: false, body: stateBody('unavailable', cursor) };
    } finally {
      inFlight = false;
    }
  };

  return { poll };
};
