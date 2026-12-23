import { describe, expect, test } from 'bun:test';

import type { RunResult } from './cli.ts';
import {
  collectWorkspaceDeliveries, collectWorkspaceTasks, createTaskReplyCache, createWorkspaceCooldown, interpretRun,
  interpretWorkspaceList, isNotFoundRetryableAck, maxCharsFrom, statDirectory, taskBindArgs, taskClaimArgs,
  taskDeliveriesArgs, taskDeliveryAckArgs, taskListArgs, taskShowArgs, workspaceListArgs, type TaskReply,
} from './tasks.ts';
import { jsonRow, type JsonRow } from '../shared/json.ts';

const run = (overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...overrides,
});

const conflictBody = (taskStatus: string): string => {
  const body: JsonRow = { error: '就这一步没做成', code: 'conflict', taskStatus };
  return JSON.stringify(body);
};

describe('interpretRun', () => {
  test('stdout 能 parse 就是成功，原样透传', () => {
    expect(interpretRun(run({ stdout: '{"daemon":{"id":"d_1"},"pending":[]}' })))
      .toEqual({ ok: true, payload: { daemon: { id: 'd_1' }, pending: [] } });
  });

  test('exit 0 但 stdout 为空：当失败（坏输出，不是旧版）', () => {
    expect(interpretRun(run({ code: 0, stdout: '  ' })))
      .toEqual({ ok: false, code: 'bad-output', message: 'task command returned no JSON' });
  });

  test('stderr 不是 JSON：判 CLI 太旧', () => {
    expect(interpretRun(run({ code: 1, stderr: 'Error: unknown command "task" for "xuangene"\n' })))
      .toEqual({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' });
  });

  test('exit 4 就是 daemon 未就绪，即使 stderr 不可读', () => {
    expect(interpretRun(run({ code: 4, stderr: 'dial tcp: refused\n' })))
      .toEqual({ ok: false, code: 'daemon-unavailable', message: 'daemon is not ready' });
  });

  test('exit 4 时 JSON 里的说明优先于默认文案', () => {
    const stderr = JSON.stringify({ error: '本机 daemon 还没启动', code: 'daemon-unavailable' });
    expect(interpretRun(run({ code: 4, stderr })))
      .toEqual({ ok: false, code: 'daemon-unavailable', message: '本机 daemon 还没启动' });
  });

  test('exit 6 就是任务不在本机，哪怕 stderr 读不出来', () => {
    expect(interpretRun(run({ code: 6, stderr: '' })))
      .toEqual({ ok: false, code: 'not-found', message: 'task not found' });
    const stderr = JSON.stringify({ error: '任务不存在', code: 'not-found' });
    expect(interpretRun(run({ code: 6, stderr })))
      .toEqual({ ok: false, code: 'not-found', message: '任务不存在' });
  });

  test('其它 code 原样透传，只带 error 文案', () => {
    const stderr = JSON.stringify({ error: '任务不存在', code: 'server' });
    expect(interpretRun(run({ code: 5, stderr })))
      .toEqual({ ok: false, code: 'server', message: '任务不存在' });
  });

  test('conflict 带 taskStatus，不带 holder（409 的 holder 一定是本机）', () => {
    const reply = interpretRun(run({
      code: 3,
      stderr: JSON.stringify({
        error: '就这一步没做成',
        code: 'conflict',
        taskStatus: 'claimed',
        holder: { daemonId: 'd_1', daemonName: '本机', sessionId: 'ses_9' },
      }),
    }));
    expect(reply).toEqual({
      ok: false,
      code: 'conflict',
      message: '就这一步没做成',
      conflict: { taskStatus: 'claimed' },
    });
  });

  test('conflict 的五个 taskStatus 都原样带出', () => {
    for (const status of ['pending', 'claimed', 'running', 'completed', 'stopped']) {
      const reply = interpretRun(run({ code: 3, stderr: conflictBody(status) }));
      expect(reply.ok).toBe(false);
      if (reply.ok) throw new Error('expected failure');
      expect(reply.code).toBe('conflict');
      expect(reply.conflict?.taskStatus).toBe(status);
    }
  });

  test('非 conflict 的失败不带 conflict 键', () => {
    const reply = interpretRun(run({ code: 2, stderr: JSON.stringify({ error: '用法错误', code: 'usage' }) }));
    expect(reply).toEqual({ ok: false, code: 'usage', message: '用法错误' });
  });

  test('超时单独一个 code，不冒充业务错误', () => {
    expect(interpretRun(run({ code: -1, stdout: '', timedOut: true })))
      .toEqual({ ok: false, code: 'cli-timeout', message: 'task command timed out' });
  });
});

describe('task argv', () => {
  test('maxChars 原样透传，只有读不成数字才回落', () => {
    expect(maxCharsFrom(null)).toBe(2000);
    expect(maxCharsFrom('500000')).toBe(500000);
    expect(maxCharsFrom('0')).toBe(0);
    // 负数留给 CLI 判用法错误，我们不抢着改。
    expect(maxCharsFrom('-1')).toBe(-1);
    expect(maxCharsFrom('abc')).toBe(2000);
  });

  test('list / show / claim', () => {
    expect(taskListArgs()).toEqual(['task', 'list']);
    expect(taskShowArgs('tsk_01', 0)).toEqual(['task', 'show', 'tsk_01', '--max-chars', '0']);
    expect(taskClaimArgs('tsk_01')).toEqual(['task', 'claim', 'tsk_01']);
  });

  test('带工作区时在末尾拼 --workspace-id，空值不留任何 flag', () => {
    expect(taskListArgs('ws_2')).toEqual(['task', 'list', '--workspace-id', 'ws_2']);
    expect(taskShowArgs('tsk_01', 2000, 'ws_2'))
      .toEqual(['task', 'show', 'tsk_01', '--max-chars', '2000', '--workspace-id', 'ws_2']);
    expect(taskClaimArgs('tsk_01', 'ws_2')).toEqual(['task', 'claim', 'tsk_01', '--workspace-id', 'ws_2']);
    expect(taskListArgs(null)).toEqual(['task', 'list']);
    expect(taskListArgs('')).toEqual(['task', 'list']);
    expect(workspaceListArgs()).toEqual(['workspace', 'list', '--output', 'json']);
  });

  test('bind 也带工作区；释放路径同样带', () => {
    expect(taskBindArgs({
      taskId: 'tsk_01', session: 'ses_9', directory: 'D:\\x', promptDispatched: true, workspaceId: 'ws_2',
    })).toEqual([
      'task', 'bind', 'tsk_01', '--session', 'ses_9',
      '--dir', 'D:\\x', '--prompt-dispatched=true', '--workspace-id', 'ws_2',
    ]);
    expect(taskBindArgs({ taskId: 'tsk_01', session: '', workspaceId: 'ws_2' }))
      .toEqual(['task', 'bind', 'tsk_01', '--session=', '--workspace-id', 'ws_2']);
  });

  test('bind：目录、送达标记、换绑', () => {
    expect(taskBindArgs({
      taskId: 'tsk_01', session: 'ses_9', directory: ' D:\\work\\order center ', promptDispatched: true,
    })).toEqual([
      'task', 'bind', 'tsk_01', '--session', 'ses_9',
      '--dir', 'D:\\work\\order center', '--prompt-dispatched=true',
    ]);
    expect(taskBindArgs({
      taskId: 'tsk_01', session: 'ses_9', directory: 'D:\\x', promptDispatched: false, rebind: true,
    })).toEqual([
      'task', 'bind', 'tsk_01', '--session', 'ses_9',
      '--dir', 'D:\\x', '--prompt-dispatched=false', '--rebind',
    ]);
  });

  test('释放只有一种形状：--session= 一个参数，不带 dir', () => {
    expect(taskBindArgs({ taskId: 'tsk_01', session: '', directory: 'D:\\x', promptDispatched: true }))
      .toEqual(['task', 'bind', 'tsk_01', '--session=']);
  });

  test('带会话却没有目录：本地就拒，不猜一个目录', () => {
    expect(taskBindArgs({ taskId: 'tsk_01', session: 'ses_9', directory: '  ' })).toBeNull();
    expect(taskBindArgs({ taskId: 'tsk_01', session: 'ses_9' })).toBeNull();
  });
});

describe('delivery argv', () => {
  const ack = (overrides: Partial<Parameters<typeof taskDeliveryAckArgs>[0]> = {}) => taskDeliveryAckArgs({
    messageId: 'msg_1',
    workspaceId: 'ws_2',
    leaseToken: 'lease_1',
    status: 'delivered',
    ...overrides,
  });

  test('deliveries 必带 --workspace-id，空工作区本地拒绝', () => {
    expect(taskDeliveriesArgs('ws_2'))
      .toEqual(['task', 'deliveries', '--workspace-id', 'ws_2', '--output', 'json']);
    expect(taskDeliveriesArgs(' ws_2 '))
      .toEqual(['task', 'deliveries', '--workspace-id', 'ws_2', '--output', 'json']);
    expect(taskDeliveriesArgs('')).toBeNull();
    expect(taskDeliveriesArgs('   ')).toBeNull();
  });

  test('ack delivered 只带 --status delivered，不带 retryable/code/error', () => {
    expect(ack()).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'delivered', '--output', 'json',
    ]);
    expect(ack({ retryable: false })).toBeNull();
    expect(ack({ code: 'NOT_FOUND' })).toBeNull();
    expect(ack({ error: 'x' })).toBeNull();
  });

  test('ack failed 必带 retryable 的显式布尔值', () => {
    expect(ack({ status: 'failed', code: 'NOT_FOUND' })).toBeNull();
    expect(ack({ status: 'failed', retryable: false, code: 'NOT_FOUND' })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=false', '--code', 'NOT_FOUND', '--output', 'json',
    ]);
  });

  test('failed + retryable=false 必须带合法非空 code', () => {
    expect(ack({ status: 'failed', retryable: false })).toBeNull();
    expect(ack({ status: 'failed', retryable: false, code: '  ' })).toBeNull();
    expect(ack({ status: 'failed', retryable: false, code: 'bad-code' })).toBeNull();
    expect(ack({ status: 'failed', retryable: false, code: 'lower' })).toBeNull();
    expect(ack({ status: 'failed', retryable: false, code: 'X'.repeat(65) })).toBeNull();
    for (const code of ['NOT_FOUND', 'NO_MODEL', 'LOCATION_MISSING', 'NOT_OWNED', 'HOST_ERROR']) {
      expect(ack({ status: 'failed', retryable: false, code })).toEqual([
        'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
        '--status', 'failed', '--retryable=false', '--code', code, '--output', 'json',
      ]);
    }
  });

  test('failed + retryable=true：code 可空但必须带 error；有 code 时可不带 error', () => {
    expect(ack({ status: 'failed', retryable: true })).toBeNull();
    expect(ack({ status: 'failed', retryable: true, code: '', error: '  ' })).toBeNull();
    expect(ack({ status: 'failed', retryable: true, error: 'host down' })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=true', '--error', 'host down', '--output', 'json',
    ]);
    expect(ack({ status: 'failed', retryable: true, code: 'NOT_OWNED' })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=true', '--code', 'NOT_OWNED', '--output', 'json',
    ]);
    expect(ack({ status: 'failed', retryable: true, code: 'NOT_OWNED', error: 'not owned' })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=true', '--code', 'NOT_OWNED', '--error', 'not owned', '--output', 'json',
    ]);
  });

  test('ack 必带 messageId、workspaceId、leaseToken', () => {
    expect(ack({ messageId: ' ' })).toBeNull();
    expect(ack({ workspaceId: '' })).toBeNull();
    expect(ack({ leaseToken: ' ' })).toBeNull();
  });

  test('旧 CLI、daemon 未就绪、超时都是失败码而非抛错', () => {
    expect(interpretRun(run({ code: 1, stderr: 'Error: unknown command "deliveries" for "xuangene"\n' })))
      .toEqual({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' });
    expect(interpretRun(run({ code: 4, stderr: 'dial tcp: refused\n' })))
      .toEqual({ ok: false, code: 'daemon-unavailable', message: 'daemon is not ready' });
    expect(interpretRun(run({ timedOut: true })))
      .toEqual({ ok: false, code: 'cli-timeout', message: 'task command timed out' });
  });

  test('golden：冻结四种 argv 形状与参数顺序', () => {
    expect(taskDeliveriesArgs('ws_2')).toEqual([
      'task', 'deliveries', '--workspace-id', 'ws_2', '--output', 'json',
    ]);
    expect(taskDeliveryAckArgs({
      messageId: 'msg_1', workspaceId: 'ws_2', leaseToken: 'lease_1', status: 'delivered',
    })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'delivered', '--output', 'json',
    ]);
    expect(taskDeliveryAckArgs({
      messageId: 'msg_1', workspaceId: 'ws_2', leaseToken: 'lease_1',
      status: 'failed', retryable: true, code: 'NOT_OWNED',
    })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=true', '--code', 'NOT_OWNED', '--output', 'json',
    ]);
    expect(taskDeliveryAckArgs({
      messageId: 'msg_1', workspaceId: 'ws_2', leaseToken: 'lease_1',
      status: 'failed', retryable: false, code: 'NOT_FOUND',
    })).toEqual([
      'task', 'delivery-ack', 'msg_1', '--workspace-id', 'ws_2', '--lease-token', 'lease_1',
      '--status', 'failed', '--retryable=false', '--code', 'NOT_FOUND', '--output', 'json',
    ]);
  });
});

