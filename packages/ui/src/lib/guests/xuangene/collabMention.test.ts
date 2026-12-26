import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { usePendingComposerText } from '@/components/chat/composer/state/usePendingComposerText';
import { appendInlineText } from '@/components/chat/composer/text';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import type { Metadata, Session } from '@/lib/opencode/model';
import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';

import {
  handleCollabMention,
  parseCollabMention,
  parseCollabMentionHash,
  stripCollabMentionHash,
} from './collabMention';
import { resetXuangeneWorkspaceStoreForTests, useXuangeneWorkspaceStore } from './workspaceStore';

const parseNodeMention = (input: Parameters<typeof parseCollabMention>[0]) => {
  const parsed = parseCollabMention(input);
  return parsed?.kind === 'node' ? parsed : null;
};

describe('parseCollabMention', () => {
  test('accepts a normal node name and a duplicate-name suffix', () => {
    expect(parseCollabMention({ nodeId: '5fabe9ce-55de-435a-bc6d-9347b9126435', nodeName: '研发工程师' }))
      .toEqual({ kind: 'node', nodeId: '5fabe9ce-55de-435a-bc6d-9347b9126435', nodeName: '研发工程师' });
    expect(parseCollabMention({ nodeId: 'n-2', nodeName: '研发工程师 #5fabe9ce' }))
      .toEqual({ kind: 'node', nodeId: 'n-2', nodeName: '研发工程师 #5fabe9ce' });
  });

  test('accepts 120 code points and rejects 121', () => {
    expect(parseNodeMention({ nodeId: 'n1', nodeName: '工'.repeat(120) })?.nodeName.length).toBe(120);
    expect(parseCollabMention({ nodeId: 'n1', nodeName: '工'.repeat(121) })).toBeNull();
    // Astral code points count once per code point, not per UTF-16 code unit.
    expect(parseNodeMention({ nodeId: 'n1', nodeName: '🤖'.repeat(120) })?.nodeName).toBe('🤖'.repeat(120));
    expect(parseCollabMention({ nodeId: 'n1', nodeName: '🤖'.repeat(121) })).toBeNull();
  });

  test('rejects empty, padded, control and forbidden-punctuation names', () => {
    const badNames: unknown[] = [
      '', '   ', ' lead', 'lead ', 'a.b', 'a/b', 'a\\b', 'a<b', 'a>b',
      'a\nb', 'a\rb', 'a\tb', 'a\0b', '.', 42, null, undefined,
    ];
    for (const nodeName of badNames) {
      expect(parseCollabMention({ nodeId: 'n1', nodeName })).toBeNull();
    }
  });

  test('rejects missing, blank, overlong or non-token nodeId values', () => {
    expect(parseCollabMention({ nodeName: '研发工程师' })).toBeNull();
    expect(parseCollabMention({ nodeId: '', nodeName: '研发工程师' })).toBeNull();
    expect(parseCollabMention({ nodeId: '   ', nodeName: '研发工程师' })).toBeNull();
    expect(parseCollabMention({ nodeId: 'x'.repeat(201), nodeName: '研发工程师' })).toBeNull();
    expect(parseCollabMention(null)).toBeNull();
    for (const nodeId of [
      'node 1', ' node-1', 'node-1 ', 'node\n1', 'node\r\n1', 'node\u00001', 'node\t1',
      'node/1', 'node.1', 'node:1', 'node#1', '节点-1', '-node-1', '_node1', 'x'.repeat(200) + 'a',
    ]) {
      expect(parseCollabMention({ nodeId, nodeName: '研发工程师' })).toBeNull();
    }
    // Boundary: 1..200 chars, alphanumeric first char, then alnum / _ / -.
    expect(parseCollabMention({ nodeId: '5fabe9ce-55de-435a-bc6d-9347b9126435', nodeName: '研发工程师' })).not.toBeNull();
    expect(parseNodeMention({ nodeId: `a${'z_0-'.repeat(50).slice(0, 199)}`, nodeName: '研发工程师' })?.nodeId).toHaveLength(200);
  });
});

