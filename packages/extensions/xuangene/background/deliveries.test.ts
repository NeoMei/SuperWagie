import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import {
  createDeliveries, deliveriesFromReply, type Delivery, type DeliveryAck, type DeliveryEffects, type DeliveryRead,
} from './deliveries.ts';

const delivery = (overrides: Partial<Delivery> = {}): Delivery => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  sessionId: 'ses_1',
  injectText: '来自项目经理的消息',
  ...overrides,
});

const ok = (deliveries: Delivery[]): DeliveryRead => ({ kind: 'ok', deliveries });

const harness = (overrides: Partial<DeliveryEffects> = {}) => {
  const prompts: { sessionId: string; text: string }[] = [];
  const acks: DeliveryAck[] = [];
  const effects: DeliveryEffects = {
    readDeliveries: async () => ok([delivery()]),
    prompt: async (sessionId, text) => {
      prompts.push({ sessionId, text });
      return { sent: 'sent' };
    },
    ack: async (input) => { acks.push(input); },
    ...overrides,
  };
  return { prompts, acks, auto: createDeliveries(effects) };
};

const rawDelivery = (overrides: JsonRow = {}): JsonRow => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  taskId: 'tsk_1',
  sessionId: 'ses_1',
  directory: 'D:\\work',
  agentId: 'node_1',
  agentName: '研发工程师',
  injectText: '文本',
  createdAt: '2026-12-16T00:00:00Z',
  ...overrides,
});

