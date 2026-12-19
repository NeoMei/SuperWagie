import { expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';

import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { I18nProvider } from '@/lib/i18n';
import { useGuestsStore } from '@/lib/guests/store';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncProvider } from '@/sync/sync-context';
import { ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { setZoneBody, setZoneHeaderSlot, useZoneHostsStore } from './zoneHosts';

plugin({
  name: 'plugin-startup-worker-url',
  setup(build) {
    build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
      contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`, loader: 'js',
    }));
  },
});

mock.module('./XuangeneWorkspacePane', () => ({
  XuangeneWorkspacePane: ({ mode, visible }: { mode: string; visible?: boolean }) => (
    <>
      <div data-xuangene-stub={mode} data-visible={String(visible)} />
      <ContextPanelHeaderToolbar>
        <span data-xuangene-stub-toolbar="">toolbar</span>
      </ContextPanelHeaderToolbar>
    </>
  ),
}));

const { ContextSurfacePanes } = await import('./ContextSurfacePanes');

const directory = '/synthetic/xuangene-single-entry';

test('the single Xuangene rail entry mounts one wrapper with the panel header slot', async () => {
  const dom = new Window({ url: 'http://xuangene-surface.test', settings: { disableIframePageLoading: true } });
  class EventSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0;
    send() {}
    close() { this.readyState = 3; }
  }
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    WebSocket: EventSocket, window: dom, document: dom.document, navigator: dom.navigator,
    localStorage: dom.localStorage, getComputedStyle: dom.getComputedStyle.bind(dom), Event: dom.Event,
    HTMLElement: dom.HTMLElement, MessageEvent: dom.MessageEvent, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json({ data: [] });
  });
  const sdk = OpenCode.make({ baseUrl: 'http://sync.test', fetch: async (request) => {
    const path = new URL(request instanceof Request ? request.url : request.toString()).pathname;
    if (path.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json(path.endsWith('/session/active') ? {} : { data: [] });
  } });
  const theme = getDefaultTheme(false);
  const themeContext: ThemeContextValue = {
    currentTheme: theme, availableThemes: [theme], customThemeIds: [], setTheme: () => {}, customThemesLoading: false,
    reloadCustomThemes: async () => {}, importTheme: async () => theme, deleteImportedTheme: async () => {},
    isSystemPreference: false, setSystemPreference: () => {}, themeMode: 'light', setThemeMode: () => {},
    lightThemeId: theme.metadata.id, darkThemeId: theme.metadata.id, setLightThemePreference: () => {}, setDarkThemePreference: () => {},
  };
  const previousUI = useUIStore.getState();
  const previousDirectory = useDirectoryStore.getState().currentDirectory;
  const previousSession = useSessionUIStore.getState();
  const previousHosts = useZoneHostsStore.getState();
  const previousGuests = useGuestsStore.getState();
  const runtimeKey = getRuntimeKey();
  useDirectoryStore.setState({ currentDirectory: directory });
  useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: { ...previousSession.newSessionDraft, open: false } });
  useUIStore.setState({ contextPanelByDirectory: {}, contextSurfaceZones: {}, contextEditorTreeVisible: false, contextEditorVisible: false });
  useGuestsStore.getState().resetForRuntimeSwitch(runtimeKey);
  useGuestsStore.getState().replaceCatalog([{
    id: 'openchamber-builtin-xuangene', name: 'Xuangene', icon: 'sparkle', entry: 'panel/index.html',
    source: 'bundled', capabilities: { requested: [], granted: [] },
  }], runtimeKey);
  useUIStore.getState().openContextPanelTab(directory, { mode: 'plugin:openchamber-builtin-xuangene' });
  const hostBody = document.createElement('div');
  const headerSlot = document.createElement('div');
  document.body.append(hostBody, headerSlot);
  for (const zone of ['left', 'right', 'bottom'] as const) setZoneBody(zone, document.createElement('div'));
  setZoneBody('right', hostBody);
  setZoneHeaderSlot('right', headerSlot);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <ThemeSystemContext.Provider value={themeContext}>
            <SyncProvider sdk={sdk} directory={directory}><ContextSurfacePanes /></SyncProvider>
          </ThemeSystemContext.Provider>
        </I18nProvider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(hostBody.querySelectorAll('[data-xuangene-stub]')).toHaveLength(1);
    expect(hostBody.querySelector('[data-xuangene-stub]')?.getAttribute('data-xuangene-stub')).toBe('plugin:openchamber-builtin-xuangene');
    expect(hostBody.querySelector('[data-xuangene-stub]')?.getAttribute('data-visible')).toBe('true');
    expect(headerSlot.querySelectorAll('[data-xuangene-stub-toolbar]')).toHaveLength(1);
    expect(hostBody.querySelector('[data-xuangene-stub-toolbar]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    fetchSpy.mockRestore();
    useUIStore.setState(previousUI);
    useDirectoryStore.setState({ currentDirectory: previousDirectory });
    useSessionUIStore.setState(previousSession);
    useZoneHostsStore.setState(previousHosts);
    useGuestsStore.setState(previousGuests);
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
