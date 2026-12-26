// Project-group CLI argv and response parsing. No spawning or network here:
// the same shape as tasks.ts, with the one difference that an old binary is
// recognised before interpretRun folds unknown commands into cli-too-old.
import { jsonNumber, jsonRow, jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { RunResult } from './cli.ts';
import { interpretRun, type DeliveryAckRequest, type TaskFailure, type TaskReply } from './tasks.ts';

export const groupInvitesArgs = (workspaceId: string): string[] => (
  ['group', 'invites', '--output', 'json', '--workspace-id', workspaceId.trim()]
);

export const groupInviteArgs = (memberId: string, workspaceId: string): string[] => (
  ['group', 'invite', memberId.trim(), '--output', 'json', '--workspace-id', workspaceId.trim()]
);

export type GroupBindRequest = {
  memberId: string;
  sessionId: string;
  directory: string;
  promptDispatched: boolean;
  rebind?: boolean;
  workspaceId: string;
};

/** Like task bind, no --output json: stdout is JSON regardless of the flag. */
export const groupBindArgs = (input: GroupBindRequest): string[] | null => {
  const memberId = input.memberId.trim();
  const sessionId = input.sessionId.trim();
  const directory = input.directory.trim();
  const workspaceId = input.workspaceId.trim();
  if (!memberId || !sessionId || !directory || !workspaceId) return null;
  const args = [
    'group', 'bind', memberId,
    '--session', sessionId,
    '--dir', directory,
    `--prompt-dispatched=${input.promptDispatched === true}`,
  ];
  if (input.rebind) args.push('--rebind');
  args.push('--workspace-id', workspaceId);
  return args;
};

export const groupBindingsArgs = (workspaceId: string): string[] => (
  ['group', 'bindings', '--output', 'json', '--workspace-id', workspaceId.trim()]
);

export const groupDeliveriesArgs = (workspaceId: string): string[] => (
  ['group', 'deliveries', '--output', 'json', '--workspace-id', workspaceId.trim()]
);

export const groupDeliveryAckArgs = (input: DeliveryAckRequest): string[] | null => {
  const messageId = input.messageId.trim();
  const workspaceId = input.workspaceId.trim();
  const leaseToken = input.leaseToken.trim();
  if (!messageId || !workspaceId || !leaseToken) return null;
  const code = input.code?.trim() ?? '';
  const error = input.error?.trim() ?? '';
  const base = ['group', 'delivery-ack', messageId, '--workspace-id', workspaceId, '--lease-token', leaseToken];
  if (input.status === 'delivered') {
    if (input.retryable !== undefined || code || error) return null;
    return [...base, '--status', 'delivered', '--output', 'json'];
  }
  if (input.status !== 'failed') return null;
  if (input.retryable !== true && input.retryable !== false) return null;
  if (code && !/^[A-Z0-9_]{1,64}$/.test(code)) return null;
  if (!input.retryable && !code) return null;
  if (input.retryable && !code && !error) return null;
  const args = [...base, '--status', 'failed', `--retryable=${input.retryable}`];
  if (code) args.push('--code', code);
  if (error) args.push('--error', error);
  args.push('--output', 'json');
  return args;
};

export type GroupRunOutcome =
  | { kind: 'too-old' }
  | { kind: 'ok'; payload: JsonValue }
  | { kind: 'failed'; reply: TaskFailure };

/**
 * Cobra's prose is the only old-CLI signal; every other unparseable stderr
 * stays a failure so a network reset cannot hide the project-group sections.
 */
export const interpretGroupRun = (run: RunResult): GroupRunOutcome => {
  if (run.code === 1 && /unknown command/.test(run.stderr)) return { kind: 'too-old' };
  const reply = interpretRun(run);
  if (reply.ok) return { kind: 'ok', payload: reply.payload };
  return { kind: 'failed', reply };
};

const trimmed = (value: JsonValue | undefined): string => jsonText(value)?.trim() ?? '';

const rowsOf = (payload: JsonValue, key: string): JsonRow[] | null => {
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

/** Required fields are memberId, memberName, groupId and groupName. */
const inviteRowOf = (row: JsonRow): GroupInvite | null => {
  const memberId = trimmed(row.memberId);
  const memberName = trimmed(row.memberName);
  const groupId = trimmed(row.groupId);
  const groupName = trimmed(row.groupName);
  if (!memberId || !memberName || !groupId || !groupName) return null;
  return {
    memberId,
    memberName,
    duty: trimmed(row.duty),
    groupId,
    groupName,
    rulesVersion: jsonNumber(row.rulesVersion),
    desktopAgentId: trimmed(row.desktopAgentId),
    deviceName: trimmed(row.deviceName),
  };
};

export type GroupInvite = {
  memberId: string;
  memberName: string;
  duty: string;
  groupId: string;
  groupName: string;
  rulesVersion: number | null;
  desktopAgentId: string;
  deviceName: string;
};

export type GroupInviteListOutcome =
  | { kind: 'ok'; invites: GroupInvite[] }
  | { kind: 'failed'; code: string };

export const interpretGroupInvites = (reply: TaskReply): GroupInviteListOutcome => {
  if (!reply.ok) return { kind: 'failed', code: reply.code };
  const rows = rowsOf(reply.payload, 'invites');
  if (!rows) return { kind: 'failed', code: 'bad-output' };
  const invites: GroupInvite[] = [];
  for (const row of rows) {
    const invite = inviteRowOf(row);
    if (invite) invites.push(invite);
  }
  return { kind: 'ok', invites };
};

export type GroupInviteDetail = GroupInvite & {
  workspaceId: string;
  sessionTitle: string;
  firstPrompt: string;
};

export type GroupInviteDetailOutcome =
  | { kind: 'ok'; detail: GroupInviteDetail }
  | { kind: 'failed'; code: string };

export const interpretGroupInviteDetail = (reply: TaskReply): GroupInviteDetailOutcome => {
  if (!reply.ok) return { kind: 'failed', code: reply.code };
  const row = jsonRow(reply.payload);
  if (!row) return { kind: 'failed', code: 'bad-output' };
  const invite = inviteRowOf(row);
  const workspaceId = trimmed(row.workspaceId);
  const sessionTitle = trimmed(row.sessionTitle);
  const firstPrompt = trimmed(row.firstPrompt);
  if (!invite || !workspaceId || !sessionTitle || !firstPrompt) return { kind: 'failed', code: 'bad-output' };
  return { kind: 'ok', detail: { ...invite, workspaceId, sessionTitle, firstPrompt } };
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

export type GroupBindingsOutcome =
  | { kind: 'ok'; bindings: GroupBinding[] }
  | { kind: 'failed'; code: string };

export const interpretGroupBindings = (reply: TaskReply): GroupBindingsOutcome => {
  if (!reply.ok) return { kind: 'failed', code: reply.code };
  const rows = rowsOf(reply.payload, 'bindings');
  if (!rows) return { kind: 'failed', code: 'bad-output' };
  const bindings: GroupBinding[] = [];
  for (const row of rows) {
    const groupId = trimmed(row.groupId);
    const memberId = trimmed(row.memberId);
    const sessionId = trimmed(row.sessionId);
    if (!groupId || !memberId || !sessionId) continue;
    const joinedAt = trimmed(row.joinedAt);
    bindings.push({
      workspaceId: trimmed(row.workspaceId),
      groupId,
      groupName: trimmed(row.groupName),
      memberId,
      memberName: trimmed(row.memberName),
      sessionId,
      sessionTitle: trimmed(row.sessionTitle),
      directory: trimmed(row.directory),
      joinedAt: joinedAt || null,
    });
  }
  return { kind: 'ok', bindings };
};
