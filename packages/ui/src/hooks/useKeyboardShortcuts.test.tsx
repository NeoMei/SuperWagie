import { expect, test } from 'bun:test';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { shouldSubmitEnter } from '@/components/chat/composer/keyboardPolicy';
import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { I18nProvider } from '@/lib/i18n';
import { opencodeClient } from '@/lib/opencode/client';
import { shortcutRegistry } from '@/lib/shortcuts';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useInputStore } from '@/sync/input-store';
import { SyncProvider } from '@/sync/sync-context';
import { useUIStore } from '@/stores/useUIStore';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useSettingsKeyboardShortcuts } from './useSettingsKeyboardShortcuts';
import { useTerminalSelectionForChat } from './useTerminalSelectionForChat';

const directory = '/workspace/shortcut-test';

async function withShortcutsMounted(run: (requests: string[]) => Promise<void>, settingsOnly = false) {
  const dom = new Window({ url: 'http://shortcut.test' });
  const requests: string[] = [];
  const fetchResponse = async (request: Request | URL | string) => {
    const path = new URL(request instanceof Request ? request.url : request.toString(), dom.location.href).pathname;
    requests.push(path);
    if (path.endsWith('/event')) {
      return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/api/fs/home') return Response.json({ home: '/workspace' });
    if (path === '/api/session-warming') return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
    const data = path.endsWith('/location')
      ? { directory, project: { id: 'project', directory, canonical: directory } }
      : path.endsWith('/vcs') ? { data: { branch: { current: 'main', default: 'main' } } }
      : path.endsWith('/session/active') ? { data: {} }
      : path.endsWith('/config') || path.endsWith('/project') ? [] : { data: [] };
    return Response.json(data);
  };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement, Node: dom.Node, Event: dom.Event,
    KeyboardEvent: dom.KeyboardEvent, CustomEvent: dom.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: fetchResponse,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  opencodeClient.reconnectToRuntimeBaseUrl();
  const sdk = OpenCode.make({
    baseUrl: 'https://shortcut.test',
    fetch: fetchResponse,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  function ShortcutOwner() {
    useKeyboardShortcuts();
    return null;
  }

  function SettingsShortcutOwner() {
    useSettingsKeyboardShortcuts();
    return null;
  }

  try {
    await act(async () => root.render(
      <ThemeSystemProvider>
        {settingsOnly ? <SettingsShortcutOwner /> : (
          <SyncProvider sdk={sdk} directory={directory}><ShortcutOwner /></SyncProvider>
        )}
      </ThemeSystemProvider>,
    ));
    await run(requests);
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    opencodeClient.reconnectToRuntimeBaseUrl();
    await dom.happyDOM.close();
  }
}

test('Settings shortcuts work without a chat sync owner or session requests', async () => {
  const previousUI = useUIStore.getState();
  try {
    useUIStore.setState({ isSettingsDialogOpen: true, shortcutOverrides: { open_settings: 'mod+k s' } });
    await withShortcutsMounted(async (requests) => {
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      const press = async (key: string, code: string, ctrlKey = false) => {
        const event = new KeyboardEvent('keydown', { key, code, ctrlKey, bubbles: true, cancelable: true });
        await act(async () => { input.dispatchEvent(event); });
        return event;
      };
      expect((await press('n', 'KeyN', true)).defaultPrevented).toBe(false);
      expect((await press('k', 'KeyK', true)).defaultPrevented).toBe(true);
      expect((await press('s', 'KeyS')).defaultPrevented).toBe(true);
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(false);
      expect(requests.filter((path) => path !== '/api/config/themes')).toEqual([]);
    }, true);
  } finally {
    useUIStore.setState(previousUI, true);
  }
});

test('Settings yields its default VS Code key and lets inputs and menus use Escape first', async () => {
  const previousUI = useUIStore.getState();
  try {
    useUIStore.setState({ isSettingsDialogOpen: true, shortcutOverrides: {} });
    await withShortcutsMounted(async () => {
      Object.assign(window, { __VSCODE_CONFIG__: { panelType: 'settings' } });
      const input = document.createElement('input');
      document.body.append(input);
      const press = async (key: string, options: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
        await act(async () => { input.dispatchEvent(event); });
        return event;
      };
      expect((await press(',', { code: 'Comma', ctrlKey: true })).defaultPrevented).toBe(false);
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(true);
      await press('Escape', { isComposing: true });
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(true);

      const menu = document.createElement('div');
      menu.dataset.slot = 'select-content';
      menu.dataset.open = '';
      document.body.append(menu);
      await press('Escape');
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(true);
      menu.remove();

      const consume = (event: KeyboardEvent) => event.preventDefault();
      input.addEventListener('keydown', consume);
      await press('Escape');
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(true);
      input.removeEventListener('keydown', consume);
      expect((await press('Escape')).defaultPrevented).toBe(true);
      expect(useUIStore.getState().isSettingsDialogOpen).toBe(false);
    }, true);
  } finally {
    useUIStore.setState(previousUI, true);
  }
});

function createComposer(parent: HTMLElement) {
  const chatInput = document.createElement('div');
  chatInput.dataset.chatInput = 'true';
  const composer = document.createElement('div');
  composer.className = 'cm-content';
  composer.tabIndex = 0;
  chatInput.append(composer);
  parent.append(chatInput);
  return composer;
}

test('Ctrl+L adds a selection outside chat and yields to a sequence without one', async () => {
  const previousOverrides = useUIStore.getState().shortcutOverrides;
  await withShortcutsMounted(async () => {
    const textarea = document.createElement('textarea');
    textarea.value = 'alpha beta gamma';
    document.body.append(textarea);
    const composer = createComposer(document.body);

    try {
      textarea.focus();
      textarea.setSelectionRange(6, 10);
      const selectedKey = new KeyboardEvent('keydown', {
        key: 'l', code: 'KeyL', ctrlKey: true, bubbles: true, cancelable: true,
      });
      await act(async () => { textarea.dispatchEvent(selectedKey); await Promise.resolve(); });

      expect(selectedKey.defaultPrevented).toBe(true);
      expect(useInputStore.getState()).toMatchObject({
        pendingInputText: '```md\nbeta\n```', pendingInputMode: 'append',
      });
      expect(document.activeElement).toBe(composer);
      expect(textarea.selectionStart).toBe(textarea.selectionEnd);

      useInputStore.getState().setPendingInputText(null);
      useUIStore.setState({ shortcutOverrides: { ...previousOverrides, focus_input: 'mod+l i' } });
      textarea.focus();
      const leader = new KeyboardEvent('keydown', {
        key: 'l', code: 'KeyL', ctrlKey: true, bubbles: true, cancelable: true,
      });
      await act(async () => { textarea.dispatchEvent(leader); await Promise.resolve(); });

      expect(leader.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(textarea);
      expect(useInputStore.getState().pendingInputText).toBeNull();

      const completion = new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true, cancelable: true });
      await act(async () => { textarea.dispatchEvent(completion); });
      expect(completion.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(composer);
    } finally {
      useUIStore.setState({ shortcutOverrides: previousOverrides });
      useInputStore.getState().setPendingInputText(null);
    }
  });
});

test('Ctrl+L attaches the focused terminal selection and leaves the key to the shell without one', async () => {
  const previousOverrides = useUIStore.getState().shortcutOverrides;
  const draftTarget = { directory, sessionKey: 'terminal-shortcut' };
  const drafts = () => useInlineCommentDraftStore.getState().getDrafts(draftTarget);
  await withShortcutsMounted(async () => {
    const terminal = document.createElement('div');
    terminal.dataset.terminalOwner = 'main';
    const input = document.createElement('textarea');
    terminal.append(input);
    document.body.append(terminal);
    const composer = createComposer(document.body);
    const registrationHost = document.createElement('div');
    terminal.append(registrationHost);
    const root = createRoot(registrationHost);
    const selection = { text: 'echo hello', startLine: 2, endLine: 2 };
    let selected: typeof selection | null = selection;
    function TerminalSelectionOwner() {
      useTerminalSelectionForChat({
        rootRef: { current: terminal },
        controllerRef: { current: { getSelection: () => selected } },
        contextDirectory: directory,
        sessionKey: draftTarget.sessionKey,
        activeTab: { label: 'Terminal 1', id: 'tab', terminalSessionId: 'pty' },
      });
      return null;
    }

    const dispatch = async (target: HTMLElement, event: KeyboardEvent) => {
      await act(async () => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    const press = (key = 'l', code = 'KeyL', options: KeyboardEventInit = { ctrlKey: true }) => dispatch(
      input, new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...options }),
    );

    try {
      useUIStore.setState({ shortcutOverrides: {} });
      await act(async () => root.render(<I18nProvider><TerminalSelectionOwner /></I18nProvider>));
      input.focus();
      expect(await press()).toBe(true);
      expect(drafts()).toMatchObject([{
        source: 'terminal', terminalId: 'pty', fileLabel: 'Terminal 1',
        code: selection.text, startLine: 2, endLine: 2,
      }]);
      expect(document.activeElement).toBe(composer);
      input.focus();
      useInlineCommentDraftStore.getState().clearDrafts(draftTarget);
      selected = null;
      expect(await press()).toBe(false);
      expect(drafts()).toHaveLength(0);

      const leader = () => press('y', 'KeyY');
      const complete = () => press('j', 'KeyJ', {});
      useUIStore.setState({ shortcutOverrides: { add_selection_to_chat: 'mod+y j', focus_input: 'mod+y f' } });
      expect(await leader()).toBe(false);
      selected = selection;
      expect(await press()).toBe(false);
      expect(await leader()).toBe(true);
      expect(drafts()).toHaveLength(0);
      expect(await complete()).toBe(true);
      expect(drafts()).toHaveLength(1);
      input.focus();
      useInlineCommentDraftStore.getState().clearDrafts(draftTarget);

      expect(await leader()).toBe(true);
      shortcutRegistry.suspend()();
      expect(await complete()).toBe(false);
      const resume = shortcutRegistry.suspend();
      try {
        expect(await leader()).toBe(false);
      } finally {
        resume();
      }
      expect(await leader()).toBe(true);
      expect(await press('f', 'KeyF', {})).toBe(false);
      expect(await leader()).toBe(true);
      composer.focus();
      input.focus();
      expect(await complete()).toBe(false);
      expect(await leader()).toBe(true);
      selected = null;
      expect(await complete()).toBe(false);
      selected = selection;
      terminal.dataset.terminalOwner = 'surface:guest';
      expect(await leader()).toBe(false);
      expect(await complete()).toBe(false);
      expect(drafts()).toHaveLength(0);

      terminal.dataset.terminalOwner = 'main';
      useUIStore.setState({ shortcutOverrides: { add_selection_to_chat: 'ctrl+enter' } });
      let submits = 0;
      composer.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && shouldSubmitEnter({
          isMobile: false, isDesktopExpanded: false, enterToSend: false, enterToSendConfigured: true,
          shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
        })) submits += 1;
      });
      expect(await press('Enter', 'Enter')).toBe(true);
      expect(document.activeElement).toBe(composer);
      expect(drafts()).toHaveLength(1);
      const ctrlEnter = { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true };
      expect(await dispatch(composer, new KeyboardEvent('keydown', { ...ctrlEnter, repeat: true }))).toBe(true);
      expect(submits).toBe(0);
      await dispatch(composer, new KeyboardEvent('keyup', ctrlEnter));
      await dispatch(composer, new KeyboardEvent('keydown', ctrlEnter));
      expect(submits).toBe(1);
      useInlineCommentDraftStore.getState().clearDrafts(draftTarget);
      input.focus();

      const altGr = () => {
        const event = new KeyboardEvent('keydown', {
          key: '€', code: 'KeyE', ctrlKey: true, altKey: true, bubbles: true, cancelable: true,
        });
        Object.defineProperty(event, 'getModifierState', { value: (key: string) => key === 'AltGraph' });
        return dispatch(input, event);
      };
      useUIStore.setState({ shortcutOverrides: { add_selection_to_chat: 'ctrl+alt+e' } });
      expect(await altGr()).toBe(false);
      useUIStore.setState({ shortcutOverrides: { add_selection_to_chat: 'ctrl+alt+e j' } });
      expect(await altGr()).toBe(false);
      expect(await complete()).toBe(false);
      useUIStore.setState({ shortcutOverrides: { add_selection_to_chat: 'mod+y ctrl+alt+e' } });
      expect(await leader()).toBe(true);
      expect(await altGr()).toBe(false);
      expect(drafts()).toHaveLength(0);
      expect(document.activeElement).toBe(input);

      useUIStore.setState({ shortcutOverrides: {} });
      selected = { ...selection, text: 'x'.repeat(1024 * 1024) };
      expect(await press()).toBe(true);
      expect(drafts()).toHaveLength(0);
      expect(document.activeElement).toBe(input);
    } finally {
      await act(async () => root.unmount());
      useInlineCommentDraftStore.getState().clearDrafts(draftTarget);
      useUIStore.setState({ shortcutOverrides: previousOverrides });
    }
  });
});

