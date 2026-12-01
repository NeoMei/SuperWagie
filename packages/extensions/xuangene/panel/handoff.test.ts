import { describe, expect, test } from 'bun:test';

import {
  attachmentPreview,
  beginHandoff,
  canCancel,
  conflictCopy,
  detailFailed,
  detailLoaded,
  failuresToClear,
  formatSize,
  hydratePlan,
  normalizeHandoffDetail,
  returnToTodo,
  retryBind,
  retryConfirmInput,
  runHandoff,
  submitBlock,
  taskStatusFrom,
  type HandoffChoice,
  type HandoffDetail,
  type HandoffEffects,
} from './handoff.ts';
import type { TaskFailure } from './failures.ts';
import type { TaskBuckets, TaskItem } from './tasks.ts';

const item = (overrides: Partial<TaskItem> = {}): TaskItem => ({
  taskId: 'tsk_01',
  issueId: 'iss_01',
  issueNumber: '1284',
  issueTitle: '支付回调重试',
  nodeName: '构建机-02',
  projectTitle: '订单中心',
  status: 'claimed',
  sessionId: null,
  directory: 'D:\\work\\order center',
  claimedAt: '2026-12-01T10:00:00Z',
  staleSince: null,
  lastAgentCommentAt: null,
  completedAt: null,
  createdAt: '2026-12-01T09:00:00Z',
  promptDispatched: null,
  ...overrides,
});

const detail = (overrides: Partial<HandoffDetail> = {}): HandoffDetail => ({
  task: item(),
  context: '支付回调在网关超时后没有重试。',
  truncated: false,
  attachments: [],
  repos: [],
  ...overrides,
});

const choice = (overrides: Partial<HandoffChoice> = {}): HandoffChoice => ({
  directory: 'D:\\work\\order center',
  directoryStatus: 'ok',
  model: null,
  modelStatus: 'default',
  ...overrides,
});

const failure = (code = 'session-create-failed'): TaskFailure => ({ code, message: 'failed', at: 1 });

type Tracked = HandoffEffects & { calls: string[]; saved: TaskFailure[]; cleared: string[] };

const effects = (overrides: Partial<HandoffEffects> = {}): Tracked => {
  const calls: string[] = [];
  const saved: TaskFailure[] = [];
  const cleared: string[] = [];
  const base: HandoffEffects = {
    claim: async () => ({ ok: true, issueId: 'iss_1' }),
    create: async () => ({ sessionId: 'ses_9', sent: 'sent', directory: 'D:\\work\\order center' }),
    bind: async () => true,
    release: async () => true,
    saveFailure: async (_taskId, value) => { saved.push(value); },
    clearFailure: async (taskId) => { cleared.push(taskId); },
    now: () => 1000,
    messages: { createFailed: '建会话失败', modelNotApplied: '模型未能生效', bindFailed: '绑定失败' },
    ...overrides,
  };
  return {
    ...base,
    claim: async (taskId) => { calls.push('claim'); return base.claim(taskId); },
    create: async (input) => { calls.push('create'); return base.create(input); },
    bind: async (input) => { calls.push('bind'); return base.bind(input); },
    release: async (taskId) => { calls.push('release'); return base.release(taskId); },
    saveFailure: async (taskId, value) => { calls.push('save'); return base.saveFailure(taskId, value); },
    clearFailure: async (taskId) => { calls.push('clear'); return base.clearFailure(taskId); },
    calls,
    saved,
    cleared,
  };
};

describe('normalizeHandoffDetail', () => {
  test('读上下文、附件与仓库，坏条目丢掉', () => {
    const view = normalizeHandoffDetail({
      taskId: 'tsk_01',
      issueTitle: '支付回调重试',
      context: { text: '正文', truncated: true },
      attachments: [
        { id: 'a1', name: 'payment-callback.log', sizeBytes: 18432 },
        { id: 'a2', name: '', sizeBytes: 1 },
        { name: 'timeout-trace.png' },
      ],
      repos: [{ url: 'https://example.test/order-center', fullName: 'acme/order-center' }, { url: '' }],
    });
    expect(view).toMatchObject({
      context: '正文',
      truncated: true,
      attachments: [
        { id: 'a1', name: 'payment-callback.log', sizeBytes: 18432 },
        { id: null, name: 'timeout-trace.png', sizeBytes: null },
      ],
      repos: [{ url: 'https://example.test/order-center', fullName: 'acme/order-center' }],
    });
  });

  test('没有 taskId 或非对象返回 null', () => {
    expect(normalizeHandoffDetail({ issueTitle: 'no id' })).toBe(null);
    expect(normalizeHandoffDetail(null)).toBe(null);
    expect(normalizeHandoffDetail('x')).toBe(null);
  });
});

