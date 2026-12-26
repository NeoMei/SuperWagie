// Project-group service routes. Everything here is injectable (CLI call,
// workspace probe, cooldown, clock, events client) so the contract can be
// tested without spawning the CLI or a daemon; main.ts only wires it in.
import { jsonRow, jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { RunResult } from './cli.ts';
import {
  groupBindArgs, groupBindingsArgs, groupDeliveriesArgs, groupDeliveryAckArgs, groupInviteArgs, groupInvitesArgs,
  interpretGroupBindings, interpretGroupInviteDetail, interpretGroupInvites, interpretGroupRun,
  type GroupBinding, type GroupInvite, type GroupRunOutcome,
} from './groups.ts';
import {
  createTaskReplyCache, isNotFoundRetryableAck, parseDeliveryAckRequest,
  type ReplyCache, type TaskReply, type WorkspaceCooldown, type WorkspaceProbe,
} from './tasks.ts';
import { clampWait, type TeamEventsClient } from './teamEvents.ts';

const GROUP_LIST_TTL_MS = 5_000;

export type GroupRoutesDeps = {
  runGroupCli: (args: string[]) => Promise<RunResult>;
  workspaceList: () => Promise<WorkspaceProbe>;
  groupEvents: TeamEventsClient;
  cooldown: WorkspaceCooldown;
  now?: () => number;
};

export type GroupRouteInput = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: JsonRow | null;
};

export type GroupRouteResult = {
  status: number;
  headers?: Record<string, string>;
  body: JsonValue;
};

export type GroupRouteHandler = (input: GroupRouteInput) => Promise<GroupRouteResult | null>;

type WorkspaceItem = { id: string; name: string };

type CliFailure = { code: string; message: string; tooOld: boolean };

type GroupListBody =
  | { ok: true; payload: JsonRow }
  | { ok: true; disabled: true }
  | { ok: false; code: string; message: string };

const failureBody = (failure: CliFailure): JsonRow => ({
  ok: false, code: failure.code, message: failure.message,
});

const tooOldFailure = (): CliFailure => ({
  code: 'cli-too-old', message: 'group commands are unavailable', tooOld: true,
});

const failureOfReply = (reply: { code: string; message: string }): CliFailure => ({
  code: reply.code, message: reply.message, tooOld: false,
});

const runSafely = async (deps: GroupRoutesDeps, args: string[]): Promise<GroupRunOutcome> => {
  try {
    return interpretGroupRun(await deps.runGroupCli(args));
  } catch {
    return { kind: 'failed', reply: { ok: false, code: 'internal-error', message: 'group command failed' } };
  }
};

type WorkspaceProbeOutcome =
  | { kind: 'ok'; workspaces: WorkspaceItem[] }
  | { kind: 'disabled' }
  | { kind: 'failed'; failure: CliFailure };

const probeWorkspaces = async (deps: GroupRoutesDeps): Promise<WorkspaceProbeOutcome> => {
  let probe: WorkspaceProbe;
  try {
    probe = await deps.workspaceList();
  } catch {
    return {
      kind: 'failed',
      failure: { code: 'workspace-list-failed', message: 'no workspace could be read', tooOld: false },
    };
  }
  if (probe.kind === 'too-old') return { kind: 'disabled' };
  if (probe.kind === 'failed') return { kind: 'failed', failure: failureOfReply(probe.reply) };
  const workspaces: WorkspaceItem[] = [];
  for (const workspace of probe.workspaces) {
    const id = workspace.id?.trim() ?? '';
    if (!id) continue;
    workspaces.push({ id, name: workspace.name ?? '' });
  }
  return { kind: 'ok', workspaces };
};

type ListInterpret<T> = (reply: TaskReply) => { kind: 'ok'; items: T[] } | { kind: 'failed'; code: string };

const parseListOutcome = <T>(
  outcome: GroupRunOutcome,
  interpret: ListInterpret<T>,
): { ok: true; items: T[] } | { ok: false; failure: CliFailure } => {
  if (outcome.kind === 'too-old') return { ok: false, failure: tooOldFailure() };
  if (outcome.kind === 'failed') return { ok: false, failure: failureOfReply(outcome.reply) };
  const parsed = interpret({ ok: true, payload: outcome.payload });
  if (parsed.kind === 'failed') {
    return {
      ok: false,
      failure: {
        code: parsed.code,
        message: parsed.code === 'bad-output' ? 'group command returned no JSON list' : parsed.code,
        tooOld: false,
      },
    };
  }
  return { ok: true, items: parsed.items };
};

