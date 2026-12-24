import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import type { TaskItem } from '../panel/tasks.ts';
import { autoResumeCandidate, createAutoResume, fallbackDirectory, type BindInput, type ResumeEffects } from './resume.ts';

const item = (overrides: Partial<TaskItem> = {}): TaskItem => ({
  taskId: 'tsk_1',
  issueId: 'iss_1',
  issueNumber: '89',
  issueTitle: '模块',
  nodeName: '人机协同',
  projectTitle: null,
  status: 'pending',
  sessionId: null,
  directory: 'D:\\work\\t5',
  claimedAt: null,
  staleSince: null,
  lastAgentCommentAt: null,
  completedAt: null,
  createdAt: '2026-12-03T00:00:00Z',
  promptDispatched: false,
  workflowId: null,
  workflowName: null,
  workflowUrl: null,
  runUrl: null,
  daemonName: null,
  runtimeName: null,
  machineOnline: null,
  attempt: 2,
  reworkReason: '标题不对',
  resumeSessionId: 'ses_prev',
  resumeFromStatus: 'stopped',
  ...overrides,
});

const rawTask = (overrides: JsonRow = {}): JsonRow => ({
  taskId: 'tsk_1',
  issueId: 'iss_1',
  issueNumber: 89,
  issueTitle: '模块',
  nodeName: '人机协同',
  status: 'pending',
  directory: 'D:\\work\\t5',
  createdAt: '2026-12-03T00:00:00Z',
  attempt: 2,
  reworkReason: '标题不对',
  resumeSessionId: 'ses_prev',
  resumeFromStatus: 'stopped',
  ...overrides,
});

/** The platform omits these keys entirely when the task has no earlier round. */
const without = (key: string): JsonRow => {
  const row = rawTask();
  delete row[key];
  return row;
};

const payload = (pending: JsonRow[] = [rawTask()], status = 'online'): JsonRow => ({
  daemon: { id: 'daemon-1', name: 'LAPTOP', status },
  pending,
});

type Calls = {
  claim: string[];
  prompt: { sessionId: string; text: string }[];
  bind: BindInput[];
  start: { taskId: string; text: string }[];
  reads: number;
};

const harness = (overrides: Partial<ResumeEffects> = {}) => {
  const calls: Calls = { claim: [], prompt: [], bind: [], start: [], reads: 0 };
  let list: JsonRow | null = payload();
  const effects: ResumeEffects = {
    readTasks: async () => { calls.reads += 1; return list; },
    claim: async (taskId) => { calls.claim.push(taskId); return { kind: 'ok', issueId: 'iss_1' }; },
    directoryUsable: async () => true,
    prompt: async (sessionId, text) => { calls.prompt.push({ sessionId, text }); return 'sent'; },
    startSession: async (task, text) => {
      calls.start.push({ taskId: task.taskId, text });
      return { sessionId: 'ses_new', sent: true, directory: task.directory };
    },
    bind: async (input) => { calls.bind.push(input); return 'ok'; },
    ...overrides,
  };
  return { calls, auto: createAutoResume(effects), setList: (next: JsonRow | null) => { list = next; } };
};

describe('autoResumeCandidate', () => {
  test('只有返工且带旧会话的行可以自动续', () => {
    expect(autoResumeCandidate([item()])).not.toBeNull();
    expect(autoResumeCandidate([item({ attempt: 1 })])).toBeNull();
    expect(autoResumeCandidate([item({ resumeSessionId: null })])).toBeNull();
    expect(autoResumeCandidate([item({ attempt: null })])).toBeNull();
  });

  test('没有目录的行不自动续：不能 bind 空 work_dir', () => {
    expect(autoResumeCandidate([item({ directory: null })])).toBeNull();
    expect(autoResumeCandidate([item({ directory: '   ' })])).toBeNull();
  });

  test('已被丢掉的任务不再挡住后面的候选', () => {
    const first = item({ taskId: 'tsk_a' });
    const second = item({ taskId: 'tsk_b' });
    expect(autoResumeCandidate([first, second], new Set(['tsk_a']))?.taskId).toBe('tsk_b');
  });

  test('会话续不上时用任务自己的目录', () => {
    expect(fallbackDirectory(item({ directory: ' D:\\work\\t5 ' }))).toBe('D:\\work\\t5');
    expect(fallbackDirectory(item({ directory: null }))).toBeNull();
  });
});

