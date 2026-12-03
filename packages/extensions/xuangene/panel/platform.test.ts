import { describe, expect, test } from 'bun:test';

import { identityRows, platformMeta, workflowEntry } from './platform.ts';
import type { RoleItem } from './tasks.ts';

const role = (overrides: Partial<RoleItem> = {}): RoleItem => ({
  workflowId: 'wf_1',
  workflowName: '人机协同测试1202',
  nodeId: 'n_1',
  nodeName: '模块',
  runtimeId: 'r_1',
  runtimeName: null,
  workflowUrl: 'https://kf.example/1',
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

describe('identityRows', () => {
  test('两条同名节点保留两行', () => {
    const rows = identityRows(
      [role(), role({ workflowId: 'wf_2', workflowUrl: 'https://kf.example/2' })],
      null,
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.nodeName)).toEqual(['模块', '模块']);
    expect(rows.map((row) => row.workflowName)).toEqual(['人机协同测试1202', '人机协同测试1202']);
  });

  test('没有角色时用 daemon 主机名兜底', () => {
    expect(identityRows([], 'HOST-1')).toEqual([
      { workflowName: null, nodeName: null, machineName: 'HOST-1', entry: null },
    ]);
  });

  test('两项名称都没有的角色跳过', () => {
    expect(identityRows([role({ workflowName: null, nodeName: null })], null)).toEqual([]);
  });
});
