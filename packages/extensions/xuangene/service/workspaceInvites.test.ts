import { describe, expect, test } from 'bun:test';

import { jsonRow, type JsonRow } from '../shared/json.ts';
import type { RunResult } from './cli.ts';
import {
  createWorkspaceInviteRoutes, interpretInvitationRun, normalizeWorkspaceInviteRows,
  WORKSPACE_INVITES_LIST_TTL_MS, workspaceInviteAcceptArgs, workspaceInviteDeclineArgs, workspaceInviteListArgs,
  type WorkspaceInviteRoutesDeps,
} from './workspaceInvites.ts';

const run = (overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...overrides,
});

const ok = (payload: JsonRow): RunResult => run({ stdout: JSON.stringify(payload) });
const cliError = (code: string, error: string, exit: number): RunResult => run({
  code: exit,
  stderr: JSON.stringify({ error, code }),
});
const unknownCommand = (): RunResult => run({
  code: 1,
  stderr: 'Error: unknown command "invitation" for "xuangene"\n',
});

const inviteRow = (id: string, extra: JsonRow = {}): JsonRow => ({
  id,
  workspaceId: `ws-${id}`,
  workspaceName: `空间${id}`,
  inviterName: '小王',
  inviterEmail: 'wang@example.com',
  role: 'member',
  status: 'pending',
  createdAt: '2026-12-31T00:00:00Z',
  expiresAt: '2027-01-07T00:00:00Z',
  ...extra,
});

type RoutesInput = { method: string; path: string; query?: URLSearchParams; body?: JsonRow | null };

const call = (
  routes: ReturnType<typeof createWorkspaceInviteRoutes>,
  method: string,
  path: string,
  body: JsonRow | null = null,
) => routes({ method, path, query: new URLSearchParams(), body } satisfies RoutesInput);

const makeRoutes = (
  runCli: (args: string[]) => Promise<RunResult>,
  options: { now?: () => number; onWorkspaceMembershipChanged?: () => void } = {},
): ReturnType<typeof createWorkspaceInviteRoutes> => createWorkspaceInviteRoutes({
  runCli,
  onWorkspaceMembershipChanged: options.onWorkspaceMembershipChanged ?? (() => {}),
  now: options.now,
});

describe('invitation argv', () => {
  test('list has no --workspace-id; accept and decline trim the id into its own argv entry', () => {
    expect(workspaceInviteListArgs()).toEqual(['invitation', 'list', '--output', 'json']);
    expect(workspaceInviteAcceptArgs('  inv-1  ')).toEqual(['invitation', 'accept', 'inv-1', '--output', 'json']);
    expect(workspaceInviteDeclineArgs(' inv-2 ')).toEqual(['invitation', 'decline', 'inv-2', '--output', 'json']);
  });
});

describe('interpretInvitationRun', () => {
  test('exit 6 with code expired keeps expired instead of collapsing to not-found', () => {
    expect(interpretInvitationRun(cliError('expired', '邀请已过期', 6)))
      .toEqual({ kind: 'failed', code: 'expired', message: '邀请已过期' });
    expect(interpretInvitationRun(cliError('not-found', '邀请不存在', 6)))
      .toEqual({ kind: 'failed', code: 'not-found', message: '邀请不存在' });
  });

  test('structured code keeps its message; empty message falls back to code', () => {
    expect(interpretInvitationRun(cliError('no_seats', '席位不足', 1)))
      .toEqual({ kind: 'failed', code: 'no_seats', message: '席位不足' });
    expect(interpretInvitationRun(cliError('forbidden', '', 3)))
      .toEqual({ kind: 'failed', code: 'forbidden', message: 'forbidden' });
  });

  test('unknown command prose is too-old; plain network prose is command-failed', () => {
    expect(interpretInvitationRun(unknownCommand())).toEqual({ kind: 'too-old' });
    const reset = run({ code: 1, stderr: 'connect ECONNRESET' });
    expect(interpretInvitationRun(reset)).toEqual({ kind: 'failed', code: 'command-failed', message: 'connect ECONNRESET' });
    expect(interpretInvitationRun(run({ code: 5, stderr: 'unknown command' })).kind).toBe('failed');
  });

  test('timedOut wins, and exit 0 without JSON is bad-output rather than too-old', () => {
    expect(interpretInvitationRun(run({ timedOut: true, code: 1 })))
      .toEqual({ kind: 'failed', code: 'cli-timeout', message: 'invitation command timed out' });
    for (const stdout of ['', '   ', 'Usage: xuangene invitation list', '[]', 'null']) {
      expect(interpretInvitationRun(run({ code: 0, stdout })))
        .toEqual({ kind: 'failed', code: 'bad-output', message: 'invitation command returned no JSON' });
    }
    expect(interpretInvitationRun(ok({ invitations: [] }))).toEqual({ kind: 'ok', payload: { invitations: [] } });
  });
});