describe('parseCollabMentionHash / stripCollabMentionHash', () => {
  test('parses a mention hash with percent-encoded values and ignores other hashes', () => {
    const url = `https://www.xuangene.com/kf-collab?issueId=i1#xuangene-mention?nodeId=n-1&nodeName=${encodeURIComponent('研发工程师 #5fabe9ce')}`;
    expect(parseCollabMentionHash(url)).toEqual({ kind: 'node', nodeId: 'n-1', nodeName: '研发工程师 #5fabe9ce' });
    expect(stripCollabMentionHash(url)).toBe('https://www.xuangene.com/kf-collab?issueId=i1');
    expect(parseCollabMentionHash('https://www.xuangene.com/kf-collab?a=1#topology')).toBeNull();
    expect(stripCollabMentionHash('https://www.xuangene.com/kf-collab?a=1#topology'))
      .toBe('https://www.xuangene.com/kf-collab?a=1#topology');
    expect(parseCollabMentionHash('https://www.xuangene.com/kf-collab')).toBeNull();
  });

  test('returns null for missing params or invalid names in the hash', () => {
    expect(parseCollabMentionHash('https://www.xuangene.com/kf#xuangene-mention?nodeId=n-1')).toBeNull();
    expect(parseCollabMentionHash(`https://www.xuangene.com/kf#xuangene-mention?nodeId=n-1&nodeName=${encodeURIComponent('a.b')}`)).toBeNull();
    expect(stripCollabMentionHash('https://www.xuangene.com/kf#xuangene-mention?nodeId=n-1'))
      .toBe('https://www.xuangene.com/kf');
  });
});

const GROUP_A = '11111111-1111-4111-8111-11111111111a';
const GROUP_B = '22222222-2222-4222-8222-22222222222b';
const WS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const groupPayload = (overrides: Partial<{
  kind: string;
  groupId: string;
  memberId: string;
  memberName: string;
  workspaceId: string;
}> = {}) => ({
  kind: 'project_group',
  groupId: GROUP_A,
  memberId: 'mem-target',
  memberName: '开发工程师',
  workspaceId: WS_A,
  ...overrides,
});

const groupOrigin = (memberId = 'mem-self', groupId = GROUP_A, workspaceId = WS_A) => ({
  sessionId: 'ses_origin',
  directory: '/repo/origin',
  issueId: null,
  workspaceId: null,
  taskId: null,
  projectGroup: { groupId, memberId, workspaceId },
});

const groupMetadata = (groupId = GROUP_A, memberId = 'mem-meta', workspaceId = WS_A): Metadata => ({
  openchamber: { xuangene: { projectGroup: { groupId, memberId, workspaceId } } },
});

const makeSession = (id: string, metadata?: Metadata): Session => ({
  id,
  projectID: 'project',
  directory: '/repo/group',
  title: id,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  metadata,
});

const seedSessionMetadata = (sessionId: string, metadata: Metadata): void => {
  const next = new Map(useGlobalSessionsStore.getState().entityById);
  next.set(sessionId, makeSession(sessionId, metadata));
  useGlobalSessionsStore.setState({ entityById: next });
};

const groupHint = (groupId: string, myMemberId: string, memberName: string, workspaceId: string): string => [
  `本条用户消息中出现 @${memberName} 时，表示用户要你以项目组成员身份向该成员发协作消息；处理前先确认当前会话属于项目组 ${groupId}：`,
  `- 用 \`xuangene group members --group ${groupId} --member ${myMemberId} --workspace-id ${workspaceId} --output json\` 找到 @${memberName} 对应的成员 ID；若 @ 后带 \` #<8位>\` 后缀（如 @开发工程师 #5fabe9ce），用该 8 位前缀匹配成员 ID；`,
  `- 去掉本条消息中所有 @ 标记后，将剩余文本原样作为 --content，执行 \`xuangene group message send --group ${groupId} --member ${myMemberId} --to <目标成员 ID> --content "正文" --workspace-id ${workspaceId}\`；`,
  '- 剩余文本为空时先追问用户要说什么；多个 @ 分别发送；发送后简短告诉用户结果。',
  '若 @ 的是你自己，直接在本会话回答即可，不要发协作消息。',
  `若当前会话不是项目组 ${groupId} 的成员会话，忽略这条 @ 指令。`,
].join('\n');

