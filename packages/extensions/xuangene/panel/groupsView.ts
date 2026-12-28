// Pure state/normalization helpers for the project-group panel sections.
import { jsonNumber, jsonRow, jsonText, type JsonValue } from '../shared/json.ts';
import {
  normalizeGroupBindings, normalizeGroupInvites,
  type GroupBinding, type GroupInvite, type GroupInviteDetail,
} from './groups.ts';

export type GroupListsState = {
  invites: GroupInvite[];
  bindings: GroupBinding[];
  invitesDisabled: boolean;
  bindingsDisabled: boolean;
};

export type GroupListsUpdate = { changed: boolean; state: GroupListsState };

export const createGroupListsState = (): GroupListsState => ({
  invites: [],
  bindings: [],
  invitesDisabled: false,
  bindingsDisabled: false,
});

export const applyGroupInvites = (state: GroupListsState, reply: JsonValue | undefined): GroupListsUpdate => {
  const outcome = normalizeGroupInvites(reply);
  if (outcome.kind === 'failed') return { changed: false, state };
  if (outcome.kind === 'disabled') {
    if (state.invitesDisabled && state.invites.length === 0) return { changed: false, state };
    return { changed: true, state: { ...state, invites: [], invitesDisabled: true } };
  }
  if (!state.invitesDisabled && JSON.stringify(state.invites) === JSON.stringify(outcome.invites)) {
    return { changed: false, state };
  }
  return { changed: true, state: { ...state, invites: outcome.invites, invitesDisabled: false } };
};

export const applyGroupBindings = (state: GroupListsState, reply: JsonValue | undefined): GroupListsUpdate => {
  const outcome = normalizeGroupBindings(reply);
  if (outcome.kind === 'failed') return { changed: false, state };
  if (outcome.kind === 'disabled') {
    if (state.bindingsDisabled && state.bindings.length === 0) return { changed: false, state };
    return { changed: true, state: { ...state, bindings: [], bindingsDisabled: true } };
  }
  if (!state.bindingsDisabled && JSON.stringify(state.bindings) === JSON.stringify(outcome.bindings)) {
    return { changed: false, state };
  }
  return { changed: true, state: { ...state, bindings: outcome.bindings, bindingsDisabled: false } };
};

export type GroupInviteDetailOutcome =
  | { kind: 'ok'; detail: GroupInviteDetail }
  | { kind: 'failed'; code: string; message: string };

const trimmed = (value: JsonValue | undefined): string => jsonText(value)?.trim() ?? '';

const detailFailed = (code: string, message: string): GroupInviteDetailOutcome => ({
  kind: 'failed', code, message,
});

export const normalizeGroupInviteDetail = (reply: JsonValue | undefined): GroupInviteDetailOutcome => {
  const row = jsonRow(reply);
  if (!row) return detailFailed('bad-output', '');
  if (row.ok === false) {
    return detailFailed(jsonText(row.code) ?? 'bad-output', jsonText(row.message) ?? '');
  }
  if (row.ok !== true) return detailFailed('bad-output', '');
  const payload = jsonRow(row.payload);
  if (!payload) return detailFailed('bad-output', '');
  const memberId = trimmed(payload.memberId);
  const memberName = trimmed(payload.memberName);
  const groupId = trimmed(payload.groupId);
  const groupName = trimmed(payload.groupName);
  const workspaceId = trimmed(payload.workspaceId);
  const sessionTitle = trimmed(payload.sessionTitle);
  const firstPrompt = trimmed(payload.firstPrompt);
  if (!memberId || !memberName || !groupId || !groupName || !workspaceId || !sessionTitle || !firstPrompt) {
    return detailFailed('bad-output', '');
  }
  return {
    kind: 'ok',
    detail: {
      memberId,
      memberName,
      duty: trimmed(payload.duty),
      groupId,
      groupName,
      rulesVersion: jsonNumber(payload.rulesVersion),
      desktopAgentId: trimmed(payload.desktopAgentId),
      deviceName: trimmed(payload.deviceName),
      workspaceId,
      sessionTitle,
      firstPrompt,
    },
  };
};

export const groupBindingTitle = (binding: GroupBinding): string => {
  const sessionTitle = binding.sessionTitle.trim();
  if (sessionTitle) return sessionTitle;
  return `[${binding.groupName.trim()}]${binding.memberName.trim()}`;
};

export type BindingGroup = {
  groupId: string;
  groupName: string;
  bindings: GroupBinding[];
};

export const groupBindings = (bindings: readonly GroupBinding[]): BindingGroup[] => {
  const groups = new Map<string, BindingGroup>();
  for (const binding of bindings) {
    const existing = groups.get(binding.groupId);
    if (existing) {
      existing.bindings.push(binding);
      if (!existing.groupName) existing.groupName = binding.groupName.trim();
    } else {
      groups.set(binding.groupId, {
        groupId: binding.groupId,
        groupName: binding.groupName.trim(),
        bindings: [binding],
      });
    }
  }
  return [...groups.values()];
};

export const bindingRoleLabel = (binding: GroupBinding): string => (
  binding.memberName.trim() || groupBindingTitle(binding)
);
