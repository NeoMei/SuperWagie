import { describe, expect, test } from 'bun:test';

import { jsonRow, type JsonRow } from '../shared/json.ts';
import type { RunResult } from './cli.ts';
import { createGroupRoutes, type GroupRouteInput, type GroupRouteResult } from './groupRoutes.ts';
import { createWorkspaceCooldown, type WorkspaceProbe } from './tasks.ts';
import type { TeamEventsClient, TeamEventsPollOutcome } from './teamEvents.ts';

const run = (overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...overrides,
});

const ok = (payload: JsonRow): RunResult => run({ stdout: JSON.stringify(payload) });
const unknownCommand = (): RunResult => run({
  code: 1,
  stderr: 'Error: unknown command "group" for "xuangene"\nRun \'xuangene --help\' for usage.\n',
});
const notFound = (): RunResult => run({ code: 6, stderr: '' });
const daemonDown = (): RunResult => run({
  code: 4,
  stderr: JSON.stringify({ error: 'daemon 未启动', code: 'daemon-unavailable' }),
});
const serverError = (): RunResult => run({
  code: 5,
  stderr: JSON.stringify({ error: '平台 500', code: 'server' }),
});

const wsProbe = (ids: string[] = ['ws-1', 'ws-2']): WorkspaceProbe => ({
  kind: 'list',
  workspaces: ids.map((id, index) => ({ id, name: `空间${index + 1}`, slug: null })),
});

const inviteRow = (memberId: string, extra: JsonRow = {}): JsonRow => ({
  memberId,
  memberName: `成员${memberId}`,
  duty: '职责',
  groupId: `g-${memberId}`,
  groupName: '星河项目',
  rulesVersion: 2,
  desktopAgentId: 'd-1',
  deviceName: '本机',
  ...extra,
});

const bindingRow = (memberId: string, sessionId: string, extra: JsonRow = {}): JsonRow => ({
  workspaceId: 'ws-1',
  groupId: `g-${memberId}`,
  groupName: '星河项目',
  memberId,
  memberName: `成员${memberId}`,
  sessionId,
  sessionTitle: `[星河项目]成员${memberId}`,
  directory: 'D:/repo',
  joinedAt: '2026-12-26T00:00:00Z',
  ...extra,
});

const idleEvents = (outcome: TeamEventsPollOutcome = {
  busy: false,
  body: { ok: true, cursor: 'c0', events: [], state: 'ok' },
}): TeamEventsClient => ({ poll: async () => outcome });

const workspaceIdOf = (args: string[]): string | null => {
  const index = args.indexOf('--workspace-id');
  return index >= 0 ? args[index + 1] ?? null : null;
};

const call = (
  routes: ReturnType<typeof createGroupRoutes>,
  method: string,
  path: string,
  options: { query?: URLSearchParams; body?: JsonRow | null } = {},
): Promise<GroupRouteResult | null> => {
  const input: GroupRouteInput = {
    method,
    path,
    query: options.query ?? new URLSearchParams(),
    body: options.body ?? null,
  };
  return routes(input);
};

const payloadOf = (result: GroupRouteResult | null): JsonRow | null => (
  jsonRow(jsonRow(result?.body)?.payload)
);