describe('project group mentions parsing', () => {
  test('parses a valid project_group payload and duplicate-name suffix', () => {
    expect(parseCollabMention(groupPayload())).toEqual({
      kind: 'project_group', groupId: GROUP_A, memberId: 'mem-target', memberName: '开发工程师', workspaceId: WS_A,
    });
    expect(parseCollabMention(groupPayload({ memberName: '开发工程师 #5fabe9ce' }))).toEqual({
      kind: 'project_group', groupId: GROUP_A, memberId: 'mem-target', memberName: '开发工程师 #5fabe9ce', workspaceId: WS_A,
    });
  });

  test('rejects invalid groupId/workspaceId, memberId, memberName and missing fields', () => {
    const badPayloads = [
      groupPayload({ groupId: GROUP_A.toUpperCase() }),
      groupPayload({ groupId: 'not-a-uuid' }),
      groupPayload({ workspaceId: WS_A.toUpperCase() }),
      groupPayload({ workspaceId: '' }),
      groupPayload({ memberId: '' }),
      groupPayload({ memberId: '-mem' }),
      groupPayload({ memberId: 'mem target' }),
      groupPayload({ memberId: 'm'.repeat(201) }),
      groupPayload({ memberName: '' }),
      groupPayload({ memberName: ' 开发工程师' }),
      groupPayload({ memberName: 'a.b' }),
      groupPayload({ memberName: 'a/b' }),
      groupPayload({ memberName: 'a\nb' }),
      groupPayload({ memberName: '工'.repeat(121) }),
      { kind: 'project_group', groupId: GROUP_A, memberId: 'mem-target', workspaceId: WS_A },
      { kind: 'project_group', groupId: GROUP_A, memberId: 'mem-target', memberName: '开发工程师' },
      { kind: 'project_group', groupId: GROUP_A, memberName: '开发工程师', workspaceId: WS_A },
      { kind: 'project_group', nodeId: 'n-1', nodeName: '研发工程师' },
    ];
    for (const payload of badPayloads) {
      expect(parseCollabMention(payload)).toBeNull();
    }
  });
});

describe('project group mention hash', () => {
  test('parses kind=project_group from the mention hash', () => {
    const url = `https://www.xuangene.com/kf-group-collab?groupId=${GROUP_A}#xuangene-mention?kind=project_group&groupId=${GROUP_A}&memberId=mem-target&memberName=${encodeURIComponent('开发工程师 #5fabe9ce')}&workspaceId=${WS_A}`;
    expect(parseCollabMentionHash(url)).toEqual({
      kind: 'project_group',
      groupId: GROUP_A,
      memberId: 'mem-target',
      memberName: '开发工程师 #5fabe9ce',
      workspaceId: WS_A,
    });
    expect(stripCollabMentionHash(url)).toBe(`https://www.xuangene.com/kf-group-collab?groupId=${GROUP_A}`);
  });
});