describe('附件与大小', () => {
  test('只显示前 3 个，其余给出数量', () => {
    const items = [1, 2, 3, 4, 5].map((id) => ({ id: String(id), name: `f${id}`, sizeBytes: null }));
    expect(attachmentPreview(items)).toMatchObject({ more: 2 });
    expect(attachmentPreview(items).shown).toHaveLength(3);
  });

  test('大小按 B / KB / MB 格式化，坏值不显示', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(18_432)).toBe('18 KB');
    expect(formatSize(245_760)).toBe('240 KB');
    expect(formatSize(1_572_864)).toBe('1.5 MB');
    expect(formatSize(null)).toBe(null);
    expect(formatSize(Number.NaN)).toBe(null);
  });
});

describe('submitBlock', () => {
  test('目录为空或已确认不存在时禁用', () => {
    expect(submitBlock(choice({ directory: '   ' }))).toBe('no-directory');
    expect(submitBlock(choice({ directoryStatus: 'missing' }))).toBe('directory-missing');
  });

  test('目录未校验（unknown）仍然允许提交，由引擎兜底', () => {
    expect(submitBlock(choice({ directoryStatus: 'unknown' }))).toBe(null);
  });

  test('请求的模型已不可用时本地拦下', () => {
    expect(submitBlock(choice({ model: 'openai/gpt-5', modelStatus: 'missing' }))).toBe('model-missing');
    expect(submitBlock(choice({ model: 'openai/gpt-5', modelStatus: 'ok' }))).toBe(null);
  });
});

describe('dialog state', () => {
  test('打开是 loading，show 成功后 shown，失败后仍可取消', () => {
    const loading = beginHandoff('tsk_01');
    expect(loading.phase).toBe('loading');
    expect(canCancel(loading)).toBe(true);
    expect(detailLoaded(loading, detail()).phase).toBe('shown');
    const failed = detailFailed(loading);
    expect(failed.phase).toBe('failed');
    expect(failed.error).toEqual({ kind: 'show-failed' });
    expect(canCancel(failed)).toBe(true);
  });

  test('提交三步进行中不可关闭；shown 之后 show 的晚到结果不再覆盖', () => {
    const shown = detailLoaded(beginHandoff('tsk_01'), detail());
    expect(canCancel({ ...shown, phase: 'claiming' })).toBe(false);
    expect(canCancel({ ...shown, phase: 'creating' })).toBe(false);
    expect(canCancel({ ...shown, phase: 'binding' })).toBe(false);
    expect(detailLoaded(shown, detail({ context: 'new' })).detail?.context).toBe(shown.detail?.context);
  });
});

