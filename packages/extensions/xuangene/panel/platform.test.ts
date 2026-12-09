import { describe, expect, test } from 'bun:test';

import { platformMeta, projectAware, projectGroups, workflowEntry, workflowRows } from './platform.ts';
import type { RoleItem } from './tasks.ts';

const role = (overrides: Partial<RoleItem> = {}): RoleItem => ({
  workspaceId: null,
  workspaceName: null,
  workflowId: 'wf_1',
  workflowName: '人机协同测试1202',
  nodeId: 'n_1',
  nodeName: '模块',
  runtimeId: 'r_1',
  runtimeName: null,
  workflowUrl: 'https://kf.example/1',
  projectId: null,
  projectTitle: null,
  ...overrides,
});

const now = Date.parse('2026-12-03T10:00:12Z');

describe('platformMeta', () => {
  test('online + 刚同步：两句都在', () => {
    expect(platformMeta('online', '2026-12-03T10:00:00Z', now)).toBe('平台在线 · 刚刚同步');
  });

  test('offline + 刚同步：不合并成一个词', () => {
    expect(platformMeta('offline', '2026-12-03T10:00:00Z', now)).toBe('平台离线 · 刚刚同步');
  });

  test('缺 lastSeenAt 只剩状态', () => {
    expect(platformMeta('online', null, now)).toBe('平台在线');
  });

  test('两者都缺为空串', () => {
    expect(platformMeta('unknown', null, now)).toBe('');
  });
});

describe('workflowEntry', () => {
  test('有 url 选打开', () => {
    expect(workflowEntry(role())).toEqual({ kind: 'open', url: 'https://kf.example/1' });
  });

  test('url 为空但有 id 选复制', () => {
    expect(workflowEntry(role({ workflowUrl: null }))).toEqual({ kind: 'copy', id: 'wf_1' });
  });

  test('两者都空不渲染', () => {
    expect(workflowEntry(role({ workflowUrl: null, workflowId: null }))).toBeNull();
  });
});

describe('workflowRows', () => {
  test('同一工作流的两个节点合成一行，节点按出现顺序去重', () => {
    const rows = workflowRows([
      role(),
      role({ nodeId: 'n_2', nodeName: '前端' }),
      role({ nodeId: 'n_3', nodeName: '模块' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.workflowName).toBe('人机协同测试1202');
    expect(rows[0]?.nodeNames).toEqual(['模块', '前端']);
    expect(rows[0]?.entry).toEqual({ kind: 'open', url: 'https://kf.example/1' });
  });

  test('合并时能打开的条目优先于复制', () => {
    const rows = workflowRows([
      role({ workflowUrl: null }),
      role({ nodeId: 'n_2', nodeName: '前端', workflowUrl: 'https://kf.example/1' }),
    ]);
    expect(rows[0]?.entry).toEqual({ kind: 'open', url: 'https://kf.example/1' });
  });

  test('只有空白的名称当作没有', () => {
    expect(workflowRows([role({ workflowName: '   ', nodeName: null })])).toEqual([]);
    const rows = workflowRows([role({ workflowName: '', nodeName: '模块' })]);
    expect(rows[0]?.workflowName).toBeNull();
    expect(rows[0]?.nodeNames).toEqual(['模块']);
  });

  test('同名但不同工作流各占一行', () => {
    const rows = workflowRows([role(), role({ workflowId: 'wf_2', nodeId: 'n_2', workflowUrl: 'https://kf.example/2' })]);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.workflowName)).toEqual(['人机协同测试1202', '人机协同测试1202']);
    expect(rows.map((row) => row.key)).toEqual(['wf_1', 'wf_2']);
  });

  test('没有 workflowId 的角色各自成行，不猜合并', () => {
    const rows = workflowRows([
      role({ workflowId: null, nodeName: '甲' }),
      role({ workflowId: null, nodeName: '乙' }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.nodeNames)).toEqual([['甲'], ['乙']]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
  });

  test('两项名称都没有的角色跳过', () => {
    expect(workflowRows([role({ workflowName: null, nodeName: null })])).toEqual([]);
  });

  test('无 URL 有 id 时该行动作是复制', () => {
    const rows = workflowRows([role({ workflowUrl: null })]);
    expect(rows[0]?.entry).toEqual({ kind: 'copy', id: 'wf_1' });
  });

  test('合并同一工作流时首个非空 projectId 胜出，标题跟着那个 role 走', () => {
    const rows = workflowRows([
      role({ projectId: null, projectTitle: null }),
      role({ nodeId: 'n_2', nodeName: '前端', projectId: 'prj_1', projectTitle: '前端1119' }),
      role({ nodeId: 'n_3', nodeName: '发布', projectId: 'prj_2', projectTitle: '另一个' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.projectId).toBe('prj_1');
    expect(rows[0]?.projectTitle).toBe('前端1119');
  });
});

describe('projectAware', () => {
  test('全缺 projectId 时返回 false，旧后端因此保持平铺', () => {
    const rows = workflowRows([role(), role({ workflowId: 'wf_2', nodeId: 'n_2' })]);
    expect(projectAware(rows)).toBe(false);
  });

  test('任一行有 projectId 就返回 true', () => {
    const rows = workflowRows([role(), role({ workflowId: 'wf_2', nodeId: 'n_2', projectId: 'prj_1', projectTitle: '前端1119' })]);
    expect(projectAware(rows)).toBe(true);
  });

  test('空 rows 返回 false', () => {
    expect(projectAware([])).toBe(false);
  });
});

describe('projectGroups', () => {
  test('按首次出现顺序分组，未关联固定最后', () => {
    const rows = workflowRows([
      role({ workflowId: 'wf_none', nodeId: 'n_none' }),
      role({ workflowId: 'wf_1', projectId: 'prj_1', projectTitle: '前端1119' }),
      role({ workflowId: 'wf_2', projectId: 'prj_2', projectTitle: '历史故事项目' }),
      role({ workflowId: 'wf_3', projectId: 'prj_1', projectTitle: '前端1119' }),
    ]);
    const groups = projectGroups(rows);
    expect(groups.map((group) => group.projectId)).toEqual(['prj_1', 'prj_2', null]);
    expect(groups.map((group) => group.rows.length)).toEqual([2, 1, 1]);
    expect(groups[2]?.projectTitle).toBeNull();
  });

  test('同名不同 projectId 不并组', () => {
    const rows = workflowRows([
      role({ workflowId: 'wf_1', projectId: 'prj_1', projectTitle: '同名' }),
      role({ workflowId: 'wf_2', nodeId: 'n_2', projectId: 'prj_2', projectTitle: '同名' }),
    ]);
    expect(projectGroups(rows).map((group) => group.projectId)).toEqual(['prj_1', 'prj_2']);
  });

  test('空 rows 不产组', () => {
    expect(projectGroups([])).toEqual([]);
  });
});
