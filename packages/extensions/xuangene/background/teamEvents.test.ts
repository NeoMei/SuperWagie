import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import type { Delivery } from './deliveries.ts';
import {
  createTeamEventsLoop, DISABLED_RECHECK_MS, teamEventsFromReply, TEAM_EVENTS_WAIT_MS,
  UNAVAILABLE_BACKOFF_MS, type TeamEventsRead,
} from './teamEvents.ts';

const eventRow = (overrides: JsonRow = {}): JsonRow => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  taskId: 'tsk_1',
  sessionId: 'ses_1',
  directory: 'D:\\work',
  agentId: 'node_1',
  agentName: '研发工程师',
  injectText: '来自项目经理的消息',
  createdAt: '2026-12-23T00:00:00Z',
  ...overrides,
});

const event = (overrides: Partial<Delivery> = {}): Delivery => ({
  messageId: 'msg_1',
  workspaceId: 'ws_1',
  leaseToken: 'lease_1',
  sessionId: 'ses_1',
  injectText: '来自项目经理的消息',
  ...overrides,
});

describe('teamEventsFromReply', () => {
  test('ok 响应解析 cursor 与 events，忽略任务状态字段；缺 identity 行丢弃', () => {
    const badNoLease = eventRow({ messageId: 'msg_bad' });
    delete badNoLease.leaseToken;
    const badNoWorkspace = eventRow({ messageId: 'msg_bad2' });
    delete badNoWorkspace.workspaceId;
    expect(teamEventsFromReply({
      ok: true,
      cursor: 'cur-1',
      state: 'ok',
      events: [
        eventRow({ status: 'failed', completedAt: '2026-12-23T00:00:00Z', extra: 'ignored' }),
        badNoLease,
        badNoWorkspace,
        eventRow({ messageId: 'msg_2', sessionId: undefined, injectText: '' }),
      ],
    })).toEqual({
      kind: 'ok',
      cursor: 'cur-1',
      retryAfterMs: null,
      events: [
        { messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: 'ses_1', injectText: '来自项目经理的消息' },
        { messageId: 'msg_2', workspaceId: 'ws_1', leaseToken: 'lease_1', sessionId: null, injectText: null },
      ],
    });
  });

  test('空 events 原样返回空数组；state 缺失但 ok:true 且 events 数组按 ok 兼容', () => {
    expect(teamEventsFromReply({ ok: true, cursor: 'c1', state: 'ok', events: [] })).toEqual({
      kind: 'ok', cursor: 'c1', retryAfterMs: null, events: [],
    });
    expect(teamEventsFromReply({ ok: true, cursor: 'c1', events: [] })).toEqual({
      kind: 'ok', cursor: 'c1', retryAfterMs: null, events: [],
    });
  });

  test('disabled/unavailable/失败/空响应映射不可用状态', () => {
    expect(teamEventsFromReply({ ok: true, cursor: 'c1', events: [], state: 'disabled' })).toEqual({ kind: 'disabled' });
    expect(teamEventsFromReply({ ok: true, cursor: 'c1', events: [], state: 'unavailable' })).toEqual({ kind: 'unavailable' });
    expect(teamEventsFromReply({ ok: false, code: 'cli-not-installed' })).toEqual({ kind: 'unavailable' });
    expect(teamEventsFromReply(null)).toEqual({ kind: 'unavailable' });
    expect(teamEventsFromReply({ ok: true, cursor: 'c1', events: [], state: 'weird' })).toEqual({ kind: 'unavailable' });
  });

  test('busy/retryAfterMs 透传；HTTP 429 缺 body 时默认 2000ms', () => {
    expect(teamEventsFromReply({ ok: true, state: 'ok', cursor: 'c1', events: [], retryAfterMs: 3500 })).toEqual({
      kind: 'ok', cursor: 'c1', retryAfterMs: 3500, events: [],
    });
    expect(teamEventsFromReply({ ok: false, code: 'busy', retry_after_ms: 2000 })).toEqual({
      kind: 'ok', cursor: null, retryAfterMs: 2000, events: [],
    });
    expect(teamEventsFromReply({ ok: false, code: 'busy' }, 429)).toEqual({
      kind: 'ok', cursor: null, retryAfterMs: 2000, events: [],
    });
    expect(teamEventsFromReply(null, 429)).toEqual({ kind: 'ok', cursor: null, retryAfterMs: 2000, events: [] });
  });
});