describe('deliveriesFromReply', () => {
  test('成功响应按确认的字段形状解析，只保留投递需要的字段', () => {
    const reply: JsonRow = { ok: true, payload: { deliveries: [rawDelivery()] } };
    expect(deliveriesFromReply(reply)).toEqual({
      kind: 'ok',
      deliveries: [
        { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: '文本' },
      ],
    });
  });

  test('identity 缺失的行丢掉；identity 齐全但缺 sessionId/injectText 的行保留为 null 等 ack', () => {
    const withoutLease = rawDelivery({ messageId: 'msg_2' });
    delete withoutLease.leaseToken;
    const withoutWorkspace = rawDelivery({ messageId: 'msg_3' });
    delete withoutWorkspace.workspaceId;
    const withoutMessage = rawDelivery({ messageId: 'msg_4' });
    delete withoutMessage.messageId;
    const withoutSession = rawDelivery({ messageId: 'msg_5' });
    delete withoutSession.sessionId;
    const missingInjectText = rawDelivery({ messageId: 'msg_6', injectText: '' });
    expect(deliveriesFromReply({
      ok: true,
      payload: {
        deliveries: [
          withoutLease,
          withoutWorkspace,
          withoutMessage,
          rawDelivery({ messageId: 'msg_7', workspaceId: 'ws_2', leaseToken: 'lease_7', sessionId: 'ses_7', injectText: 'ok' }),
          withoutSession,
          missingInjectText,
        ],
      },
    })).toEqual({
      kind: 'ok',
      deliveries: [
        { messageId: 'msg_7', workspaceId: 'ws_2', leaseToken: 'lease_7', sessionId: 'ses_7', injectText: 'ok' },
        { messageId: 'msg_5', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: null, injectText: '文本' },
        { messageId: 'msg_6', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: null },
      ],
    });
  });

  test('空列表原样返回空数组', () => {
    expect(deliveriesFromReply({ ok: true, payload: { deliveries: [] } })).toEqual({ kind: 'ok', deliveries: [] });
  });

  test('daemon 未就绪、超时标记为 backoff；旧 CLI、读失败标记为 skip', () => {
    expect(deliveriesFromReply(null)).toEqual({ kind: 'skip' });
    expect(deliveriesFromReply({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' }))
      .toEqual({ kind: 'skip' });
    expect(deliveriesFromReply({ ok: false, code: 'daemon-unavailable', message: 'daemon is not ready' }))
      .toEqual({ kind: 'backoff' });
    expect(deliveriesFromReply({ ok: false, code: 'cli-timeout', message: 'task command timed out' }))
      .toEqual({ kind: 'backoff' });
  });
});

describe('createDeliveries', () => {
  test('sent：只把 injectText 注入 session，resolve 后 ack delivered', async () => {
    const run = harness();
    await run.auto.runOnce();
    expect(run.prompts).toEqual([{ sessionId: 'ses_1', text: '来自项目经理的消息' }]);
    expect(run.acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'delivered' },
    ]);
  });

  test('缺 sessionId 或 injectText 的投递不丢弃：ack failed 可重试并写 error', async () => {
    const run = harness({
      readDeliveries: async () => ok([
        delivery({ messageId: 'msg_1', sessionId: null }),
        delivery({ messageId: 'msg_2', injectText: null }),
      ]),
    });
    await run.auto.runOnce();
    expect(run.prompts).toEqual([]);
    expect(run.acks).toEqual([
      {
        messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1',
        status: 'failed', error: 'malformed delivery', retryable: true,
      },
      {
        messageId: 'msg_2', workspaceId: 'ws_1', leaseToken: 'lease_1',
        status: 'failed', error: 'malformed delivery', retryable: true,
      },
    ]);
  });

  test('NOT_FOUND / NO_MODEL / LOCATION_MISSING：ack failed 非重试并带 code', async () => {
    for (const code of ['NOT_FOUND', 'NO_MODEL', 'LOCATION_MISSING']) {
      const run = harness({ prompt: async () => ({ sent: 'failed', code }) });
      await run.auto.runOnce();
      expect(run.acks).toEqual([
        { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code, retryable: false },
      ]);
    }
  });

  test('NOT_OWNED：ack failed 可重试并带 code NOT_OWNED', async () => {
    const run = harness({ prompt: async () => ({ sent: 'failed', code: 'NOT_OWNED' }) });
    await run.auto.runOnce();
    expect(run.acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code: 'NOT_OWNED', retryable: true },
    ]);
  });

  test('宿主抛错：ack failed 可重试，code 留空，error 写摘要', async () => {
    const run = harness({ prompt: async () => { throw new Error('host request failed'); } });
    await run.auto.runOnce();
    expect(run.acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', error: 'host request failed', retryable: true },
    ]);
  });

  test('cli-too-old 或 daemon 未就绪：本轮静默，不注入不 ack', async () => {
    for (const read of [{ kind: 'skip' as const }, { kind: 'backoff' as const }]) {
      const run = harness({ readDeliveries: async () => read });
      await run.auto.runOnce();
      expect(run.prompts).toEqual([]);
      expect(run.acks).toEqual([]);
    }
  });

  test('连续 3 次 daemon 未就绪/超时后间隔拉长到 60s，成功一次后恢复', async () => {
    let clock = 0;
    const calls: number[] = [];
    let outcome: DeliveryRead = { kind: 'backoff' };
    const auto = createDeliveries({
      readDeliveries: async () => { calls.push(clock); return outcome; },
      prompt: async () => ({ sent: 'sent' }),
      ack: async () => {},
    }, () => clock);
    await auto.runOnce();
    clock = 12_000;
    await auto.runOnce();
    clock = 24_000;
    await auto.runOnce();
    expect(calls).toEqual([0, 12_000, 24_000]);
    for (const at of [36_000, 48_000, 60_000, 72_000]) {
      clock = at;
      await auto.runOnce();
    }
    expect(calls).toEqual([0, 12_000, 24_000]);
    clock = 84_000;
    outcome = ok([]);
    await auto.runOnce();
    clock = 96_000;
    await auto.runOnce();
    expect(calls).toEqual([0, 12_000, 24_000, 84_000, 96_000]);
  });

  test('成功读到 deliveries（含空列表）会清零连续回退计数', async () => {
    let clock = 0;
    const calls: number[] = [];
    const outcomes: DeliveryRead[] = [
      { kind: 'backoff' }, { kind: 'backoff' }, ok([]), { kind: 'backoff' }, { kind: 'backoff' },
    ];
    const auto = createDeliveries({
      readDeliveries: async () => { calls.push(clock); return outcomes.shift() ?? ok([]); },
      prompt: async () => ({ sent: 'sent' }),
      ack: async () => {},
    }, () => clock);
    for (const at of [0, 12_000, 24_000, 36_000, 48_000]) {
      clock = at;
      await auto.runOnce();
    }
    expect(calls).toEqual([0, 12_000, 24_000, 36_000, 48_000]);
  });

  test('ack 使用每条投递自己的 workspaceId', async () => {
    const run = harness({
      readDeliveries: async () => ok([
        delivery({ messageId: 'msg_1', workspaceId: 'ws_1' }),
        delivery({ messageId: 'msg_2', workspaceId: 'ws_2' }),
      ]),
    });
    await run.auto.runOnce();
    expect(run.acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'delivered' },
      { messageId: 'msg_2', workspaceId: 'ws_2', leaseToken: 'lease_1', status: 'delivered' },
    ]);
  });

  test('同一 session 多条串行：上一条 resolve 并 ack 后才注入下一条', async () => {
    const events: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    const run = harness({
      readDeliveries: async () => ok([
        delivery({ messageId: 'msg_1', injectText: 'first' }),
        delivery({ messageId: 'msg_2', injectText: 'second' }),
      ]),
      prompt: async (_sessionId, text) => {
        events.push(`prompt:${text}`);
        if (text === 'first') {
          started();
          await gate;
        }
        return { sent: 'sent' };
      },
      ack: async (input) => { events.push(`ack:${input.messageId}`); },
    });
    const pending = run.auto.runOnce();
    await firstStarted;
    expect(events).toEqual(['prompt:first']);
    release();
    await pending;
    expect(events).toEqual(['prompt:first', 'ack:msg_1', 'prompt:second', 'ack:msg_2']);
  });

  test('不重入：上一轮没结束时下一轮直接返回', async () => {
    let reads = 0;
    let release!: (value: DeliveryRead) => void;
    const gate = new Promise<DeliveryRead>((resolve) => { release = resolve; });
    const auto = createDeliveries({
      readDeliveries: async () => { reads += 1; return gate; },
      prompt: async () => ({ sent: 'sent' }),
      ack: async () => {},
    });
    const first = auto.runOnce();
    const second = auto.runOnce();
    expect(reads).toBe(1);
    release(ok([]));
    await first;
    await second;
    expect(reads).toBe(1);
  });

  test('ack 失败不抛、不重试这条、不阻断后面的投递', async () => {
    const delivered: DeliveryAck[] = [];
    const acks: string[] = [];
    const run = harness({
      readDeliveries: async () => ok([
        delivery({ messageId: 'msg_1' }),
        delivery({ messageId: 'msg_2' }),
      ]),
      ack: async (input) => {
        acks.push(input.messageId);
        if (input.messageId === 'msg_1') throw new Error('409 conflict');
        delivered.push(input);
      },
    });
    await run.auto.runOnce();
    expect(run.prompts).toHaveLength(2);
    expect(acks).toEqual(['msg_1', 'msg_2']);
    expect(delivered).toEqual([
      { messageId: 'msg_2', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'delivered' },
    ]);
  });
});
