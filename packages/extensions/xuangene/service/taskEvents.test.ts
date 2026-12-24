import { describe, expect, test } from 'bun:test';
import path from 'node:path';

import { jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import {
  clampDaemonWait, clampServiceWait, createTaskEventsDaemonClient, createTaskEventsHub, createTaskEventsLoop,
  interpretTaskEventsStatus, parseTaskEventsAfter, TASK_EVENTS_DISABLED_RECHECK_MS,
  TASK_EVENTS_DAEMON_WAIT_MS, TASK_EVENTS_SERVICE_MAX_WAIT_MS, TASK_EVENTS_UNAVAILABLE_BACKOFF_MS,
  type TaskEventsDaemonPoll,
} from './taskEvents.ts';
import type { TeamEventsHttpReply, TeamEventsRequest } from './teamEvents.ts';
import { createTaskReplyCache } from './tasks.ts';

const TOKEN_FILE = path.resolve('task-events.token');
const SECRET = 'task-events-secret-token-value-1234567890';

const statusOf = (taskEvents: JsonRow | null = {
  enabled: true,
  state: 'ok',
  url: 'http://127.0.0.1:19514',
  token_file: TOKEN_FILE,
}): JsonRow => (taskEvents === null ? {} : { task_events: taskEvents });
const okStatus = statusOf();

const jsonResponse = (status: number, body: JsonValue): TeamEventsHttpReply => ({
  kind: 'response',
  status,
  headers: {},
  body: jsonText(body) ?? JSON.stringify(body),
});

const makeClient = (options: {
  readStatus?: () => Promise<JsonRow | null>;
  readToken?: (file: string) => Promise<string | null>;
  request?: TeamEventsRequest;
  random?: () => number;
} = {}) => {
  const requests: { url: URL; headers: Record<string, string>; timeoutMs: number }[] = [];
  const request: TeamEventsRequest = async (url, headers, timeoutMs) => {
    requests.push({ url, headers, timeoutMs });
    if (options.request) return options.request(url, headers, timeoutMs);
    return jsonResponse(200, { ok: true, seq: 0 });
  };
  const client = createTaskEventsDaemonClient({
    readStatus: options.readStatus ?? (async () => okStatus),
    readToken: options.readToken ?? (async () => SECRET),
    request,
    random: options.random,
  });
  return { client, requests };
};

describe('interpretTaskEventsStatus / clamps', () => {
  test('ok 解析回环 base 与绝对 token_file；缺失/enabled:false 为 disabled', () => {
    expect(interpretTaskEventsStatus(statusOf())).toEqual({
      state: 'ok',
      baseUrl: new URL('http://127.0.0.1:19514'),
      tokenFile: TOKEN_FILE,
    });
    expect(interpretTaskEventsStatus({ payload: { task_events: { enabled: true, state: 'ok', url: 'http://localhost:19514', token_file: TOKEN_FILE } } }))
      .toMatchObject({ state: 'ok' });
    for (const status of [null, {}, statusOf(null), statusOf({ enabled: false, state: 'disabled' })]) {
      expect(interpretTaskEventsStatus(status)).toEqual({ state: 'disabled' });
    }
  });

  test('state:unavailable 优先级高于 enabled；坏 url/相对 token_file 为 unavailable', () => {
    expect(interpretTaskEventsStatus(statusOf({ enabled: true, state: 'unavailable' }))).toEqual({ state: 'unavailable' });
    expect(interpretTaskEventsStatus(statusOf({ enabled: false, state: 'unavailable' }))).toEqual({ state: 'unavailable' });
    for (const bad of [
      { enabled: true, state: 'ok', url: 'http://10.0.0.2:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'https://127.0.0.1:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514', token_file: 'task-events.token' },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514' },
    ]) {
      expect(interpretTaskEventsStatus(statusOf(bad))).toEqual({ state: 'unavailable' });
    }
  });

  test('wait 夹取与 after 解析', () => {
    expect(clampDaemonWait(null)).toBe(TASK_EVENTS_DAEMON_WAIT_MS);
    expect(clampDaemonWait('abc')).toBe(TASK_EVENTS_DAEMON_WAIT_MS);
    expect(clampDaemonWait('8000')).toBe(8000);
    expect(clampDaemonWait('-1')).toBe(0);
    expect(clampDaemonWait('99999')).toBe(10_000);

    expect(clampServiceWait(null)).toBe(8000);
    expect(clampServiceWait('abc')).toBe(8000);
    expect(clampServiceWait('-5')).toBe(0);
    expect(clampServiceWait('99999')).toBe(TASK_EVENTS_SERVICE_MAX_WAIT_MS);

    expect(parseTaskEventsAfter(null)).toBe(0);
    expect(parseTaskEventsAfter('')).toBe(0);
    expect(parseTaskEventsAfter('abc')).toBe(0);
    expect(parseTaskEventsAfter('-2')).toBe(0);
    expect(parseTaskEventsAfter('17.9')).toBe(17);
  });
});

describe('createTaskEventsDaemonClient', () => {
  test('请求形态：base 拼 /kf/task/events、首请求无 after、次请求带 after、Bearer、超时 wait+2500', async () => {
    const { client, requests } = makeClient();
    expect(await client.poll({ after: null, wait: 8000 })).toEqual({ kind: 'ok', seq: 0 });
    expect(await client.poll({ after: 4, wait: 99999 })).toEqual({ kind: 'ok', seq: 0 });
    expect(requests[0]?.url.pathname).toBe('/kf/task/events');
    expect(requests[0]?.url.searchParams.has('after')).toBe(false);
    expect(requests[0]?.url.searchParams.get('wait')).toBe('8000');
    expect(requests[0]?.timeoutMs).toBe(8000 + 2500);
    expect(requests[0]?.headers).toEqual({ Authorization: `Bearer ${SECRET}`, Accept: 'application/json' });
    expect(requests[0]?.headers.Origin).toBeUndefined();
    expect(requests[1]?.url.searchParams.get('after')).toBe('4');
    expect(requests[1]?.url.searchParams.get('wait')).toBe('10000');
    expect(requests[1]?.timeoutMs).toBe(10000 + 2500);
  });

  test('url 带 base 路径仍按 /kf/task/events 拼接；200 解析 seq；畸形/缺 ok 不可用', async () => {
    const seen: string[] = [];
    let replies: TeamEventsHttpReply[] = [
      jsonResponse(200, { ok: true, seq: 7 }),
      jsonResponse(200, { ok: true }),
      jsonResponse(200, { ok: true, seq: -1 }),
      jsonResponse(200, { ok: true, seq: '3' }),
      jsonResponse(200, 'not json'),
    ];
    const { client } = makeClient({
      readStatus: async () => statusOf({ enabled: true, state: 'ok', url: 'http://127.0.0.1:19514/base/path', token_file: TOKEN_FILE }),
      request: async (url) => {
        seen.push(url.pathname);
        return replies.shift() ?? jsonResponse(200, { ok: true, seq: 1 });
      },
    });
    expect(await client.poll({ after: null, wait: 0 })).toEqual({ kind: 'ok', seq: 7 });
    for (let index = 0; index < 4; index += 1) {
      expect(await client.poll({ after: null, wait: 0 })).toEqual({ kind: 'unavailable' });
    }
    expect(seen.every((pathname) => pathname === '/kf/task/events')).toBe(true);
  });

  test('429 透传 retry_after_ms；缺省 2–5s 抖动；不自动重试', async () => {
    for (const [value, expected] of [[0, 2000], [0.5, 3500], [1, 5000]] as const) {
      const { client, requests } = makeClient({
        request: async () => jsonResponse(429, { ok: false, code: 'busy' }),
        random: () => value,
      });
      expect(await client.poll({ after: null, wait: 100 })).toEqual({ kind: 'retry', retryAfterMs: expected });
      expect(requests).toHaveLength(1);
    }
    const explicit = makeClient({ request: async () => jsonResponse(429, { retry_after_ms: 1234 }) });
    expect(await explicit.client.poll({ after: null, wait: 100 })).toEqual({ kind: 'retry', retryAfterMs: 1234 });
  });

  test('401 重读 status+token 仅重试一次；成功返回 seq，响应无 token', async () => {
    let statusCalls = 0;
    const tokens = ['old-token-value', 'new-token-value'];
    let tokenIndex = 0;
    const auth: string[] = [];
    let requests = 0;
    const { client } = makeClient({
      readStatus: async () => { statusCalls += 1; return okStatus; },
      readToken: async () => tokens[tokenIndex++] ?? null,
      request: async (_url, headers) => {
        auth.push(headers.Authorization ?? '');
        requests += 1;
        return requests === 1 ? jsonResponse(401, { ok: false, code: 'unauthorized' }) : jsonResponse(200, { ok: true, seq: 9 });
      },
    });
    const result = await client.poll({ after: null, wait: 100 });
    expect(result).toEqual({ kind: 'ok', seq: 9 });
    expect(statusCalls).toBe(2);
    expect(auth).toEqual(['Bearer old-token-value', 'Bearer new-token-value']);
    const text = JSON.stringify(result);
    expect(text).not.toContain('old-token-value');
    expect(text).not.toContain('new-token-value');
  });

  test('401 重读后 disabled → disabled；仍 401/无 token → unavailable，不泄露 token', async () => {
    let statusCalls = 0;
    const disabled = makeClient({
      readStatus: async () => {
        statusCalls += 1;
        return statusCalls === 1 ? okStatus : statusOf({ enabled: false, state: 'disabled' });
      },
      request: async () => jsonResponse(401, { ok: false }),
    });
    expect(await disabled.client.poll({ after: null, wait: 100 })).toEqual({ kind: 'disabled' });
    expect(statusCalls).toBe(2);

    const stillDenied = makeClient({
      readStatus: async () => okStatus,
      readToken: async () => 'super-secret-token',
      request: async () => jsonResponse(401, { ok: false }),
    });
    const denied = await stillDenied.client.poll({ after: null, wait: 100 });
    expect(denied).toEqual({ kind: 'unavailable' });
    expect(stillDenied.requests).toHaveLength(2);
    expect(JSON.stringify(denied)).not.toContain('super-secret-token');

    const noToken = makeClient({ readToken: async () => '  ' });
    expect(await noToken.client.poll({ after: null, wait: 100 })).toEqual({ kind: 'unavailable' });
    expect(noToken.requests).toEqual([]);
  });

  test('disabled/unavailable/无 token 不请求；网络失败清缓存并 unavailable', async () => {
    const cases: Array<{ status: JsonRow | null; expected: 'disabled' | 'unavailable' }> = [
      { status: null, expected: 'disabled' },
      { status: statusOf({ enabled: false, state: 'disabled' }), expected: 'disabled' },
      { status: statusOf({ enabled: true, state: 'unavailable' }), expected: 'unavailable' },
    ];
    for (const entry of cases) {
      const { client, requests } = makeClient({ readStatus: async () => entry.status });
      expect(await client.poll({ after: null, wait: 0 })).toEqual({ kind: entry.expected });
      expect(requests).toEqual([]);
    }
    let calls = 0;
    const { client, requests } = makeClient({
      request: async () => {
        calls += 1;
        return calls === 1 ? { kind: 'network' } : jsonResponse(200, { ok: true, seq: 2 });
      },
    });
    expect(await client.poll({ after: null, wait: 0 })).toEqual({ kind: 'unavailable' });
    expect(await client.poll({ after: null, wait: 0 })).toEqual({ kind: 'ok', seq: 2 });
    expect(requests).toHaveLength(2);
  });
});

describe('createTaskEventsHub / createTaskEventsLoop', () => {
  test('多并发等待者：seq 增长同时唤醒，after 已达新 seq 立即返回，未达等待超时', async () => {
    const hub = createTaskEventsHub({ invalidate: () => {} });
    hub.apply({ kind: 'ok', seq: 10 });
    expect(hub.state()).toBe('ok');

    const timeout = hub.wait(1, 20);
    const waiting = [hub.wait(0, 500), hub.wait(0, 500)];
    hub.apply({ kind: 'ok', seq: 11 });
    expect(await Promise.all(waiting)).toEqual([{ ok: true, seq: 1 }, { ok: true, seq: 1 }]);
    expect(await hub.wait(0, 500)).toEqual({ ok: true, seq: 1 });
    expect(await timeout).toEqual({ ok: true, seq: 1 });

    const future = hub.wait(1, 500);
    let settled = false;
    void future.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    hub.apply({ kind: 'ok', seq: 12 });
    expect(await future).toEqual({ ok: true, seq: 2 });
  });

  test('顺序不变式：invalidate 先于本地 seq 可见/等待者唤醒，/tasks 唤醒后必为新读', async () => {
    const order: string[] = [];
    const cache = createTaskReplyCache(60_000);
    let version = 'old';
    let runs = 0;
    const run = async () => {
      runs += 1;
      return { ok: true as const, payload: { version } };
    };
    expect(await cache.get('key', run)).toEqual({ ok: true, payload: { version: 'old' } });
    const hub = createTaskEventsHub({
      invalidate: () => {
        order.push('invalidate');
        cache.invalidate();
      },
    });
    hub.apply({ kind: 'ok', seq: 1 });

    const wake = hub.wait(0, 500).then(async (reply) => {
      order.push(`wake:${'seq' in reply ? reply.seq : 'disabled'}`);
      version = 'new';
      return cache.get('key', run);
    });
    version = 'new';
    hub.apply({ kind: 'ok', seq: 2 });
    expect(await wake).toEqual({ ok: true, payload: { version: 'new' } });
    expect(order).toEqual(['invalidate', 'wake:1']);
    expect(runs).toBe(2);
  });

  test('基线不唤醒；同 seq 不唤醒；daemon seq 重置重新建立基线后下一次增长仍唤醒', async () => {
    let invalidations = 0;
    const hub = createTaskEventsHub({ invalidate: () => { invalidations += 1; } });
    hub.apply({ kind: 'ok', seq: 5 });
    hub.apply({ kind: 'ok', seq: 5 });
    expect(invalidations).toBe(0);
    expect(await hub.wait(0, 10)).toEqual({ ok: true, seq: 0 });

    hub.apply({ kind: 'ok', seq: 6 });
    expect(invalidations).toBe(1);
    expect(await hub.wait(0, 10)).toEqual({ ok: true, seq: 1 });

    hub.apply({ kind: 'ok', seq: 0 });
    expect(invalidations).toBe(1);
    hub.apply({ kind: 'ok', seq: 1 });
    expect(invalidations).toBe(2);
    expect(await hub.wait(1, 10)).toEqual({ ok: true, seq: 2 });
  });

  test('disabled/unavailable 立即唤醒等待者为 disabled，之后请求快速 disabled；恢复后重新基线', async () => {
    const hub = createTaskEventsHub({ invalidate: () => {} });
    hub.apply({ kind: 'ok', seq: 3 });
    const waiting = hub.wait(0, 500);
    hub.apply({ kind: 'unavailable' });
    expect(await waiting).toEqual({ ok: true, disabled: true });
    expect(await hub.wait(0, 500)).toEqual({ ok: true, disabled: true });
    expect(hub.state()).toBe('unavailable');
    expect(hub.state()).toBe('unavailable');
    hub.apply({ kind: 'disabled' });
    expect(await hub.wait(0, 500)).toEqual({ ok: true, disabled: true });
    hub.apply({ kind: 'ok', seq: 99 });
    expect(hub.state()).toBe('ok');
    expect(await hub.wait(0, 10)).toEqual({ ok: true, seq: 0 });
    const stopped = hub.wait(1, 500);
    hub.stop();
    expect(await stopped).toEqual({ ok: true, disabled: true });
  });

  test('loop：首次 wait=0、之后 wait=8000；after 跟随 daemon seq；disabled 30s；unavailable 退避恢复复位', async () => {
    const polls: { after: number | null; wait: number }[] = [];
    const replies: TaskEventsDaemonPoll[] = [
      { kind: 'ok', seq: 4 },
      { kind: 'ok', seq: 4 },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'disabled' },
      { kind: 'ok', seq: 5 },
      { kind: 'retry', retryAfterMs: 2345 },
    ];
    const hub = createTaskEventsHub({ invalidate: () => {} });
    const loop = createTaskEventsLoop({
      client: {
        poll: async (input) => {
          polls.push(input);
          return replies.shift() ?? { kind: 'ok', seq: 5 };
        },
      },
      hub,
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(1000);
    expect(await loop.step()).toBe(2000);
    expect(await loop.step()).toBe(5000);
    expect(await loop.step()).toBe(10000);
    expect(await loop.step()).toBe(30000);
    expect(await loop.step()).toBe(TASK_EVENTS_DISABLED_RECHECK_MS);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(2345);
    expect(polls[0]).toEqual({ after: null, wait: 0 });
    expect(polls[1]).toEqual({ after: 4, wait: 8000 });
    expect(polls[2]?.wait).toBe(8000);
    expect(TASK_EVENTS_UNAVAILABLE_BACKOFF_MS).toEqual([1_000, 2_000, 5_000, 10_000, 30_000]);
  });

  test('loop poll 抛错按 unavailable 退避且不抛出', async () => {
    let calls = 0;
    const hub = createTaskEventsHub({ invalidate: () => {} });
    const loop = createTaskEventsLoop({
      client: {
        poll: async () => {
          calls += 1;
          if (calls === 1) throw new Error('boom');
          return { kind: 'ok', seq: 1 };
        },
      },
      hub,
    });
    expect(await loop.step()).toBe(1000);
    expect(await loop.step()).toBe(0);
    expect(hub.state()).toBe('ok');
  });
});
