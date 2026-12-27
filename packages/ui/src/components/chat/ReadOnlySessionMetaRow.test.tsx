import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { I18nProvider } from '@/lib/i18n';
import type { Message, Session } from '@/lib/opencode/model';
import { useConfigStore } from '@/stores/useConfigStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore } from '@/stores/useGitStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { ChatColumnActionsContext, type ChatColumnActions } from './chatColumnSession';
import { ReadOnlySessionMetaRow } from './ReadOnlySessionMetaRow';

const sdk = OpenCode.make({ baseUrl: 'http://meta.test', fetch: () => new Promise<Response>(() => undefined) });

const baseSession = (id: string, overrides: Partial<Session> = {}): Session => ({
  id,
  projectID: 'proj',
  directory: '/repo',
  title: id,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  ...overrides,
});

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;
let opened: Array<{ sessionId: string; directory: string | null }>;

beforeEach(() => {
  dom = new Window({ url: 'http://meta.test' });
  originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    localStorage: dom.localStorage,
    PointerEvent: dom.PointerEvent,
    MouseEvent: dom.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  opened = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useDirectoryStore.setState({ homeDirectory: '/Users/test' });
  useGlobalSessionsStore.getState().applySnapshot([], []);
  useSessionUIStore.setState({ worktreeMetadata: new Map(), availableWorktreesByProject: new Map() });
  useGitStore.setState({ directories: new Map() });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useGlobalSessionsStore.getState().applySnapshot([], []);
  useSessionUIStore.setState({ worktreeMetadata: new Map(), availableWorktreesByProject: new Map() });
  useGitStore.setState({ directories: new Map() });
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const columnActions = (): ChatColumnActions => ({
  pinned: false,
  openSession: (sessionId, directory) => {
    opened.push({ sessionId, directory: directory ?? null });
  },
  openTimelineDialog: () => undefined,
  focusInput: () => undefined,
});

describe('ReadOnlySessionMetaRow', () => {
  test('renders agent, model with effort, git branch, and clickable parent link for a subagent chat', async () => {
    const initialConfig = useConfigStore.getState();
    const parent = baseSession('ses_lead', { title: 'Lead migration' });
    const child = baseSession('ses_child', {
      parentID: 'ses_lead',
      agent: 'explore',
      model: { providerID: 'known', id: 'reasoner', variant: 'high' },
    });

    try {
      useConfigStore.setState({
        activeDirectoryKey: '/repo',
        providers: [{
          id: 'known',
          name: 'Known',
          activation: 'enabled',
          package: '@ai-sdk/anthropic',
          models: [{
            id: 'reasoner',
            modelID: 'reasoner',
            providerID: 'known',
            name: 'Reasoner Pro',
            variants: [{ id: 'high' }],
            capabilities: { tools: true, input: ['text'], output: ['text'] },
            time: { released: 0 },
            cost: [],
            limit: { context: 200_000, output: 8_000 },
            status: 'active',
            enabled: true,
          }],
        }],
        agents: [{
          id: 'explore',
          name: 'explore',
          displayName: 'Explorer',
          mode: 'subagent',
          hidden: false,
          request: { settings: {}, headers: {}, body: {} },
          permissions: [],
        }],
      });
      useGlobalSessionsStore.getState().applySnapshot([parent, child], []);
      useSessionUIStore.setState({
        worktreeMetadata: new Map([['ses_child', { path: '/repo', branch: 'feat/subagent-row', label: 'feat/subagent-row', projectDirectory: '/repo' }]]),
      });

      await act(async () => root.render(
        <SyncProvider sdk={sdk} directory="/repo">
          <I18nProvider>
            <TooltipProvider>
              <ChatColumnActionsContext.Provider value={columnActions()}>
                <ReadOnlySessionMetaRow
                  sessionId="ses_child"
                  directory="/repo"
                  folderInBanner={false}
                  archivedSpace={false}
                />
              </ChatColumnActionsContext.Provider>
            </TooltipProvider>
          </I18nProvider>
        </SyncProvider>,
      ));

      await act(async () => {
        getSyncChildStores()?.ensureChild('/repo', { bootstrap: false }).setState({ session: [parent, child] });
      });

      expect(host.querySelector('[data-readonly-session-meta]')).not.toBeNull();
      expect(host.textContent).toContain('Explorer');
      expect(host.textContent).toContain('Reasoner Pro');
      expect(host.textContent).toContain('high');
      expect(host.textContent).toContain('feat/subagent-row');
      expect(host.textContent).toContain('Lead migration');

      const parentButton = host.querySelector('button');
      if (!parentButton) throw new Error('Expected parent button');
      await act(async () => parentButton.click());
      expect(opened).toEqual([{ sessionId: 'ses_lead', directory: '/repo' }]);
    } finally {
      useConfigStore.setState(initialConfig, true);
    }
  });

  test('falls back to the last assistant message identity, suppresses branch in managed chats, and hides root sessions', async () => {
    const parent = baseSession('ses_root', {
      directory: '/Users/test/.config/openchamber/chats/2026-12-27/session-1',
      title: 'Root chat',
    });
    const child = baseSession('ses_sub', {
      parentID: 'ses_root',
      directory: '/Users/test/.config/openchamber/chats/2026-12-27/session-1',
    });
    const assistantMsg: Message = {
      id: 'msg_1',
      sessionID: 'ses_sub',
      role: 'assistant',
      agent: 'research',
      providerID: 'custom',
      modelID: 'claude-sonnet-4',
      variant: 'medium',
      time: { created: 1, completed: 2 },
    };

    useGlobalSessionsStore.getState().applySnapshot([parent, child], []);
    useSessionUIStore.setState({
      worktreeMetadata: new Map([['ses_sub', { path: child.directory, branch: 'should-not-show', label: 'x', projectDirectory: child.directory }]]),
    });

    const renderRow = (sessionId: string, hideReturnToParent = false) => act(async () => root.render(
      <SyncProvider sdk={sdk} directory={child.directory}>
        <I18nProvider>
          <TooltipProvider>
            <ChatColumnActionsContext.Provider value={columnActions()}>
              <ReadOnlySessionMetaRow
                sessionId={sessionId}
                directory={child.directory}
                folderInBanner={false}
                archivedSpace={false}
                hideReturnToParent={hideReturnToParent}
              />
            </ChatColumnActionsContext.Provider>
          </TooltipProvider>
        </I18nProvider>
      </SyncProvider>,
    ));

    await renderRow('ses_root');
    expect(host.querySelector('[data-readonly-session-meta]')).toBeNull();

    await renderRow('ses_sub', true);
    await act(async () => {
      getSyncChildStores()?.ensureChild(child.directory, { bootstrap: false }).setState({
        session: [parent, child],
        message: { ses_sub: [assistantMsg] },
      });
    });

    expect(host.textContent).toContain('Research');
    expect(host.textContent).toContain('Claude Sonnet 4');
    expect(host.textContent).toContain('medium');
    expect(host.textContent).not.toContain('should-not-show');
    expect(host.querySelector('button')).toBeNull();
  });
});