describe('GET /group/invites aggregation and 5s cache', () => {
  test('aggregates workspaces in order, adds workspaceId/workspaceName, caches for 5s using injected clock', async () => {
    let now = 1_000;
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        const ws = workspaceIdOf(args) ?? '';
        return ok({ invites: [inviteRow(`m-${ws}`)] });
      },
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(60_000, () => now),
      now: () => now,
    });

    const first = await call(routes, 'GET', '/group/invites');
    expect(first?.status).toBe(200);
    expect(first?.body).toEqual({
      ok: true,
      payload: {
        invites: [
          { ...inviteRow('m-ws-1'), workspaceId: 'ws-1', workspaceName: '空间1' },
          { ...inviteRow('m-ws-2'), workspaceId: 'ws-2', workspaceName: '空间2' },
        ],
      },
    });
    expect(calls).toEqual([
      ['group', 'invites', '--output', 'json', '--workspace-id', 'ws-1'],
      ['group', 'invites', '--output', 'json', '--workspace-id', 'ws-2'],
    ]);

    now = 5_999;
    const cached = await call(routes, 'GET', '/group/invites');
    expect(cached?.body).toEqual(first?.body);
    expect(calls).toHaveLength(2);

    now = 6_000;
    await call(routes, 'GET', '/group/invites');
    expect(calls).toHaveLength(4);
  });

  test('empty workspace list returns an empty payload without spawning CLI', async () => {
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => { calls.push(args); return ok({ invites: [] }); },
      workspaceList: async () => wsProbe([]),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    expect((await call(routes, 'GET', '/group/invites'))?.body).toEqual({ ok: true, payload: { invites: [] } });
    expect(calls).toEqual([]);
  });
});

describe('GET /group/bindings aggregation, cache and bind invalidation', () => {
  test('adds workspaceId fallback and caches independently from invites', async () => {
    let now = 0;
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        const ws = workspaceIdOf(args) ?? '';
        if (args[1] === 'bindings') {
          return ws === 'ws-1'
            ? ok({ bindings: [bindingRow('m-1', 'ses_1', { workspaceId: undefined })] })
            : ok({ bindings: [bindingRow('m-2', 'ses_2', { workspaceId: 'ws-2' })] });
        }
        return ok({ invites: [inviteRow(`m-${ws}`)] });
      },
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
      now: () => now,
    });

    const bindings = await call(routes, 'GET', '/group/bindings');
    expect(bindings?.body).toEqual({
      ok: true,
      payload: {
        bindings: [
          { ...bindingRow('m-1', 'ses_1'), workspaceId: 'ws-1' },
          { ...bindingRow('m-2', 'ses_2'), workspaceId: 'ws-2' },
        ],
      },
    });
    await call(routes, 'GET', '/group/bindings');
    expect(calls).toHaveLength(2);

    await call(routes, 'GET', '/group/invites');
    expect(calls).toHaveLength(4);
  });

  test('successful POST /group/bind invalidates both caches; conflict failure does not', async () => {
    let now = 0;
    let conflict = false;
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        if (args[1] === 'bind') {
          if (conflict) return run({ code: 3, stderr: JSON.stringify({ error: '已绑定', code: 'conflict' }) });
          const ws = workspaceIdOf(args) ?? '';
          return ok({ memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', bound: true, ws });
        }
        const ws = workspaceIdOf(args) ?? '';
        return args[1] === 'bindings'
          ? ok({ bindings: [bindingRow('m-1', 'ses_1', { workspaceId: ws })] })
          : ok({ invites: [inviteRow(`m-${ws}`)] });
      },
      workspaceList: async () => wsProbe(['ws-1']),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
      now: () => now,
    });

    await call(routes, 'GET', '/group/invites');
    await call(routes, 'GET', '/group/bindings');
    expect(calls).toHaveLength(2);

    conflict = true;
    const failed = await call(routes, 'POST', '/group/bind', {
      body: { memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', promptDispatched: true, workspaceId: 'ws-1' },
    });
    expect(failed?.status).toBe(200);
    expect(failed?.body).toEqual({
      ok: false, code: 'conflict', message: '已绑定', conflict: { taskStatus: null },
    });
    await call(routes, 'GET', '/group/invites');
    await call(routes, 'GET', '/group/bindings');
    expect(calls).toHaveLength(3);

    conflict = false;
    const bound = await call(routes, 'POST', '/group/bind', {
      body: { memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', promptDispatched: true, workspaceId: 'ws-1' },
    });
    expect(bound?.body).toEqual({
      ok: true,
      payload: { memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', bound: true, ws: 'ws-1' },
    });
    expect(calls[3]).toEqual([
      'group', 'bind', 'm-1', '--session', 'ses_1', '--dir', 'D:/repo', '--prompt-dispatched=true', '--workspace-id', 'ws-1',
    ]);
    await call(routes, 'GET', '/group/invites');
    await call(routes, 'GET', '/group/bindings');
    expect(calls).toHaveLength(6);
  });
});