describe('normalizeWorkspaceInviteRows', () => {
  test('rejects a non-array payload and drops rows without an id or with a non-pending status', () => {
    expect(normalizeWorkspaceInviteRows({})).toBe(null);
    expect(normalizeWorkspaceInviteRows({ invitations: null })).toBe(null);
    expect(normalizeWorkspaceInviteRows({ invitations: [inviteRow('a')] })).toEqual([
      {
        id: 'a', workspaceId: 'ws-a', workspaceName: '空间a', inviterName: '小王', inviterEmail: 'wang@example.com',
        role: 'member', status: 'pending', createdAt: '2026-12-31T00:00:00Z', expiresAt: '2027-01-07T00:00:00Z',
      },
    ]);
    const rows = normalizeWorkspaceInviteRows({
      invitations: [
        inviteRow('a'),
        { ...inviteRow('b'), status: 'accepted' },
        { id: '   ' },
        'not-a-row',
        { id: ' c ', workspaceName: ' 空间C ', status: '' },
      ],
    });
    expect(rows?.map((row) => row.id)).toEqual(['a', 'c']);
    expect(rows?.[1]).toEqual({
      id: 'c', workspaceId: '', workspaceName: '空间C', inviterName: '', inviterEmail: '',
      role: '', status: '', createdAt: '', expiresAt: '',
    });
  });
});

describe('GET /workspace/invites', () => {
  test('runs a single CLI call with no workspace dependency and filters non-pending rows', async () => {
    const calls: string[][] = [];
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      return ok({ invitations: [inviteRow('a'), inviteRow('b', { status: 'accepted' })] });
    });
    const first = await call(routes, 'GET', '/workspace/invites');
    expect(first?.status).toBe(200);
    expect(jsonRow(first?.body)).toEqual({
      ok: true,
      payload: {
        invitations: [{
          id: 'a', workspaceId: 'ws-a', workspaceName: '空间a', inviterName: '小王', inviterEmail: 'wang@example.com',
          role: 'member', status: 'pending', createdAt: '2026-12-31T00:00:00Z', expiresAt: '2027-01-07T00:00:00Z',
        }],
      },
    });
    expect(calls).toEqual([['invitation', 'list', '--output', 'json']]);

    // A zero-workspace account is answered by the same single command.
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(1);
  });

  test('caches the list for 15s and coalesces concurrent reads', async () => {
    let now = 1_000;
    const calls: string[][] = [];
    let release: (() => void) | null = null;
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (calls.length === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return ok({ invitations: [inviteRow('a')] });
    }, { now: () => now });

    const first = call(routes, 'GET', '/workspace/invites');
    const second = call(routes, 'GET', '/workspace/invites');
    await Promise.resolve();
    release?.();
    const [one, two] = await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(jsonRow(one?.body)).toEqual(jsonRow(two?.body));

    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(1);

    now += WORKSPACE_INVITES_LIST_TTL_MS - 1;
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(1);

    now += 1;
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(2);
  });

  test('failures are never cached: consecutive server failures each run the CLI', async () => {
    let now = 1_000;
    let calls = 0;
    const routes = makeRoutes(async () => {
      calls += 1;
      return cliError('server', '平台 500', 5);
    }, { now: () => now });
    for (let index = 0; index < 2; index += 1) {
      const result = await call(routes, 'GET', '/workspace/invites');
      expect(jsonRow(result?.body)).toEqual({ ok: false, code: 'server', message: '平台 500' });
    }
    expect(calls).toBe(2);
    now += 1;
  });

  test('missing or null invitations is bad-output, not an empty list, and is not cached', async () => {
    const payloads: JsonRow[] = [{}, { invitations: null }];
    for (const payload of payloads) {
      let calls = 0;
      const routes = makeRoutes(async () => {
        calls += 1;
        return ok(payload);
      });
      const first = await call(routes, 'GET', '/workspace/invites');
      expect(jsonRow(first?.body)).toEqual({
        ok: false, code: 'bad-output', message: 'invitation list returned no invitations array',
      });
      await call(routes, 'GET', '/workspace/invites');
      expect(calls).toBe(2);
    }
  });

  test('too-old answers disabled and is cached for the TTL', async () => {
    let now = 1_000;
    let calls = 0;
    const routes = makeRoutes(async () => {
      calls += 1;
      return unknownCommand();
    }, { now: () => now });
    const first = await call(routes, 'GET', '/workspace/invites');
    expect(jsonRow(first?.body)).toEqual({ ok: true, disabled: true });
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toBe(1);
    now += WORKSPACE_INVITES_LIST_TTL_MS;
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toBe(2);
  });
});