test('double Escape stops a running chat only from its composer', async () => {
  await withShortcutsMounted(async (requests) => {
    const column = document.createElement('div');
    column.dataset.chatColumn = 'pinned';
    column.dataset.chatSessionId = 'ses_pinned';
    column.dataset.chatWorking = 'true';
    document.body.append(column);
    const composer = createComposer(column);
    // A button in the same chat, standing in for a panel or toolbar control.
    const panelButton = document.createElement('button');
    column.append(panelButton);
    // An Escape the composer spends on itself, such as closing a picker.
    let composerConsumesEscape = false;
    composer.addEventListener('keydown', (event) => {
      if (composerConsumesEscape) event.preventDefault();
    });

    const pressEscape = async (target: HTMLElement) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => { target.dispatchEvent(event); await Promise.resolve(); });
      return event;
    };
    const aborts = () => requests.filter((path) => path.includes('ses_pinned')).length;

    await pressEscape(panelButton);
    await pressEscape(panelButton);
    expect(aborts()).toBe(0);

    await pressEscape(composer);
    await pressEscape(panelButton);
    await pressEscape(composer);
    expect(aborts()).toBe(0);

    composerConsumesEscape = true;
    await pressEscape(composer);
    composerConsumesEscape = false;
    expect((await pressEscape(composer)).defaultPrevented).toBe(true);
    expect(aborts()).toBe(0);

    expect((await pressEscape(composer)).defaultPrevented).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(aborts()).toBe(1);
  });
});