describe('statDirectory', () => {
  const answer = (value: { isDirectory: () => boolean; isFile: () => boolean }) => async () => value;
  const refuse = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };

  test('只把目录当可用，文件与其它都不可用', async () => {
    expect(await statDirectory('D:\\ok', answer({ isDirectory: () => true, isFile: () => false }))).toBe('directory');
    expect(await statDirectory('D:\\f', answer({ isDirectory: () => false, isFile: () => true }))).toBe('file');
    expect(await statDirectory('D:\\o', answer({ isDirectory: () => false, isFile: () => false }))).toBe('other');
  });

  test('不存在是 missing，其它错误是 unknown', async () => {
    expect(await statDirectory('D:\\x', refuse('ENOENT'))).toBe('missing');
    expect(await statDirectory('D:\\x', refuse('ENOTDIR'))).toBe('missing');
    expect(await statDirectory('D:\\x', refuse('EACCES'))).toBe('unknown');
  });
});

describe('interpretWorkspaceList', () => {
  const list = (value: JsonRow | JsonRow[]): string => JSON.stringify(value);

  test('数组解析成 id/name/slug，缺 id 的条目丢掉', () => {
    expect(interpretWorkspaceList(run({
      stdout: list([
        { id: 'ws_1', name: '崔强的空间', slug: 'deimos-hmbs' },
        { name: 'no id' },
        { id: 'ws_2' },
      ]),
    }))).toEqual({
      kind: 'list',
      workspaces: [
        { id: 'ws_1', name: '崔强的空间', slug: 'deimos-hmbs' },
        { id: 'ws_2', name: null, slug: null },
      ],
    });
  });

  test('cobra 的 unknown command 才是旧 CLI', () => {
    expect(interpretWorkspaceList(run({
      code: 1,
      stderr: 'Error: unknown command "workspace" for "xuangene"\nRun \'xuangene --help\' for usage.\n',
    }))).toEqual({ kind: 'too-old' });
  });

  test('网络重置这类 prose 不是旧 CLI：按失败上报，不触发回退', () => {
    const probe = interpretWorkspaceList(run({ code: 1, stderr: 'dial tcp 10.0.0.1:443: connect: connection reset' }));
    expect(probe.kind).toBe('failed');
    if (probe.kind === 'failed') expect(probe.reply.code).toBe('workspace-list-failed');
  });

  test('结构化 code 原样透传；不是数组是坏输出；超时单独判', () => {
    const server = interpretWorkspaceList(run({ code: 5, stderr: list({ ok: false, code: 'server', error: '平台 500' }) }));
    expect(server).toEqual({ kind: 'failed', reply: { ok: false, code: 'server', message: '平台 500' } });
    expect(interpretWorkspaceList(run({ stdout: list({ id: 'ws_1' }) })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'bad-output', message: 'workspace list returned no JSON array' } });
    expect(interpretWorkspaceList(run({ timedOut: true })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'cli-timeout', message: 'task command timed out' } });
  });
});