describe('POST /workspace/invites/accept', () => {
  test('missing invitationId returns usage without running the CLI', async () => {
    let calls = 0;
    const routes = makeRoutes(async () => {
      calls += 1;
      return ok({ invitations: [] });
    });
    const result = await call(routes, 'POST', '/workspace/invites/accept', {});
    expect(jsonRow(result?.body)).toEqual({ ok: false, code: 'usage', message: 'invitationId is required' });
    expect(calls).toBe(0);
  });

  test('success invalidates the list cache and notifies membership change once', async () => {
    const calls: string[][] = [];
    let memberships = 0;
    let now = 1_000;
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (args[1] === 'accept') {
        return ok({ invitationId: 'inv-1', workspaceId: 'ws-1', workspaceName: '空间1', role: 'member' });
      }
      return ok({ invitations: [inviteRow('inv-1')] });
    }, { now: () => now, onWorkspaceMembershipChanged: () => { memberships += 1; } });

    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(1);
    const accepted = await call(routes, 'POST', '/workspace/invites/accept', { invitationId: '  inv-1  ' });
    expect(jsonRow(accepted?.body)).toEqual({
      ok: true, payload: { invitationId: 'inv-1', workspaceId: 'ws-1', workspaceName: '空间1', role: 'member' },
    });
    expect(calls[1]).toEqual(['invitation', 'accept', 'inv-1', '--output', 'json']);
    expect(memberships).toBe(1);

    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(3);
    now += 1;
  });

  test('gone codes invalidate the cache without a membership callback', async () => {
    for (const code of ['expired', 'invitation_not_pending', 'not-found']) {
      const calls: string[][] = [];
      let memberships = 0;
      const routes = makeRoutes(async (args) => {
        calls.push(args);
        if (args[1] === 'accept') return cliError(code, 'gone', 6);
        return ok({ invitations: [] });
      }, { onWorkspaceMembershipChanged: () => { memberships += 1; } });

      await call(routes, 'GET', '/workspace/invites');
      const failed = await call(routes, 'POST', '/workspace/invites/accept', { invitationId: 'inv-1' });
      expect(jsonRow(failed?.body)).toEqual({ ok: false, code, message: 'gone' });
      expect(memberships).toBe(0);
      await call(routes, 'GET', '/workspace/invites');
      expect(calls).toHaveLength(3);
    }
  });

  test('already_member invalidates the cache and refreshes membership', async () => {
    const calls: string[][] = [];
    let memberships = 0;
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (args[1] === 'accept') return cliError('already_member', '你已是成员', 3);
      return ok({ invitations: [] });
    }, { onWorkspaceMembershipChanged: () => { memberships += 1; } });

    await call(routes, 'GET', '/workspace/invites');
    const result = await call(routes, 'POST', '/workspace/invites/accept', { invitationId: 'inv-1' });
    expect(jsonRow(result?.body)).toEqual({ ok: false, code: 'already_member', message: '你已是成员' });
    expect(memberships).toBe(1);
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(3);
  });

  test('other failures keep the cache and do not notify membership', async () => {
    const calls: string[][] = [];
    let memberships = 0;
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (args[1] === 'accept') return cliError('no_seats', '席位不足', 1);
      return ok({ invitations: [] });
    }, { onWorkspaceMembershipChanged: () => { memberships += 1; } });

    await call(routes, 'GET', '/workspace/invites');
    const result = await call(routes, 'POST', '/workspace/invites/accept', { invitationId: 'inv-1' });
    expect(jsonRow(result?.body)).toEqual({ ok: false, code: 'no_seats', message: '席位不足' });
    expect(memberships).toBe(0);
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(2);
  });

  test('too-old maps to cli-too-old', async () => {
    const routes = makeRoutes(async () => unknownCommand());
    const result = await call(routes, 'POST', '/workspace/invites/accept', { invitationId: 'inv-1' });
    expect(jsonRow(result?.body)).toEqual({
      ok: false, code: 'cli-too-old', message: 'invitation commands are unavailable',
    });
  });
});