const collectGroupList = async <T>(
  deps: GroupRoutesDeps,
  workspaces: WorkspaceItem[],
  argsOf: (workspaceId: string) => string[],
  interpret: ListInterpret<T>,
  mapRow: (item: T, workspace: WorkspaceItem) => T,
): Promise<{ kind: 'ok'; rows: T[] } | { kind: 'disabled' } | { kind: 'failed'; failure: CliFailure }> => {
  const results = await Promise.all(workspaces.map(async (workspace) => {
    const parsed = parseListOutcome(await runSafely(deps, argsOf(workspace.id)), interpret);
    return parsed.ok
      ? { ok: true as const, rows: parsed.items.map((item) => mapRow(item, workspace)) }
      : { ok: false as const, failure: parsed.failure };
  }));
  const rows: T[] = [];
  const failures: CliFailure[] = [];
  for (const result of results) {
    if (result.ok) rows.push(...result.rows);
    else failures.push(result.failure);
  }
  if (results.some((result) => result.ok)) return { kind: 'ok', rows };
  if (failures.every((failure) => failure.tooOld || failure.code === 'not-found')) return { kind: 'disabled' };
  const first = failures[0];
  return first ? { kind: 'failed', failure: first } : { kind: 'disabled' };
};

const listBodyOf = <T extends JsonRow>(
  collected: { kind: 'ok'; rows: T[] } | { kind: 'disabled' } | { kind: 'failed'; failure: CliFailure },
  payloadKey: string,
): GroupListBody => {
  if (collected.kind === 'ok') return { ok: true, payload: { [payloadKey]: collected.rows } };
  if (collected.kind === 'disabled') return { ok: true, disabled: true };
  return failureBody(collected.failure);
};

const invitesInterpret: ListInterpret<GroupInvite> = (reply) => {
  const parsed = interpretGroupInvites(reply);
  return parsed.kind === 'ok' ? { kind: 'ok', items: parsed.invites } : parsed;
};

const bindingsInterpret: ListInterpret<GroupBinding> = (reply) => {
  const parsed = interpretGroupBindings(reply);
  return parsed.kind === 'ok' ? { kind: 'ok', items: parsed.bindings } : parsed;
};

const usageResult = (message: string): GroupRouteResult => ({
  status: 400,
  body: { ok: false, code: 'usage', message },
});

const failedOutcomeResult = (outcome: Exclude<GroupRunOutcome, { kind: 'ok' }>): GroupRouteResult => ({
  status: 200,
  body: outcome.kind === 'too-old' ? failureBody(tooOldFailure()) : outcome.reply,
});