describe('collectWorkspaceTasks', () => {
  const workspaces = [
    { id: 'ws_1', name: '崔强的空间', slug: 'deimos' },
    { id: 'ws_2', name: 'inceribali', slug: 'incri' },
  ];
  const tasks = (workspaceId: string, extra: JsonRow = {}) => ({
    ok: true as const,
    payload: {
      daemon: { status: 'online', name: `box-${workspaceId}` },
      runtimes: [{ id: `rt-${workspaceId}` }],
      roles: [{ workflowId: `wf-${workspaceId}` }],
      pending: [], claimed: [], running: [], completed: [],
      ...extra,
    },
  });
  const workspaceRows = (reply: Awaited<ReturnType<typeof collectWorkspaceTasks>>): JsonRow[] => {
    if (!reply.ok) throw new Error('expected a list');
    const rows = jsonRow(reply.payload)?.workspaces;
    if (!Array.isArray(rows)) throw new Error('expected workspaces');
    return rows.map(jsonRow).filter((row): row is JsonRow => row !== null);
  };
  const roleRows = (entry: JsonRow | undefined): JsonRow[] => {
    const value = entry?.roles;
    return Array.isArray(value) ? value.map(jsonRow).filter((row): row is JsonRow => row !== null) : [];
  };

  test('按 workspace list 的顺序返回，身份由我们写入', async () => {
    const reply = await collectWorkspaceTasks(workspaces, async (workspaceId) => tasks(workspaceId ?? ''));
    const rows = workspaceRows(reply);
    expect(rows.map((entry) => entry.workspaceId)).toEqual(['ws_1', 'ws_2']);
    expect(rows.map((entry) => entry.workspaceName)).toEqual(['崔强的空间', 'inceribali']);
    expect(rows[1]?.workspaceSlug).toBe('incri');
    expect(roleRows(rows[0])[0]?.workflowId).toBe('wf-ws_1');
  });

  test('单个工作区失败只记录，不阻断其他；读成功但无 runtime 的丢掉', async () => {
    const reply = await collectWorkspaceTasks(
      [...workspaces, { id: 'ws_3', name: '无 runtime', slug: null }],
      async (workspaceId) => {
        if (workspaceId === 'ws_2') return { ok: false as const, code: 'server', message: '平台 500' };
        if (workspaceId === 'ws_3') return { ok: true as const, payload: { daemon: { status: 'unbound' }, runtimes: [] } };
        return tasks('ws_1');
      },
    );
    const rows = workspaceRows(reply);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      workspaceId: 'ws_2', error: 'server', pending: [], claimed: [], running: [], completed: [],
    });
  });

  test('全部失败返回失败，不返回空列表', async () => {
    const reply = await collectWorkspaceTasks(workspaces, async () => (
      { ok: false, code: 'server', message: '平台 500' }
    ));
    expect(reply).toEqual({ ok: false, code: 'server', message: '平台 500' });
  });

  test('全部读成功但没有 runtime：保留第一个条目，让 UI 仍能说本机未连接', async () => {
    const reply = await collectWorkspaceTasks(workspaces, async () => (
      { ok: true, payload: { daemon: { status: 'unbound' }, runtimes: [] } }
    ));
    expect(reply).toEqual({ ok: true, payload: { workspaces: [{ daemon: { status: 'unbound' }, runtimes: [] }] } });
  });

  test('没有工作区可用是失败，不是空列表', async () => {
    expect(await collectWorkspaceTasks([], async () => tasks('ws_1')))
      .toEqual({ ok: false, code: 'workspace-list-empty', message: 'no workspace to read tasks from' });
  });
});

