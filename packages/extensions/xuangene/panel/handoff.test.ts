import { describe, expect, test } from 'bun:test';

import {
  attachmentPreview,
  beginHandoff,
  canCancel,
  conflictKey,
  detailFailed,
  detailLoaded,
  failuresToClear,
  formatSize,
  hydratePlan,
  normalizeHandoffDetail,
  returnToTodo,
  retryBind,
  retryConfirmInput,
  retryInNewDirectory,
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
  workspaceId: null,
  workspaceName: null,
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
  workflowId: null,
  workflowName: null,
  workflowUrl: null,
  runUrl: null,
  daemonName: null,
  runtimeName: null,
  machineOnline: null,
  attempt: null,
  reworkReason: null,
  resumeSessionId: null,
  resumeFromStatus: null,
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
    directoryUsable: async () => true,
    create: async () => ({ sessionId: 'ses_9', sent: 'sent', directory: 'D:\\work\\order center' }),
    bind: async () => ({ ok: true, code: null, message: null }),
    release: async () => true,
    saveFailure: async (_taskId, value) => { saved.push(value); },
    clearFailure: async (taskId) => { cleared.push(taskId); },
    now: () => 1000,
    messages: { createFailed: '建会话失败', modelNotApplied: '模型未能生效', bindFailed: '绑定失败', promptNotSent: '首轮说明没送到' },
    ...overrides,
  };
  return {
    ...base,
    claim: async (taskId, workspaceId) => { calls.push('claim'); return base.claim(taskId, workspaceId); },
    create: async (input) => { calls.push('create'); return base.create(input); },
    bind: async (input) => { calls.push('bind'); return base.bind(input); },
    release: async (taskId, workspaceId) => { calls.push('release'); return base.release(taskId, workspaceId); },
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

  test('claim 409：带上服务端最新状态', async () => {
    const fx = effects({
      claim: async () => ({ ok: false, code: 'conflict', conflict: { taskStatus: 'running' } }),
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'conflict', conflict: { taskStatus: 'running' } } });
    expect(fx.calls).toEqual(['claim']);
  });

  test('claim 其它失败：不建会话、不写失败原因', async () => {
    const fx = effects({ claim: async () => ({ ok: false, conflict: null, code: 'daemon-unavailable', message: null }) });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'claim-failed', code: 'daemon-unavailable', message: null } });
    expect(fx.calls).toEqual(['claim']);
    expect(fx.saved).toEqual([]);
  });

  test('claim 失败把服务端 code 与 message 带进错误', async () => {
    const fx = effects({
      claim: async () => ({ ok: false, conflict: null, code: 'claim-rejected', message: 'task is locked' }),
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'claim-failed', code: 'claim-rejected', message: 'task is locked' },
    });
  });

  test('冲突文案只看 taskStatus，五值各一路', () => {
    expect(conflictKey({ taskStatus: 'running' })).toBe('handoff.conflictRunning');
    // 409 的 holder 一定是本机，所以 claimed 只说「状态变了，刷新」。
    expect(conflictKey({ taskStatus: 'claimed' })).toBe('handoff.conflictStale');
    expect(conflictKey({ taskStatus: 'pending' })).toBe('handoff.conflictStale');
    expect(conflictKey({ taskStatus: 'completed' })).toBe('handoff.conflictCompleted');
    expect(conflictKey({ taskStatus: 'stopped' })).toBe('handoff.conflictStopped');
    expect(conflictKey({ taskStatus: 'unknown' })).toBe('handoff.conflictUnknown');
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
    const fx = effects({ bind: async () => ({ ok: false, code: null, message: null }) });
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

  test('bind 失败把服务端 code/message 拼进 failure.message 并截断到 300 字符', async () => {
    const fx = effects({ bind: async () => ({ ok: false, code: 'bind-rejected', message: 'x'.repeat(350) }) });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    if (!outcome.ok && outcome.error.kind === 'bind-failed') {
      expect(outcome.error.failure.message).toBe(`绑定失败（bind-rejected: ${'x'.repeat(300)}）`);
    } else {
      throw new Error('expected bind-failed');
    }
  });

  test('重试确认：任务行没有目录、也没送达标记时，用失败时那份', () => {
    const failure = { code: 'bind-failed', message: '绑定失败', at: 1000, sessionId: 'ses_9', directory: 'D:\\work\\order center', promptDispatched: true };
    expect(retryConfirmInput(item({ directory: null, promptDispatched: false }), failure, 'ses_9'))
      .toEqual({
        taskId: 'tsk_01',
        workspaceId: null,
        sessionId: 'ses_9',
        directory: 'D:\\work\\order center',
        promptDispatched: true,
      });
    // Without a failure record the row is all we have.
    expect(retryConfirmInput(item({ directory: null }), undefined, 'ses_9')).toBeNull();
    expect(retryConfirmInput(item(), undefined, null)).toBeNull();
  });

  test('首轮提示词用 claim 返回的 issueId，工作区取调用方而不是 show 响应', async () => {
    let created: Parameters<HandoffEffects['create']>[0] | null = null;
    const fx = effects({
      claim: async () => ({ ok: true, issueId: 'iss_claim' }),
      create: async (input) => {
        created = input;
        return { sessionId: 'ses_9', sent: 'sent', directory: 'D:\\work\\order center' };
      },
    });
    await runHandoff({
      taskId: 'tsk_01',
      // `/task/show` carries no workspace; that field stays null in the detail.
      detail: detail({ task: item({ issueId: 'iss_row', workspaceId: 'ws_detail' }) }),
      choice: choice(),
      workspaceId: 'ws_input',
    }, fx);
    if (!created) throw new Error('expected create');
    expect(created.text).toContain('xuangene issue get iss_claim --workspace-id ws_input');
    expect(created.text).not.toContain('iss_row');
    expect(created.text).not.toContain('ws_detail');
    expect(created.text).not.toContain('tsk_01');
  });

  test('人手动接返工任务：提示里带轮次与原因', async () => {
    let created: Parameters<HandoffEffects['create']>[0] | null = null;
    const fx = effects({
      create: async (input) => {
        created = input;
        return { sessionId: 'ses_9', sent: 'sent', directory: 'D:\\work\\order center' };
      },
    });
    await runHandoff({
      taskId: 'tsk_01',
      detail: detail({ task: item({ attempt: 2, reworkReason: '标题不对' }) }),
      choice: choice(),
    }, fx);
    if (!created) throw new Error('expected create');
    expect(created.text).toContain('这是第 2 轮返工。');
    expect(created.text).toContain('上次打回的原因：标题不对');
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
      daemon: { id: null, name: null, status: 'online', lastSeenAt: null, ownerId: null, ownerName: null },
      roles: [],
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

  test('首轮没发出时不 bind，留给平台 TTL 回收', async () => {
    const fx = effects({
      create: async () => ({ sessionId: 'ses_9', sent: 'no-model', directory: 'D:\\work\\order center' }),
    });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok && outcome.error.kind === 'prompt-not-sent') {
      expect(outcome.error.failure).toEqual({
        code: 'prompt-not-sent',
        message: '首轮说明没送到',
        at: 1000,
        sessionId: 'ses_9',
        directory: 'D:\\work\\order center',
        promptDispatched: false,
      });
    } else {
      throw new Error('expected prompt-not-sent');
    }
    expect(fx.calls).toEqual(['claim', 'create', 'save']);
  });

  test('目录不存在时不 claim', async () => {
    const fx = effects({ directoryUsable: async () => false });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'directory-missing' } });
    expect(fx.calls).toEqual([]);
  });

  test('目录校验本身失败也不 claim', async () => {
    const fx = effects({ directoryUsable: async () => { throw new Error('service down'); } });
    const outcome = await runHandoff({ taskId: 'tsk_01', detail: detail(), choice: choice() }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'directory-missing' } });
    expect(fx.calls).toEqual([]);
  });
});

