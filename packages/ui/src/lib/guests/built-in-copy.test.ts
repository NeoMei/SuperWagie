import { describe, expect, test } from 'bun:test';
import { formatMessage, type I18nKey } from '@/lib/i18n';
import { dict as en } from '@/lib/i18n/messages/en';
import { dict as zh } from '@/lib/i18n/messages/zh-CN';
import { guestActionLabel, localizeBuiltInGuest } from './built-in-copy';
import type { InstalledGuest } from './types';

const workbench: InstalledGuest = {
  id: 'openchamber-builtin-workbench', name: '今日', pageTitle: '工作台', icon: 'home', source: 'bundled',
  capabilities: { requested: [], granted: [] },
  actions: [{ id: 'save-task', label: '存为任务', icon: 'task', where: 'message' }],
};
const translate = (dictionary: Parameters<typeof formatMessage>[0]) => (key: I18nKey) => formatMessage(dictionary, key);

describe('app-owned extension navigation', () => {
  test('English and Chinese copy changes without mutating catalog metadata or action IDs', () => {
    const english = localizeBuiltInGuest(workbench, translate(en));
    expect(english).toMatchObject({ name: 'Today', pageTitle: 'Workbench', actions: workbench.actions });
    expect(localizeBuiltInGuest(english, translate(zh))).toMatchObject({ name: '今日', pageTitle: '工作台', actions: [{ id: 'save-task', label: '存为任务' }] });
    const action = english.actions?.[0];
    if (!action) throw new Error('Action missing');
    expect(action).toBe(workbench.actions?.[0]);
    expect(guestActionLabel(english, action, translate(en))).toBe('Save as task');
    expect(guestActionLabel(english, action, translate(zh))).toBe('存为任务');
    expect(workbench.name).toBe('今日');
    expect(workbench.actions?.[0].label).toBe('存为任务');
  });

  test('only app-owned known packages are translated', () => {
    const external: InstalledGuest = { ...workbench, source: 'path', name: '用户的插件' };
    expect(localizeBuiltInGuest(external, translate(en))).toBe(external);
    const other: InstalledGuest = { ...workbench, id: 'openchamber-builtin-other' };
    expect(localizeBuiltInGuest(other, translate(en))).toBe(other);
  });

  test('the creation title is localized without changing its route', () => {
    const creation: InstalledGuest = { ...workbench, id: 'openchamber-builtin-creation', name: '创作', pageTitle: '创作' };
    expect(localizeBuiltInGuest(creation, translate(en))).toMatchObject({ id: creation.id, name: 'Create', pageTitle: 'Create' });
  });

  test('the Tianshu workbench panel is localized as 天枢工作台 in Chinese and AgentWiki in English', () => {
    const agentwiki: InstalledGuest = { ...workbench, id: 'openchamber-builtin-agentwiki', name: '天枢工作台', pageTitle: '天枢工作台' };
    expect(localizeBuiltInGuest(agentwiki, translate(zh))).toMatchObject({ id: agentwiki.id, name: '天枢工作台', pageTitle: '天枢工作台' });
    expect(localizeBuiltInGuest(agentwiki, translate(en))).toMatchObject({ id: agentwiki.id, name: 'AgentWiki', pageTitle: 'AgentWiki Workbench' });
  });

  test('the Cua, BrowserSkill, and SuperPilot panels are localized in Chinese and English', () => {
    const cua: InstalledGuest = { ...workbench, id: 'openchamber-builtin-cua', name: '桌面操控', pageTitle: '桌面操控' };
    const bsk: InstalledGuest = { ...workbench, id: 'openchamber-builtin-browserskill', name: '浏览器操控', pageTitle: '浏览器操控' };
    const pilot: InstalledGuest = { ...workbench, id: 'openchamber-builtin-superpilot', name: '领航伴侣', pageTitle: '领航伴侣' };
    expect(localizeBuiltInGuest(cua, translate(zh))).toMatchObject({ id: cua.id, name: '桌面操控', pageTitle: '桌面操控' });
    expect(localizeBuiltInGuest(cua, translate(en))).toMatchObject({ id: cua.id, name: 'Computer Use', pageTitle: 'Computer Use' });
    expect(localizeBuiltInGuest(bsk, translate(zh))).toMatchObject({ id: bsk.id, name: '浏览器操控', pageTitle: '浏览器操控' });
    expect(localizeBuiltInGuest(bsk, translate(en))).toMatchObject({ id: bsk.id, name: 'Browser Control', pageTitle: 'Browser Control' });
    expect(localizeBuiltInGuest(pilot, translate(zh))).toMatchObject({ id: pilot.id, name: '领航伴侣', pageTitle: '领航伴侣' });
    expect(localizeBuiltInGuest(pilot, translate(en))).toMatchObject({ id: pilot.id, name: 'SuperPilot', pageTitle: 'SuperPilot' });
  });
});
