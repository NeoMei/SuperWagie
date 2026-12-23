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

  test('NO_MODEL / LOCATION_MISSING / NOT_OWNED：ack failed 非重试并带 code', async () => {
    for (const code of ['NO_MODEL', 'LOCATION_MISSING', 'NOT_OWNED']) {
      const run = harness({ prompt: async () => ({ sent: 'failed', code }) });
      await run.auto.runOnce();
      expect(run.acks).toEqual([
        { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code, retryable: false },
      ]);
    }
  });

  test('NOT_FOUND：所有来源统一 ack failed 可重试并带 code NOT_FOUND', async () => {
    const run = harness({ prompt: async () => ({ sent: 'failed', code: 'NOT_FOUND' }) });
    await run.auto.runOnce();
    expect(run.acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code: 'NOT_FOUND', retryable: true },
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

describe('createDeliveries wake and processed map', () => {
  test('wake(events) 与 12s poll 同刻到达：单飞只跑一轮，事件 item 进同一队列', async () => {
    let reads = 0;
    let release!: (value: DeliveryRead) => void;
    const gate = new Promise<DeliveryRead>((resolve) => { release = resolve; });
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => { reads += 1; return gate; },
      prompt: async (_sessionId, text) => { prompts.push(text); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    const poll = auto.runOnce();
    const wake = auto.wake([delivery({ messageId: 'msg_event', leaseToken: 'lease_event', injectText: 'event text' })]);
    expect(reads).toBe(1);
    release(ok([]));
    await Promise.all([poll, wake]);
    expect(reads).toBe(1);
    expect(prompts).toEqual(['event text']);
    expect(acks).toEqual([
      { messageId: 'msg_event', workspaceId: 'ws_1', leaseToken: 'lease_event', status: 'delivered' },
    ]);
  });

  test('events 非空直接处理 item：只 prompt+ack，不重复调用 readDeliveries/claim', async () => {
    let reads = 0;
    const prompts: { sessionId: string; text: string }[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => { reads += 1; throw new Error('must not claim event items'); },
      prompt: async (sessionId, text) => { prompts.push({ sessionId, text }); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    await auto.wake([delivery({ leaseToken: 'lease_event' })]);
    expect(reads).toBe(0);
    expect(prompts).toEqual([{ sessionId: 'ses_1', text: '来自项目经理的消息' }]);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_event', status: 'delivered' },
    ]);
  });

  test('事件与 12s poll 同刻同一 messageId（不同 leaseToken）：只 prompt+ack 一次', async () => {
    let release!: (value: DeliveryRead) => void;
    const gate = new Promise<DeliveryRead>((resolve) => { release = resolve; });
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => gate,
      prompt: async (_sessionId, text) => { prompts.push(text); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    const poll = auto.runOnce();
    const wake = auto.wake([delivery({ messageId: 'msg_1', leaseToken: 'lease_event', injectText: 'event text' })]);
    release(ok([delivery({ messageId: 'msg_1', leaseToken: 'lease_poll', injectText: 'poll text' })]));
    await Promise.all([poll, wake]);
    expect(prompts).toEqual(['event text']);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_event', status: 'delivered' },
    ]);
  });

  test('malformed event item 维持 failed retryable:true，不 prompt、不写 processed', async () => {
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async () => ({ sent: 'sent' }),
      ack: async (input) => { acks.push(input); },
    });
    await auto.wake([delivery({ sessionId: null })]);
    await auto.wake([delivery({ sessionId: null, leaseToken: 'lease_2' })]);
    expect(acks).toEqual([
      {
        messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1',
        status: 'failed', error: 'malformed delivery', retryable: true,
      },
      {
        messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_2',
        status: 'failed', error: 'malformed delivery', retryable: true,
      },
    ]);
  });

  test('processed TTL 30min：未过期命中只补 ack 不 prompt；到期后可再次 prompt', async () => {
    let clock = 0;
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async (_sessionId, text) => { prompts.push(text); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    }, () => clock);
    await auto.wake([delivery({ leaseToken: 'lease_1' })]);
    expect(prompts).toHaveLength(1);
    clock = 29 * 60_000;
    await auto.wake([delivery({ leaseToken: 'lease_2' })]);
    expect(prompts).toHaveLength(1);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'delivered' },
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_2', status: 'delivered' },
    ]);
    clock = 30 * 60_000;
    await auto.wake([delivery({ leaseToken: 'lease_3' })]);
    expect(prompts).toHaveLength(2);
    expect(acks[2]).toEqual({
      messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_3', status: 'delivered',
    });
  });

  test('prompt 成功但 ack 抛错：已写 processed；同 messageId 新 leaseToken 不 prompt 只补 ack 成功', async () => {
    let prompts = 0;
    let acksAttempted = 0;
    const succeeded: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async () => { prompts += 1; return { sent: 'sent' }; },
      ack: async (input) => {
        acksAttempted += 1;
        if (acksAttempted === 1) throw new Error('network down');
        succeeded.push(input);
      },
    });
    await auto.wake([delivery({ leaseToken: 'lease_1' })]);
    expect(prompts).toBe(1);
    expect(succeeded).toEqual([]);
    await auto.wake([delivery({ leaseToken: 'lease_2' })]);
    expect(prompts).toBe(1);
    expect(acksAttempted).toBe(2);
    expect(succeeded).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_2', status: 'delivered' },
    ]);
  });

  test('processed 命中补 ack 再失败也不重复 prompt；下一次重投继续补', async () => {
    let prompts = 0;
    let attempts = 0;
    const succeeded: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async () => { prompts += 1; return { sent: 'sent' }; },
      ack: async (input) => {
        attempts += 1;
        if (attempts <= 2) throw new Error('ack still down');
        succeeded.push(input);
      },
    });
    await auto.wake([delivery({ leaseToken: 'lease_1' })]);
    await auto.wake([delivery({ leaseToken: 'lease_2' })]);
    await auto.wake([delivery({ leaseToken: 'lease_3' })]);
    expect(prompts).toBe(1);
    expect(attempts).toBe(3);
    expect(succeeded).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_3', status: 'delivered' },
    ]);
  });

  test('不可重试 failed 写 processed：同 messageId 新 lease 不 prompt 只补 ack，且用当前 delivery 身份', async () => {
    let prompts = 0;
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async () => {
        prompts += 1;
        return prompts === 1 ? { sent: 'failed', code: 'NOT_OWNED' } : { sent: 'sent' };
      },
      ack: async (input) => { acks.push(input); },
    });
    await auto.wake([delivery({ leaseToken: 'lease_1' })]);
    await auto.wake([delivery({ workspaceId: 'ws_2', leaseToken: 'lease_2' })]);
    expect(prompts).toBe(1);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code: 'NOT_OWNED', retryable: false },
      { messageId: 'msg_1', workspaceId: 'ws_2', leaseToken: 'lease_2', status: 'failed', code: 'NOT_OWNED', retryable: false },
    ]);
  });

  test('retryable failed（NOT_FOUND）不写 processed：同 messageId 新 lease 再次 prompt 并成功', async () => {
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    let first = true;
    const auto = createDeliveries({
      readDeliveries: async () => ok([]),
      prompt: async (_sessionId, text) => {
        prompts.push(text);
        if (first) {
          first = false;
          return { sent: 'failed', code: 'NOT_FOUND' };
        }
        return { sent: 'sent' };
      },
      ack: async (input) => { acks.push(input); },
    });
    await auto.wake([delivery({ leaseToken: 'lease_1' })]);
    await auto.wake([delivery({ leaseToken: 'lease_2' })]);
    expect(prompts).toHaveLength(2);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code: 'NOT_FOUND', retryable: true },
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_2', status: 'delivered' },
    ]);
  });

  test('NOT_FOUND poll 来源同样 retryable:true、不写 processed；新 lease 重投可成功', async () => {
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    let round = 0;
    let first = true;
    const auto = createDeliveries({
      readDeliveries: async () => {
        round += 1;
        return ok([delivery({ messageId: 'msg_1', leaseToken: `lease_${round}` })]);
      },
      prompt: async (_sessionId, text) => {
        prompts.push(text);
        if (first) {
          first = false;
          return { sent: 'failed', code: 'NOT_FOUND' };
        }
        return { sent: 'sent' };
      },
      ack: async (input) => { acks.push(input); },
    });
    await auto.runOnce();
    await auto.runOnce();
    expect(prompts).toHaveLength(2);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed', code: 'NOT_FOUND', retryable: true },
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_2', status: 'delivered' },
    ]);
  });

  test('终态任务投递：delivery 行没有任务状态字段也照常 prompt→ack delivered', async () => {
    const raw = rawDelivery({ messageId: 'msg_terminal', leaseToken: 'lease_t', injectText: '终态后的消息' });
    expect(raw.status).toBeUndefined();
    const parsed = deliveriesFromReply({ ok: true, payload: { deliveries: [raw] } });
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => parsed,
      prompt: async (_sessionId, text) => { prompts.push(text); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    await auto.runOnce();
    expect(prompts).toEqual(['终态后的消息']);
    expect(acks).toEqual([
      { messageId: 'msg_terminal', workspaceId: 'ws_1', leaseToken: 'lease_t', status: 'delivered' },
    ]);
  });
});

