import { describe, expect, test } from 'bun:test';

import {
  applyGroupBindings, applyGroupInvites, bindingRoleLabel, createGroupListsState, groupBindingTitle, groupBindings,
  normalizeGroupInviteDetail,
} from './groupsView.ts';
import type { GroupBinding } from './groups.ts';

const detailPayload = {
  ok: true,
  payload: {
    memberId: 'mem-1', memberName: '开发工程师', duty: '负责开发', groupId: 'grp-1', groupName: '星河项目',
    rulesVersion: 3, desktopAgentId: 'agent-1', deviceName: 'MacBook', workspaceId: 'ws-1',
    sessionTitle: '[星河项目]开发工程师', firstPrompt: '首条 prompt',
  },
};

describe('normalizeGroupInviteDetail', () => {
  test('parses a valid invite detail', () => {
    expect(normalizeGroupInviteDetail(detailPayload)).toEqual({
      kind: 'ok',
      detail: {
        memberId: 'mem-1', memberName: '开发工程师', duty: '负责开发', groupId: 'grp-1', groupName: '星河项目',
        rulesVersion: 3, desktopAgentId: 'agent-1', deviceName: 'MacBook', workspaceId: 'ws-1',
        sessionTitle: '[星河项目]开发工程师', firstPrompt: '首条 prompt',
      },
    });
  });

  test('missing firstPrompt/sessionTitle/workspaceId or required fields is bad-output', () => {
    for (const field of ['firstPrompt', 'sessionTitle', 'workspaceId', 'memberId', 'groupId'] as const) {
      const payload = { ok: true, payload: { ...detailPayload.payload, [field]: ' ' } };
      expect(normalizeGroupInviteDetail(payload)).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
    }
    expect(normalizeGroupInviteDetail({ ok: false, code: 'not-found', message: 'member gone' }))
      .toEqual({ kind: 'failed', code: 'not-found', message: 'member gone' });
    expect(normalizeGroupInviteDetail(null)).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
  });
});

describe('group list state updates', () => {
  const inviteReply = {
    ok: true,
    payload: { invites: [{ memberId: 'mem-1', memberName: '开发工程师', groupId: 'grp-1', groupName: '星河项目', workspaceId: 'ws-1' }] },
  };
  const bindingReply = {
    ok: true,
    payload: { bindings: [{ workspaceId: 'ws-1', groupId: 'grp-1', memberId: 'mem-1', sessionId: 'ses_1' }] },
  };

  test('ok updates mark changed; identical replies keep the state and reference', () => {
    const initial = createGroupListsState();
    const first = applyGroupInvites(initial, inviteReply);
    expect(first.changed).toBe(true);
    expect(first.state.invites).toHaveLength(1);
    const second = applyGroupInvites(first.state, inviteReply);
    expect(second.changed).toBe(false);
    expect(second.state).toBe(first.state);

    const bound = applyGroupBindings(first.state, bindingReply);
    expect(bound.changed).toBe(true);
    expect(bound.state.bindings).toHaveLength(1);
    const boundAgain = applyGroupBindings(bound.state, bindingReply);
    expect(boundAgain.changed).toBe(false);
    expect(boundAgain.state).toBe(bound.state);
  });

  test('ordinary failures keep the previous rows without flashing', () => {
    const loaded = applyGroupInvites(createGroupListsState(), inviteReply);
    const afterBinding = applyGroupBindings(loaded.state, bindingReply);
    const failedInvites = applyGroupInvites(afterBinding.state, { ok: false, code: 'daemon-unavailable', message: 'down' });
    expect(failedInvites.changed).toBe(false);
    expect(failedInvites.state).toBe(afterBinding.state);
    expect(failedInvites.state.invites).toHaveLength(1);
    const failedBindings = applyGroupBindings(failedInvites.state, null);
    expect(failedBindings.changed).toBe(false);
    expect(failedBindings.state.bindings).toHaveLength(1);
  });

  test('disabled clears that list and hides it; a later ok reply restores it', () => {
    const loaded = applyGroupInvites(createGroupListsState(), inviteReply);
    const disabled = applyGroupInvites(loaded.state, { ok: true, disabled: true });
    expect(disabled.changed).toBe(true);
    expect(disabled.state.invites).toEqual([]);
    expect(disabled.state.invitesDisabled).toBe(true);
    const disabledAgain = applyGroupInvites(disabled.state, { ok: true, disabled: true });
    expect(disabledAgain.changed).toBe(false);
    expect(disabledAgain.state).toBe(disabled.state);
    const restored = applyGroupInvites(disabled.state, inviteReply);
    expect(restored.changed).toBe(true);
    expect(restored.state.invitesDisabled).toBe(false);
    expect(restored.state.invites).toHaveLength(1);
  });
});

describe('groupBindingTitle', () => {
  test('prefers sessionTitle and falls back to [groupName]memberName', () => {
    const base = {
      workspaceId: 'ws-1', groupId: 'grp-1', groupName: '星河项目', memberId: 'mem-1', memberName: '开发工程师',
      sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: '/repo/a', joinedAt: null,
    };
    expect(groupBindingTitle(base)).toBe('[星河项目]开发工程师');
    expect(groupBindingTitle({ ...base, sessionTitle: '  自定义标题 ' })).toBe('自定义标题');
    expect(groupBindingTitle({ ...base, sessionTitle: '' })).toBe('[星河项目]开发工程师');
  });
});

const binding = (overrides: Partial<GroupBinding> = {}): GroupBinding => ({
  workspaceId: 'ws-1', groupId: 'grp-1', groupName: '星河项目', memberId: 'mem-1', memberName: '开发工程师',
  sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: '/repo/a', joinedAt: null, ...overrides,
});

describe('groupBindings', () => {
  test('merges the same group in input order and keeps groups in first-seen order', () => {
    const first = binding({ memberId: 'mem-1', sessionId: 'ses_1' });
    const other = binding({ groupId: 'grp-2', groupName: '飞星项目', memberId: 'mem-2', sessionId: 'ses_2' });
    const second = binding({ memberId: 'mem-3', sessionId: 'ses_3', memberName: '项目经理' });
    expect(groupBindings([first, other, second])).toEqual([
      { groupId: 'grp-1', groupName: '星河项目', bindings: [first, second] },
      { groupId: 'grp-2', groupName: '飞星项目', bindings: [other] },
    ]);
  });

  test('uses the first non-empty trimmed groupName and falls back to an empty string', () => {
    const blank = binding({ groupId: 'grp-1', groupName: '  ' });
    const named = binding({ groupId: 'grp-1', groupName: ' 星河项目 ', memberId: 'mem-2', sessionId: 'ses_2' });
    expect(groupBindings([blank, named])[0]?.groupName).toBe('星河项目');
    expect(groupBindings([blank])[0]?.groupName).toBe('');
    expect(groupBindings([])).toEqual([]);
  });
});

describe('bindingRoleLabel', () => {
  test('prefers memberName and falls back to groupBindingTitle when empty', () => {
    expect(bindingRoleLabel(binding({ memberName: ' 开发工程师 ', sessionTitle: '自定义标题' }))).toBe('开发工程师');
    expect(bindingRoleLabel(binding({ memberName: '  ', sessionTitle: '自定义标题' }))).toBe('自定义标题');
  });
});
