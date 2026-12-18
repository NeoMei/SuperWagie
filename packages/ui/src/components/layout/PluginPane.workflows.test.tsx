import { expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';
import { hostMessageSchema } from '@openchamber/sdk/schemas';
import type { GuestMessage, HostMessage } from '@openchamber/sdk';

import { ChatSurfaceContext } from '@/components/chat/chatSurfaceContextValue';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { I18nProvider } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useGuestsStore } from '@/lib/guests/store';
import type { InstalledGuest } from '@/lib/guests/types';
import { useWorkflowPanelStore } from '@/lib/workflows/panel-selection';
import { useWorkflowRunsStore } from '@/lib/workflows/store';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { SyncProvider } from '@/sync/sync-context';
import { PluginPane } from './PluginPane';

test('PluginPane gates workflow calls on grant and routes approved reads through the server', async () => {
  const dom = new Window({ url: 'http://guest.test', settings: { disableIframePageLoading: true } });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    Event: dom.Event,
    MessageEvent: dom.MessageEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    WebSocket: undefined,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : null;
    const target = request?.url ?? String(input);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const { pathname, searchParams } = new URL(target, dom.location.href);
    if (method === 'GET' && pathname === '/api/session-warming') {
      return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
    }
    if (target.includes('/frame-grant')) return Response.json({ grant: 'grant-test', expiresAt: Date.now() + 60_000 });
    if (target.includes('/auth/url-token')) return Response.json({ token: 'scoped-test', expiresAt: Date.now() + 60_000 });
    if (target.includes('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    if (method === 'GET' && pathname === '/api/openchamber/workflows' && searchParams.get('sessionId') === 'ses_wf') {
      return Response.json({
        runs: [{
          id: 'run',
          parentSessionId: 'ses_wf',
          directory: '/visible',
          name: 'Review',
          description: '',
          state: 'completed',
          attempt: 1,
          createdAt: 1,
          currentPhase: null,
          phases: [],
          agents: [],
          logs: [],
        }],
      });
    }
    if (method === 'POST' && pathname === '/api/guests/wf-granted/workflow-reads') {
      const body = init?.body ? JSON.parse(String(init.body)) : await request?.json();
      if (body.operation === 'open') return Response.json({ allowed: true });
      return Response.json({
        kind: 'workflow-runs',
        sessionId: 'ses_wf',
        state: 'ready',
        runsTotal: 1,
        complete: true,
        runs: [{
          id: 'run',
          sessionId: 'ses_wf',
          name: 'Review',
          description: '',
          state: 'completed',
          attempt: 1,
          createdAt: 1,
          startedAt: null,
          endedAt: null,
          currentPhase: null,
          phases: [],
          agents: [],
          agentsTotal: 0,
        }],
      });
    }
    return Response.json({ data: [] });
  });
  const sdk = OpenCode.make({
    baseUrl: 'http://sync.test',
    fetch: async (request) => {
      const url = new URL(request instanceof Request ? request.url : request.toString());
      if (url.pathname.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
      return Response.json(url.pathname.endsWith('/session/active') ? {} : { data: [] });
    },
  });
  const theme = getDefaultTheme(false);
  const themeContext: ThemeContextValue = {
    currentTheme: theme,
    availableThemes: [theme],
    customThemeIds: [],
    setTheme: () => {},
    customThemesLoading: false,
    reloadCustomThemes: async () => {},
    importTheme: async () => theme,
    deleteImportedTheme: async () => {},
    isSystemPreference: false,
    setSystemPreference: () => {},
    themeMode: 'light',
    setThemeMode: () => {},
    lightThemeId: theme.metadata.id,
    darkThemeId: theme.metadata.id,
    setLightThemePreference: () => {},
    setDarkThemePreference: () => {},
  };
  const unapproved: InstalledGuest = {
    id: 'wf-denied',
    name: 'Denied',
    icon: 'window',
    entry: 'panel/denied.html',
    source: 'path',
    storageId: 'denied-installation',
    capabilities: { requested: [], granted: [] },
  };
  const approved: InstalledGuest = {
    id: 'wf-granted',
    name: 'Granted',
    icon: 'window',
    entry: 'panel/granted.html',
    source: 'path',
    storageId: 'granted-installation',
    capabilities: { requested: ['workflows'], granted: ['workflows'] },
  };
  const runtimeKey = getRuntimeKey();
  useGuestsStore.getState().resetForRuntimeSwitch(runtimeKey);
  useGuestsStore.getState().replaceCatalog([unapproved, approved], runtimeKey);
  const previousSessions = useGlobalSessionsStore.getState();
  const previousProjects = useProjectsStore.getState().projects;
  const { currentDirectory } = useDirectoryStore.getState();
  const { agentWorkflowFeatureAvailable, agentWorkflowToolEnabled, contextPanelByDirectory } = useUIStore.getState();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const windows: Window[] = [];
  const received = new Map<HTMLIFrameElement, HostMessage[]>();

  const attachFrame = async (entry: string) => {
    const findFrame = () => [...container.querySelectorAll<HTMLIFrameElement>('iframe')].find(
      (candidate) => candidate.src.includes(`/${entry}`) || candidate.srcdoc.includes(`/${entry}`),
    );
    let frame = findFrame();
    for (let attempt = 0; attempt < 100 && !frame; attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      frame = findFrame();
    }
    if (!frame) throw new Error(`${entry} frame did not mount`);
    if (!received.has(frame)) {
      const messages: HostMessage[] = [];
      received.set(frame, messages);
      const guestWindow = new Window();
      windows.push(guestWindow);
      const frameWindow = Object.create(guestWindow);
      frameWindow.postMessage = (raw: HostMessage) => { messages.push(hostMessageSchema.parse(raw)); };
      Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => frameWindow });
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: frameWindow, data: { channel: 'openchamber.sdk', v: 1, type: 'hello' } }));
      });
    }
    return frame;
  };

  try {
    useDirectoryStore.setState({ currentDirectory: '/visible' });
    useProjectsStore.setState({ projects: [{ id: 'proj', path: '/visible', addedAt: 1 }] });
    useGlobalSessionsStore.getState().applySnapshot([{
      id: 'ses_wf',
      projectID: 'proj',
      directory: '/visible',
      title: 'Workflow Session',
      time: { created: 1, updated: 1 },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }], []);
    useUIStore.setState({ agentWorkflowFeatureAvailable: true, agentWorkflowToolEnabled: true, contextPanelByDirectory: {} });
    useWorkflowPanelStore.getState().reset();
    useWorkflowRunsStore.getState().reset();

    await act(async () => root.render(
      <I18nProvider>
        <ThemeSystemContext.Provider value={themeContext}>
          <SyncProvider sdk={sdk} directory="/visible">
            <PluginPane mode="plugin:wf-denied" />
            <ChatSurfaceContext.Provider value="mini-chat">
              <PluginPane mode="plugin:wf-granted" />
            </ChatSurfaceContext.Provider>
          </SyncProvider>
        </ThemeSystemContext.Provider>
      </I18nProvider>,
    ));

    const deniedFrame = await attachFrame('panel/denied.html');
    const deniedCalls: GuestMessage[] = [
      { channel: 'openchamber.sdk', v: 1, type: 'workflow-runs-list', id: 'wf-list-denied', payload: { sessionId: 'ses_wf' } },
      { channel: 'openchamber.sdk', v: 1, type: 'workflow-runs-subscribe', id: 'wf-sub-denied', payload: { sessionId: 'ses_wf', subscriptionId: 'sub' } },
      { channel: 'openchamber.sdk', v: 1, type: 'workflow-run-open', id: 'wf-open-denied', payload: { sessionId: 'ses_wf', runId: 'run' } },
    ];
    for (const data of deniedCalls) {
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: deniedFrame.contentWindow, data }));
      });
    }
    expect(received.get(deniedFrame)?.filter((message) => message.type === 'result')).toMatchObject([
      { id: 'wf-list-denied', ok: false, code: 'NOT_GRANTED' },
      { id: 'wf-sub-denied', ok: false, code: 'NOT_GRANTED' },
      { id: 'wf-open-denied', ok: false, code: 'NOT_GRANTED' },
    ]);

    const grantedFrame = await attachFrame('panel/granted.html');
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: grantedFrame.contentWindow,
        data: { channel: 'openchamber.sdk', v: 1, type: 'workflow-runs-list', id: 'wf-list-ok', payload: { sessionId: 'ses_wf' } },
      }));
    });
    expect(received.get(grantedFrame)?.find((message) => message.type === 'result' && message.id === 'wf-list-ok')).toMatchObject({
      ok: true,
      payload: { kind: 'workflow-runs', state: 'ready', sessionId: 'ses_wf', runs: [{ id: 'run' }], runsTotal: 1, complete: true },
    });

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: grantedFrame.contentWindow,
        data: { channel: 'openchamber.sdk', v: 1, type: 'workflow-run-open', id: 'wf-open-mini', payload: { sessionId: 'ses_wf', runId: 'run' } },
      }));
    });
    expect(received.get(grantedFrame)?.find((message) => message.type === 'result' && message.id === 'wf-open-mini')).toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
    });
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useDirectoryStore.setState({ currentDirectory });
    useProjectsStore.setState({ projects: previousProjects });
    useGlobalSessionsStore.setState(previousSessions);
    useUIStore.setState({ agentWorkflowFeatureAvailable, agentWorkflowToolEnabled, contextPanelByDirectory });
    useWorkflowPanelStore.getState().reset();
    useWorkflowRunsStore.getState().reset();
    useGuestsStore.getState().resetForRuntimeSwitch(runtimeKey);
    for (const guestWindow of windows) await guestWindow.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.close();
  }
});
