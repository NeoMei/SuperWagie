import { describe, expect, test } from 'bun:test';

import {
  agoFrom,
  completedBusyRows,
  directoryCandidates,
  directoryTails,
  groupByDirectory,
  hasNewPending,
  issueRef,
  normalizeTaskList,
  normalizeWorkspaces,
  pendingWork,
  pathTail,
  promptNotDispatched,
  runningRows,
  shortenPath,
  taskAvailability,
  taskTitle,
  taskRowTitle,
  taskShowPath,
  watchedSessionIds,
  withXuangeneRunFocus,
  HANDOFF_MAX_CHARS,
  type TaskBuckets,
  type TaskItem,
} from './tasks.ts';
import type { TaskFailure } from './failures.ts';

const now = new Date(2026, 11, 1, 12, 0, 0).getTime();
const iso = (offsetMs: number): string => new Date(now - offsetMs).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const item = (overrides: Partial<TaskItem> = {}): TaskItem => ({
  taskId: 'tsk_01',
  workspaceId: null,
  workspaceName: null,
  issueId: null,
  issueNumber: null,
  issueTitle: 'Task',
  nodeName: null,
  projectTitle: null,
  status: null,
  sessionId: null,
  directory: null,
  claimedAt: null,
  staleSince: null,
  lastAgentCommentAt: null,
  completedAt: null,
  createdAt: null,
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

const buckets = (overrides: Partial<TaskBuckets> = {}): TaskBuckets => ({
  daemon: { id: null, name: null, status: 'online', lastSeenAt: null, ownerId: null, ownerName: null },
  roles: [],
  pending: [],
  claimed: [],
  running: [],
  completed: [],
  workspaces: [],
  ...overrides,
});

const failure = (code = 'session-create-failed', sessionId?: string): TaskFailure => (
  sessionId ? { code, message: '建会话失败', at: now, sessionId } : { code, message: '建会话失败', at: now }
);

describe('normalizeTaskList', () => {
  test('缺字段与空桶都落 unknown / 空数组，不抛异常', () => {
    const empty = normalizeTaskList({});
    expect(empty.daemon).toEqual({
      id: null, name: null, status: 'unknown', lastSeenAt: null, ownerId: null, ownerName: null,
    });
    expect(empty.roles).toEqual([]);
    expect(empty.pending).toEqual([]);
    expect(empty.claimed).toEqual([]);
    expect(empty.running).toEqual([]);
    expect(empty.completed).toEqual([]);
  });

  test('非对象输入不抛异常', () => {
    for (const input of [null, undefined, 'x', 42, []]) {
      expect(normalizeTaskList(input).pending).toEqual([]);
    }
  });

  test('daemon 只有四种已知状态，其它落 unknown', () => {
    expect(normalizeTaskList({ daemon: { status: 'offline' } }).daemon.status).toBe('offline');
    expect(normalizeTaskList({ daemon: { status: 'online' } }).daemon.status).toBe('online');
    expect(normalizeTaskList({ daemon: { status: 'unbound' } }).daemon.status).toBe('unbound');
    expect(normalizeTaskList({ daemon: { status: 'detached' } }).daemon.status).toBe('detached');
    expect(normalizeTaskList({ daemon: { status: 'something-new' } }).daemon.status).toBe('unknown');
  });

  test('offline 时桶里的数据原样保留（不清空）', () => {
    const view = normalizeTaskList({
      daemon: { status: 'offline' },
      pending: [{ taskId: 'tsk_01', issueTitle: '待办任务' }],
      running: [{ taskId: 'tsk_02', issueTitle: '运行任务', sessionId: 'ses_1' }],
    });
    expect(taskAvailability(view)).toBe('offline');
    expect(view.pending.map((task) => task.taskId)).toEqual(['tsk_01']);
    expect(view.running.map((task) => task.taskId)).toEqual(['tsk_02']);
  });

  test('没有 taskId 的条目丢掉，可选字段缺失落 null / 空串', () => {
    const view = normalizeTaskList({ pending: [{ issueTitle: 'no id' }, { taskId: '  ' }, { taskId: 'tsk_01' }] });
    expect(view.pending).toHaveLength(1);
    expect(view.pending[0]).toEqual(item({ taskId: 'tsk_01', issueTitle: '' }));
  });

  test('issueNumber 字符串和数字都读成字符串', () => {
    expect(normalizeTaskList({ pending: [{ taskId: 'a', issueNumber: 1234 }] }).pending[0]?.issueNumber).toBe('1234');
    expect(normalizeTaskList({ pending: [{ taskId: 'b', issueNumber: '1284' }] }).pending[0]?.issueNumber).toBe('1284');
  });

  test('pending 读轮次、打回原因和续跑来源', () => {
    const view = normalizeTaskList({
      pending: [{
        taskId: 'tsk_rework',
        attempt: 2,
        reworkReason: '标题不对',
        resumeSessionId: 'ses_prev',
        resumeFromStatus: 'stopped',
      }],
    });
    expect(view.pending[0]).toMatchObject({
      attempt: 2,
      reworkReason: '标题不对',
      resumeSessionId: 'ses_prev',
      resumeFromStatus: 'stopped',
    });
  });

  test('非 pending 桶只读轮次，不读打回原因和续跑来源', () => {
    const row = {
      taskId: 'tsk_other',
      attempt: 3,
      reworkReason: 'x',
      resumeSessionId: 'ses_x',
      resumeFromStatus: 'completed',
    };
    const view = normalizeTaskList({ claimed: [row], running: [row], completed: [row] });
    for (const item of [...view.claimed, ...view.running, ...view.completed]) {
      expect(item.attempt).toBe(3);
      expect(item.reworkReason).toBeNull();
      expect(item.resumeSessionId).toBeNull();
      expect(item.resumeFromStatus).toBeNull();
    }
  });

  test('未知 resumeFromStatus 与非数字 attempt 落 null', () => {
    const view = normalizeTaskList({
      pending: [{ taskId: 'tsk_bad', attempt: 'two', resumeFromStatus: 'failed' }],
    });
    expect(view.pending[0]?.attempt).toBeNull();
    expect(view.pending[0]?.resumeFromStatus).toBeNull();
  });

  test('taskId 当不透明字符串：不截取、不 split、不按数字排序', () => {
    const view = normalizeTaskList({
      claimed: [
        { taskId: '10/part-a', claimedAt: iso(HOUR) },
        { taskId: '9/part-b', claimedAt: iso(2 * HOUR) },
      ],
    });
    expect(view.claimed.map((task) => task.taskId)).toEqual(['10/part-a', '9/part-b']);
  });

  test('目录里的中文与空格原样保留', () => {
    const view = normalizeTaskList({
      running: [{ taskId: 'tsk_01', directory: 'D:\\work\\订单 中心' }],
    });
    expect(view.running[0]?.directory).toBe('D:\\work\\订单 中心');
  });
});

describe('平台字段解析', () => {
  test('两条同名节点都保留，daemon 的 lastSeenAt / owner 也读出来', () => {
    const view = normalizeTaskList({
      daemon: {
        status: 'online',
        lastSeenAt: '2026-12-03T10:00:00Z',
        ownerId: 'usr_1',
        ownerName: '张三',
      },
      roles: [
        { workflowId: 'wf_1', workflowName: '模块', nodeId: 'n_1', nodeName: '模块', runtimeId: 'r_1', runtimeName: '本机', workflowUrl: 'https://kf.example/1' },
        { workflowId: 'wf_2', workflowName: '模块', nodeId: 'n_2', nodeName: '模块', runtimeId: 'r_2', runtimeName: '远端', workflowUrl: 'https://kf.example/2' },
      ],
    });
    expect(view.daemon.lastSeenAt).toBe('2026-12-03T10:00:00Z');
    expect(view.daemon.ownerId).toBe('usr_1');
    expect(view.daemon.ownerName).toBe('张三');
    expect(view.roles.map((role) => role.nodeId)).toEqual(['n_1', 'n_2']);
    expect(view.roles.map((role) => role.nodeName)).toEqual(['模块', '模块']);
    expect(view.roles.map((role) => role.workflowUrl)).toEqual(['https://kf.example/1', 'https://kf.example/2']);
  });

  test('runtimeName 缺失为 null', () => {
    const view = normalizeTaskList({
      roles: [{ workflowId: 'wf_1', nodeId: 'n_1' }],
      pending: [{ taskId: 'tsk_01' }],
    });
    expect(view.roles[0]?.runtimeName).toBeNull();
    expect(view.pending[0]?.runtimeName).toBeNull();
  });

  test('machineOnline 缺失为 null，false 仍是 false', () => {
    const view = normalizeTaskList({
      pending: [{ taskId: 'a' }, { taskId: 'b', machineOnline: false }],
    });
    expect(view.pending[0]?.machineOnline).toBeNull();
    expect(view.pending[1]?.machineOnline).toBe(false);
  });

  test('workflowUrl 缺失为 null，不拼地址', () => {
    const view = normalizeTaskList({
      roles: [{ workflowId: 'wf_1', nodeId: 'n_1' }],
      running: [{ taskId: 'tsk_01', workflowId: 'wf_1' }],
    });
    expect(view.roles[0]?.workflowUrl).toBeNull();
    expect(view.running[0]?.workflowUrl).toBeNull();
  });

  test('runUrl 有值保留、缺失为 null', () => {
    const view = normalizeTaskList({
      running: [
        { taskId: 'tsk_a', runUrl: 'https://kf.example/wf/run' },
        { taskId: 'tsk_b' },
      ],
    });
    expect(view.running[0]?.runUrl).toBe('https://kf.example/wf/run');
    expect(view.running[1]?.runUrl).toBeNull();
  });
});

describe('normalizeWorkspaces', () => {
  test('多工作区：条目顺序不变，任务与角色各自带上工作区身份', () => {
    const view = normalizeWorkspaces({
      workspaces: [
        {
          workspaceId: 'ws_1', workspaceName: '崔强的空间', workspaceSlug: 'deimos',
          daemon: { status: 'online', name: 'LAPTOP' },
          roles: [{ workflowId: 'wf_1', workflowName: '模块' }],
          pending: [{ taskId: 'tsk_1', issueNumber: 2 }],
          claimed: [], running: [], completed: [],
        },
        {
          workspaceId: 'ws_2', workspaceName: 'inceribali', workspaceSlug: 'incri',
          daemon: { status: 'offline', name: 'LAPTOP' },
          roles: [{ workflowId: 'wf_2', workflowName: 'incri 流程' }],
          pending: [], claimed: [], running: [],
          completed: [{ taskId: 'tsk_2', issueNumber: 2 }],
        },
      ],
    });
    expect(view.workspaces.map((workspace) => workspace.key)).toEqual(['ws_1', 'ws_2']);
    expect(view.workspaces.map((workspace) => workspace.workspaceName)).toEqual(['崔强的空间', 'inceribali']);
    expect(view.pending[0]).toMatchObject({ taskId: 'tsk_1', workspaceId: 'ws_1', workspaceName: '崔强的空间' });
    expect(view.completed[0]).toMatchObject({ taskId: 'tsk_2', workspaceId: 'ws_2', workspaceName: 'inceribali' });
    expect(view.roles.map((role) => role.workspaceId)).toEqual(['ws_1', 'ws_2']);
    // Machine-wide facts: one online entry outranks an earlier offline one.
    expect(view.daemon.status).toBe('online');
  });

  test('角色读到项目两键：缺键与空白都归一为 null', () => {
    const view = normalizeWorkspaces({
      roles: [
        { workflowId: 'wf_1', projectId: ' prj_1 ', projectTitle: ' 前端1119 ' },
        { workflowId: 'wf_2', projectId: '   ', projectTitle: '' },
        { workflowId: 'wf_3' },
      ],
    });
    expect(view.roles.map((role) => [role.projectId, role.projectTitle])).toEqual([
      ['prj_1', '前端1119'],
      [null, null],
      [null, null],
    ]);
  });

  test('读失败的工作区保留 error 与空桶，不消失', () => {
    const view = normalizeWorkspaces({
      workspaces: [
        { workspaceId: 'ws_1', workspaceName: 'A', error: 'server', daemon: null },
        { workspaceId: 'ws_2', workspaceName: 'B', daemon: { status: 'online' }, pending: [{ taskId: 'tsk_b' }] },
      ],
    });
    expect(view.workspaces).toHaveLength(2);
    expect(view.workspaces[0]).toMatchObject({ key: 'ws_1', error: 'server', roles: [] });
    expect(view.workspaces[0]?.daemon.status).toBe('unknown');
    expect(view.pending.map((task) => task.taskId)).toEqual(['tsk_b']);
  });

  test('没有 workspaces 键时按单个无名工作区容错（旧 CLI 回退形状）', () => {
    const view = normalizeWorkspaces({ daemon: { status: 'online' }, pending: [{ taskId: 'tsk_1' }] });
    expect(view.workspaces).toHaveLength(1);
    expect(view.workspaces[0]).toMatchObject({ key: 'default', workspaceId: null, workspaceName: null });
    expect(view.pending[0]).toMatchObject({ taskId: 'tsk_1', workspaceId: null });
  });

  test('daemon 全部非 online 时取第一个，不跨组求 lastSeenAt', () => {
    const view = normalizeWorkspaces({
      workspaces: [
        { workspaceId: 'ws_1', daemon: { status: 'offline', lastSeenAt: '2026-12-01T00:00:00Z' } },
        { workspaceId: 'ws_2', daemon: { status: 'detached', lastSeenAt: '2026-12-03T00:00:00Z' } },
      ],
    });
    expect(view.daemon.status).toBe('offline');
    expect(view.daemon.lastSeenAt).toBe('2026-12-01T00:00:00Z');
  });
});

describe('groupByDirectory', () => {
  test('按目录分组，组内按时间倒序，组顺序按首次出现', () => {
    const groups = groupByDirectory(
      [
        item({ taskId: 'a', directory: 'D:/one', claimedAt: iso(HOUR) }),
        item({ taskId: 'b', directory: 'D:/two', claimedAt: iso(3 * HOUR) }),
        item({ taskId: 'c', directory: 'D:/one', claimedAt: iso(2 * HOUR) }),
      ],
      (task) => task.directory,
      (task) => task.claimedAt,
    );
    expect(groups.map((group) => group.directory)).toEqual(['D:/one', 'D:/two']);
    expect(groups[0]?.items.map((task) => task.taskId)).toEqual(['a', 'c']);
  });

  test('没有目录的条目单独成组，directory 为 null', () => {
    const groups = groupByDirectory(
      [item({ taskId: 'a' }), item({ taskId: 'b', directory: 'D:/two' })],
      (task) => task.directory,
      (task) => task.claimedAt,
    );
    expect(groups[0]?.directory).toBe(null);
    expect(groups[0]?.items.map((task) => task.taskId)).toEqual(['a']);
  });
});

describe('runningRows 的四种 claimed 标记', () => {
  test('正在准备：已 claim、本面板正在建会话，不给按钮', () => {
    const task = item({ taskId: 'tsk_01' });
    const rows = runningRows(buckets({ claimed: [task] }), new Set(['tsk_01']), new Map());
    expect(rows[0]).toMatchObject({ kind: 'preparing', actions: [] });
  });

  test('有会话，未确认：会话已建，bind 未回执', () => {
    const task = item({ taskId: 'tsk_01', sessionId: 'ses_1' });
    const rows = runningRows(buckets({ claimed: [task] }), new Set(), new Map());
    expect(rows[0]?.kind).toBe('unconfirmed-session');
    expect(rows[0]?.actions).toEqual(['retry-confirm', 'open-session']);
  });

  test('bind 失败记录的 sessionId 也走「有会话，未确认」，绝不重新接手造第二个会话', () => {
    const task = item({ taskId: 'tsk_01' });
    const rows = runningRows(
      buckets({ claimed: [task] }),
      new Set(),
      new Map([['tsk_01', failure('bind-failed', 'ses_9')]]),
    );
    expect(rows[0]?.kind).toBe('unconfirmed-session');
    expect(rows[0]?.actions).toEqual(['retry-confirm', 'open-session']);
    expect(rows[0]?.actions.includes('retry-handoff')).toBe(false);
  });

  test('未确认：无 sessionId、bind 未回执', () => {
    const task = item({ taskId: 'tsk_01' });
    const rows = runningRows(buckets({ claimed: [task] }), new Set(), new Map());
    expect(rows[0]?.kind).toBe('unconfirmed-none');
    expect(rows[0]?.actions).toEqual(['return-todo']);
  });

  test('未建出会话：create 失败且没能放回，带失败原因', () => {
    const task = item({ taskId: 'tsk_01' });
    const rows = runningRows(buckets({ claimed: [task] }), new Set(), new Map([['tsk_01', failure()]]));
    expect(rows[0]?.kind).toBe('create-failed');
    expect(rows[0]?.failure?.message).toBe('建会话失败');
    expect(rows[0]?.actions).toEqual(['retry-handoff']);
  });

  test('running 桶是已确认的运行中，不带未确认标记', () => {
    const task = item({ taskId: 'tsk_01', sessionId: 'ses_1', directory: 'D:/one' });
    const rows = runningRows(buckets({ running: [task] }), new Set(), new Map());
    expect(rows[0]?.kind).toBe('confirmed');
    expect(rows[0]?.actions).toEqual(['open-session']);
  });

  test('运行中但首轮没送到：只能换目录重试', () => {
    const task = item({ taskId: 'tsk_01', sessionId: 'ses_1', status: 'running', promptDispatched: false });
    const rows = runningRows(buckets({ running: [task] }), new Set(), new Map());
    expect(rows[0]).toMatchObject({ kind: 'prompt-missing', actions: ['retry-directory'] });
    expect(rows[0]?.actions.includes('open-session')).toBe(false);
  });

  test('claimed 且首轮没送到：等 TTL 回待办，不给按钮', () => {
    const task = item({ taskId: 'tsk_01', sessionId: 'ses_1', promptDispatched: false });
    const rows = runningRows(
      buckets({ claimed: [task] }),
      new Set(),
      new Map([['tsk_01', { ...failure('prompt-not-sent'), promptDispatched: false }]]),
    );
    expect(rows[0]).toMatchObject({ kind: 'prompt-missing', actions: [] });
  });

  test('正在准备优先于 sessionId 与失败原因', () => {
    const task = item({ taskId: 'tsk_01', sessionId: 'ses_1' });
    const rows = runningRows(buckets({ claimed: [task] }), new Set(['tsk_01']), new Map([['tsk_01', failure()]]));
    expect(rows[0]?.kind).toBe('preparing');
  });
});

describe('completedBusyRows', () => {
  test('已完成但会话仍在活动：按 completedAt 新到旧追加，跳过无会话与已展示的会话', () => {
    const active = item({ taskId: 't_active', sessionId: 'ses_active', completedAt: '2026-12-01T10:00:00Z' });
    const older = item({ taskId: 't_old', sessionId: 'ses_old', completedAt: '2026-12-01T08:00:00Z' });
    const noSession = item({ taskId: 't_none', sessionId: null, completedAt: '2026-12-01T11:00:00Z' });
    const claimedSame = item({ taskId: 't_claimed', sessionId: 'ses_claimed', completedAt: '2026-12-01T12:00:00Z' });
    const duplicate = item({ taskId: 't_dup', sessionId: 'ses_active', completedAt: '2026-12-01T09:00:00Z' });
    const view = buckets({
      completed: [active, older, noSession, duplicate],
      claimed: [item({ taskId: 't_claim_row', sessionId: 'ses_claimed' })],
      running: [item({ taskId: 't_run_row', sessionId: 'ses_running' })],
    });
    const rows = completedBusyRows(view, {
      ses_active: 'running',
      ses_old: 'shell',
      ses_claimed: 'running',
      ses_running: 'running',
    });
    expect(rows.map((row) => row.task.taskId)).toEqual(['t_active', 't_old']);
    expect(rows.every((row) => row.kind === 'completed-busy' && row.task.sessionId !== null)).toBe(true);
    expect(rows[0]?.actions).toEqual(['open-session']);
  });

  test('空闲会话不在 activities 里就忽略', () => {
    const view = buckets({ completed: [item({ taskId: 't_idle', sessionId: 'ses_idle' })] });
    expect(completedBusyRows(view, {})).toEqual([]);
  });
});

describe('watchedSessionIds', () => {
  test('按 completedAt 取最近的，去重并排除 running/claimed 已展示的会话', () => {
    const view = buckets({
      running: [item({ taskId: 'r', sessionId: 'ses_r' })],
      claimed: [item({ taskId: 'c', sessionId: 'ses_c' })],
      completed: [
        item({ taskId: 'a', sessionId: 'ses_a', completedAt: '2026-12-01T10:00:00Z' }),
        item({ taskId: 'b', sessionId: 'ses_b', completedAt: '2026-12-01T11:00:00Z' }),
        item({ taskId: 'b2', sessionId: 'ses_b', completedAt: '2026-12-01T09:00:00Z' }),
        item({ taskId: 'r2', sessionId: 'ses_r', completedAt: '2026-12-01T12:00:00Z' }),
        item({ taskId: 'c2', sessionId: 'ses_c', completedAt: '2026-12-01T13:00:00Z' }),
        item({ taskId: 'n', sessionId: null, completedAt: '2026-12-01T14:00:00Z' }),
      ],
    });
    expect(watchedSessionIds(view, 1)).toEqual(['ses_b']);
    expect(watchedSessionIds(view, 10)).toEqual(['ses_b', 'ses_a']);
  });
});

describe('taskTitle', () => {
  test('标题、issue 号、taskId 依次兜底', () => {
    expect(taskTitle(item({ issueTitle: '订单导出' }))).toBe('订单导出');
    expect(taskTitle(item({ issueTitle: '', issueNumber: '1284' }))).toBe('#1284');
    expect(taskTitle(item({ issueTitle: '', issueNumber: null, taskId: 'tsk_01' }))).toBe('tsk_01');
  });

  test('行标题带 issue 号；没有号时原样，不重复标题', () => {
    expect(taskRowTitle(item({ issueTitle: '订单导出', issueNumber: '62' }))).toBe('#62 订单导出');
    expect(taskRowTitle(item({ issueTitle: '', issueNumber: '66' }))).toBe('#66');
    expect(taskRowTitle(item({ issueTitle: '订单导出', issueNumber: null }))).toBe('订单导出');
    expect(taskRowTitle(item({ issueTitle: '', issueNumber: null, taskId: 'tsk_01' }))).toBe('tsk_01');
  });
});

describe('promptNotDispatched', () => {
  test('只有在会话存在、且首轮确实没送到时才提示', () => {
    expect(promptNotDispatched(item({ sessionId: 'ses_9', promptDispatched: false }))).toBe(true);
    expect(promptNotDispatched(item({ sessionId: 'ses_9', promptDispatched: true }))).toBe(false);
    expect(promptNotDispatched(item({ sessionId: 'ses_9', promptDispatched: null }))).toBe(false);
    // 待办里的 false 是「还没有会话」，不是「没送到」。
    expect(promptNotDispatched(item({ sessionId: null, promptDispatched: false }))).toBe(false);
  });

  test('issueRef 有编号就写编号', () => {
    expect(issueRef(item({ issueNumber: '1284', issueTitle: '导出' }))).toBe('#1284');
    expect(issueRef(item({ issueNumber: null, issueTitle: '导出' }))).toBe('导出');
  });
});

describe('taskShowPath', () => {
  test('对话框读整段：maxChars=0，taskId 编码', () => {
    expect(taskShowPath('abc/def', HANDOFF_MAX_CHARS)).toBe('/task/show?taskId=abc%2Fdef&maxChars=0');
  });

  test('第二工作区带 workspaceId；空值不拼参数', () => {
    expect(taskShowPath('tsk_1', 0, 'ws 2')).toBe('/task/show?taskId=tsk_1&maxChars=0&workspaceId=ws%202');
    expect(taskShowPath('tsk_1', 0, null)).toBe('/task/show?taskId=tsk_1&maxChars=0');
  });
});

describe('shortenPath', () => {
  test('短路径原样保留', () => {
    expect(shortenPath('D:\\work\\app')).toBe('D:\\work\\app');
    expect(shortenPath('/home/dev/app')).toBe('/home/dev/app');
  });

  test('Windows 深路径保留盘符与末两段', () => {
    expect(shortenPath('D:\\work\\code\\openky\\super_wagie\\packages\\extensions\\xuangene'))
      .toBe('D:\\…\\extensions\\xuangene');
  });

  test('POSIX 深路径保留根与末两段', () => {
    expect(shortenPath('/home/dev/work/projects/order-center/src', 30)).toBe('/…/order-center/src');
  });

  test('只有两三层的不动，避免截出比原文还长', () => {
    expect(shortenPath('/a/b/c')).toBe('/a/b/c');
    expect(shortenPath('C:\\a\\b\\c')).toBe('C:\\a\\b\\c');
  });
});

describe('pathTail', () => {
  test('取末尾两段，不受总长度影响', () => {
    expect(pathTail('D:\\cq\\work\\code\\testCode\\t6')).toBe('testCode\\t6');
    expect(pathTail('/home/dev/app')).toBe('dev/app');
  });

  test('结尾的分隔符不算一段', () => {
    expect(pathTail('D:\\work\\t5\\')).toBe('work\\t5');
  });
});

describe('directoryTails', () => {
  test('不冲突时就是末尾两段', () => {
    const tails = directoryTails(['D:\\work\\code\\testCode\\t5', 'D:\\work\\code\\testCode\\t6']);
    expect(tails.get('D:\\work\\code\\testCode\\t5')).toBe('testCode\\t5');
    expect(tails.get('D:\\work\\code\\testCode\\t6')).toBe('testCode\\t6');
  });

  test('末尾两段撞名时往前加一段，撞的几个一起加', () => {
    const tails = directoryTails([
      'D:\\work\\shared\\t5',
      'E:\\other\\shared\\t5',
      'F:\\work\\c\\t6',
    ]);
    expect(tails.get('D:\\work\\shared\\t5')).toBe('work\\shared\\t5');
    expect(tails.get('E:\\other\\shared\\t5')).toBe('other\\shared\\t5');
    // The third one never collided, so it keeps its two segments.
    expect(tails.get('F:\\work\\c\\t6')).toBe('c\\t6');
  });

  test('一路撞到盘符为止都能区分', () => {
    const tails = directoryTails(['D:\\a\\t5', 'E:\\a\\t5']);
    expect(tails.get('D:\\a\\t5')).toBe('D:\\a\\t5');
    expect(tails.get('E:\\a\\t5')).toBe('E:\\a\\t5');
  });
});

describe('agoFrom', () => {
  test('刚刚 / 分钟 / 小时 / 昨天 / 天', () => {
    expect(agoFrom(iso(30_000), now)).toEqual({ kind: 'now' });
    expect(agoFrom(iso(90_000), now)).toEqual({ kind: 'minutes', value: 1 });
    expect(agoFrom(iso(3 * HOUR), now)).toEqual({ kind: 'hours', value: 3 });
    expect(agoFrom(iso(25 * HOUR), now)).toMatchObject({ kind: 'yesterday' });
    expect(agoFrom(iso(3 * DAY), now)).toEqual({ kind: 'days', value: 3 });
  });

  test('缺失或坏时间戳不显示', () => {
    expect(agoFrom(null, now)).toBe(null);
    expect(agoFrom('not-a-date', now)).toBe(null);
  });

  test('服务器时钟快于本机时显示刚刚，不显示负数', () => {
    expect(agoFrom(iso(-2 * MINUTE), now)).toEqual({ kind: 'now' });
  });
});

describe('createdAt', () => {
  test('四个桶都读 createdAt，待办行据此显示时间', () => {
    const view = normalizeTaskList({
      pending: [{ taskId: 'tsk_01', createdAt: '2026-12-01T04:00:00Z' }],
      completed: [{ taskId: 'tsk_02', createdAt: '2026-11-20T04:00:00Z' }],
    });
    expect(view.pending[0]?.createdAt).toBe('2026-12-01T04:00:00Z');
    expect(view.completed[0]?.createdAt).toBe('2026-11-20T04:00:00Z');
  });
});

describe('taskAvailability', () => {
  test('四种 daemon 状态映射到各自的可读态', () => {
    expect(taskAvailability(buckets({ daemon: { id: null, name: null, status: 'online' } }))).toBe('online');
    expect(taskAvailability(buckets({ daemon: { id: null, name: null, status: 'offline' } }))).toBe('offline');
    expect(taskAvailability(buckets({ daemon: { id: null, name: null, status: 'unbound' } }))).toBe('not-bound');
    expect(taskAvailability(buckets({ daemon: { id: null, name: null, status: 'detached' } }))).toBe('not-found');
    expect(taskAvailability(buckets({ daemon: { id: null, name: null, status: 'unknown' } }))).toBe('unknown');
  });
});

describe('hasNewPending', () => {
  test('空历史 + 有 pending 算新到达', () => {
    expect(hasNewPending(new Set(), [item({ taskId: 'a' })])).toBe(true);
  });

  test('同一集合没有新到达', () => {
    expect(hasNewPending(new Set(['a', 'b']), [item({ taskId: 'a' }), item({ taskId: 'b' })])).toBe(false);
  });

  test('pending 变少不是新到达', () => {
    expect(hasNewPending(new Set(['a', 'b']), [item({ taskId: 'a' })])).toBe(false);
  });
});

describe('directoryCandidates', () => {
  test('项目按宿主顺序在前，任务历史按最近活动倒序在后', () => {
    const candidates = directoryCandidates({
      projects: [
        { name: 'B', directory: 'D:\\work\\b' },
        { name: 'A', directory: 'D:\\work\\a' },
      ],
      tasks: [
        item({ directory: 'D:\\old', createdAt: iso(2 * DAY) }),
        item({ directory: 'D:\\recent', completedAt: iso(HOUR) }),
      ],
      current: '',
    });
    expect(candidates.map((candidate) => candidate.directory))
      .toEqual(['D:\\work\\b', 'D:\\work\\a', 'D:\\recent', 'D:\\old']);
    expect(candidates.map((candidate) => candidate.source)).toEqual(['project', 'project', 'task', 'task']);
  });

  test('大小写与分隔符视为同一目录，项目优先于任务历史', () => {
    const candidates = directoryCandidates({
      projects: [{ name: 'Repo', directory: 'D:/Work/Repo' }],
      tasks: [item({ directory: 'd:\\work\\repo\\', createdAt: iso(MINUTE) })],
      current: '',
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].source).toBe('project');
  });

  test('已填的目录不再占一行候选', () => {
    const candidates = directoryCandidates({
      projects: [
        { name: 'Here', directory: 'D:\\here' },
        { name: 'Else', directory: 'D:\\else' },
      ],
      tasks: [item({ directory: 'D:\\here\\', createdAt: iso(MINUTE) })],
      current: 'd:\\here',
    });
    expect(candidates.map((candidate) => candidate.directory)).toEqual(['D:\\else']);
  });

  test('标签：项目为「名称 — 路径」，历史为「路径（上次用过）」，空目录不出现', () => {
    const candidates = directoryCandidates({
      projects: [{ name: '订单中心', directory: 'D:\\order' }],
      tasks: [item({ directory: 'D:\\t5', createdAt: iso(MINUTE) }), item({ directory: null, createdAt: iso(2 * MINUTE) })],
      current: '',
    });
    expect(candidates[0].label).toBe('订单中心 — D:\\order');
    expect(candidates[1].label).toBe('D:\\t5（上次用过）');
    expect(candidates).toHaveLength(2);
  });
});

describe('withXuangeneRunFocus', () => {
  test('打开运行链接时追加 focus=flow，保留已有参数与 hash', () => {
    expect(withXuangeneRunFocus('https://kf.example/wf/1?tab=runs&run=2'))
      .toBe('https://kf.example/wf/1?tab=runs&run=2&focus=flow');
    expect(withXuangeneRunFocus('https://kf.example/wf/1?run=2&focus=graph#node-3'))
      .toBe('https://kf.example/wf/1?run=2&focus=flow#node-3');
  });

  test('已有 focus=flow 幂等，非法或相对 URL 原样返回', () => {
    const url = 'https://kf.example/wf/1?focus=flow';
    expect(withXuangeneRunFocus(url)).toBe(url);
    for (const raw of ['', 'not a url', '/wf/1?run=2']) {
      expect(withXuangeneRunFocus(raw)).toBe(raw);
    }
  });
});

describe('pendingWork', () => {
  test('第一轮和缺轮次都给人「接手」，不探测目录', () => {
    expect(pendingWork(item({ attempt: 1 }), null)).toEqual({ actions: ['take'], label: null, note: null });
    expect(pendingWork(item(), null)).toEqual({ actions: ['take'], label: null, note: null });
  });

  test('返工没有上一轮会话：人接手并说明为什么', () => {
    expect(pendingWork(item({ attempt: 2, directory: 'D:\\work' }), null)).toEqual({
      actions: ['take'], label: null, note: 'tasks.reworkNoSession',
    });
  });

  test('返工目录确定不可用：换目录重试并说明', () => {
    expect(pendingWork(item({ attempt: 2, resumeSessionId: 'ses_prev', directory: 'D:\\work' }), false)).toEqual({
      actions: ['take'], label: 'tasks.action.retryDirectory', note: 'tasks.reworkDirectoryGone',
    });
  });

  test('返工没有目录也当不可用：后台同样接不了', () => {
    expect(pendingWork(item({ attempt: 2, resumeSessionId: 'ses_prev', directory: null }), true)).toEqual({
      actions: ['take'], label: 'tasks.action.retryDirectory', note: 'tasks.reworkDirectoryGone',
    });
  });

  test('后台能接或还没探清：不给动作，让人等它自己跑', () => {
    expect(pendingWork(item({ attempt: 2, resumeSessionId: 'ses_prev', directory: 'D:\\work' }), true))
      .toEqual({ actions: [], label: null, note: null });
    expect(pendingWork(item({ attempt: 2, resumeSessionId: 'ses_prev', directory: 'D:\\work' }), null))
      .toEqual({ actions: [], label: null, note: null });
  });
});