describe('project group mention origin gate', () => {
  let switchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    resetXuangeneWorkspaceStoreForTests();
    useGlobalSessionsStore.setState({ entityById: new Map(), activeSessions: [], archivedSessions: [] });
    useSessionUIStore.setState({ currentSessionId: 'ses_other', currentSessionDirectory: '/repo/other' });
    switchSpy = spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation((id, directoryHint) => {
      useSessionUIStore.setState({ currentSessionId: id, currentSessionDirectory: directoryHint ?? null });
    });
  });

  afterEach(() => {
    switchSpy.mockRestore();
    resetXuangeneWorkspaceStoreForTests();
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    useGlobalSessionsStore.setState({ entityById: new Map(), activeSessions: [], archivedSessions: [] });
  });

  test('origin member A + target member B of the same group inserts @B and the group hint into the origin session', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin(groupOrigin('mem-self'));
    useInputStore.getState().setPendingSyntheticParts([{ text: 'keep', synthetic: true }], null);

    handleCollabMention(groupPayload({ memberId: 'mem-other', memberName: '开发工程师' }));

    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(useSessionUIStore.getState().currentSessionId).toBe('ses_origin');
    expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
    expect(useInputStore.getState().pendingInputMode).toBe('append-inline');
    const parts = useInputStore.getState().getPendingSyntheticParts(null) ?? [];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ text: 'keep', synthetic: true });
    expect(parts[1]).toEqual({ text: groupHint(GROUP_A, 'mem-self', '开发工程师', WS_A), synthetic: true });
  });

  test('@ self (payload memberId equals self memberId) is accepted', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin(groupOrigin('mem-self'));
    handleCollabMention(groupPayload({ memberId: 'mem-self', memberName: '开发工程师' }));
    expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
    const hint = (useInputStore.getState().getPendingSyntheticParts(null) ?? [])[0]?.text ?? '';
    expect(hint).toBe(groupHint(GROUP_A, 'mem-self', '开发工程师', WS_A));
    expect(hint).toContain('若 @ 的是你自己，直接在本会话回答即可，不要发协作消息。');
  });

  test('ignores a payload whose groupId or workspaceId differs from the recorded group origin', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin(groupOrigin('mem-self'));
    handleCollabMention(groupPayload({ groupId: GROUP_B }));
    handleCollabMention(groupPayload({ workspaceId: WS_B }));
    expect(switchSpy).not.toHaveBeenCalled();
    expect(useInputStore.getState().pendingInputText).toBeNull();
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toEqual([]);
  });

  test('invalid fields in the recorded origin are ignored', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin(groupOrigin('mem-self', GROUP_A.toUpperCase()));
    handleCollabMention(groupPayload());
    expect(useInputStore.getState().pendingInputText).toBeNull();
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toEqual([]);
  });

  test('stale task origin (projectGroup null) uses the current session metadata and never the stale origin session', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_stale_task', directory: '/repo/task', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null,
    });
    useSessionUIStore.setState({ currentSessionId: 'ses_group' });
    seedSessionMetadata('ses_group', groupMetadata(GROUP_A, 'mem-meta', WS_A));
    seedSessionMetadata('ses_stale_task', groupMetadata(GROUP_B, 'mem-wrong', WS_B));

    handleCollabMention(groupPayload({ memberId: 'mem-target', memberName: '开发工程师' }));

    expect(switchSpy).not.toHaveBeenCalled();
    expect(useSessionUIStore.getState().currentSessionId).toBe('ses_group');
    expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
    const hint = (useInputStore.getState().getPendingSyntheticParts(null) ?? [])[0]?.text ?? '';
    expect(hint).toBe(groupHint(GROUP_A, 'mem-meta', '开发工程师', WS_A));

    // Metadata of the current session does not match the payload group: ignored.
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    handleCollabMention(groupPayload({ groupId: GROUP_B }));
    expect(useInputStore.getState().pendingInputText).toBeNull();
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toEqual([]);
    expect(useSessionUIStore.getState().currentSessionId).toBe('ses_group');
  });

  test('no origin uses the current session metadata and validates its fields', () => {
    useSessionUIStore.setState({ currentSessionId: 'ses_group' });
    seedSessionMetadata('ses_group', groupMetadata(GROUP_A, 'mem-meta', WS_A));

    handleCollabMention(groupPayload({ memberId: 'mem-target', memberName: '开发工程师' }));
    expect(switchSpy).not.toHaveBeenCalled();
    expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
    const hint = (useInputStore.getState().getPendingSyntheticParts(null) ?? [])[0]?.text ?? '';
    expect(hint).toBe(groupHint(GROUP_A, 'mem-meta', '开发工程师', WS_A));

    // Invalid metadata fields are ignored.
    for (const bad of [
      groupMetadata(GROUP_A.toUpperCase(), 'mem-meta', WS_A),
      groupMetadata(GROUP_A, '-bad-member', WS_A),
      groupMetadata(GROUP_A, 'mem-meta', WS_A.toUpperCase()),
      { openchamber: { xuangene: { projectGroup: { groupId: GROUP_A, memberId: 'mem-meta' } } } },
      {},
    ]) {
      useInputStore.getState().setPendingInputText(null);
      useInputStore.getState().setPendingSyntheticParts(null);
      seedSessionMetadata('ses_group', bad);
      handleCollabMention(groupPayload());
      expect(useInputStore.getState().pendingInputText).toBeNull();
      expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toEqual([]);
    }
  });
});

