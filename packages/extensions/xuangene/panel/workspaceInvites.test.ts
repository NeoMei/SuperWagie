import { afterEach, describe, expect, test } from 'bun:test';

import type { JsonRow, JsonValue } from '../shared/json.ts';
import { setPanelLocale, t } from './i18n.ts';
import {
  applyWorkspaceInvites, createInitialWorkspaceInvitesState, workspaceInviteExpiry, workspaceInviteRoleLabel,
  type PanelWorkspaceInvite,
} from './workspaceInvites.ts';

afterEach(() => { setPanelLocale('zh-CN'); });

const invite = (id: string, extra: Partial<PanelWorkspaceInvite> = {}): PanelWorkspaceInvite => ({
  id,
  workspaceId: `ws-${id}`,
  workspaceName: `空间${id}`,
  inviterName: '小王',
  inviterEmail: 'wang@example.com',
  role: 'member',
  expiresAt: '2027-01-07T00:00:00Z',
  ...extra,
});

const listReply = (invitations: readonly PanelWorkspaceInvite[]): JsonRow => ({
  ok: true,
  payload: {
    invitations: invitations.map((item) => ({
      id: item.id,
      workspaceId: item.workspaceId,
      workspaceName: item.workspaceName,
      inviterName: item.inviterName,
      inviterEmail: item.inviterEmail,
      role: item.role,
      expiresAt: item.expiresAt,
    })),
  },
});

const rawReply = (invitations: JsonValue[]): JsonRow => ({
  ok: true,
  payload: { invitations },
});

describe('applyWorkspaceInvites', () => {
  test('parses valid rows, fills missing fields and drops rows without an id', () => {
    const update = applyWorkspaceInvites(createInitialWorkspaceInvitesState(), rawReply([
      { id: ' a ', workspaceName: ' 主空间 ', inviterName: '小王', role: 'admin' },
      { id: '   ', workspaceName: '无 id' },
      'not-a-row',
      { id: 'b' },
    ]));
    expect(update.changed).toBe(true);
    expect(update.state.disabled).toBe(false);
    expect(update.state.items).toEqual([
      {
        id: 'a', workspaceId: '', workspaceName: '主空间', inviterName: '小王', inviterEmail: '',
        role: 'admin', expiresAt: '',
      },
      {
        id: 'b', workspaceId: '', workspaceName: '', inviterName: '', inviterEmail: '', role: '', expiresAt: '',
      },
    ]);
  });

  test('disabled:true and cli-too-old clear the list and mark disabled', () => {
    const prev = { items: [invite('a')], disabled: false };
    const disabled = applyWorkspaceInvites(prev, { ok: true, disabled: true });
    expect(disabled).toEqual({ state: { items: [], disabled: true }, changed: true });
    expect(applyWorkspaceInvites(disabled.state, { ok: true, disabled: true }))
      .toEqual({ state: disabled.state, changed: false });

    const tooOld = applyWorkspaceInvites(prev, { ok: false, code: 'cli-too-old', message: 'old' });
    expect(tooOld).toEqual({ state: { items: [], disabled: true }, changed: true });
  });

  test('ordinary failures keep the previous list and report no change', () => {
    const prev = { items: [invite('a')], disabled: false };
    const replies: JsonRow[] = [
      { ok: false, code: 'server', message: '500' },
      { ok: false, code: 'bad-output', message: 'bad' },
      {},
    ];
    for (const reply of replies) {
      expect(applyWorkspaceInvites(prev, reply)).toEqual({ state: prev, changed: false });
    }
  });

  test('same list keeps the same reference; adding an invite reports changed and preserves order', () => {
    const prev = { items: [invite('a')], disabled: false };
    const same = applyWorkspaceInvites(prev, listReply([invite('a')]));
    expect(same.changed).toBe(false);
    expect(same.state).toBe(prev);

    const added = applyWorkspaceInvites(prev, listReply([invite('a'), invite('b')]));
    expect(added.changed).toBe(true);
    expect(added.state.items.map((item) => item.id)).toEqual(['a', 'b']);
  });
});

describe('workspaceInviteRoleLabel', () => {
  test('maps known roles, hides empty, and keeps unknown roles as-is', () => {
    expect(workspaceInviteRoleLabel('owner', t)).toBe('拥有者');
    expect(workspaceInviteRoleLabel('admin', t)).toBe('管理员');
    expect(workspaceInviteRoleLabel('member', t)).toBe('成员');
    expect(workspaceInviteRoleLabel('', t)).toBe(null);
    expect(workspaceInviteRoleLabel('  ', t)).toBe(null);
    expect(workspaceInviteRoleLabel('auditor', t)).toBe('auditor');
    setPanelLocale('en');
    expect(workspaceInviteRoleLabel('owner', t)).toBe('Owner');
  });
});

describe('workspaceInviteExpiry', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');

  test('maps each threshold and rejects unparseable dates', () => {
    expect(workspaceInviteExpiry('not-a-date', now)).toBe(null);
    expect(workspaceInviteExpiry(new Date(now - 1_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.expiringSoon' });
    expect(workspaceInviteExpiry(new Date(now).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.expiringSoon' });
    expect(workspaceInviteExpiry(new Date(now + 30 * 60_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.withinHour' });
    expect(workspaceInviteExpiry(new Date(now + 3_600_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.withinHour' });
    expect(workspaceInviteExpiry(new Date(now + 2.5 * 3_600_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.hours', params: { count: 3 } });
    expect(workspaceInviteExpiry(new Date(now + 30 * 3_600_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.tomorrow' });
    expect(workspaceInviteExpiry(new Date(now + 50 * 3_600_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.days', params: { count: 2 } });
  });

  test('exact 24h is hours 24 and exact 48h is days 2', () => {
    expect(workspaceInviteExpiry(new Date(now + 86_400_000 - 1).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.hours', params: { count: 24 } });
    expect(workspaceInviteExpiry(new Date(now + 86_400_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.tomorrow' });
    expect(workspaceInviteExpiry(new Date(now + 2 * 86_400_000).toISOString(), now))
      .toEqual({ key: 'wsinvite.expiry.days', params: { count: 2 } });
  });
});