describe('collectWorkspaceDeliveries', () => {
  const workspaces = [
    { id: 'ws_1', name: '崔强的空间', slug: 'deimos' },
    { id: 'ws_2', name: 'inceribali', slug: 'incri' },
  ];
  const raw = (messageId: string, workspaceId: string): JsonRow => ({
    messageId,
    workspaceId,
    leaseToken: `lease_${messageId}`,
    taskId: 'tsk_1',
    sessionId: 'ses_1',
    directory: 'D:\\work',
    agentId: 'node_1',
    agentName: '研发工程师',
    injectText: `text ${messageId}`,
    createdAt: '2026-12-16T00:00:00Z',
  });
  const deliveries = (rows: JsonRow[]) => ({ ok: true as const, payload: { deliveries: rows } });

  test('每个工作区各调一次，按 workspace list 顺序合并', async () => {
    const calls: string[] = [];
    const reply = await collectWorkspaceDeliveries(workspaces, async (workspaceId) => {
      calls.push(workspaceId);
      return deliveries([raw(workspaceId === 'ws_1' ? 'msg_1' : 'msg_2', workspaceId)]);
    });
    expect(calls.sort()).toEqual(['ws_1', 'ws_2']);
    expect(reply).toEqual({
      ok: true,
      payload: { deliveries: [raw('msg_1', 'ws_1'), raw('msg_2', 'ws_2')] },
    });
  });

  test('某工作区失败或超时只跳过它，其他工作区的投递照常返回', async () => {
    const reply = await collectWorkspaceDeliveries(
      [...workspaces, { id: 'ws_3', name: '第三空间', slug: null }],
      async (workspaceId) => {
        if (workspaceId === 'ws_1') return { ok: false as const, code: 'cli-timeout', message: 'task command timed out' };
        if (workspaceId === 'ws_2') return { ok: false as const, code: 'daemon-unavailable', message: 'daemon is not ready' };
        return deliveries([raw('msg_3', 'ws_3')]);
      },
    );
    expect(reply).toEqual({ ok: true, payload: { deliveries: [raw('msg_3', 'ws_3')] } });
  });

  test('成功但无 deliveries 的工作区按空处理', async () => {
    const reply = await collectWorkspaceDeliveries(workspaces, async (workspaceId) => (
      workspaceId === 'ws_1' ? deliveries([raw('msg_1', 'ws_1')]) : { ok: true as const, payload: {} }
    ));
    expect(reply).toEqual({ ok: true, payload: { deliveries: [raw('msg_1', 'ws_1')] } });
  });

  test('全部失败返回失败；空工作区列表也失败', async () => {
    expect(await collectWorkspaceDeliveries(workspaces, async () => (
      { ok: false as const, code: 'cli-too-old', message: 'task commands are unavailable' }
    ))).toEqual({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' });
    expect(await collectWorkspaceDeliveries([], async () => deliveries([])))
      .toEqual({ ok: false, code: 'workspace-list-empty', message: 'no workspace to read deliveries from' });
  });
});

describe('createTaskReplyCache', () => {
  const reply = (code: string): TaskReply => ({ ok: true, payload: { code } });
  const deferred = () => {
    let resolve!: (value: TaskReply) => void;
    const promise = new Promise<TaskReply>((done) => { resolve = done; });
    return { promise, resolve };
  };

  test('TTL 内同 key 复用，换 key 或 invalidate 后重跑', async () => {
    const cache = createTaskReplyCache(1_000);
    let runs = 0;
    const run = async () => { runs += 1; return reply(String(runs)); };

    const first = await cache.get('fp', run);
    expect(await cache.get('fp', run)).toEqual(first);
    expect(runs).toBe(1);

    await cache.get('other', run);
    expect(runs).toBe(2);

    cache.invalidate();
    await cache.get('fp', run);
    expect(runs).toBe(3);
  });

  test('重叠请求共用一次扇出', async () => {
    const cache = createTaskReplyCache(1_000);
    const gate = deferred();
    let runs = 0;
    const run = () => { runs += 1; return gate.promise; };

    const first = cache.get('fp', run);
    const second = cache.get('fp', run);
    gate.resolve(reply('one'));
    expect(await first).toEqual(reply('one'));
    expect(await second).toEqual(reply('one'));
    expect(runs).toBe(1);
  });

  test('invalidate 期间在途的扇出不写回缓存，下一次重新扇出', async () => {
    const cache = createTaskReplyCache(1_000);
    const gate = deferred();
    let runs = 0;

    const stale = cache.get('fp', () => { runs += 1; return gate.promise; });
    // A claim lands while the fan-out is still running.
    cache.invalidate();
    gate.resolve(reply('before-claim'));
    await stale;

    expect(await cache.get('fp', async () => { runs += 1; return reply('after-claim'); }))
      .toEqual(reply('after-claim'));
    expect(runs).toBe(2);
  });
});

describe('workspace delivery cooldown', () => {
  test('只有 failed + NOT_FOUND + retryable:true 触发冷却', () => {
    const base = {
      messageId: 'msg_1', workspaceId: 'ws_1', leaseToken: 'lease_1', status: 'failed' as const,
      code: 'NOT_FOUND', retryable: true,
    };
    expect(isNotFoundRetryableAck(base)).toBe(true);
    expect(isNotFoundRetryableAck({ ...base, retryable: false })).toBe(false);
    expect(isNotFoundRetryableAck({ ...base, code: 'NO_MODEL' })).toBe(false);
    expect(isNotFoundRetryableAck({ ...base, status: 'delivered', retryable: undefined })).toBe(false);
    expect(isNotFoundRetryableAck(null)).toBe(false);
  });

  test('60s 冷却：同 workspace 冷却，其他照常，到期自动恢复', () => {
    let now = 1_000;
    const cooldown = createWorkspaceCooldown(60_000, () => now);
    cooldown.record('ws_1');
    expect(cooldown.isCooling('ws_1')).toBe(true);
    expect(cooldown.isCooling('ws_2')).toBe(false);
    now += 59_999;
    expect(cooldown.isCooling('ws_1')).toBe(true);
    now += 1;
    expect(cooldown.isCooling('ws_1')).toBe(false);
    cooldown.record('ws_1');
    expect(cooldown.isCooling('ws_1')).toBe(true);
    expect(cooldown.isCooling('ws_2')).toBe(false);
  });

  test('冷却期内跳过该 workspace 的 CLI claim，其他 workspace 照常；全冷却返回空成功', async () => {
    const workspaces = [
      { id: 'ws_1', name: '崔强的空间', slug: 'deimos' },
      { id: 'ws_2', name: 'inceribali', slug: 'incri' },
    ];
    const raw = (messageId: string, workspaceId: string): JsonRow => ({
      messageId, workspaceId, leaseToken: `lease_${messageId}`, sessionId: 'ses_1', injectText: `text ${messageId}`,
    });
    const deliveries = (rows: JsonRow[]) => ({ ok: true as const, payload: { deliveries: rows } });
    const calls: string[] = [];
    const run = async (workspaceId: string) => {
      calls.push(workspaceId);
      return deliveries([raw(`msg_${workspaceId}`, workspaceId)]);
    };
    const partially = await collectWorkspaceDeliveries(
      workspaces,
      run,
      (workspaceId) => workspaceId === 'ws_1',
    );
    expect(calls).toEqual(['ws_2']);
    expect(partially).toEqual({ ok: true, payload: { deliveries: [raw('msg_ws_2', 'ws_2')] } });

    const noneCalled: string[] = [];
    const allCooling = await collectWorkspaceDeliveries(
      workspaces,
      async (workspaceId) => { noneCalled.push(workspaceId); return deliveries([]); },
      () => true,
    );
    expect(noneCalled).toEqual([]);
    expect(allCooling).toEqual({ ok: true, payload: { deliveries: [] } });
  });
});
