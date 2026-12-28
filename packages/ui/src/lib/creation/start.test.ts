import { GUEST_COMPOSE_TEXT_MAX } from '@openchamber/sdk';
import { expect, test } from 'bun:test';

import { formatMessage, type I18nKey, type I18nParams } from '@/lib/i18n';
import { dict as zhCN } from '@/lib/i18n/messages/zh-CN';
import { buildCreationInstructions, buildCreationPrompt, createCreationIntentQueue } from './start';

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

test('keeps user text clean in the first prompt and puts workflow guidance in hidden instructions without 需求.md', () => {
  const prompt = buildCreationPrompt('deck', '  做一个荷塘月色的讲课 ppt  ', zh);
  expect(prompt).toBe('做一个荷塘月色的讲课 ppt');
  expect(prompt).not.toContain('需求.md');
  expect(prompt).not.toContain('SuperPPT');
  expect(prompt.length).toBeLessThanOrEqual(GUEST_COMPOSE_TEXT_MAX);

  for (const kind of ['doc', 'deck', 'video', 'page'] as const) {
    const instructions = buildCreationInstructions(kind, zh);
    expect(instructions.startsWith('<system-reminder>\n')).toBe(true);
    expect(instructions.endsWith('\n</system-reminder>')).toBe(true);
    expect(instructions).not.toContain('需求.md');
  }
  expect(buildCreationInstructions('deck', zh)).toContain('SuperPPT');
  expect(buildCreationInstructions('page', zh)).toContain('superweb start --dir .');

  expect(buildCreationPrompt('deck', '   ', zh)).toBe(zhCN['creation.opening.deck']);
});

test('truncates oversized workbench request text to the compose budget without adding boilerplate', () => {
  const prompt = buildCreationPrompt('deck', 'x'.repeat(GUEST_COMPOSE_TEXT_MAX + 500), zh);
  expect(prompt.length).toBe(GUEST_COMPOSE_TEXT_MAX);
  expect(prompt).toBe('x'.repeat(GUEST_COMPOSE_TEXT_MAX));
});
