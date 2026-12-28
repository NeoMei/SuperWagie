import { describe, expect, test } from 'bun:test';
import {
  applyXiashuoStreamUpdate,
  buildXiashuoRelayPrompt,
  recoverXiashuoRelayStreamReply,
  registerActiveRelay,
  unregisterActiveRelay,
  type RelayExchange,
} from './xiashuoRelay';

const references = [
  { target: 'rc_node_open', title: 'OpenCode' },
  { target: 'rc_node_qwen', title: 'Qwen' },
];

const pendingExchange = (id: string, target: string): RelayExchange => ({
  id,
  sessionId: 'session-1',
  directory: '/workspace',
  userMessageId: `${id}-user`,
  assistantMessageId: `${id}-assistant`,
  userText: '你俩互相问好一下',
  segments: [{ target, title: target === 'rc_node_qwen' ? 'Qwen' : 'OpenCode', replyText: '', status: 'pending' }],
  status: 'pending',
  createdAt: Date.now(),
  updatedAt: Date.now(),
});

describe('buildXiashuoRelayPrompt', () => {
  test('keeps a single-agent prompt unchanged', () => {
    expect(buildXiashuoRelayPrompt({
      text: '你俩互相问好一下',
      references: [references[0]],
      index: 0,
    })).toBe('你俩互相问好一下');
  });

  test('tells every member who else is participating and who is speaking now', () => {
    const first = buildXiashuoRelayPrompt({ text: '你俩互相问好一下', references, index: 0 });
    expect(first).toContain('【本轮参与的智能体成员】');
    expect(first).toContain('- OpenCode；标识：rc_node_open（当前轮到你回复）');
    expect(first).toContain('- Qwen；标识：rc_node_qwen（稍后回复）');
    expect(first).toContain('指的是该成员，不是同名模型或厂商产品');
    expect(first).toContain('现在轮到你（OpenCode）回复用户。');
    expect(first).not.toContain('以下是前面智能体的回复');
  });

  test('includes earlier replies together with the full member roster for later members', () => {
    const second = buildXiashuoRelayPrompt({
      text: '你俩互相问好一下',
      references,
      index: 1,
      previousReplies: [{ title: 'OpenCode', reply: 'Qwen，你好！' }],
    });
    expect(second).toContain('- OpenCode；标识：rc_node_open（已回复）');
    expect(second).toContain('- Qwen；标识：rc_node_qwen（当前轮到你回复）');
    expect(second).toContain('【OpenCode】\nQwen，你好！');
    expect(second).toContain('现在轮到你（Qwen）回复用户。');
  });
});

describe('recoverXiashuoRelayStreamReply', () => {
  const sink = { add: () => {}, remove: () => {} };

  test('recovers the reply from a completed chat_stream when the host relay job is lost', async () => {
    const id = 'relay-lost-job-recovery';
    const entry = pendingExchange(id, 'rc_node_open');
    registerActiveRelay(entry, sink, 'rc_node_open');
    try {
      expect(applyXiashuoStreamUpdate({
        target: 'rc_node_open', streamId: 'stream-1', status: 'streaming', text: '', reasoning: '先想一想',
      })).toBe(true);
      expect(applyXiashuoStreamUpdate({
        target: 'rc_node_open', streamId: 'stream-1', status: 'completed', text: '你好，Qwen！', reasoning: '先想一想',
      })).toBe(true);
      expect(entry.segments?.[0]).toMatchObject({
        replyText: '你好，Qwen！', reasoning: '先想一想', streamStatus: 'completed',
      });
      expect(await recoverXiashuoRelayStreamReply(id, 'rc_node_open', { graceMs: 20, timeoutMs: 100 }))
        .toEqual({ ok: true, reply: '你好，Qwen！' });
    } finally {
      unregisterActiveRelay(id);
    }
  });

  test('returns the stream failure instead of waiting for the full timeout', async () => {
    const id = 'relay-lost-job-failure';
    const entry = pendingExchange(id, 'rc_node_open');
    registerActiveRelay(entry, sink, 'rc_node_open');
    try {
      applyXiashuoStreamUpdate({
        target: 'rc_node_open', status: 'failed', text: '', errorCode: 'model_auth_failed',
      });
      expect(await recoverXiashuoRelayStreamReply(id, 'rc_node_open', { graceMs: 20, timeoutMs: 100 }))
        .toEqual({ ok: false, error: 'model_auth_failed' });
    } finally {
      unregisterActiveRelay(id);
    }
  });

  test('returns null after the grace period when no stream ever arrives', async () => {
    const id = 'relay-lost-job-no-stream';
    const entry = pendingExchange(id, 'rc_node_open');
    registerActiveRelay(entry, sink, 'rc_node_open');
    try {
      expect(await recoverXiashuoRelayStreamReply(id, 'rc_node_open', { graceMs: 1, timeoutMs: 100 }))
        .toBeNull();
    } finally {
      unregisterActiveRelay(id);
    }
  });
});
