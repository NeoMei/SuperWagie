import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import {
  createDeliveries, deliveriesFromReply, type Delivery, type DeliveryAck, type DeliveryEffects,
} from './deliveries.ts';

const delivery = (overrides: Partial<Delivery> = {}): Delivery => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  sessionId: 'ses_1',
  injectText: '来自项目经理的消息',
  ...overrides,
});

const harness = (overrides: Partial<DeliveryEffects> = {}) => {
  const prompts: { sessionId: string; text: string }[] = [];
  const acks: DeliveryAck[] = [];
  const effects: DeliveryEffects = {
    readDeliveries: async () => [delivery()],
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
    expect(deliveriesFromReply(reply)).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: '文本' },
    ]);
  });

  test('缺必需字段的行丢掉；空列表原样返回空数组', () => {
    const withoutLease = rawDelivery({ messageId: 'msg_2' });
    delete withoutLease.leaseToken;
    const withoutWorkspace = rawDelivery({ messageId: 'msg_3' });
    delete withoutWorkspace.workspaceId;
    expect(deliveriesFromReply({
      ok: true,
      payload: {
        deliveries: [
          withoutLease,
          withoutWorkspace,
          rawDelivery({ messageId: 'msg_4', workspaceId: 'ws_2', leaseToken: 'lease_4', sessionId: 'ses_4', injectText: 'ok' }),
        ],
      },
    })).toEqual([
      { messageId: 'msg_4', workspaceId: 'ws_2', leaseToken: 'lease_4', sessionId: 'ses_4', injectText: 'ok' },
    ]);
    expect(deliveriesFromReply({ ok: true, payload: { deliveries: [] } })).toEqual([]);
  });

  test('旧 CLI、daemon 未就绪、读失败都回 null，循环静默跳过', () => {
    expect(deliveriesFromReply(null)).toBeNull();
    expect(deliveriesFromReply({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' })).toBeNull();
    expect(deliveriesFromReply({ ok: false, code: 'daemon-unavailable', message: 'daemon is not ready' })).toBeNull();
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
    const run = harness({ readDeliveries: async () => null });
    await run.auto.runOnce();
    expect(run.prompts).toEqual([]);
    expect(run.acks).toEqual([]);
  });

  test('ack 使用每条投递自己的 workspaceId', async () => {
    const run = harness({
      readDeliveries: async () => [
        delivery({ messageId: 'msg_1', workspaceId: 'ws_1' }),
        delivery({ messageId: 'msg_2', workspaceId: 'ws_2' }),
      ],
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
      readDeliveries: async () => [
        delivery({ messageId: 'msg_1', injectText: 'first' }),
        delivery({ messageId: 'msg_2', injectText: 'second' }),
      ],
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
    let release!: (value: Delivery[] | null) => void;
    const gate = new Promise<Delivery[] | null>((resolve) => { release = resolve; });
    const auto = createDeliveries({
      readDeliveries: async () => { reads += 1; return gate; },
      prompt: async () => ({ sent: 'sent' }),
      ack: async () => {},
    });
    const first = auto.runOnce();
    const second = auto.runOnce();
    expect(reads).toBe(1);
    release([]);
    await first;
    await second;
    expect(reads).toBe(1);
  });

  test('ack 失败不抛、不重试这条、不阻断后面的投递', async () => {
    const delivered: DeliveryAck[] = [];
    const acks: string[] = [];
    const run = harness({
      readDeliveries: async () => [
        delivery({ messageId: 'msg_1' }),
        delivery({ messageId: 'msg_2' }),
      ],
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
