import { describe, expect, test } from 'bun:test';

import { firstPrompt, reworkPrompt } from './prompt.ts';

const input = (overrides: Partial<Parameters<typeof firstPrompt>[0]> = {}) => ({
  issueId: 'iss_01',
  issueNumber: '1284',
  issueTitle: '支付回调重试',
  nodeName: '构建机-02',
  ...overrides,
});

describe('firstPrompt', () => {
  test('三要素：任务身份、issue get 用的是 issueId、读不到就停', () => {
    const text = firstPrompt(input());
    if (!text) throw new Error('expected a prompt');
    expect(text).toContain('#1284 支付回调重试');
    expect(text).toContain('构建机-02');
    expect(text).toContain('xuangene issue get iss_01');
    expect(text).toContain('不要凭标题猜测任务内容');
  });

  test('没有 issueId 就不发：不去猜一个 id', () => {
    expect(firstPrompt(input({ issueId: null }))).toBeNull();
    expect(firstPrompt(input({ issueId: '   ' }))).toBeNull();
  });

  test('没有节点名时省掉那一行，不写空占位', () => {
    const text = firstPrompt(input({ nodeName: null }));
    if (!text) throw new Error('expected a prompt');
    expect(text).not.toContain('来自节点');
  });

  test('没有 issue 编号时用标题当身份', () => {
    const text = firstPrompt(input({ issueNumber: null }));
    if (!text) throw new Error('expected a prompt');
    expect(text.split('\n')[0]).toBe('璇玑协作任务 支付回调重试');
  });

  test('有工作区：issue get 带 flag，并声明整场会话都要带', () => {
    const text = firstPrompt(input({ workspaceId: 'ws_42' }));
    if (!text) throw new Error('expected a prompt');
    expect(text).toContain('xuangene issue get iss_01 --workspace-id ws_42');
    expect(text).toContain('本会话里所有 xuangene 命令都要带 --workspace-id ws_42');
  });

  test('无工作区：输出与不带 flag 的旧版逐字节相同', () => {
    const legacy = firstPrompt(input());
    expect(firstPrompt(input({ workspaceId: null }))).toBe(legacy);
    expect(firstPrompt(input({ workspaceId: '   ' }))).toBe(legacy);
    expect(legacy).not.toContain('--workspace-id');
  });
});

describe('reworkPrompt', () => {
  const rework = (overrides: Partial<Parameters<typeof reworkPrompt>[0]> = {}) => (
    reworkPrompt({ ...input(), attempt: 2, reworkReason: '标题被改坏了', ...overrides })
  );

  test('轮次与打回原因写在标题下面，issue get 仍在', () => {
    const text = rework();
    if (!text) throw new Error('expected a prompt');
    const lines = text.split('\n');
    expect(lines[0]).toBe('璇玑协作任务 #1284 支付回调重试');
    expect(lines[1]).toBe('这是第 2 轮返工。');
    expect(lines[2]).toBe('上次打回的原因：标题被改坏了');
    expect(text).toContain('xuangene issue get iss_01');
  });

  test('原因为空就不出那一行，也不补省略号', () => {
    const text = rework({ reworkReason: '' });
    if (!text) throw new Error('expected a prompt');
    expect(text).not.toContain('上次打回的原因');
    expect(text).not.toContain('…');
  });

  test('没有 issueId 时整条都不发', () => {
    expect(rework({ issueId: null })).toBeNull();
  });

  test('只有 1 轮时退回首提示词', () => {
    expect(rework({ attempt: 1, reworkReason: null })).toBe(firstPrompt(input()));
  });
});