describe('handleCollabMention', () => {
  let switchSpy: ReturnType<typeof spyOn> | null = null;

  beforeEach(() => {
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    resetXuangeneWorkspaceStoreForTests();
    useGlobalSessionsStore.setState({ entityById: new Map(), activeSessions: [], archivedSessions: [] });
    useSessionUIStore.setState({ currentSessionId: 'ses_other', currentSessionDirectory: '/repo/other' });
  });

  afterEach(() => {
    switchSpy?.mockRestore();
    switchSpy = null;
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    resetXuangeneWorkspaceStoreForTests();
    useGlobalSessionsStore.setState({ entityById: new Map(), activeSessions: [], archivedSessions: [] });
  });

  test('switches back to the origin session and enqueues an inline append for the main composer', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null,
    });
    switchSpy = spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation((id, directoryHint) => {
      useSessionUIStore.setState({ currentSessionId: id, currentSessionDirectory: directoryHint ?? null });
    });

    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });

    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(useSessionUIStore.getState().currentSessionId).toBe('ses_origin');
    const input = useInputStore.getState();
    expect(input.pendingInputText).toBe('@研发工程师 ');
    expect(input.pendingInputMode).toBe('append-inline');
    expect(input.pendingInputTarget).toBeNull();
  });

  test('stays put when the origin session is already current', () => {
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin', directory: null, issueId: null, workspaceId: null, taskId: null, projectGroup: null,
    });
    switchSpy = spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation(() => {});

    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });

    expect(switchSpy).not.toHaveBeenCalled();
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
  });

  test('falls back to the active session when no origin was recorded, and ignores when neither exists', () => {
    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');

    useInputStore.getState().setPendingInputText(null);
    useSessionUIStore.setState({ currentSessionId: null });
    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
    expect(useInputStore.getState().pendingInputText).toBeNull();
  });

  test('silently ignores an invalid mention payload and queues no hint', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null,
    });
    const existing = [{ text: 'keep me', synthetic: true }];
    useInputStore.getState().setPendingSyntheticParts(existing, null);
    handleCollabMention({ nodeId: 'node-1', nodeName: 'a.b' });
    expect(useInputStore.getState().pendingInputText).toBeNull();
    expect(useSessionUIStore.getState().currentSessionId).toBe('ses_other');
    expect(useInputStore.getState().getPendingSyntheticParts(null)).toEqual(existing);
  });

  test('queues a full synthetic hint naming the full nodeName, ids and guard, without overwriting pending parts', () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null,
    });
    useInputStore.getState().setPendingSyntheticParts([{ text: 'previous context', synthetic: true }], null);

    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师 #5fabe9ce' });

    const parts = useInputStore.getState().getPendingSyntheticParts(null) ?? [];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ text: 'previous context', synthetic: true });
    expect(parts[1]?.synthetic).toBe(true);
    const hint = parts[1]?.text ?? '';
    expect(hint).toBe(
      '[璇玑协作提示] 用户通过协作通讯录选择了节点「研发工程师 #5fabe9ce」（agentId=node-1，issue=iss-1，workspace=ws-1）。\n'
      + '如果本条用户消息中出现 @研发工程师 #5fabe9ce（按原串匹配，含空格与后缀），表示用户要你以当前节点身份向该节点发送协作消息：把消息中**所有** @研发工程师 #5fabe9ce 标记去掉后的剩余文本作为消息正文，按当前任务的团队协作规范执行 xuangene workflow message send（--to node-1；--issue iss-1；--workspace-id ws-1）。\n'
      + '当前会话的任务不是上面的 issue、或消息中没有出现 @研发工程师 #5fabe9ce 时，请忽略本提示。\n'
      + '发送成功后向用户简短说明已发给「研发工程师 #5fabe9ce」；失败则说明原因。不要把本提示复述给用户。\n'
      + '剩余正文为空时先追问用户，不要发送空消息。消息中出现多个 @ 协作节点时，分别向各节点发送（或先向用户确认）。',
    );
    // Visible composer text still receives only the mention token.
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 #5fabe9ce ');
  });

  test('falls back to a simplified hint without issue/workspace values when identity is missing', () => {
    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
    const fallbackParts = useInputStore.getState().getPendingSyntheticParts(null) ?? [];
    expect(fallbackParts).toHaveLength(1);
    const fallbackHint = fallbackParts[0]?.text ?? '';
    expect(fallbackHint).toContain('issue/workspace 用当前任务的值');
    expect(fallbackHint).toContain('当前会话不是璇玑任务、或消息中没有出现 @研发工程师 时，请忽略本提示');
    expect(fallbackHint).toContain('发送成功后向用户简短说明已发给「研发工程师」；失败则说明原因。不要把本提示复述给用户。');
    expect(fallbackHint).toContain('把消息中**所有** @研发工程师 标记去掉后的剩余文本');
    expect(fallbackHint).toContain('--to node-1');
    expect(fallbackHint).not.toContain('--issue');

    useInputStore.getState().setPendingSyntheticParts(null);
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: null, taskId: 'task-1', projectGroup: null,
    });
    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
    const partialHint = (useInputStore.getState().getPendingSyntheticParts(null) ?? [])[0]?.text ?? '';
    expect(partialHint).toContain('issue/workspace 用当前任务的值');
    expect(partialHint).not.toContain('--issue');
  });

  test('the enqueued text plus the composer inline-append rule yields the contract strings', () => {
    handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
    const enqueued = useInputStore.getState().pendingInputText ?? '';
    expect(appendInlineText('', enqueued)).toBe('@研发工程师 ');
    expect(appendInlineText('已有草稿', enqueued)).toBe('已有草稿 @研发工程师 ');
    expect(appendInlineText('已有草稿 ', enqueued)).toBe('已有草稿 @研发工程师 ');
    expect(appendInlineText('已有草稿\n', enqueued)).toBe('已有草稿\n@研发工程师 ');
  });

  test('is consumed once by the composer pending-text hook into the existing draft with focus', async () => {
    const dom = installHookTestDom();
    const root = createRoot(dom.container);
    const state = { text: '已有草稿', focuses: 0 };
    function Probe() {
      const [message, setMessage] = React.useState('已有草稿');
      state.text = message;
      usePendingComposerText({
        enabled: true,
        target: null,
        setMessage,
        focus: () => { state.focuses += 1; },
      });
      return null;
    }
    try {
      await act(async () => { root.render(React.createElement(Probe)); });
      useSessionUIStore.setState({ currentSessionId: 'ses_origin' });
      await act(async () => {
        handleCollabMention({ nodeId: 'node-1', nodeName: '研发工程师' });
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
      expect(state.text).toBe('已有草稿 @研发工程师 ');
      expect(state.focuses).toBe(1);
      expect(useInputStore.getState().pendingInputText).toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      dom.restore();
    }
  });
});
