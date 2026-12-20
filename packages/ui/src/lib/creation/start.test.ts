import { GUEST_COMPOSE_TEXT_MAX } from '@openchamber/sdk';
import { expect, test } from 'bun:test';

import { formatMessage, type I18nKey, type I18nParams } from '@/lib/i18n';
import { dict as zhCN } from '@/lib/i18n/messages/zh-CN';
import { buildCreationBrief, buildCreationPrompt, createCreationIntentQueue } from './start';

const zh = (key: I18nKey, params?: I18nParams) => formatMessage(zhCN, key, params);

test('queues a creation entry clicked while another start is pending', async () => {
  const started: Array<{ kind: string; text?: string }> = [];
  let releaseFirst: (() => void) | undefined;
  const firstFinished = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const queue = createCreationIntentQueue(async (kind, text) => {
    started.push({ kind, text });
    if (kind === 'doc') await firstFinished;
  });

  queue.enqueue({ kind: 'doc', text: '季度复盘' });
  queue.enqueue({ kind: 'video' });

  expect(started).toEqual([{ kind: 'doc', text: '季度复盘' }]);
  releaseFirst?.();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(started).toEqual([{ kind: 'doc', text: '季度复盘' }, { kind: 'video', text: undefined }]);
});

test('includes workbench request text in both 需求.md and the first creation prompt', () => {
  const brief = buildCreationBrief('deck', '新 PPT', zh, '  做一个荷塘月色的讲课 ppt  ');
  expect(brief).toContain('做一个荷塘月色的讲课 ppt');
  expect(brief).not.toContain('用户还没有提供内容');

  const prompt = buildCreationPrompt('deck', '  做一个荷塘月色的讲课 ppt  ', zh);
  expect(prompt).toContain(zhCN['creation.prompt.deck']);
  expect(prompt).toContain('做一个荷塘月色的讲课 ppt');
  expect(prompt.length).toBeLessThanOrEqual(GUEST_COMPOSE_TEXT_MAX);

  expect(buildCreationBrief('deck', '新 PPT', zh, '   ')).toContain(zhCN['creation.brief.empty']);
  expect(buildCreationPrompt('deck', '   ', zh)).toBe(zhCN['creation.prompt.deck']);
});

test('truncates oversized workbench request text while preserving prompt instructions', () => {
  const prompt = buildCreationPrompt('deck', 'x'.repeat(GUEST_COMPOSE_TEXT_MAX + 500), zh);
  expect(prompt.length).toBe(GUEST_COMPOSE_TEXT_MAX);
  expect(prompt.startsWith(zhCN['creation.prompt.deck'])).toBe(true);
  expect(prompt.endsWith('已经明确的信息不要重复提问。')).toBe(true);
});
