import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import {
  clampWait, createTeamEventsClient, interpretTeamEventsStatus, readDaemonStatus, readTeamEventsToken,
  teamEventsHttpRequest, type TeamEventsClientOptions, type TeamEventsDeps, type TeamEventsHttpReply, type TeamEventsRequest,
} from './teamEvents.ts';

const TOKEN_FILE = path.resolve('team-events.token');
const SECRET = 'team-events-secret-token-value-1234567890';

const statusOf = (teamEvents: JsonRow | null = {
  enabled: true,
  state: 'ok',
  url: 'http://127.0.0.1:19514',
  token_file: TOKEN_FILE,
}): JsonRow => (teamEvents === null ? {} : { team_events: teamEvents });

const okStatus = statusOf();

const groupStatusOf = (groupEvents: JsonRow | null = {
  enabled: true,
  state: 'ok',
  url: 'http://127.0.0.1:19514',
  token_file: TOKEN_FILE,
}): JsonRow => (groupEvents === null ? {} : { group_events: groupEvents });

const okGroupStatus = groupStatusOf();

const jsonResponse = (status: number, body: JsonValue, headers: Record<string, string> = {}): TeamEventsHttpReply => ({
  kind: 'response',
  status,
  headers,
  body: jsonText(body) ?? JSON.stringify(body),
});

const eventRow = (overrides: JsonRow = {}): JsonRow => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  taskId: 'tsk_1',
  sessionId: 'ses_1',
  directory: 'D:\\work',
  agentId: 'node_1',
  agentName: '研发工程师',
  injectText: '来自项目经理的消息',
  createdAt: '2026-12-23T00:00:00Z',
  ...overrides,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

const makeClient = (options: {
  readStatus?: () => Promise<JsonRow | null>;
  readToken?: (file: string) => Promise<string | null>;
  request?: TeamEventsRequest;
  random?: () => number;
  clientOptions?: TeamEventsClientOptions;
} = {}) => {
  const requests: { url: URL; headers: Record<string, string>; timeoutMs: number }[] = [];
  const request: TeamEventsRequest = options.request ?? (async (url, headers, timeoutMs) => {
    requests.push({ url, headers, timeoutMs });
    return jsonResponse(200, { cursor: 'c1', events: [] });
  });
  const deps: TeamEventsDeps = {
    readStatus: options.readStatus ?? (async () => okStatus),
    readToken: options.readToken ?? (async () => SECRET),
    request: async (url, headers, timeoutMs) => {
      if (options.request === undefined) return request(url, headers, timeoutMs);
      requests.push({ url, headers, timeoutMs });
      return request(url, headers, timeoutMs);
    },
  };
  if (options.random) deps.random = options.random;
  const client = createTeamEventsClient(deps, options.clientOptions);
  return { client, requests };
};

describe('interpretTeamEventsStatus', () => {
  test('正常 ok：解析回环 base 与绝对 token_file 路径', () => {
    const config = interpretTeamEventsStatus(statusOf());
    expect(config).toEqual({
      state: 'ok',
      baseUrl: new URL('http://127.0.0.1:19514'),
      tokenFile: TOKEN_FILE,
    });
    expect(interpretTeamEventsStatus({ payload: { team_events: { enabled: true, state: 'ok', url: 'http://localhost:19514', token_file: TOKEN_FILE } } }))
      .toMatchObject({ state: 'ok' });
  });

  test('缺失、enabled:false、state:disabled → disabled', () => {
    expect(interpretTeamEventsStatus(null)).toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus({})).toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus(statusOf({ enabled: false, state: 'disabled' }))).toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus(statusOf({ state: 'disabled' }))).toEqual({ state: 'disabled' });
  });

  test('state:unavailable 透传 unavailable', () => {
    expect(interpretTeamEventsStatus(statusOf({ enabled: true, state: 'unavailable' }))).toEqual({ state: 'unavailable' });
    expect(interpretTeamEventsStatus(statusOf({ enabled: false, state: 'unavailable' }))).toEqual({ state: 'unavailable' });
  });

  test('非回环 url、非 http、相对 token_file、缺字段 → unavailable', () => {
    for (const bad of [
      { enabled: true, state: 'ok', url: 'http://192.168.1.9:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://example.com:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'https://127.0.0.1:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1.evil.test:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514', token_file: 'team-events.token' },
      { enabled: true, state: 'ok', url: 'not a url', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514' },
      { enabled: true, state: 'ok', token_file: TOKEN_FILE },
    ]) {
      expect(interpretTeamEventsStatus(statusOf(bad))).toEqual({ state: 'unavailable' });
    }
  });

  test('ok 且 url 带 base 路径/尾斜杠仍按 /kf/team/events 拼接', async () => {
    const { client, requests } = makeClient({
      readStatus: async () => statusOf({ enabled: true, state: 'ok', url: 'http://127.0.0.1:19514/some/base', token_file: TOKEN_FILE }),
    });
    await client.poll({ after: null, wait: 1000 });
    expect(requests[0]?.url.pathname).toBe('/kf/team/events');
  });
});