describe('disabled and failure semantics for group list routes', () => {
  const routesFor = (
    runGroupCli: (args: string[]) => Promise<RunResult>,
    workspaceList: () => Promise<WorkspaceProbe> = async () => wsProbe(),
  ) => createGroupRoutes({
    runGroupCli,
    workspaceList,
    groupEvents: idleEvents(),
    cooldown: createWorkspaceCooldown(),
  });

  test('old CLI (exit 1 + unknown command) maps to disabled for every workspace', async () => {
    const result = await call(routesFor(async () => unknownCommand()), 'GET', '/group/invites');
    expect(result?.status).toBe(200);
    expect(result?.body).toEqual({ ok: true, disabled: true });
  });

  test('old server (not-found exit 6) maps to disabled; mixed too-old + not-found also disabled', async () => {
    expect((await call(routesFor(async () => notFound()), 'GET', '/group/bindings'))?.body)
      .toEqual({ ok: true, disabled: true });
    let index = 0;
    const mixed = await call(routesFor(async () => (index++ === 0 ? unknownCommand() : notFound())), 'GET', '/group/invites');
    expect(mixed?.body).toEqual({ ok: true, disabled: true });
  });

  test('workspace-list too-old maps to disabled without running group CLI', async () => {
    const calls: string[][] = [];
    const result = await call(routesFor(async (args) => { calls.push(args); return ok({ invites: [] }); }, async () => ({ kind: 'too-old' })), 'GET', '/group/invites');
    expect(result?.body).toEqual({ ok: true, disabled: true });
    expect(calls).toEqual([]);
  });

  test('daemon-unavailable, timeout and network prose are failures, never disabled', async () => {
    const daemon = await call(routesFor(async () => daemonDown()), 'GET', '/group/invites');
    expect(daemon?.status).toBe(200);
    expect(daemon?.body).toEqual({ ok: false, code: 'daemon-unavailable', message: 'daemon 未启动' });

    const timeout = await call(routesFor(async () => run({ timedOut: true })), 'GET', '/group/invites');
    expect(timeout?.body).toEqual({ ok: false, code: 'cli-timeout', message: 'task command timed out' });

    const prose = await call(routesFor(async () => run({ code: 1, stderr: 'dial tcp 10.0.0.1:443: connect: connection reset' })), 'GET', '/group/invites');
    expect(prose?.body).toEqual({
      ok: false, code: 'cli-too-old', message: 'task commands are unavailable',
    });
    expect(JSON.stringify(prose?.body)).not.toContain('"disabled"');
  });

  test('mixed workspaces keep successful rows and drop failed ones', async () => {
    const routes = routesFor(async (args) => {
      const ws = workspaceIdOf(args);
      return ws === 'ws-1' ? ok({ invites: [inviteRow('m-1')] }) : daemonDown();
    });
    const result = await call(routes, 'GET', '/group/invites');
    expect(result?.body).toEqual({
      ok: true,
      payload: { invites: [{ ...inviteRow('m-1'), workspaceId: 'ws-1', workspaceName: '空间1' }] },
    });
  });

  test('workspace-list failure (non-disabled) returns the first failure without CLI calls', async () => {
    const calls: string[][] = [];
    const routes = routesFor(async (args) => { calls.push(args); return ok({ invites: [] }); }, async () => ({
      kind: 'failed',
      reply: { ok: false, code: 'workspace-list-failed', message: 'no workspace' },
    }));
    const result = await call(routes, 'GET', '/group/invites');
    expect(result?.body).toEqual({ ok: false, code: 'workspace-list-failed', message: 'no workspace' });
    expect(calls).toEqual([]);
  });
});