describe('POST /workspace/invites/decline', () => {
  test('success runs the decline command, invalidates the cache and never notifies membership', async () => {
    const calls: string[][] = [];
    let memberships = 0;
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (args[1] === 'decline') return ok({ invitationId: 'inv-2', status: 'declined' });
      return ok({ invitations: [inviteRow('inv-2')] });
    }, { onWorkspaceMembershipChanged: () => { memberships += 1; } });

    await call(routes, 'GET', '/workspace/invites');
    const result = await call(routes, 'POST', '/workspace/invites/decline', { invitationId: ' inv-2 ' });
    expect(jsonRow(result?.body)).toEqual({ ok: true, payload: { invitationId: 'inv-2', status: 'declined' } });
    expect(calls[1]).toEqual(['invitation', 'decline', 'inv-2', '--output', 'json']);
    expect(memberships).toBe(0);
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(3);
  });

  test('gone codes invalidate the cache, other failures keep it, and too-old maps to cli-too-old', async () => {
    for (const code of ['expired', 'invitation_not_pending', 'not-found']) {
      const calls: string[][] = [];
      const routes = makeRoutes(async (args) => {
        calls.push(args);
        if (args[1] === 'decline') return cliError(code, 'gone', 6);
        return ok({ invitations: [] });
      });
      await call(routes, 'GET', '/workspace/invites');
      await call(routes, 'POST', '/workspace/invites/decline', { invitationId: 'inv-1' });
      await call(routes, 'GET', '/workspace/invites');
      expect(calls).toHaveLength(3);
    }

    const calls: string[][] = [];
    const routes = makeRoutes(async (args) => {
      calls.push(args);
      if (args[1] === 'decline') return cliError('server', '500', 5);
      return ok({ invitations: [] });
    });
    await call(routes, 'GET', '/workspace/invites');
    await call(routes, 'POST', '/workspace/invites/decline', { invitationId: 'inv-1' });
    await call(routes, 'GET', '/workspace/invites');
    expect(calls).toHaveLength(2);

    const oldRoutes = makeRoutes(async () => unknownCommand());
    const old = await call(oldRoutes, 'POST', '/workspace/invites/decline', { invitationId: 'inv-1' });
    expect(jsonRow(old?.body)).toEqual({
      ok: false, code: 'cli-too-old', message: 'invitation commands are unavailable',
    });

    const missing = await call(oldRoutes, 'POST', '/workspace/invites/decline', {});
    expect(jsonRow(missing?.body)).toEqual({ ok: false, code: 'usage', message: 'invitationId is required' });
  });
});

test('other methods and paths return null', async () => {
  const routes = makeRoutes(async () => ok({ invitations: [] }));
  expect(await call(routes, 'POST', '/workspace/invites', {})).toBe(null);
  expect(await call(routes, 'GET', '/workspace/invites/accept')).toBe(null);
  expect(await call(routes, 'GET', '/workspace/invites/other')).toBe(null);
  expect(await call(routes, 'POST', '/workspace/invites/other', {})).toBe(null);
});

test('a throwing CLI is reported as command-failed and not cached', async () => {
  let calls = 0;
  const deps: WorkspaceInviteRoutesDeps = {
    runCli: async () => {
      calls += 1;
      throw new Error('spawn failed');
    },
    onWorkspaceMembershipChanged: () => {},
  };
  const routes = createWorkspaceInviteRoutes(deps);
  const first = await call(routes, 'GET', '/workspace/invites');
  expect(jsonRow(first?.body)).toEqual({ ok: false, code: 'command-failed', message: 'invitation command failed' });
  await call(routes, 'GET', '/workspace/invites');
  expect(calls).toBe(2);
});
