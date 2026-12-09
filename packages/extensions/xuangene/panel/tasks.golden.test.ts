// Real CLI payloads, so the normalizers are checked against the shape that
// actually leaves `xuangene task ...`, not against what we guessed.
//
// Copy provenance: ../testdata/golden/SOURCE.md. If a case here fails after a
// recopy, the payload moved — read the diff before touching the normalizer.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { parseJson } from '../shared/json.ts';
import { normalizeHandoffDetail } from './handoff.ts';
import { firstPrompt } from './prompt.ts';
import { normalizeTaskList, taskAvailability, taskData } from './tasks.ts';

const golden = (name: string) => parseJson(readFileSync(new URL(`../testdata/golden/${name}`, import.meta.url), 'utf8'));
const envelope = (name: string) => taskData({ ok: true, payload: golden(name) });

describe('service envelope', () => {
  test('{ok,payload} 里的列表：四桶有数据，daemon 仍是 online', () => {
    const view = normalizeTaskList(envelope('task_list.json'));
    expect(taskAvailability(view)).toBe('online');
    expect(view.pending).toHaveLength(1);
    expect(view.claimed).toHaveLength(1);
    expect(view.running).toHaveLength(1);
    expect(view.completed).toHaveLength(1);
    expect(view.pending[0].issueNumber).toBe('42');
  });

  test('{ok,payload} 里的详情：context 与 attachments 都在，对话框不会读取失败', () => {
    const detail = normalizeHandoffDetail(envelope('task_show_full.json'));
    if (!detail) throw new Error('expected a detail');
    expect(detail.context.length).toBeGreaterThanOrEqual(2000);
    expect(detail.attachments.length).toBeGreaterThan(0);
    expect(detail.truncated).toBe(true);
  });

  test('{ok,payload} 里的 claim：issueId 取到，首轮提示词带工作区', () => {
    const claim = envelope('task_claim.json');
    const prompt = firstPrompt({
      issueId: typeof claim.issueId === 'string' ? claim.issueId : null,
      issueNumber: typeof claim.issueNumber === 'number' ? String(claim.issueNumber) : null,
      issueTitle: typeof claim.issueTitle === 'string' ? claim.issueTitle : '',
      nodeName: typeof claim.nodeName === 'string' ? claim.nodeName : null,
      // The claim response has no workspace; the panel supplies it from the row.
      workspaceId: 'ws_from_row',
    });
    expect(claim.issueId).toBe('e41c7a86-9d02-4b53-8f17-2a6c5e9d3018');
    expect(prompt).not.toBeNull();
    expect(prompt).toContain('xuangene issue get e41c7a86-9d02-4b53-8f17-2a6c5e9d3018 --workspace-id ws_from_row');
  });
});