describe('createAutoResume', () => {
  test('第一轮不动：必须人点', async () => {
    const run = harness();
    run.setList(payload([rawTask({ attempt: 1 })]));
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
  });

  test('返工但没有旧会话不动', async () => {
    const run = harness();
    run.setList(payload([without('resumeSessionId')]));
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
  });

  test('目录不存在时不 claim，任务留在待办', async () => {
    const run = harness({ directoryUsable: async () => false });
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
    expect(run.calls.prompt).toEqual([]);
  });

  test('目录校验本身失败也不 claim', async () => {
    const run = harness({ directoryUsable: async () => { throw new Error('service down'); } });
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
  });

  test('第一条候选目录不可用时，继续看下一条', async () => {
    const run = harness({
      directoryUsable: async (directory) => directory === 'D:\\work\\t6',
    });
    run.setList(payload([rawTask(), rawTask({ taskId: 'tsk_2', directory: 'D:\\work\\t6' })]));
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_2']);
  });

  test('daemon 不在线时一次 claim 都不发', async () => {
    const run = harness();
    run.setList(payload([rawTask()], 'offline'));
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
  });

  test('claim 成功后直接在旧会话续跑并 bind，不新建会话', async () => {
    const run = harness();
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_1']);
    expect(run.calls.prompt).toHaveLength(1);
    expect(run.calls.prompt[0].sessionId).toBe('ses_prev');
    expect(run.calls.prompt[0].text).toContain('这是第 2 轮返工。');
    expect(run.calls.prompt[0].text).toContain('上次打回的原因：标题不对');
    expect(run.calls.prompt[0].text).toContain('xuangene issue get iss_1');
    expect(run.calls.start).toEqual([]);
    expect(run.calls.bind).toEqual([{
      taskId: 'tsk_1', workspaceId: null, sessionId: 'ses_prev', directory: 'D:\\work\\t5', promptDispatched: true,
    }]);
  });

  test('返工任务来自第二个工作区时，claim 与 bind 都带上它', async () => {
    const claimed: Array<[string, string | null]> = [];
    const run = harness({
      claim: async (taskId, workspaceId) => { claimed.push([taskId, workspaceId]); return { kind: 'ok', issueId: 'iss_1' }; },
    });
    run.setList({
      workspaces: [{
        workspaceId: 'ws_2', workspaceName: 'inceribali', daemon: { status: 'online' }, pending: [rawTask()],
      }],
    });
    await run.auto.runOnce();
    expect(claimed).toEqual([['tsk_1', 'ws_2']]);
    expect(run.calls.bind[0]?.workspaceId).toBe('ws_2');
    // The resumed prompt must scope its CLI calls, or `issue get` 404s here.
    expect(run.calls.prompt[0]?.text).toContain('--workspace-id ws_2');
  });

  test('旧会话续不上：同目录新开一个，bind 到新会话', async () => {
    const run = harness({ prompt: async () => 'unavailable' });
    await run.auto.runOnce();
    expect(run.calls.start).toHaveLength(1);
    expect(run.calls.start[0].taskId).toBe('tsk_1');
    expect(run.calls.start[0].text).toContain('这是第 2 轮返工。');
    expect(run.calls.start[0].text).toContain('上次打回的原因：标题不对');
    expect(run.calls.start[0].text).toContain('xuangene issue get iss_1');
    expect(run.calls.bind).toEqual([{
      taskId: 'tsk_1', workspaceId: null, sessionId: 'ses_new', directory: 'D:\\work\\t5', promptDispatched: true,
    }]);
  });

  test('其他投递失败：停在 claimed，不新建不改绑', async () => {
    const run = harness({ prompt: async () => 'failed' });
    await run.auto.runOnce();
    expect(run.calls.start).toEqual([]);
    expect(run.calls.bind).toEqual([]);
  });

  test('claim 返回 gone：一次就丢，同一列表里不再发', async () => {
    const run = harness({ claim: async (taskId) => { run.calls.claim.push(taskId); return { kind: 'gone' }; } });
    await run.auto.runOnce();
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_1']);
    expect(run.calls.prompt).toEqual([]);
  });

  test('gone 之后列表里没有它，再出现时重新尝试一次（TTL 回收）', async () => {
    const run = harness({ claim: async (taskId) => { run.calls.claim.push(taskId); return { kind: 'gone' }; } });
    await run.auto.runOnce();
    run.setList(payload([]));
    await run.auto.runOnce();
    run.setList(payload());
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_1', 'tsk_1']);
  });

  test('claim 返回 failed：下一轮照常重试，不永久放弃', async () => {
    const run = harness({ claim: async (taskId) => { run.calls.claim.push(taskId); return { kind: 'failed' }; } });
    await run.auto.runOnce();
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_1', 'tsk_1']);
  });

  test('第一个候选被丢掉后，下一次 tick 处理第二个', async () => {
    const run = harness({
      claim: async (taskId) => {
        run.calls.claim.push(taskId);
        return taskId === 'tsk_a' ? { kind: 'gone' } : { kind: 'ok', issueId: 'iss_1' };
      },
    });
    run.setList(payload([rawTask({ taskId: 'tsk_a' }), rawTask({ taskId: 'tsk_b' })]));
    await run.auto.runOnce();
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual(['tsk_a', 'tsk_b']);
    expect(run.calls.prompt).toHaveLength(1);
  });

  test('新会话没收到提示就不 bind：空会话看起来在跑，其实不会动', async () => {
    const run = harness({
      prompt: async () => 'unavailable',
      startSession: async (task, text) => {
        run.calls.start.push({ taskId: task.taskId, text });
        return { sessionId: 'ses_new', sent: false, directory: task.directory };
      },
    });
    await run.auto.runOnce();
    expect(run.calls.start).toHaveLength(1);
    expect(run.calls.bind).toEqual([]);
  });

  test('bind 409：不重试，回列表读一次就停', async () => {
    const run = harness({ bind: async (input) => { run.calls.bind.push(input); return 'conflict'; } });
    await run.auto.runOnce();
    expect(run.calls.bind).toHaveLength(1);
    expect(run.calls.prompt).toHaveLength(1);
    expect(run.calls.reads).toBe(2);
  });

  test('读不到列表就静默结束', async () => {
    const run = harness({ readTasks: async () => { run.calls.reads += 1; return null; } });
    await run.auto.runOnce();
    expect(run.calls.claim).toEqual([]);
  });

  test('claim 没带 issueId 时不投递任何提示', async () => {
    const run = harness({ claim: async () => ({ kind: 'ok', issueId: null }) });
    await run.auto.runOnce();
    expect(run.calls.prompt).toEqual([]);
    expect(run.calls.bind).toEqual([]);
  });

  test('运行中再次 runOnce：合并标记，结束后补跑一次', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const claimed: string[] = [];
    let current = payload([rawTask({ taskId: 'tsk_1' })]);
    const run = harness({
      readTasks: async () => {
        reads += 1;
        const snapshot = current;
        if (reads === 1) await gate;
        return snapshot;
      },
      claim: async (taskId) => {
        claimed.push(taskId);
        return { kind: 'ok', issueId: 'iss_1' };
      },
    });
    const first = run.auto.runOnce();
    await Promise.resolve();
    await Promise.resolve();
    // The first pass is in flight; two wakes merge into one rerun.
    current = payload([rawTask({ taskId: 'tsk_2' })]);
    expect(await run.auto.runOnce()).toBeUndefined();
    expect(await run.auto.runOnce()).toBeUndefined();
    expect(reads).toBe(1);
    release();
    await first;
    expect(reads).toBe(2);
    expect(claimed).toEqual(['tsk_1', 'tsk_2']);
    expect(run.calls.prompt).toHaveLength(2);
  });
});
