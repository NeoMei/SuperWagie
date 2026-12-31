// Workspace invitation routes. Everything here is injectable (CLI call,
// membership change callback, clock) so the contract can be tested without
// spawning the CLI; main.ts only wires it in.
import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { RunResult } from './cli.ts';
import { createTaskReplyCache } from './tasks.ts';

export type WorkspaceInviteItem = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  inviterName: string;
  inviterEmail: string;
  role: string;
  status: string;
  createdAt: string;
  expiresAt: string;
};

export const workspaceInviteListArgs = (): string[] => ['invitation', 'list', '--output', 'json'];
export const workspaceInviteAcceptArgs = (id: string): string[] => ['invitation', 'accept', id.trim(), '--output', 'json'];
export const workspaceInviteDeclineArgs = (id: string): string[] => ['invitation', 'decline', id.trim(), '--output', 'json'];

export type InvitationRunOutcome =
  | { kind: 'ok'; payload: JsonRow }
  | { kind: 'too-old' }
  | { kind: 'failed'; code: string; message: string };

export const interpretInvitationRun = (run: RunResult): InvitationRunOutcome => {
  if (run.timedOut) {
    return { kind: 'failed', code: 'cli-timeout', message: 'invitation command timed out' };
  }
  if (run.code === 0) {
    const payload = jsonRow(parseJson(run.stdout.trim()));
    if (payload) return { kind: 'ok', payload };
    return { kind: 'failed', code: 'bad-output', message: 'invitation command returned no JSON' };
  }
  const parsed = jsonRow(parseJson(run.stderr.trim()));
  const errCode = jsonText(parsed?.code)?.trim();
  const errMsg = jsonText(parsed?.error)?.trim() ?? '';
  if (errCode) {
    return { kind: 'failed', code: errCode, message: (errMsg || errCode).slice(0, 200) };
  }
  if (run.code === 1 && /unknown command/.test(run.stderr)) {
    return { kind: 'too-old' };
  }
  return {
    kind: 'failed',
    code: 'command-failed',
    message: (run.stderr.trim() || 'invitation command failed').slice(0, 200),
  };
};

const trimmedField = (row: JsonRow, key: string): string => jsonText(row[key])?.trim() ?? '';

export const normalizeWorkspaceInviteRows = (payload: JsonRow): WorkspaceInviteItem[] | null => {
  if (!Array.isArray(payload.invitations)) return null;
  const rows: WorkspaceInviteItem[] = [];
  for (const raw of payload.invitations) {
    const row = jsonRow(raw);
    if (!row) continue;
    const id = trimmedField(row, 'id');
    if (!id) continue;
    const status = trimmedField(row, 'status');
    if (status && status !== 'pending') continue;
    rows.push({
      id,
      workspaceId: trimmedField(row, 'workspaceId'),
      workspaceName: trimmedField(row, 'workspaceName'),
      inviterName: trimmedField(row, 'inviterName'),
      inviterEmail: trimmedField(row, 'inviterEmail'),
      role: trimmedField(row, 'role'),
      status,
      createdAt: trimmedField(row, 'createdAt'),
      expiresAt: trimmedField(row, 'expiresAt'),
    });
  }
  return rows;
};

export type WorkspaceInviteRoutesDeps = {
  runCli: (args: string[]) => Promise<RunResult>;
  onWorkspaceMembershipChanged: () => void;
  now?: () => number;
};

export const WORKSPACE_INVITES_LIST_TTL_MS = 15_000;

export type WorkspaceInviteRouteHandler = (input: {
  method: string;
  path: string;
  query: URLSearchParams;
  body: JsonRow | null;
}) => Promise<{ status: number; headers?: Record<string, string>; body: JsonValue } | null>;

const runInvitation = async (deps: WorkspaceInviteRoutesDeps, args: string[]): Promise<InvitationRunOutcome> => {
  let run: RunResult;
  try {
    run = await deps.runCli(args);
  } catch {
    return { kind: 'failed', code: 'command-failed', message: 'invitation command failed' };
  }
  return interpretInvitationRun(run);
};

const tooOldFailure = (): JsonRow => ({
  ok: false, code: 'cli-too-old', message: 'invitation commands are unavailable',
});

const usageResult = (message: string) => ({
  status: 200,
  body: { ok: false, code: 'usage', message },
});

const isGoneCode = (code: string): boolean => (
  code === 'expired' || code === 'invitation_not_pending' || code === 'not-found'
);

export const createWorkspaceInviteRoutes = (deps: WorkspaceInviteRoutesDeps): WorkspaceInviteRouteHandler => {
  const now = deps.now ?? Date.now;
  const invitesCache = createTaskReplyCache<JsonRow>(WORKSPACE_INVITES_LIST_TTL_MS, now);

  const listRoute = async (): Promise<{ status: number; body: JsonValue }> => {
    const body = await invitesCache.get('all', async () => {
      const outcome = await runInvitation(deps, workspaceInviteListArgs());
      if (outcome.kind === 'too-old') return { ok: true, disabled: true };
      if (outcome.kind === 'failed') {
        invitesCache.invalidate();
        return { ok: false, code: outcome.code, message: outcome.message };
      }
      const rows = normalizeWorkspaceInviteRows(outcome.payload);
      if (rows === null) {
        invitesCache.invalidate();
        return { ok: false, code: 'bad-output', message: 'invitation list returned no invitations array' };
      }
      return { ok: true, payload: { invitations: rows } };
    });
    return { status: 200, body };
  };

  return async ({ method, path, body }) => {
    const route = `${method} ${path}`;

    if (route === 'GET /workspace/invites') {
      return listRoute();
    }

    if (route === 'POST /workspace/invites/accept') {
      const invitationId = jsonText(body?.invitationId)?.trim() ?? '';
      if (!invitationId) return usageResult('invitationId is required');
      const outcome = await runInvitation(deps, workspaceInviteAcceptArgs(invitationId));
      if (outcome.kind === 'too-old') return { status: 200, body: tooOldFailure() };
      if (outcome.kind === 'ok') {
        invitesCache.invalidate();
        deps.onWorkspaceMembershipChanged();
        return { status: 200, body: { ok: true, payload: outcome.payload } };
      }
      if (isGoneCode(outcome.code)) {
        invitesCache.invalidate();
      } else if (outcome.code === 'already_member') {
        invitesCache.invalidate();
        deps.onWorkspaceMembershipChanged();
      }
      return { status: 200, body: { ok: false, code: outcome.code, message: outcome.message } };
    }

    if (route === 'POST /workspace/invites/decline') {
      const invitationId = jsonText(body?.invitationId)?.trim() ?? '';
      if (!invitationId) return usageResult('invitationId is required');
      const outcome = await runInvitation(deps, workspaceInviteDeclineArgs(invitationId));
      if (outcome.kind === 'too-old') return { status: 200, body: tooOldFailure() };
      if (outcome.kind === 'ok') {
        invitesCache.invalidate();
        return { status: 200, body: { ok: true, payload: outcome.payload } };
      }
      if (isGoneCode(outcome.code)) invitesCache.invalidate();
      return { status: 200, body: { ok: false, code: outcome.code, message: outcome.message } };
    }

    return null;
  };
};