describe('runHandoff', () => {
  test('只在确定时 claim，然后 create、bind，成功后清掉失败原因', async () => {
    const fx = effects();
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: true, sessionId: 'ses_9', directory: 'D:\\work\\order center' });
    expect(fx.calls).toEqual(['claim', 'create', 'bind', 'clear']);
    expect(fx.saved).toEqual([]);
  });

  test('claim 409：带上服务端最新状态与持有者', async () => {
    const fx = effects({
      claim: async () => ({
        ok: false,
        code: 'conflict',
        conflict: { taskStatus: 'claimed', daemonName: '构建机-01' },
      }),
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'conflict', conflict: { taskStatus: 'claimed', daemonName: '构建机-01' } },
    });
    expect(fx.calls).toEqual(['claim']);
  });

  test('claim 其它失败：不建会话、不写失败原因', async () => {
    const fx = effects({ claim: async () => ({ ok: false, conflict: null, code: 'daemon-unavailable' }) });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'claim-failed', code: 'daemon-unavailable' } });
    expect(fx.calls).toEqual(['claim']);
    expect(fx.saved).toEqual([]);
  });

  test('冲突文案按 taskStatus 选，不按 holder 在不在', () => {
    const name = '构建机-01';
    expect(conflictCopy({ taskStatus: 'claimed', daemonName: name }))
      .toEqual({ key: 'handoff.conflict', values: { name } });
    expect(conflictCopy({ taskStatus: 'running', daemonName: name }))
      .toEqual({ key: 'handoff.conflict', values: { name } });
    expect(conflictCopy({ taskStatus: 'claimed', daemonName: null }))
      .toEqual({ key: 'handoff.conflictUnknown', values: {} });
    expect(conflictCopy({ taskStatus: 'completed', daemonName: null }))
      .toEqual({ key: 'handoff.conflictCompleted', values: {} });
    expect(conflictCopy({ taskStatus: 'stopped', daemonName: null }))
      .toEqual({ key: 'handoff.conflictStopped', values: {} });
    expect(conflictCopy({ taskStatus: 'pending', daemonName: null }))
      .toEqual({ key: 'handoff.conflictStale', values: {} });
    expect(conflictCopy({ taskStatus: 'unknown', daemonName: null }))
      .toEqual({ key: 'handoff.conflictStale', values: {} });
  });

  test('taskStatus 只认五个值，其余归 unknown', () => {
    expect(taskStatusFrom('running')).toBe('running');
    expect(taskStatusFrom('archived')).toBe('unknown');
    expect(taskStatusFrom(undefined)).toBe('unknown');
  });

  test('建会话失败且放不回待办：保留失败原因，不 bind', async () => {
    const fx = effects({
      create: async () => ({ sessionId: null, sent: 'skipped', directory: 'D:\\x', failure: 'session-create-failed' }),
      release: async () => false,
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok && outcome.error.kind === 'create-failed') {
      expect(outcome.error.released).toBe(false);
      expect(outcome.error.failure).toEqual({ code: 'session-create-failed', message: '建会话失败', at: 1000 });
    } else {
      throw new Error('expected create-failed');
    }
    expect(fx.calls).toEqual(['claim', 'create', 'release', 'save']);
  });

  test('模型未生效：失败原因是模型那条文案', async () => {
    const fx = effects({
      create: async () => ({ sessionId: null, sent: 'skipped', directory: 'D:\\x', failure: 'model-not-applied' }),
      release: async () => false,
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    if (!outcome.ok && outcome.error.kind === 'create-failed') {
      expect(outcome.error.failure).toMatchObject({ code: 'model-not-applied', message: '模型未能生效' });
    } else {
      throw new Error('expected create-failed');
    }
  });

  test('建会话失败但放回了待办：清掉旧原因，不留下过期失败', async () => {
    const fx = effects({
      create: async () => ({ sessionId: null, sent: 'skipped', directory: 'D:\\x', failure: 'session-create-failed' }),
      release: async () => true,
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome.ok).toBe(false);
    expect(fx.calls).toEqual(['claim', 'create', 'release', 'clear']);
    expect(fx.saved).toEqual([]);
  });

  test('bind 失败：保留会话、目录与失败原因，供「重试确认」使用', async () => {
    const fx = effects({ bind: async () => false });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({
      ok: false,
      error: {
        kind: 'bind-failed',
        sessionId: 'ses_9',
        failure: {
          code: 'bind-failed',
          message: '绑定失败',
          at: 1000,
          sessionId: 'ses_9',
          directory: 'D:\\work\\order center',
          promptDispatched: true,
        },
      },
    });
    expect(fx.calls).toEqual(['claim', 'create', 'bind', 'save']);
  });

  test('重试确认：任务行没有目录、也没送达标记时，用失败时那份', () => {
    const failure = { code: 'bind-failed', message: '绑定失败', at: 1000, sessionId: 'ses_9', directory: 'D:\\work\\order center', promptDispatched: true };
    expect(retryConfirmInput(item({ directory: null, promptDispatched: false }), failure, 'ses_9'))
      .toEqual({
        taskId: 'tsk_01',
        sessionId: 'ses_9',
        directory: 'D:\\work\\order center',
        promptDispatched: true,
      });
    // Without a failure record the row is all we have.
    expect(retryConfirmInput(item({ directory: null }), undefined, 'ses_9')).toBeNull();
    expect(retryConfirmInput(item(), undefined, null)).toBeNull();
  });

  test('首轮提示词用 claim 返回的 issueId，不是 detail 里那份', async () => {
    let created: Parameters<HandoffEffects['create']>[0] | null = null;
    const fx = effects({
      claim: async () => ({ ok: true, issueId: 'iss_claim' }),
      create: async (input) => {
        created = input;
        return { sessionId: 'ses_9', sent: 'sent', directory: 'D:\\work\\order center' };
      },
    });
    await runHandoff({ taskId: 'tsk_01', detail: detail({ task: item({ issueId: 'iss_row' }) }), choice: choice() }, fx);
    if (!created) throw new Error('expected create');
    expect(created.text).toContain('xuangene issue get iss_claim');
    expect(created.text).not.toContain('iss_row');
    expect(created.text).not.toContain('tsk_01');
  });

  test('claim 没给 issueId：不带首轮，也不去猜', async () => {
    let created: Parameters<HandoffEffects['create']>[0] | null = null;
    const fx = effects({
      claim: async () => ({ ok: true, issueId: null }),
      create: async (input) => {
        created = input;
        return { sessionId: 'ses_9', sent: 'skipped', directory: 'D:\\work\\order center' };
      },
    });
    await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    if (!created) throw new Error('expected create');
    expect(created.text).toBeNull();
  });

  test('水化计划：待办的旧记录被退休，在手的才恢复', () => {
    const view: TaskBuckets = {
      daemon: { id: null, name: null, status: 'online' },
      pending: [item({ taskId: 'tsk_p', sessionId: null })],
      claimed: [item({ taskId: 'tsk_c' })],
      running: [item({ taskId: 'tsk_r', status: 'running' })],
      completed: [],
    };
    expect(hydratePlan(view, new Set())).toEqual({ retire: ['tsk_p'], restore: ['tsk_c', 'tsk_r'] });
    expect(hydratePlan(view, new Set(['tsk_p', 'tsk_c', 'tsk_r']))).toEqual({ retire: [], restore: [] });
  });

  test('重试接手也重新 claim（服务端幂等，顺带刷新 TTL）', async () => {
    const fx = effects();
    await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(fx.calls).toEqual(['claim', 'create', 'bind', 'clear']);
  });

  test('首轮没发出时 promptDispatched 为 false', async () => {
    const seen: boolean[] = [];
    const fx = effects({
      bind: async (input) => { seen.push(input.promptDispatched); return true; },
      create: async () => ({ sessionId: 'ses_9', sent: 'no-model' }),
    });
    await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(seen).toEqual([false]);
  });
});

describe('retryBind / returnToTodo / failuresToClear', () => {
  test('重试确认成功才清失败原因', async () => {
    const cleared: string[] = [];
    const bind = async () => true;
    expect(await retryBind(
      { taskId: 'tsk_01', sessionId: 'ses_9', directory: 'D:\\x', promptDispatched: true },
      { bind, clearFailure: async (id) => { cleared.push(id); } },
    )).toBe(true);
    expect(cleared).toEqual(['tsk_01']);
  });

  test('放回待办成功才清失败原因', async () => {
    const cleared: string[] = [];
    expect(await returnToTodo('tsk_01', {
      release: async () => false,
      clearFailure: async (id) => { cleared.push(id); },
    })).toBe(false);
    expect(cleared).toEqual([]);
    expect(await returnToTodo('tsk_01', {
      release: async () => true,
      clearFailure: async (id) => { cleared.push(id); },
    })).toBe(true);
    expect(cleared).toEqual(['tsk_01']);
  });

  test('只清回到待办且确实有失败原因的任务', () => {
    const failures = new Map<string, TaskFailure>([
      ['tsk_01', failure()],
    ]);
    expect(failuresToClear([item({ taskId: 'tsk_01' })], failures)).toEqual(['tsk_01']);
    expect(failuresToClear([item({ taskId: 'tsk_03' })], failures)).toEqual([]);
  });
});
