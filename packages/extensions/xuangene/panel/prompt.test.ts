import { describe, expect, test } from 'bun:test';

import { firstPrompt } from './prompt.ts';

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
});