describe('readTeamEventsToken / readDaemonStatus', () => {
  test('token 文件去 BOM 与末尾换行/空白；缺失或空返回 null', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xg-team-events-'));
    try {
      const file = path.join(dir, 'team-events.token');
      await fs.writeFile(file, `\uFEFF  ${SECRET}\r\n`, 'utf8');
      expect(await readTeamEventsToken(file)).toBe(SECRET);
      await fs.writeFile(file, ' \n', 'utf8');
      expect(await readTeamEventsToken(file)).toBe(null);
      expect(await readTeamEventsToken(path.join(dir, 'missing.token'))).toBe(null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('daemon status 复用 runCli 3s，解析 JSON；未安装/失败/超时返回 null', async () => {
    const calls: { binary: string; args: string[]; timeout: number; managedBy: string }[] = [];
    const deps = {
      resolveBinary: () => 'C:\\x\\xuangene.exe',
      managedByOf: async () => 'download' as const,
      runCli: async (binary: string, args: string[], timeoutMs: number, managedBy: string) => {
        calls.push({ binary, args, timeout: timeoutMs, managedBy });
        return { code: 0, stdout: JSON.stringify(okStatus), stderr: '', timedOut: false };
      },
    };
    expect(await readDaemonStatus(deps)).toEqual(okStatus);
    expect(calls).toEqual([{
      binary: 'C:\\x\\xuangene.exe',
      args: ['daemon', 'status', '--output', 'json'],
      timeout: 3000,
      managedBy: 'download',
    }]);

    expect(await readDaemonStatus({ ...deps, resolveBinary: () => null })).toBe(null);
    expect(await readDaemonStatus({
      ...deps,
      runCli: async () => ({ code: 4, stdout: '', stderr: 'not running', timedOut: false }),
    })).toBe(null);
    expect(await readDaemonStatus({
      ...deps,
      runCli: async () => ({ code: -1, stdout: JSON.stringify(okStatus), stderr: '', timedOut: true }),
    })).toBe(null);
    expect(await readDaemonStatus({
      ...deps,
      runCli: async () => ({ code: 0, stdout: 'not json', stderr: '', timedOut: false }),
    })).toBe(null);
  });
});

describe('createTeamEventsClient request shape and cursor', () => {
  test('首请求无 after，次请求回传 cursor；wait 夹取 [0,10000]；Bearer + Accept，无 Origin', async () => {
    const responses: TeamEventsHttpReply[] = [
      jsonResponse(200, { cursor: 'cursor-1', events: [] }),
      jsonResponse(200, { cursor: 'cursor-2', events: [] }),
      jsonResponse(200, { cursor: 'cursor-3', events: [] }),
      jsonResponse(200, { cursor: 'cursor-4', events: [] }),
    ];
    let index = 0;
    const { client, requests } = makeClient({ request: async () => responses[Math.min(index++, responses.length - 1)]! });
    const first = await client.poll({ after: null, wait: 8000 });
    expect(first.busy).toBe(false);
    const second = await client.poll({ after: 'cursor-1', wait: 8000 });
    expect(second.busy).toBe(false);

    expect(requests[0]?.url.pathname).toBe('/kf/team/events');
    expect(requests[0]?.url.searchParams.has('after')).toBe(false);
    expect(requests[0]?.url.searchParams.get('wait')).toBe('8000');
    expect(requests[0]?.timeoutMs).toBe(8000 + 2500);
    expect(requests[0]?.headers).toEqual({ Authorization: `Bearer ${SECRET}`, Accept: 'application/json' });
    expect(requests[0]?.headers.Origin).toBeUndefined();
    expect(requests[1]?.url.searchParams.get('after')).toBe('cursor-1');

    await client.poll({ after: 'old', wait: 99999 });
    expect(requests[2]?.url.searchParams.get('wait')).toBe('10000');
    expect(requests[2]?.timeoutMs).toBe(10000 + 2500);
    await client.poll({ after: 'old', wait: -5 });
    expect(requests[3]?.url.searchParams.get('wait')).toBe('0');
    expect(requests[3]?.timeoutMs).toBe(2500);

    expect(clampWait(null)).toBe(10000);
    expect(clampWait('abc')).toBe(10000);
    expect(clampWait('8000')).toBe(8000);
    expect(clampWait('123.9')).toBe(123);
    expect(clampWait('-1')).toBe(0);
    expect(clampWait('10001')).toBe(10000);
  });

  test('非法 after 原样回传不解析', async () => {
    const { client, requests } = makeClient();
    await client.poll({ after: 'not/a cursor?with&weird=value', wait: 10 });
    expect(requests[0]?.url.searchParams.get('after')).toBe('not/a cursor?with&weird=value');
  });

  test('200 空 events 返回响应 cursor；有 events 时校验字段、缺 identity 行丢弃', async () => {
    const badNoLease = eventRow({ messageId: 'msg_bad1' });
    delete badNoLease.leaseToken;
    const badNoWorkspace = eventRow({ messageId: 'msg_bad2' });
    delete badNoWorkspace.workspaceId;
    const responses: TeamEventsHttpReply[] = [
      jsonResponse(200, { cursor: 'c1', events: [] }),
      jsonResponse(200, {
        cursor: 'c2',
        events: [
          eventRow({ extra: 'ignored' }),
          badNoLease,
          badNoWorkspace,
          eventRow({ messageId: 'msg_2', sessionId: undefined, injectText: '' }),
        ],
      }),
    ];
    let index = 0;
    const { client } = makeClient({ request: async () => responses[index++]! });
    expect(await client.poll({ after: null, wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c1', events: [], state: 'ok' },
    });
    const second = await client.poll({ after: 'c1', wait: 100 });
    expect(second).toEqual({
      busy: false,
      body: {
        ok: true,
        cursor: 'c2',
        state: 'ok',
        events: [
          { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: '来自项目经理的消息' },
          { messageId: 'msg_2', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: null, injectText: null },
        ],
      },
    });
  });

  test('200 畸形响应（非 JSON/无 events/无 cursor）→ unavailable + 原 cursor', async () => {
    for (const body of ['not json', JSON.stringify({ cursor: 'c', events: 'nope' }), JSON.stringify({ events: [] })]) {
      const { client } = makeClient({ request: async () => jsonResponse(200, body) });
      expect(await client.poll({ after: 'prev', wait: 100 })).toEqual({
        busy: false,
        body: { ok: true, cursor: 'prev', events: [], state: 'unavailable' },
      });
    }
  });

  test('超时（wait+2500ms 无响应）→ 空 events + 原 cursor + unavailable', async () => {
    const { client, requests } = makeClient({ request: async () => ({ kind: 'timeout' }) });
    expect(await client.poll({ after: 'prev', wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'prev', events: [], state: 'unavailable' },
    });
    expect(requests[0]?.timeoutMs).toBe(100 + 2500);
  });

  test('429 透传 retry_after_ms；缺省按注入随机 2–5s 抖动且不自动重试', async () => {
    const explicit = makeClient({ request: async () => jsonResponse(429, { code: 'busy', retry_after_ms: 2000 }) });
    expect(await explicit.client.poll({ after: 'c0', wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c0', events: [], state: 'ok', retryAfterMs: 2000 },
    });
    expect(explicit.requests).toHaveLength(1);

    for (const [value, expected] of [[0, 2000], [0.5, 3500], [1, 5000]] as const) {
      const { client, requests } = makeClient({
        request: async () => jsonResponse(429, { code: 'busy' }),
        random: () => value,
      });
      expect(await client.poll({ after: 'c0', wait: 100 })).toEqual({
        busy: false,
        body: { ok: true, cursor: 'c0', events: [], state: 'ok', retryAfterMs: expected },
      });
      expect(requests).toHaveLength(1);
    }
  });

  test('401 重读 status+token 仅重试一次；成功返回 200，token 不出现在响应/错误', async () => {
    let statusCalls = 0;
    const tokens = ['old-token-value', 'new-token-value'];
    let tokenIndex = 0;
    const seen: string[] = [];
    let requestIndex = 0;
    const { client } = makeClient({
      readStatus: async () => {
        statusCalls += 1;
        return okStatus;
      },
      readToken: async () => tokens[tokenIndex++] ?? null,
      request: async (_url, headers) => {
        seen.push(headers.Authorization ?? '');
        requestIndex += 1;
        return requestIndex === 1
          ? jsonResponse(401, { error: 'unauthorized' })
          : jsonResponse(200, { cursor: 'c1', events: [eventRow()] });
      },
    });
    const result = await client.poll({ after: null, wait: 100 });
    expect(result.busy).toBe(false);
    expect(result.busy ? null : result.body.events).toHaveLength(1);
    expect(statusCalls).toBe(2);
    expect(seen).toEqual(['Bearer old-token-value', 'Bearer new-token-value']);
    const text = JSON.stringify(result);
    expect(text).not.toContain('old-token-value');
    expect(text).not.toContain('new-token-value');
  });

  test('401 重读后 status 变为 disabled → 透传 disabled（不再发请求）', async () => {
    let statusCalls = 0;
    let requests = 0;
    const { client } = makeClient({
      readStatus: async () => {
        statusCalls += 1;
        return statusCalls === 1
          ? okStatus
          : statusOf({ enabled: false, state: 'disabled' });
      },
      request: async () => { requests += 1; return jsonResponse(401, { error: 'unauthorized' }); },
    });
    const result = await client.poll({ after: 'c0', wait: 100 });
    expect(statusCalls).toBe(2);
    expect(requests).toBe(1);
    expect(result).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c0', events: [], state: 'disabled' },
    });
  });

  test('401 重读后仍 401 → unavailable，只重试一次且不泄露 token', async () => {
    let statusCalls = 0;
    let requests = 0;
    const { client } = makeClient({
      readStatus: async () => { statusCalls += 1; return okStatus; },
      readToken: async () => 'super-secret-token',
      request: async () => { requests += 1; return jsonResponse(401, { error: 'unauthorized' }); },
    });
    const result = await client.poll({ after: 'c0', wait: 100 });
    expect(statusCalls).toBe(2);
    expect(requests).toBe(2);
    expect(result).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c0', events: [], state: 'unavailable' },
    });
    expect(JSON.stringify(result)).not.toContain('super-secret-token');
  });

  test('连接失败返回 unavailable + 原 cursor；下次请求前重读 daemon status', async () => {
    let statusCalls = 0;
    const urls: string[] = [];
    const { client } = makeClient({
      readStatus: async () => {
        statusCalls += 1;
        return statusOf({
          enabled: true,
          state: 'ok',
          url: statusCalls === 1 ? 'http://127.0.0.1:19514' : 'http://127.0.0.1:20000',
          token_file: TOKEN_FILE,
        });
      },
      request: async (url) => {
        urls.push(url.origin);
        return urls.length === 1
          ? { kind: 'network' }
          : jsonResponse(200, { cursor: 'c1', events: [] });
      },
    });
    expect(await client.poll({ after: 'c0', wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c0', events: [], state: 'unavailable' },
    });
    expect(await client.poll({ after: 'c0', wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c1', events: [], state: 'ok' },
    });
    expect(statusCalls).toBe(2);
    expect(urls).toEqual(['http://127.0.0.1:19514', 'http://127.0.0.1:20000']);
  });

  test('token 缺失/空/空白不请求，返回 unavailable；响应与错误无 token', async () => {
    for (const token of [null, '', '   ', '\uFEFF\n']) {
      const { client, requests } = makeClient({ readToken: async () => token });
      const result = await client.poll({ after: 'c0', wait: 100 });
      expect(requests).toEqual([]);
      expect(result).toEqual({
        busy: false,
        body: { ok: true, cursor: 'c0', events: [], state: 'unavailable' },
      });
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  test('并发第二请求 429 busy（单飞守卫），首个完成后恢复', async () => {
    const gate = deferred<TeamEventsHttpReply>();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const { client } = makeClient({
      request: async () => {
        started();
        return gate.promise;
      },
    });
    const first = client.poll({ after: null, wait: 1000 });
    await startedPromise;
    expect(await client.poll({ after: null, wait: 1000 })).toEqual({ busy: true });
    gate.resolve(jsonResponse(200, { cursor: 'c1', events: [] }));
    const result = await first;
    expect(result).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c1', events: [], state: 'ok' },
    });
    const next = await client.poll({ after: 'c1', wait: 10 });
    expect(next).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c1', events: [], state: 'ok' },
    });
  });
});

describe('createTeamEventsClient unavailable states', () => {
  test('disabled / state unavailable / 非回环 / 相对 token / token 缺失：不请求 daemon 端点', async () => {
    const cases: { status: JsonRow | null; token?: string | null; expected: string }[] = [
      { status: null, expected: 'disabled' },
      { status: statusOf({ enabled: false, state: 'disabled' }), expected: 'disabled' },
      { status: statusOf({ enabled: true, state: 'unavailable' }), expected: 'unavailable' },
      { status: statusOf({ enabled: true, state: 'ok', url: 'http://10.0.0.2:19514', token_file: TOKEN_FILE }), expected: 'unavailable' },
      { status: statusOf({ enabled: true, state: 'ok', url: 'http://127.0.0.1:19514', token_file: 'team-events.token' }), expected: 'unavailable' },
      { status: statusOf(), token: null, expected: 'unavailable' },
      { status: statusOf(), token: '', expected: 'unavailable' },
    ];
    for (const entry of cases) {
      const deps: TeamEventsDeps = {
        readStatus: async () => entry.status,
      };
      if (entry.token !== undefined) {
        const token = entry.token;
        deps.readToken = async () => token;
      }
      const { client, requests } = makeClient(deps);
      const result = await client.poll({ after: 'prev', wait: 100 });
      expect(requests).toEqual([]);
      expect(result).toEqual({
        busy: false,
        body: { ok: true, cursor: 'prev', events: [], state: entry.expected },
      });
    }
  });

  test('默认 request 直连回环：/kf/team/events、无 Origin、Bearer 生效、提前返回 events+cursor', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xg-team-events-http-'));
    const tokenFile = path.join(dir, 'team-events.token');
    await fs.writeFile(tokenFile, `\uFEFF${SECRET}\n`, 'utf8');
    const seenUrls: string[] = [];
    const seenAuth: string[] = [];
    const seenOrigin: (string | undefined)[] = [];
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      seenUrls.push(`${req.url}`);
      seenAuth.push(String(req.headers.authorization ?? ''));
      seenOrigin.push(req.headers.origin);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      if (url.searchParams.get('after') === 'cur-1') {
        setTimeout(() => {
          res.end(JSON.stringify({ cursor: 'cur-2', events: [eventRow()] }));
        }, 20);
        return;
      }
      res.end(JSON.stringify({ cursor: 'cur-1', events: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address) throw new Error('no port');
      // SAFETY: server.listen(0, '127.0.0.1') binds a TCP AddressInfo, never a pipe path.
      const port = (address as { port: number }).port;
      const client = createTeamEventsClient({
        readStatus: async () => statusOf({
          enabled: true,
          state: 'ok',
          url: `http://127.0.0.1:${port}`,
          token_file: tokenFile,
        }),
      });
      expect(await client.poll({ after: null, wait: 8000 })).toEqual({
        busy: false,
        body: { ok: true, cursor: 'cur-1', events: [], state: 'ok' },
      });
      const startedAt = Date.now();
      const second = await client.poll({ after: 'cur-1', wait: 8000 });
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(second).toEqual({
        busy: false,
        body: {
          ok: true,
          cursor: 'cur-2',
          state: 'ok',
          events: [
            { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: '来自项目经理的消息' },
          ],
        },
      });
      expect(seenUrls[0]).toBe('/kf/team/events?wait=8000');
      expect(seenUrls[1]).toBe('/kf/team/events?after=cur-1&wait=8000');
      expect(seenAuth).toEqual([`Bearer ${SECRET}`, `Bearer ${SECRET}`]);
      expect(seenOrigin).toEqual([undefined, undefined]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('默认 request 超时按 wait+2500ms 返回 timeout 且早于上限容差', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xg-team-events-timeout-'));
    const tokenFile = path.join(dir, 'team-events.token');
    await fs.writeFile(tokenFile, `${SECRET}\n`, 'utf8');
    const sockets = new Set<import('node:net').Socket>();
    const server = http.createServer(() => {});
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address) throw new Error('no port');
      // SAFETY: server.listen(0, '127.0.0.1') binds a TCP AddressInfo, never a pipe path.
      const port = (address as { port: number }).port;
      const client = createTeamEventsClient({
        readStatus: async () => statusOf({
          enabled: true,
          state: 'ok',
          url: `http://127.0.0.1:${port}`,
          token_file: tokenFile,
        }),
      });
      const startedAt = Date.now();
      const result = await client.poll({ after: 'prev', wait: 0 });
      const elapsed = Date.now() - startedAt;
      expect(result).toEqual({
        busy: false,
        body: { ok: true, cursor: 'prev', events: [], state: 'unavailable' },
      });
      expect(elapsed).toBeLessThan(2500 + 500);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('teamEventsHttpRequest 已导出且保持回环直连形状', () => {
    expect(teamEventsHttpRequest).toBeDefined();
  });
});

describe('group_events status and client options', () => {
  test('group_events key is read from status or payload; team_events block is not a fallback', () => {
    expect(interpretTeamEventsStatus(groupStatusOf(), 'group_events')).toEqual({
      state: 'ok',
      baseUrl: new URL('http://127.0.0.1:19514'),
      tokenFile: TOKEN_FILE,
    });
    expect(interpretTeamEventsStatus({
      payload: { group_events: { enabled: true, state: 'ok', url: 'http://localhost:19514', token_file: TOKEN_FILE } },
    }, 'group_events')).toMatchObject({ state: 'ok' });
    expect(interpretTeamEventsStatus(okStatus, 'group_events')).toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus({}, 'group_events')).toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus(null, 'group_events')).toEqual({ state: 'disabled' });
  });

  test('group state disabled/unavailable and bad url/token_file map as expected', () => {
    expect(interpretTeamEventsStatus(groupStatusOf({ enabled: false, state: 'disabled' }), 'group_events'))
      .toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus(groupStatusOf({ enabled: true, state: 'disabled' }), 'group_events'))
      .toEqual({ state: 'disabled' });
    expect(interpretTeamEventsStatus(groupStatusOf({ enabled: true, state: 'unavailable' }), 'group_events'))
      .toEqual({ state: 'unavailable' });
    for (const bad of [
      { enabled: true, state: 'ok', url: 'http://192.168.1.9:19514', token_file: TOKEN_FILE },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514', token_file: 'group-events.token' },
      { enabled: true, state: 'ok', url: 'http://127.0.0.1:19514' },
    ]) {
      expect(interpretTeamEventsStatus(groupStatusOf(bad), 'group_events')).toEqual({ state: 'unavailable' });
    }
  });

  test('group client uses group_events status and /kf/group/events path, token stays out of results', async () => {
    const { client, requests } = makeClient({
      readStatus: async () => okGroupStatus,
      clientOptions: { statusKey: 'group_events', path: '/kf/group/events' },
      request: async () => jsonResponse(200, { cursor: 'g1', events: [eventRow({ messageId: 'gmsg_1' })] }),
    });
    const result = await client.poll({ after: null, wait: 8000 });
    expect(requests[0]?.url.pathname).toBe('/kf/group/events');
    expect(requests[0]?.url.searchParams.get('wait')).toBe('8000');
    expect(requests[0]?.headers).toEqual({ Authorization: `Bearer ${SECRET}`, Accept: 'application/json' });
    expect(result.busy).toBe(false);
    if (!result.busy) {
      expect(result.body.state).toBe('ok');
      expect(result.body.cursor).toBe('g1');
      expect(result.body.events).toHaveLength(1);
      expect(result.body.events[0]?.messageId).toBe('gmsg_1');
      expect(result.body.events[0]?.sessionId).toBe('ses_1');
    }
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  test('missing group_events block is disabled and never calls daemon; default client still uses team_events', async () => {
    const groupClient = makeClient({
      readStatus: async () => okStatus,
      clientOptions: { statusKey: 'group_events', path: '/kf/group/events' },
    });
    expect(await groupClient.client.poll({ after: 'c0', wait: 100 })).toEqual({
      busy: false,
      body: { ok: true, cursor: 'c0', events: [], state: 'disabled' },
    });
    expect(groupClient.requests).toHaveLength(0);

    const defaultClient = makeClient();
    const result = await defaultClient.client.poll({ after: null, wait: 100 });
    expect(result.busy).toBe(false);
    if (!result.busy) expect(result.body.cursor).toBe('c1');
    expect(defaultClient.requests[0]?.url.pathname).toBe('/kf/team/events');
  });
});