describe('POST /group/invite and /group/bind validation', () => {
  test('invite requires memberId and workspaceId; happy path returns detail', async () => {
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        return ok({
          ...inviteRow('m-1'),
          workspaceId: 'ws-1',
          sessionTitle: '[星河项目]成员m-1',
          firstPrompt: '请先执行 xuangene group rules ...',
        });
      },
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });

    for (const body of [
      { memberId: 'm-1' },
      { workspaceId: 'ws-1' },
      { memberId: '  ', workspaceId: 'ws-1' },
    ]) {
      const invalid = await call(routes, 'POST', '/group/invite', { body });
      expect(invalid?.status).toBe(400);
      expect(invalid?.body).toEqual({ ok: false, code: 'usage', message: 'memberId and workspaceId are required' });
    }
    expect(calls).toEqual([]);

    const result = await call(routes, 'POST', '/group/invite', { body: { memberId: ' m-1 ', workspaceId: ' ws-1 ' } });
    expect(result?.status).toBe(200);
    expect(result?.body).toEqual({
      ok: true,
      payload: {
        ...inviteRow('m-1'),
        workspaceId: 'ws-1',
        sessionTitle: '[星河项目]成员m-1',
        firstPrompt: '请先执行 xuangene group rules ...',
      },
    });
    expect(calls[0]).toEqual(['group', 'invite', 'm-1', '--output', 'json', '--workspace-id', 'ws-1']);
  });

  test('invite detail without firstPrompt is bad-output; CLI failure passes through', async () => {
    const noPrompt = createGroupRoutes({
      runGroupCli: async () => ok({ ...inviteRow('m-1'), workspaceId: 'ws-1', sessionTitle: '[星河项目]成员m-1' }),
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    const missing = await call(noPrompt, 'POST', '/group/invite', { body: { memberId: 'm-1', workspaceId: 'ws-1' } });
    expect(missing?.status).toBe(200);
    expect(missing?.body).toMatchObject({ ok: false, code: 'bad-output' });

    const gone = createGroupRoutes({
      runGroupCli: async () => notFound(),
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    const notFoundResult = await call(gone, 'POST', '/group/invite', { body: { memberId: 'm-1', workspaceId: 'ws-1' } });
    expect(notFoundResult?.body).toEqual({ ok: false, code: 'not-found', message: 'task not found' });
  });

  test('bind validates memberId/sessionId/directory/workspaceId and forwards promptDispatched/rebind args', async () => {
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        return ok({ memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', bound: true });
      },
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    const valid = {
      memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', promptDispatched: true, workspaceId: 'ws-1',
    };
    for (const [key, value] of [
      ['memberId', ''], ['sessionId', ''], ['directory', '  '], ['workspaceId', undefined],
    ] as const) {
      const body: JsonRow = { ...valid };
      if (value === undefined) delete body[key];
      else body[key] = value;
      const invalid = await call(routes, 'POST', '/group/bind', { body });
      expect(invalid?.status).toBe(400);
      expect(invalid?.body).toEqual({
        ok: false,
        code: 'usage',
        message: 'memberId, sessionId, directory and workspaceId are required',
      });
    }
    expect(calls).toEqual([]);

    const result = await call(routes, 'POST', '/group/bind', {
      body: { ...valid, promptDispatched: false, rebind: true },
    });
    expect(result?.status).toBe(200);
    expect(result?.body).toEqual({
      ok: true,
      payload: { memberId: 'm-1', sessionId: 'ses_1', directory: 'D:/repo', bound: true },
    });
    expect(calls[0]).toEqual([
      'group', 'bind', 'm-1', '--session', 'ses_1', '--dir', 'D:/repo',
      '--prompt-dispatched=false', '--rebind', '--workspace-id', 'ws-1',
    ]);
  });
});

describe('GET /group/deliveries and POST /group/deliveries/ack', () => {
  const deliveryRow = (workspaceId?: string): JsonRow => {
    const row: JsonRow = {
      messageId: 'gmsg-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '协作消息', kind: 'chat',
    };
    if (workspaceId !== undefined) row.workspaceId = workspaceId;
    return row;
  };

  test('ack NOT_FOUND retryable cools only its workspace for 60s and skips CLI claims', async () => {
    let now = 0;
    const cooldown = createWorkspaceCooldown(60_000, () => now);
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        if (args[1] === 'delivery-ack') return ok({ ok: true });
        const ws = workspaceIdOf(args) ?? '';
        return ok({ deliveries: [deliveryRow()] });
      },
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown,
      now: () => now,
    });

    const ack = await call(routes, 'POST', '/group/deliveries/ack', {
      body: {
        messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1',
        status: 'failed', retryable: true, code: 'NOT_FOUND',
      },
    });
    expect(ack?.status).toBe(200);
    expect(ack?.body).toEqual({ ok: true, payload: { ok: true } });
    expect(calls[0]).toEqual([
      'group', 'delivery-ack', 'gmsg-1', '--workspace-id', 'ws-1', '--lease-token', 'lease-1',
      '--status', 'failed', '--retryable=true', '--code', 'NOT_FOUND', '--output', 'json',
    ]);

    calls.length = 0;
    const deliveries = await call(routes, 'GET', '/group/deliveries');
    expect(deliveries?.body).toEqual({
      ok: true,
      payload: { deliveries: [{ ...deliveryRow(), workspaceId: 'ws-2' }] },
    });
    expect(calls.map(workspaceIdOf)).toEqual(['ws-2']);

    now = 60_001;
    calls.length = 0;
    await call(routes, 'GET', '/group/deliveries');
    expect(calls.map(workspaceIdOf)).toEqual(['ws-1', 'ws-2']);
  });

  test('all workspaces cooling returns empty deliveries without CLI calls; delivered acks do not cool', async () => {
    let now = 0;
    const cooldown = createWorkspaceCooldown(60_000, () => now);
    const calls: string[][] = [];
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        return args[1] === 'delivery-ack' ? ok({ ok: true }) : ok({ deliveries: [] });
      },
      workspaceList: async () => wsProbe(['ws-1']),
      groupEvents: idleEvents(),
      cooldown,
      now: () => now,
    });

    await call(routes, 'POST', '/group/deliveries/ack', {
      body: { messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'delivered' },
    });
    expect(calls[0]).toContain('--status');
    expect(calls[0]).not.toContain('--retryable=true');
    calls.length = 0;
    expect((await call(routes, 'GET', '/group/deliveries'))?.body).toEqual({ ok: true, payload: { deliveries: [] } });
    expect(calls.map((args) => args[1])).toEqual(['deliveries']);
  });

  test('task cooldown does not affect group deliveries and ack validation returns 400', async () => {
    const calls: string[][] = [];
    const taskCooldown = createWorkspaceCooldown(60_000, () => 0);
    taskCooldown.record('ws-1');
    const routes = createGroupRoutes({
      runGroupCli: async (args) => {
        calls.push(args);
        return args[1] === 'delivery-ack' ? ok({ ok: true }) : ok({ deliveries: [deliveryRow('ws-1')] });
      },
      workspaceList: async () => wsProbe(['ws-1']),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(60_000, () => 0),
    });
    const deliveries = await call(routes, 'GET', '/group/deliveries');
    expect(payloadOf(deliveries)?.deliveries).toEqual([deliveryRow('ws-1')]);
    expect(calls.map(workspaceIdOf)).toEqual(['ws-1']);
    calls.length = 0;

    const bad = await call(routes, 'POST', '/group/deliveries/ack', {
      body: { messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: false },
    });
    expect(bad?.status).toBe(400);
    expect(bad?.body).toEqual({
      ok: false,
      code: 'usage',
      message: 'messageId, workspaceId, leaseToken, status and retryable are required',
    });
    const invalidCode = await call(routes, 'POST', '/group/deliveries/ack', {
      body: { messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: true, code: 'bad code' },
    });
    expect(invalidCode?.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('axis: workspace-list too-old/failed and per-workspace failures do not break deliveries', async () => {
    const disabled = createGroupRoutes({
      runGroupCli: async () => ok({ deliveries: [] }),
      workspaceList: async () => ({ kind: 'too-old' }),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    expect((await call(disabled, 'GET', '/group/deliveries'))?.body).toEqual({
      ok: false, code: 'cli-too-old', message: 'group commands are unavailable',
    });

    const allDaemon = createGroupRoutes({
      runGroupCli: async () => daemonDown(),
      workspaceList: async () => wsProbe(['ws-1', 'ws-2']),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    expect((await call(allDaemon, 'GET', '/group/deliveries'))?.body).toEqual({
      ok: false, code: 'daemon-unavailable', message: 'daemon 未启动',
    });

    const oneOk = createGroupRoutes({
      runGroupCli: async (args) => (workspaceIdOf(args) === 'ws-1' ? ok({ deliveries: [deliveryRow('ws-1')] }) : serverError()),
      workspaceList: async () => wsProbe(['ws-1', 'ws-2']),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    expect(payloadOf(await call(oneOk, 'GET', '/group/deliveries'))?.deliveries).toEqual([deliveryRow('ws-1')]);
  });
});

describe('GET /group/events and route matching', () => {
  test('forwards wait/after to the group events client and returns its body with no-store', async () => {
    const seen: { after: string | null; wait: number }[] = [];
    const routes = createGroupRoutes({
      runGroupCli: async () => ok({}),
      workspaceList: async () => wsProbe(),
      groupEvents: {
        poll: async (input) => {
          seen.push(input);
          return {
            busy: false,
            body: {
              ok: true,
              cursor: 'g2',
              state: 'ok',
              events: [{
                messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '消息',
              }],
            },
          };
        },
      },
      cooldown: createWorkspaceCooldown(),
    });

    const result = await call(routes, 'GET', '/group/events', {
      query: new URLSearchParams({ wait: '8000', after: 'g1' }),
    });
    expect(result?.status).toBe(200);
    expect(result?.headers).toEqual({ 'Cache-Control': 'no-store' });
    expect(result?.body).toEqual({
      ok: true,
      cursor: 'g2',
      state: 'ok',
      events: [{ messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '消息' }],
    });
    expect(seen).toEqual([{ after: 'g1', wait: 8000 }]);

    await call(routes, 'GET', '/group/events', { query: new URLSearchParams({ wait: '99999' }) });
    expect(seen[1]).toEqual({ after: null, wait: 10000 });
    await call(routes, 'GET', '/group/events', { query: new URLSearchParams({ after: '', wait: 'abc' }) });
    expect(seen[2]).toEqual({ after: null, wait: 10000 });
  });

  test('busy maps to 429 with retry hint; disabled state passes through', async () => {
    const busy = createGroupRoutes({
      runGroupCli: async () => ok({}),
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents({ busy: true }),
      cooldown: createWorkspaceCooldown(),
    });
    const busyResult = await call(busy, 'GET', '/group/events');
    expect(busyResult?.status).toBe(429);
    expect(busyResult?.headers).toEqual({ 'Retry-After': '2' });
    expect(busyResult?.body).toEqual({ ok: false, code: 'busy', retry_after_ms: 2000 });

    const disabled = createGroupRoutes({
      runGroupCli: async () => ok({}),
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents({
        busy: false,
        body: { ok: true, cursor: null, events: [], state: 'disabled' },
      }),
      cooldown: createWorkspaceCooldown(),
    });
    expect((await call(disabled, 'GET', '/group/events'))?.body).toEqual({
      ok: true, cursor: null, events: [], state: 'disabled',
    });
  });

  test('non-group or wrong-method paths return null so main falls through to 404', async () => {
    const routes = createGroupRoutes({
      runGroupCli: async () => ok({}),
      workspaceList: async () => wsProbe(),
      groupEvents: idleEvents(),
      cooldown: createWorkspaceCooldown(),
    });
    expect(await call(routes, 'GET', '/tasks')).toBeNull();
    expect(await call(routes, 'GET', '/group/unknown')).toBeNull();
    expect(await call(routes, 'POST', '/group/invites', { body: {} })).toBeNull();
    expect(await call(routes, 'GET', '/group/invite')).toBeNull();
    expect(await call(routes, 'GET', '/group/deliveries/ack')).toBeNull();
  });
});