describe('createDeliveries wake edge cases', () => {
  test('wake([]) 视为 events 为空：不触发 readDeliveries/claim、不 prompt/ack', async () => {
    let reads = 0;
    let prompts = 0;
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => { reads += 1; return ok([delivery()]); },
      prompt: async () => { prompts += 1; return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    await auto.wake([]);
    expect(reads).toBe(0);
    expect(prompts).toBe(0);
    expect(acks).toEqual([]);
  });

  test('同 messageId 重复入队合并：只处理最先入队的一条', async () => {
    let release!: (value: DeliveryRead) => void;
    const gate = new Promise<DeliveryRead>((resolve) => { release = resolve; });
    const prompts: string[] = [];
    const acks: DeliveryAck[] = [];
    const auto = createDeliveries({
      readDeliveries: async () => gate,
      prompt: async (_sessionId, text) => { prompts.push(text); return { sent: 'sent' }; },
      ack: async (input) => { acks.push(input); },
    });
    const poll = auto.runOnce();
    const first = auto.wake([delivery({ leaseToken: 'lease_old', injectText: 'old' })]);
    const second = auto.wake([delivery({ leaseToken: 'lease_new', injectText: 'new' })]);
    release(ok([]));
    await Promise.all([poll, first, second]);
    expect(prompts).toEqual(['old']);
    expect(acks).toEqual([
      { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_old', status: 'delivered' },
    ]);
  });
});