export const createGroupRoutes = (deps: GroupRoutesDeps): GroupRouteHandler => {
  const now = deps.now ?? Date.now;
  const invitesCache = createTaskReplyCache<GroupListBody>(GROUP_LIST_TTL_MS, now);
  const bindingsCache = createTaskReplyCache<GroupListBody>(GROUP_LIST_TTL_MS, now);

  const listRoute = async <T extends JsonRow>(
    payloadKey: 'invites' | 'bindings',
    argsOf: (workspaceId: string) => string[],
    interpret: ListInterpret<T>,
    mapRow: (item: T, workspace: WorkspaceItem) => T,
    cache: ReplyCache<GroupListBody>,
  ): Promise<GroupRouteResult> => {
    const probed = await probeWorkspaces(deps);
    if (probed.kind === 'disabled') return { status: 200, body: { ok: true, disabled: true } };
    if (probed.kind === 'failed') return { status: 200, body: failureBody(probed.failure) };
    if (probed.workspaces.length === 0) return { status: 200, body: { ok: true, payload: { [payloadKey]: [] } } };
    const key = probed.workspaces.map((workspace) => workspace.id).join('|');
    const body = await cache.get(key, async () => {
      const collected = await collectGroupList<T>(deps, probed.workspaces, argsOf, interpret, mapRow);
      return listBodyOf<T>(collected, payloadKey);
    });
    return { status: 200, body };
  };

  return async ({ method, path, query, body }) => {
    const route = `${method} ${path}`;

    if (route === 'GET /group/invites') {
      return listRoute<GroupInvite>(
        'invites',
        groupInvitesArgs,
        invitesInterpret,
        (item, workspace) => ({ ...item, workspaceId: workspace.id, workspaceName: workspace.name }),
        invitesCache,
      );
    }

    if (route === 'GET /group/bindings') {
      return listRoute<GroupBinding>(
        'bindings',
        groupBindingsArgs,
        bindingsInterpret,
        (item, workspace) => ({ ...item, workspaceId: item.workspaceId || workspace.id }),
        bindingsCache,
      );
    }

    if (route === 'POST /group/invite') {
      const memberId = jsonText(body?.memberId)?.trim() ?? '';
      const workspaceId = jsonText(body?.workspaceId)?.trim() ?? '';
      if (!memberId || !workspaceId) return usageResult('memberId and workspaceId are required');
      const outcome = await runSafely(deps, groupInviteArgs(memberId, workspaceId));
      if (outcome.kind !== 'ok') return failedOutcomeResult(outcome);
      const detail = interpretGroupInviteDetail({ ok: true, payload: outcome.payload });
      if (detail.kind === 'failed') {
        return {
          status: 200,
          body: {
            ok: false,
            code: detail.code,
            message: detail.code === 'bad-output' ? 'group invite returned no usable detail' : detail.code,
          },
        };
      }
      return { status: 200, body: { ok: true, payload: detail.detail } };
    }

    if (route === 'POST /group/bind') {
      const memberId = jsonText(body?.memberId)?.trim() ?? '';
      const sessionId = jsonText(body?.sessionId)?.trim() ?? '';
      const directory = jsonText(body?.directory)?.trim() ?? '';
      const workspaceId = jsonText(body?.workspaceId)?.trim() ?? '';
      if (!memberId || !sessionId || !directory || !workspaceId) {
        return usageResult('memberId, sessionId, directory and workspaceId are required');
      }
      const args = groupBindArgs({
        memberId,
        sessionId,
        directory,
        promptDispatched: body?.promptDispatched === true,
        rebind: body?.rebind === true,
        workspaceId,
      });
      if (!args) return usageResult('memberId, sessionId, directory and workspaceId are required');
      const outcome = await runSafely(deps, args);
      if (outcome.kind !== 'ok') return failedOutcomeResult(outcome);
      invitesCache.invalidate();
      bindingsCache.invalidate();
      return { status: 200, body: { ok: true, payload: outcome.payload } };
    }

    if (route === 'GET /group/deliveries') {
      const probed = await probeWorkspaces(deps);
      if (probed.kind === 'disabled') return { status: 200, body: failureBody(tooOldFailure()) };
      if (probed.kind === 'failed') return { status: 200, body: failureBody(probed.failure) };
      const active = probed.workspaces.filter((workspace) => !deps.cooldown.isCooling(workspace.id));
      if (active.length === 0) return { status: 200, body: { ok: true, payload: { deliveries: [] } } };
      const results = await Promise.all(active.map(async (workspace) => {
        const outcome = await runSafely(deps, groupDeliveriesArgs(workspace.id));
        if (outcome.kind === 'too-old') return { ok: false as const, failure: tooOldFailure() };
        if (outcome.kind === 'failed') return { ok: false as const, failure: failureOfReply(outcome.reply) };
        const payload = jsonRow(outcome.payload);
        const list = Array.isArray(payload?.deliveries) ? payload.deliveries : null;
        if (!list) {
          return {
            ok: false as const,
            failure: { code: 'bad-output', message: 'group deliveries returned no JSON list', tooOld: false },
          };
        }
        const rows: JsonRow[] = [];
        for (const raw of list) {
          const row = jsonRow(raw);
          if (!row) continue;
          const rowWorkspace = jsonText(row.workspaceId)?.trim() ?? '';
          rows.push(rowWorkspace ? row : { ...row, workspaceId: workspace.id });
        }
        return { ok: true as const, rows };
      }));
      const deliveries: JsonRow[] = [];
      const failures: CliFailure[] = [];
      for (const result of results) {
        if (result.ok) deliveries.push(...result.rows);
        else failures.push(result.failure);
      }
      if (results.some((result) => result.ok)) {
        return { status: 200, body: { ok: true, payload: { deliveries } } };
      }
      const first = failures[0] ?? {
        code: 'deliveries-failed', message: 'no workspace could be read', tooOld: false,
      };
      return { status: 200, body: failureBody(first) };
    }

    if (route === 'POST /group/deliveries/ack') {
      const request = parseDeliveryAckRequest(body);
      const args = request ? groupDeliveryAckArgs(request) : null;
      if (!request || !args) {
        return usageResult('messageId, workspaceId, leaseToken, status and retryable are required');
      }
      if (isNotFoundRetryableAck(request)) deps.cooldown.record(request.workspaceId);
      const outcome = await runSafely(deps, args);
      if (outcome.kind !== 'ok') return failedOutcomeResult(outcome);
      return { status: 200, body: { ok: true, payload: outcome.payload } };
    }

    if (route === 'GET /group/events') {
      const wait = clampWait(query.get('wait'));
      const afterParam = query.get('after');
      const after = afterParam === null || afterParam === '' ? null : afterParam;
      const outcome = await deps.groupEvents.poll({ after, wait });
      if (outcome.busy) {
        return {
          status: 429,
          headers: { 'Retry-After': '2' },
          body: { ok: false, code: 'busy', retry_after_ms: 2000 },
        };
      }
      return {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
        body: outcome.body,
      };
    }

    return null;
  };
};