describe('task list', () => {
  test('四桶各一条：每个字段都取到，issueNumber 数字变字符串', () => {
    const view = normalizeTaskList(golden('task_list.json'));
    expect(view.daemon.status).toBe('online');
    expect(view.daemon.id).toBe('8d2f5a06-3c71-4b94-9e08-1a6d3f7c2b95');
    expect(taskAvailability(view)).toBe('online');

    const base = {
      workspaceId: null,
      workspaceName: null,
      nodeName: '人机协同',
      issueId: 'e41c7a86-9d02-4b53-8f17-2a6c5e9d3018',
      projectTitle: '登录页改版',
    };
    expect(view.pending).toHaveLength(1);
    expect(view.pending[0]).toEqual({
      ...base,
      taskId: '0d5b3e79-1a64-4c28-9b73-8e2f1a6c4d95',
      issueNumber: '42',
      issueTitle: '把登录按钮改成主色',
      status: 'pending',
      sessionId: null,
      directory: null,
      claimedAt: null,
      staleSince: null,
      lastAgentCommentAt: null,
      completedAt: null,
      createdAt: '2026-12-01T14:04:24Z',
      promptDispatched: false,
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
    });

    expect(view.claimed).toHaveLength(1);
    expect(view.claimed[0]).toEqual({
      ...base,
      taskId: '9c74e1b3-5f08-4a62-b8d1-7e3c0f5a92b4',
      issueId: '1b7d5c92-4e08-4a63-9f27-3c5a1d8e6b40',
      issueNumber: '41',
      issueTitle: '补登录页的空状态文案',
      // The server's word for an owned-but-idle claim, kept as-is.
      status: 'stale',
      sessionId: null,
      directory: null,
      claimedAt: '2026-12-01T14:07:24Z',
      staleSince: '2026-12-01T14:09:24Z',
      lastAgentCommentAt: null,
      completedAt: null,
      createdAt: '2026-12-01T13:46:24Z',
      promptDispatched: false,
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
    });

    expect(view.running).toHaveLength(1);
    expect(view.running[0]).toEqual({
      ...base,
      taskId: '3f8a1c62-9b04-4d75-8e21-6c47f9b0a3d5',
      issueId: '6c3a8f15-7d92-4b04-a8e6-2f1c9b7d5e83',
      issueNumber: '43',
      issueTitle: '登录表单加错误提示',
      status: 'running',
      sessionId: 'ses_3f8a1c629b044d75',
      directory: 'D:\\work\\web',
      claimedAt: '2026-12-01T13:56:24Z',
      staleSince: null,
      lastAgentCommentAt: '2026-12-01T13:58:24Z',
      completedAt: null,
      createdAt: '2026-12-01T13:31:24Z',
      promptDispatched: true,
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
    });

    expect(view.completed).toHaveLength(1);
    expect(view.completed[0]).toEqual({
      ...base,
      taskId: '1e8c6d27-4b93-4f51-8a06-9d2b5f7e3c10',
      issueId: '9e5b2d70-1c48-4f36-8b95-4d7a3c2f0e16',
      issueNumber: '44',
      issueTitle: '登录页适配窄屏',
      status: 'completed',
      sessionId: 'ses_1e8c6d274b934f51',
      directory: null,
      claimedAt: '2026-12-01T11:21:24Z',
      staleSince: null,
      lastAgentCommentAt: null,
      completedAt: '2026-12-01T11:46:24Z',
      createdAt: '2026-12-01T11:16:24Z',
      promptDispatched: true,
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
    });
  });

  test('offline 也带数据：三待办、一运行、两完成，project 可空', () => {
    const view = normalizeTaskList(golden('task_list_offline.json'));
    expect(view.daemon.status).toBe('offline');
    expect(taskAvailability(view)).toBe('offline');
    expect(view.pending).toHaveLength(3);
    expect(view.claimed).toHaveLength(0);
    expect(view.running).toHaveLength(1);
    expect(view.completed).toHaveLength(2);

    const titles = view.pending.map((task) => task.projectTitle);
    expect(titles).toEqual(['登录页改版', null, null]);
    expect(view.pending.map((task) => task.issueNumber)).toEqual(['63', '62', '60']);
    expect(view.running[0].directory).toBe('D:\\work\\web');
    expect(view.running[0].promptDispatched).toBe(true);
    expect(view.completed[0].completedAt).toBe('2026-11-20T08:45:00Z');
  });

  test('detached 与 unbound：四桶空，横幅只按 status 判', () => {
    const detached = normalizeTaskList(golden('task_list_detached.json'));
    expect(detached.daemon.status).toBe('detached');
    expect(taskAvailability(detached)).toBe('not-found');
    expect([detached.pending, detached.claimed, detached.running, detached.completed])
      .toEqual([[], [], [], []]);

    const unbound = normalizeTaskList(golden('task_unbound.json'));
    expect(unbound.daemon.status).toBe('unbound');
    expect(taskAvailability(unbound)).toBe('not-bound');
    expect(unbound.daemon.id).toBeNull();
    expect([unbound.pending, unbound.claimed, unbound.running, unbound.completed])
      .toEqual([[], [], [], []]);
  });

  test('双工作区聚合：两组 roles 各自带身份，待办按工作区可辨识', () => {
    const view = normalizeTaskList(golden('workspaces.json'));
    expect(view.workspaces.map((workspace) => workspace.workspaceName)).toEqual(['崔强的空间', 'inceribali']);
    expect(view.workspaces.map((workspace) => workspace.roles.length)).toEqual([8, 1]);
    expect(view.pending).toHaveLength(1);
    expect(view.pending[0]).toMatchObject({
      taskId: '1bd2286a-ae4d-4e6b-8d76-4e18c9b967d1',
      issueNumber: '2',
      workspaceName: 'inceribali',
    });
    // Issue numbers repeat across workspaces; the flattened list keeps both.
    expect(view.roles.map((role) => role.workspaceId)).toEqual(Array(8).fill('27484520-9f5e-4a61-8d0d-1f6d3c8e2a10')
      .concat('75b0aaab-4c1d-4f2a-9e7b-2d8c6a1f0b22'));
  });
});

describe('task show', () => {
  test('普通一单：context、附件、仓库都取到，contentType 不进模型', () => {
    const detail = normalizeHandoffDetail(golden('task_show.json'));
    if (!detail) throw new Error('expected a detail');
    expect(detail.task.issueNumber).toBe('42');
    expect(detail.task.projectTitle).toBe('登录页改版');
    expect(detail.context).toContain('把登录页的按钮改成主色 #2f6fed');
    expect(detail.truncated).toBe(false);
    expect(detail.attachments).toEqual([
      { id: '2228a6e0-200d-4e68-9bb6-927cddffe05c', name: 'login-before.png', sizeBytes: 184320 },
    ]);
    expect(detail.repos).toEqual([{ url: 'https://gitee.com/cqy0/web.git', fullName: 'cqy0/web' }]);
  });

  test('最小一单：project 为 null、数组为空，仍然是一份可用详情', () => {
    const detail = normalizeHandoffDetail(golden('task_show_min.json'));
    if (!detail) throw new Error('expected a detail');
    expect(detail.task.projectTitle).toBeNull();
    expect(detail.task.issueNumber).toBe('62');
    expect(detail.context).toBe('只有一句话的描述：验证 project:null 与空数组。');
    expect(detail.truncated).toBe(false);
    expect(detail.attachments).toEqual([]);
    expect(detail.repos).toEqual([]);
  });

  test('截断一单：truncated 为 true，正文确实被截过', () => {
    const detail = normalizeHandoffDetail(golden('task_show_full.json'));
    if (!detail) throw new Error('expected a detail');
    expect(detail.truncated).toBe(true);
    expect(detail.context.length).toBeGreaterThanOrEqual(2000);
    expect(detail.repos[0].fullName).toBe('cqy0/web');
  });
});

describe('normalizeTaskItem 的字段边界', () => {
  test('show 的 payload 也能直接当列表项归一化', () => {
    const item = normalizeTaskList({ pending: [golden('task_show.json')] }).pending[0];
    expect(item.taskId).toBe('0d5b3e79-1a64-4c28-9b73-8e2f1a6c4d95');
    expect(item.projectTitle).toBe('登录页改版');
  });
});
