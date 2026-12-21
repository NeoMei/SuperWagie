import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';

import { formatMessage, I18nProvider } from '@/lib/i18n';
import { dict as enDict } from '@/lib/i18n/messages/en';
import type { I18nKey } from '@/lib/i18n/store';
import { buildSettingsSearchResults } from '@/lib/settings/search';
import { useUIStore } from '@/stores/useUIStore';

import { ChatSettings } from './ChatSettings';
import { chatSettingsTabForSearchTarget, useChatSettingsTabStore } from './chatSettingsTabs';

const runtimeCtx = {
  isVSCode: false,
  isWeb: true,
  isDesktop: false,
  isMobile: false,
  isDesktopLocalOrigin: false,
  isMac: false,
  isWindows: false,
  isLinux: false,
  routingAvailable: false,
  enterpriseMode: false,
  jevBlockedByEnterprise: false,
};

describe('ChatSettings', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;
  let initialLargeTextPasteBehavior: ReturnType<typeof useUIStore.getState>['largeTextPasteBehavior'];
  let initialSelectionQuickReplies: ReturnType<typeof useUIStore.getState>['selectionQuickReplies'];
  let globalDescriptors: Map<string, PropertyDescriptor | undefined>;

  // The tab strip measures itself, so it needs ResizeObserver too.
  const globalNames = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'ResizeObserver', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT'];

  beforeEach(async () => {
    windowInstance = new Window();
    initialLargeTextPasteBehavior = useUIStore.getState().largeTextPasteBehavior;
    initialSelectionQuickReplies = useUIStore.getState().selectionQuickReplies;
    globalDescriptors = new Map(globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.assign(globalThis, {
      window: windowInstance,
      document: windowInstance.document,
      navigator: windowInstance.navigator,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      Event: windowInstance.Event,
      ResizeObserver: windowInstance.ResizeObserver,
      localStorage: windowInstance.localStorage,
      sessionStorage: windowInstance.sessionStorage,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    host = document.createElement('div');
    document.body.append(host);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(host);
  });

  afterEach(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      useUIStore.setState({ largeTextPasteBehavior: initialLargeTextPasteBehavior, selectionQuickReplies: initialSelectionQuickReplies });
      useChatSettingsTabStore.setState({ tab: 'messages' });
      windowInstance.close();
      for (const [name, descriptor] of globalDescriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  for (const [userAgent, shortcut] of [
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Ctrl + Enter'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', '⌘ + Enter'],
  ] as const) {
    test(`the Composer send option uses ${shortcut}`, async () => {
      Object.defineProperty(windowInstance.navigator, 'userAgent', { value: userAgent });
      useChatSettingsTabStore.setState({ tab: 'composer' });
      await act(async () => root.render(
        <I18nProvider>
          <ChatSettings />
        </I18nProvider>,
      ));
      const field = host.querySelector('[data-settings-item="chat.enter-to-send"]');
      expect(field?.textContent).toContain(`Send with ${shortcut}`);
      expect(field?.textContent).not.toContain('Ctrl/Cmd');
      const results = buildSettingsSearchResults({
        query: 'send shortcut',
        runtimeCtx,
        t: (key, params) => formatMessage(enDict, key, params),
        getPageTitle: (page) => page,
      });
      expect(results.find((result) => result.id === 'chat.enter-to-send')?.description).toContain(`${shortcut} sends.`);
      const linkResults = buildSettingsSearchResults({
        query: 'links',
        runtimeCtx: { ...runtimeCtx, isDesktop: true },
        t: (key, params) => formatMessage(enDict, key, params),
        getPageTitle: (page) => page,
      });
      for (const id of ['appearance.open-links-in-browser-panel', 'appearance.open-tracker-links-on-board']) {
        const description = linkResults.find((result) => result.id === id)?.description;
        expect(description).toContain(`${shortcut.split(' + ')[0]}+click`);
        expect(description).not.toContain('{modifier}');
      }
    });
  }

  test('the Activity control and settings search name Show notes', async () => {
    useChatSettingsTabStore.setState({ tab: 'messages' });
    await act(async () => root.render(<I18nProvider><ChatSettings /></I18nProvider>));
    const field = host.querySelector('[data-settings-item="chat.activity-default"]');
    expect(field?.textContent).toContain('Collapsed');
    expect(field?.textContent).toContain('Show notes');
    expect(field?.textContent).toContain('Expanded');

    const results = buildSettingsSearchResults({
      query: 'show notes',
      runtimeCtx,
      t: (key, params) => formatMessage(enDict, key, params),
      getPageTitle: (page) => page,
    });
    expect(results.some((result) => result.id === 'chat.activity-default')).toBe(true);
  });

  test('the large-paste radios on the Composer tab select the fourth persisted choice', async () => {
    useChatSettingsTabStore.setState({ tab: 'composer' });
    await act(async () => root.render(
      <I18nProvider>
        <ChatSettings />
      </I18nProvider>,
    ));
    const group = host.querySelector('[data-settings-item="chat.large-text-paste"]');
    expect(group).not.toBeNull();
    const radios = group?.querySelectorAll<HTMLElement>('[role="radio"]');
    expect(radios?.length).toBe(4);
    const fourth = radios?.[3];
    if (!fourth) throw new Error('Missing fourth paste choice');
    expect(fourth.getAttribute('aria-label')).toBe('Large text paste: Paste inline, double-paste to attach');
    await act(async () => fourth.click());
    expect(useUIStore.getState().largeTextPasteBehavior).toBe('inline-double-paste');
    expect(fourth.getAttribute('aria-checked')).toBe('true');
  });

  test('every Chat search result opens the tab that holds it', () => {
    const t = (key: I18nKey): string => key;
    const results = buildSettingsSearchResults({ query: 'chat-page', runtimeCtx, t, getPageTitle: (page) => `${page}-page` })
      .filter((result) => result.page === 'chat');
    expect(results.length).toBeGreaterThan(20);
    for (const result of results) {
      expect({ id: result.id, tab: chatSettingsTabForSearchTarget(result.id) }).not.toEqual({ id: result.id, tab: null });
    }
  });

  test('search reaches the quick reply list and it grows from one default to at most five', async () => {
    const t = (key: I18nKey): string => key;
    const result = buildSettingsSearchResults({ query: 'quick replies', runtimeCtx, t, getPageTitle: (page) => `${page}-page` })
      .find((item) => item.id === 'chat.selection-quick-replies');
    expect(result?.page).toBe('chat');
    expect(chatSettingsTabForSearchTarget('chat.selection-quick-replies')).toBe('composer');
    useChatSettingsTabStore.setState({ tab: 'composer' });
    useUIStore.setState({ selectionQuickReplies: useUIStore.getInitialState().selectionQuickReplies });
    await act(async () => root.render(<I18nProvider><ChatSettings /></I18nProvider>));

    const field = host.querySelector<HTMLInputElement>('[data-settings-item="chat.selection-quick-replies"] input[placeholder="Reply to insert"]');
    if (!field) throw new Error('Missing selection quick reply field');
    expect(field.value).toBe('Sounds good');
    expect(field.placeholder).toBe('Reply to insert');
    const setValue = Object.getOwnPropertyDescriptor(windowInstance.HTMLInputElement.prototype, 'value')?.set;
    if (!setValue) throw new Error('Missing input value setter');
    await act(async () => {
      setValue.call(field, 'Ship this');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(useUIStore.getState().selectionQuickReplies).toEqual([{ icon: 'thumb-up', prompt: 'Ship this' }]);

    const add = [...host.querySelectorAll<HTMLButtonElement>('[data-settings-item="chat.selection-quick-replies"] button')]
      .find((button) => button.textContent?.includes('Add quick reply'));
    if (!add) throw new Error('Missing add quick reply action');
    await act(async () => add.click());
    expect(useUIStore.getState().selectionQuickReplies).toHaveLength(2);
    await act(async () => add.click());
    expect(useUIStore.getState().selectionQuickReplies).toHaveLength(2);

    const fieldSelector = '[data-settings-item="chat.selection-quick-replies"] input[placeholder="Reply to insert"]';
    for (let count = 2; count < 5; count += 1) {
      const fields = host.querySelectorAll<HTMLInputElement>(fieldSelector);
      const lastField = fields[count - 1];
      if (!lastField) throw new Error('Missing added quick reply field');
      await act(async () => {
        setValue.call(lastField, `Reply ${count}`);
        lastField.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => add.click());
      expect(host.querySelectorAll(fieldSelector)).toHaveLength(count + 1);
    }
    expect(add.disabled).toBe(true);

    const remove = host.querySelector<HTMLButtonElement>('[data-settings-item="chat.selection-quick-replies"] button[aria-label="Remove quick reply 1"]');
    if (!remove) throw new Error('Missing remove quick reply action');
    await act(async () => remove.click());
    expect(useUIStore.getState().selectionQuickReplies.map((reply) => reply.prompt)).toEqual(['Reply 2', 'Reply 3', 'Reply 4', '']);
    expect(add.disabled).toBe(false);
  });

  test('the Assistance tab exposes recap and next-message suggestion toggles on server surfaces and hides them in VS Code', async () => {
    const initialRecap = useUIStore.getState().sessionRecapEnabled;
    const initialSuggestion = useUIStore.getState().sessionSuggestionEnabled;
    useChatSettingsTabStore.setState({ tab: 'assistance' });
    useUIStore.setState({ sessionRecapEnabled: true, sessionSuggestionEnabled: true });
    try {
      await act(async () => root.render(<I18nProvider><ChatSettings /></I18nProvider>));
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-assistance"]'))).toBe(true);
      expect(Boolean(host.querySelector('[data-settings-item="chat.draft-starters-visible"]'))).toBe(true);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-review-offer"]'))).toBe(true);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-goal"]'))).toBe(true);

      const recapCheckbox = host.querySelector<HTMLElement>('[data-settings-item="chat.session-recap"] [role="checkbox"]');
      const suggestionCheckbox = host.querySelector<HTMLElement>('[data-settings-item="chat.session-suggestion"] [role="checkbox"]');
      if (!recapCheckbox || !suggestionCheckbox) throw new Error('Missing session assist checkboxes on web');
      await act(async () => recapCheckbox.click());
      expect(useUIStore.getState().sessionRecapEnabled).toBe(false);
      await act(async () => suggestionCheckbox.click());
      expect(useUIStore.getState().sessionSuggestionEnabled).toBe(false);

      Object.assign(windowInstance, { __VSCODE_CONFIG__: { panelType: 'settings', viewMode: 'editor' } });
      await act(async () => root.render(<I18nProvider><ChatSettings key="vscode" /></I18nProvider>));
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-assistance"]'))).toBe(true);
      expect(Boolean(host.querySelector('[data-settings-item="chat.draft-starters-visible"]'))).toBe(true);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-recap"]'))).toBe(false);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-suggestion"]'))).toBe(false);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-review-offer"]'))).toBe(false);
      expect(Boolean(host.querySelector('[data-settings-item="chat.session-goal"]'))).toBe(false);
    } finally {
      Reflect.deleteProperty(windowInstance, '__VSCODE_CONFIG__');
      useUIStore.setState({ sessionRecapEnabled: initialRecap, sessionSuggestionEnabled: initialSuggestion });
    }
  });
});
