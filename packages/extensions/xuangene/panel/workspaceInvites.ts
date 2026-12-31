// Pure state/normalization helpers for the workspace invitation section.
import { isJsonRow, jsonRow, jsonText, type JsonRow } from '../shared/json.ts';
import type { MessageKey } from './i18n.ts';

export type PanelWorkspaceInvite = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  inviterName: string;
  inviterEmail: string;
  role: string;
  expiresAt: string;
};

export type WorkspaceInvitesState = {
  items: PanelWorkspaceInvite[];
  disabled: boolean;
};

export const createInitialWorkspaceInvitesState = (): WorkspaceInvitesState => ({
  items: [],
  disabled: false,
});

const field = (row: JsonRow, key: string): string => jsonText(row[key])?.trim() ?? '';

const sameInvites = (left: readonly PanelWorkspaceInvite[], right: readonly PanelWorkspaceInvite[]): boolean => (
  left.length === right.length && left.every((invite, index) => {
    const other = right[index];
    return other !== undefined
      && invite.id === other.id
      && invite.workspaceId === other.workspaceId
      && invite.workspaceName === other.workspaceName
      && invite.inviterName === other.inviterName
      && invite.inviterEmail === other.inviterEmail
      && invite.role === other.role
      && invite.expiresAt === other.expiresAt;
  })
);

export type WorkspaceInvitesUpdate = {
  state: WorkspaceInvitesState;
  changed: boolean;
};

export const applyWorkspaceInvites = (
  prev: WorkspaceInvitesState,
  reply: JsonRow,
): WorkspaceInvitesUpdate => {
  if ((reply.ok === true && reply.disabled === true) || (reply.ok === false && reply.code === 'cli-too-old')) {
    if (prev.disabled && prev.items.length === 0) return { state: prev, changed: false };
    return { state: { items: [], disabled: true }, changed: true };
  }
  if (reply.ok === true && isJsonRow(reply.payload) && Array.isArray(reply.payload.invitations)) {
    const items: PanelWorkspaceInvite[] = [];
    for (const raw of reply.payload.invitations) {
      const row = jsonRow(raw);
      if (!row) continue;
      const id = field(row, 'id');
      if (!id) continue;
      items.push({
        id,
        workspaceId: field(row, 'workspaceId'),
        workspaceName: field(row, 'workspaceName'),
        inviterName: field(row, 'inviterName'),
        inviterEmail: field(row, 'inviterEmail'),
        role: field(row, 'role'),
        expiresAt: field(row, 'expiresAt'),
      });
    }
    if (!prev.disabled && sameInvites(prev.items, items)) return { state: prev, changed: false };
    return { state: { items, disabled: false }, changed: true };
  }
  return { state: prev, changed: false };
};

export const workspaceInviteRoleLabel = (
  role: string,
  t: (key: MessageKey) => string,
): string | null => {
  const value = role.trim();
  if (!value) return null;
  if (value === 'owner') return t('wsinvite.role.owner');
  if (value === 'admin') return t('wsinvite.role.admin');
  if (value === 'member') return t('wsinvite.role.member');
  return value;
};

export const workspaceInviteExpiry = (
  expiresAt: string,
  now: number,
): { key: MessageKey; params?: { count: number } } | null => {
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  const ms = at - now;
  if (ms <= 0) return { key: 'wsinvite.expiry.expiringSoon' };
  if (ms <= 3_600_000) return { key: 'wsinvite.expiry.withinHour' };
  if (ms < 86_400_000) return { key: 'wsinvite.expiry.hours', params: { count: Math.ceil(ms / 3_600_000) } };
  if (ms < 2 * 86_400_000) return { key: 'wsinvite.expiry.tomorrow' };
  return { key: 'wsinvite.expiry.days', params: { count: Math.floor(ms / 86_400_000) } };
};
