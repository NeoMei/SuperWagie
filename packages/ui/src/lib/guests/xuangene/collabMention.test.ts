import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { usePendingComposerText } from '@/components/chat/composer/state/usePendingComposerText';
import { appendInlineText } from '@/components/chat/composer/text';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';

import {
  handleCollabMention,
  parseCollabMention,
  parseCollabMentionHash,
  stripCollabMentionHash,
} from './collabMention';
import { resetXuangeneWorkspaceStoreForTests, useXuangeneWorkspaceStore } from './workspaceStore';

describe('parseCollabMention', () => {
  test('accepts a normal node name and a duplicate-name suffix', () => {
    expect(parseCollabMention({ nodeId: '5fabe9ce-55de-435a-bc6d-9347b9126435', nodeName: '研发工程师' }))
      .toEqual({ nodeId: '5fabe9ce-55de-435a-bc6d-9347b9126435', nodeName: '研发工程师' });
    expect(parseCollabMention({ nodeId: 'n-2', nodeName: '研发工程师 #5fabe9ce' }))
      .toEqual({ nodeId: 'n-2', nodeName: '研发工程师 #5fabe9ce' });
  });

  test('accepts 120 code points and rejects 121', () => {
    expect(parseCollabMention({ nodeId: 'n1', nodeName: '工'.repeat(120) })?.nodeName.length).toBe(120);
    expect(parseCollabMention({ nodeId: 'n1', nodeName: '工'.repeat(121) })).toBeNull();
    // Astral code points count once per code point, not per UTF-16 code unit.
    expect(parseCollabMention({ nodeId: 'n1', nodeName: '🤖'.repeat(120) })?.nodeName).toBe('🤖'.repeat(120));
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
    expect(parseCollabMention({ nodeId: `a${'z_0-'.repeat(50).slice(0, 199)}`, nodeName: '研发工程师' })?.nodeId).toHaveLength(200);
  });
});

describe('parseCollabMentionHash / stripCollabMentionHash', () => {
  test('parses a mention hash with percent-encoded values and ignores other hashes', () => {
    const url = `https://www.xuangene.com/kf-collab?issueId=i1#xuangene-mention?nodeId=n-1&nodeName=${encodeURIComponent('研发工程师 #5fabe9ce')}`;
    expect(parseCollabMentionHash(url)).toEqual({ nodeId: 'n-1', nodeName: '研发工程师 #5fabe9ce' });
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

describe('handleCollabMention', () => {
  let switchSpy: ReturnType<typeof spyOn> | null = null;

  beforeEach(() => {
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    resetXuangeneWorkspaceStoreForTests();
    useSessionUIStore.setState({ currentSessionId: 'ses_other', currentSessionDirectory: '/repo/other' });
  });

  afterEach(() => {
    switchSpy?.mockRestore();
    switchSpy = null;
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    resetXuangeneWorkspaceStoreForTests();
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