describe('createTeamEventsLoop', () => {
  test('events 非空 → wake 一次；空 → 继续长轮询；cursor 递增并仅在响应带 cursor 时更新', async () => {
    const reads: (string | null)[] = [];
    const wakes: Delivery[][] = [];
    const replies: TeamEventsRead[] = [
      { kind: 'ok', cursor: 'c1', events: [], retryAfterMs: null },
      { kind: 'ok', cursor: 'c2', events: [event({ messageId: 'msg_1' }), event({ messageId: 'msg_2', leaseToken: 'lease_2' })], retryAfterMs: null },
      { kind: 'ok', cursor: null, events: [], retryAfterMs: null },
      { kind: 'ok', cursor: 'c3', events: [], retryAfterMs: null },
    ];
    const loop = createTeamEventsLoop({
      read: async (cursor) => {
        reads.push(cursor);
        return replies.shift() ?? { kind: 'ok', cursor: null, events: [], retryAfterMs: null };
      },
      wake: async (events) => { wakes.push(events); },
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(reads).toEqual([null, 'c1', 'c2', 'c2']);
    expect(wakes).toEqual([[event({ messageId: 'msg_1' }), event({ messageId: 'msg_2', leaseToken: 'lease_2' })]]);
    expect(TEAM_EVENTS_WAIT_MS).toBe(8000);
  });

  test('disabled → 30s 固定重查；不发 wake', async () => {
    let calls = 0;
    let wakes = 0;
    const loop = createTeamEventsLoop({
      read: async () => { calls += 1; return { kind: 'disabled' }; },
      wake: async () => { wakes += 1; },
    });
    expect(await loop.step()).toBe(DISABLED_RECHECK_MS);
    expect(await loop.step()).toBe(30_000);
    expect(calls).toBe(2);
    expect(wakes).toBe(0);
  });

  test('disabled → 30s 重查，且重置 unavailable 退避档位', async () => {
    const sequence: TeamEventsRead[] = [
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'disabled' },
      { kind: 'unavailable' },
    ];
    let wakes = 0;
    const loop = createTeamEventsLoop({
      read: async () => sequence.shift() ?? { kind: 'ok', cursor: null, events: [], retryAfterMs: null },
      wake: async () => { wakes += 1; },
    });
    const delays: number[] = [];
    for (let index = 0; index < 4; index += 1) delays.push(await loop.step());
    expect(delays).toEqual([1000, 2000, DISABLED_RECHECK_MS, 1000]);
    expect(wakes).toBe(0);
  });

  test('unavailable → 1→2→5→10→30s 退避，恢复后重置', async () => {
    const sequence: TeamEventsRead[] = [
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'unavailable' },
      { kind: 'ok', cursor: 'c1', events: [], retryAfterMs: null },
      { kind: 'unavailable' },
    ];
    const loop = createTeamEventsLoop({
      read: async () => sequence.shift() ?? { kind: 'ok', cursor: null, events: [], retryAfterMs: null },
      wake: async () => {},
    });
    const delays: number[] = [];
    for (let index = 0; index < 8; index += 1) delays.push(await loop.step());
    expect(delays).toEqual([1000, 2000, 5000, 10000, 30000, 30000, 0, 1000]);
    expect(UNAVAILABLE_BACKOFF_MS).toEqual([1_000, 2_000, 5_000, 10_000, 30_000]);
  });

  test('busy/retryAfterMs 按其等待重试，不触发 wake，保留原 cursor', async () => {
    const reads: (string | null)[] = [];
    const replies: TeamEventsRead[] = [
      { kind: 'ok', cursor: 'c1', events: [], retryAfterMs: null },
      { kind: 'ok', cursor: null, events: [], retryAfterMs: 2345 },
      { kind: 'ok', cursor: 'c2', events: [], retryAfterMs: null },
    ];
    let wakes = 0;
    const loop = createTeamEventsLoop({
      read: async (cursor) => {
        reads.push(cursor);
        return replies.shift() ?? { kind: 'ok', cursor: null, events: [], retryAfterMs: null };
      },
      wake: async () => { wakes += 1; },
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(2345);
    expect(await loop.step()).toBe(0);
    expect(reads).toEqual([null, 'c1', 'c1']);
    expect(wakes).toBe(0);
  });

  test('读取抛错按 unavailable 退避，不抛出到宿主；坏事件不影响后续', async () => {
    let calls = 0;
    const wakes: Delivery[][] = [];
    const loop = createTeamEventsLoop({
      read: async () => {
        calls += 1;
        if (calls === 1) throw new Error('host request failed');
        if (calls === 2) {
          return {
            kind: 'ok',
            cursor: 'c1',
            retryAfterMs: null,
            events: [event({ messageId: 'msg_1' })],
          };
        }
        return { kind: 'ok', cursor: 'c2', retryAfterMs: null, events: [event({ messageId: 'msg_2' })] };
      },
      wake: async (events) => { wakes.push(events); },
    });
    expect(await loop.step()).toBe(1000);
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(wakes.map((list) => list.map((item) => item.messageId))).toEqual([['msg_1'], ['msg_2']]);
  });

  test('wake 抛错被隔离，不阻断后续长轮询', async () => {
    let calls = 0;
    const loop = createTeamEventsLoop({
      read: async () => {
        calls += 1;
        return calls === 1
          ? { kind: 'ok', cursor: 'c1', retryAfterMs: null, events: [event()] }
          : { kind: 'ok', cursor: 'c2', retryAfterMs: null, events: [] };
      },
      wake: async () => { throw new Error('worker failed'); },
    });
    expect(await loop.step()).toBe(0);
    expect(await loop.step()).toBe(0);
    expect(calls).toBe(2);
  });
});