describe('retryBind / returnToTodo / failuresToClear', () => {
  test('重试确认成功才清失败原因', async () => {
    const cleared: string[] = [];
    const bind = async () => ({ ok: true, code: null, message: null });
    expect(await retryBind(
      { taskId: 'tsk_01', sessionId: 'ses_9', directory: 'D:\\x', promptDispatched: true, workspaceId: null },
      { bind, clearFailure: async (id) => { cleared.push(id); } },
    )).toBe(true);
    expect(cleared).toEqual(['tsk_01']);
  });

  test('放回待办成功才清失败原因', async () => {
    const cleared: string[] = [];
    expect(await returnToTodo('tsk_01', null, {
      release: async () => false,
      clearFailure: async (id) => { cleared.push(id); },
    })).toBe(false);
    expect(cleared).toEqual([]);
    expect(await returnToTodo('tsk_01', null, {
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

describe('retryInNewDirectory', () => {
  const retryFx = (overrides: Partial<Parameters<typeof retryInNewDirectory>[1]> = {}) => {
    const calls: string[] = [];
    const base: Parameters<typeof retryInNewDirectory>[1] = {
      directoryUsable: async () => true,
      startSession: async (_task, _text, directory) => {
        calls.push('create');
        return { sessionId: 'ses_new', sent: true, directory };
      },
      bind: async () => { calls.push('bind'); return { ok: true, code: null, message: null }; },
      clearFailure: async () => { calls.push('clear'); },
      saveFailure: async () => { calls.push('save'); },
      now: () => 1000,
      messages: { createFailed: '建会话失败', bindFailed: '绑定失败', promptNotSent: '首轮说明没送到' },
      ...overrides,
    };
    return { ...base, calls };
  };

  test('有效目录：新会话 -> 发首轮 -> rebind 并标记已送达', async () => {
    let bound: Parameters<HandoffEffects['bind']>[0] | null = null;
    let text = '';
    const fx = retryFx({
      startSession: async (_task, value, directory) => {
        fx.calls.push('create');
        text = value;
        return { sessionId: 'ses_new', sent: true, directory };
      },
      bind: async (input) => { fx.calls.push('bind'); bound = input; return { ok: true, code: null, message: null }; },
    });
    const outcome = await retryInNewDirectory({ task: item({ status: 'running', sessionId: 'ses_old', promptDispatched: false, workspaceId: 'ws_42' }), directory: 'D:\\new' }, fx);
    expect(outcome).toEqual({ ok: true, sessionId: 'ses_new', directory: 'D:\\new' });
    expect(fx.calls).toEqual(['create', 'bind', 'clear']);
    expect(text).toContain('xuangene issue get iss_01 --workspace-id ws_42');
    expect(bound).toEqual({
      taskId: 'tsk_01',
      sessionId: 'ses_new',
      directory: 'D:\\new',
      promptDispatched: true,
      rebind: true,
      workspaceId: 'ws_42',
    });
  });

  test('换目录重试返工任务：提示里也带轮次与原因', async () => {
    let text = '';
    const fx = retryFx({
      startSession: async (_task, value, directory) => {
        fx.calls.push('create');
        text = value;
        return { sessionId: 'ses_new', sent: true, directory };
      },
    });
    await retryInNewDirectory({
      task: item({ status: 'running', sessionId: 'ses_old', promptDispatched: false, attempt: 3, reworkReason: '缺少产出' }),
      directory: 'D:\\new',
    }, fx);
    expect(text).toContain('这是第 3 轮返工。');
    expect(text).toContain('上次打回的原因：缺少产出');
  });

  test('目录不可用：不建会话、不 bind', async () => {
    const fx = retryFx({ directoryUsable: async () => false });
    const outcome = await retryInNewDirectory({ task: item({ status: 'running', sessionId: 'ses_old', promptDispatched: false }), directory: 'D:\\missing' }, fx);
    expect(outcome).toEqual({ ok: false, error: { kind: 'directory-missing' } });
    expect(fx.calls).toEqual([]);
  });

  test('新会话首轮没发出：不 bind，保留旧绑定', async () => {
    const fx = retryFx({
      startSession: async (_task, _text, directory) => {
        fx.calls.push('create');
        return { sessionId: 'ses_new', sent: false, directory };
      },
    });
    const outcome = await retryInNewDirectory({ task: item({ status: 'running', sessionId: 'ses_old', promptDispatched: false }), directory: 'D:\\new' }, fx);
    expect(outcome.ok).toBe(false);
    expect(fx.calls).toEqual(['create', 'save']);
  });

  test('rebind 失败：留下新会话的失败记录', async () => {
    const saved: TaskFailure[] = [];
    const fx = retryFx({
      bind: async () => { fx.calls.push('bind'); return { ok: false, code: 'bind-rejected', message: 'still bound' }; },
      saveFailure: async (_taskId, value) => { fx.calls.push('save'); saved.push(value); },
    });
    const outcome = await retryInNewDirectory({ task: item({ status: 'running', sessionId: 'ses_old', promptDispatched: false }), directory: 'D:\\new' }, fx);
    expect(outcome.ok).toBe(false);
    expect(saved[0]).toMatchObject({
      code: 'bind-failed',
      message: '绑定失败（bind-rejected: still bound）',
      sessionId: 'ses_new',
      directory: 'D:\\new',
      promptDispatched: true,
    });
    expect(fx.calls).toEqual(['create', 'bind', 'save']);
  });
});
