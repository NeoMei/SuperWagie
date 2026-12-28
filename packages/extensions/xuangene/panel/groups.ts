// Project-group panel flows: response normalization, session request shape and
// the invite -> startSession -> bind pipeline. No iframe/DOM here.
import type { StartSessionRequest, StartSessionResult } from '@openchamber/sdk';

import { jsonNumber, jsonRow, jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { BindResult, HandoffChoice } from './handoff.ts';

export type GroupInvite = {
  memberId: string;
  memberName: string;
  duty: string;
  groupId: string;
  groupName: string;
  rulesVersion: number | null;
  desktopAgentId: string;
  deviceName: string;
  workspaceId: string;
  workspaceName: string;
};

export type GroupInviteDetail = {
  memberId: string;
  memberName: string;
  duty: string;
  groupId: string;
  groupName: string;
  rulesVersion: number | null;
  desktopAgentId: string;
  deviceName: string;
  workspaceId: string;
  sessionTitle: string;
  firstPrompt: string;
};

export type GroupBinding = {
  workspaceId: string;
  groupId: string;
  groupName: string;
  memberId: string;
  memberName: string;
  sessionId: string;
  sessionTitle: string;
  directory: string;
  joinedAt: string | null;
};

export type GroupInvitesOutcome =
  | { kind: 'ok'; invites: GroupInvite[] }
  | { kind: 'disabled' }
  | { kind: 'failed'; code: string; message: string };

export type GroupBindingsOutcome =
  | { kind: 'ok'; bindings: GroupBinding[] }
  | { kind: 'disabled' }
  | { kind: 'failed'; code: string; message: string };

const trimmed = (value: JsonValue | undefined): string => jsonText(value)?.trim() ?? '';

type GroupListFailure = { kind: 'failed'; code: string; message: string };

const failedFromReply = (row: JsonRow): GroupListFailure => ({
  kind: 'failed',
  code: jsonText(row.code) ?? 'bad-output',
  message: jsonText(row.message) ?? '',
});

const rowsOf = (payload: JsonValue | undefined, key: string): JsonRow[] | null => {
  const row = jsonRow(payload);
  const list = row?.[key];
  if (!Array.isArray(list)) return null;
  const rows: JsonRow[] = [];
  for (const item of list) {
    const entry = jsonRow(item);
    if (entry) rows.push(entry);
  }
  return rows;
};

const inviteRowOf = (row: JsonRow): GroupInvite | null => {
  const memberId = trimmed(row.memberId);
  const memberName = trimmed(row.memberName);
  const groupId = trimmed(row.groupId);
  const groupName = trimmed(row.groupName);
  const workspaceId = trimmed(row.workspaceId);
  if (!memberId || !memberName || !groupId || !groupName || !workspaceId) return null;
  return {
    memberId,
    memberName,
    duty: trimmed(row.duty),
    groupId,
    groupName,
    rulesVersion: jsonNumber(row.rulesVersion),
    desktopAgentId: trimmed(row.desktopAgentId),
    deviceName: trimmed(row.deviceName),
    workspaceId,
    workspaceName: trimmed(row.workspaceName),
  };
};

export const normalizeGroupInvites = (reply: JsonValue | undefined): GroupInvitesOutcome => {
  const row = jsonRow(reply);
  if (!row) return { kind: 'failed', code: 'bad-output', message: '' };
  if (row.ok === false) return failedFromReply(row);
  if (row.ok !== true) return { kind: 'failed', code: 'bad-output', message: '' };
  if (row.disabled === true) return { kind: 'disabled' };
  const rows = rowsOf(row.payload, 'invites');
  if (!rows) return { kind: 'failed', code: 'bad-output', message: '' };
  const invites: GroupInvite[] = [];
  for (const entry of rows) {
    const invite = inviteRowOf(entry);
    if (invite) invites.push(invite);
  }
  return { kind: 'ok', invites };
};

const bindingRowOf = (row: JsonRow): GroupBinding | null => {
  const groupId = trimmed(row.groupId);
  const memberId = trimmed(row.memberId);
  const sessionId = trimmed(row.sessionId);
  if (!groupId || !memberId || !sessionId) return null;
  const joinedAt = trimmed(row.joinedAt);
  return {
    workspaceId: trimmed(row.workspaceId),
    groupId,
    groupName: trimmed(row.groupName),
    memberId,
    memberName: trimmed(row.memberName),
    sessionId,
    sessionTitle: trimmed(row.sessionTitle),
    directory: trimmed(row.directory),
    joinedAt: joinedAt || null,
  };
};

export const normalizeGroupBindings = (reply: JsonValue | undefined): GroupBindingsOutcome => {
  const row = jsonRow(reply);
  if (!row) return { kind: 'failed', code: 'bad-output', message: '' };
  if (row.ok === false) return failedFromReply(row);
  if (row.ok !== true) return { kind: 'failed', code: 'bad-output', message: '' };
  if (row.disabled === true) return { kind: 'disabled' };
  const rows = rowsOf(row.payload, 'bindings');
  if (!rows) return { kind: 'failed', code: 'bad-output', message: '' };
  const bindings: GroupBinding[] = [];
  for (const entry of rows) {
    const binding = bindingRowOf(entry);
    if (binding) bindings.push(binding);
  }
  return { kind: 'ok', bindings };
};

export const groupSessionRequest = (
  invite: GroupInviteDetail,
  directory: string,
  model: string | null,
): StartSessionRequest => {
  const request: StartSessionRequest = {
    providerId: 'xuangene',
    id: invite.memberId,
    title: invite.sessionTitle,
    text: invite.firstPrompt,
    url: `https://xuangene.local/project-group/${encodeURIComponent(invite.groupId)}/${encodeURIComponent(invite.memberId)}`,
    directory,
    navigation: 'preserve',
    metadata: {
      openchamber: {
        xuangene: {
          projectGroup: {
            groupId: invite.groupId,
            memberId: invite.memberId,
            workspaceId: invite.workspaceId,
          },
        },
      },
    },
  };
  if (model) request.model = model;
  return request;
};

export type GroupBindInput = {
  memberId: string;
  sessionId: string;
  directory: string;
  promptDispatched: boolean;
  rebind: boolean;
  workspaceId: string;
};

export type GroupJoinError =
  | { kind: 'directory-missing' }
  | { kind: 'invalid-invite'; field: 'firstPrompt' | 'sessionTitle' }
  | { kind: 'create-failed'; failure: string }
  | { kind: 'prompt-not-sent'; sessionId: string; directory: string }
  | { kind: 'bind-failed'; code: string | null; message: string | null; sessionId: string; directory: string };

export type GroupJoinOutcome =
  | { ok: true; sessionId: string; directory: string }
  | { ok: false; error: GroupJoinError };

export type GroupJoinEffects = {
  directoryUsable: (path: string) => Promise<boolean>;
  create: (request: StartSessionRequest) => Promise<StartSessionResult>;
  bind: (input: GroupBindInput) => Promise<BindResult>;
};

export const runGroupJoin = async (
  input: { detail: GroupInviteDetail; choice: HandoffChoice; rebind: boolean },
  effects: GroupJoinEffects,
): Promise<GroupJoinOutcome> => {
  const { detail, choice } = input;
  const directory = choice.directory.trim();
  const usable = await effects.directoryUsable(directory).catch(() => false);
  if (!usable) return { ok: false, error: { kind: 'directory-missing' } };
  const firstPrompt = detail.firstPrompt.trim();
  if (!firstPrompt) return { ok: false, error: { kind: 'invalid-invite', field: 'firstPrompt' } };
  const sessionTitle = detail.sessionTitle.trim();
  if (!sessionTitle) return { ok: false, error: { kind: 'invalid-invite', field: 'sessionTitle' } };

  const started = await effects.create(groupSessionRequest({ ...detail, firstPrompt, sessionTitle }, directory, choice.model));
  if (started.sessionId === null) {
    return { ok: false, error: { kind: 'create-failed', failure: started.failure } };
  }
  const sessionId = started.sessionId;
  const sessionDirectory = started.directory ?? directory;
  if (started.sent !== 'sent') {
    return { ok: false, error: { kind: 'prompt-not-sent', sessionId, directory: sessionDirectory } };
  }

  const bound = await effects.bind({
    memberId: detail.memberId,
    sessionId,
    directory: sessionDirectory,
    promptDispatched: true,
    rebind: input.rebind,
    workspaceId: detail.workspaceId,
  });
  if (!bound.ok) {
    return {
      ok: false,
      error: {
        kind: 'bind-failed',
        code: bound.code,
        message: bound.message,
        sessionId,
        directory: sessionDirectory,
      },
    };
  }
  return { ok: true, sessionId, directory: sessionDirectory };
};

export type GroupRetryBindInput = {
  memberId: string;
  sessionId: string;
  directory: string;
  workspaceId: string;
  rebind: boolean;
  /** A conflict (member already bound elsewhere) may be retried once as --rebind on the same session. */
  allowRebindOnConflict?: boolean;
};

/** Retries a bind on an existing session; never creates a session. */
export const retryGroupBind = async (
  input: GroupRetryBindInput,
  effects: Pick<GroupJoinEffects, 'bind'>,
): Promise<BindResult> => {
  const request: GroupBindInput = {
    memberId: input.memberId,
    sessionId: input.sessionId,
    directory: input.directory,
    promptDispatched: true,
    rebind: input.rebind,
    workspaceId: input.workspaceId,
  };
  const first = await effects.bind(request);
  if (first.ok || first.code !== 'conflict' || input.rebind || input.allowRebindOnConflict !== true) return first;
  return effects.bind({ ...request, rebind: true });
};
