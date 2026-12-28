import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { XgSidebarGroupId, XgSidebarSection, XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import type { ThemeContextValue } from '@/contexts/theme-system-context';

const ORIGIN = 'https://xuangene.quukk.com';
const REAL_ORIGIN = 'https://www.xuangene.com';
const GROUP_ID = '11111111-1111-4111-8111-11111111111a';
const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

let feedSection: XgSidebarSection | null = null;
let feedListener: (() => void) | null = null;
mock.module('@/lib/guests/xuangene/taskFeed', () => ({
  getXuangeneTasks: () => ({ section: feedSection, pending: 0, revision: 0 }),
  subscribeXuangeneTasks: (listener: () => void) => {
    feedListener = listener;
    return () => {
      if (feedListener === listener) feedListener = null;
    };
  },
}));

const externalOpens: string[] = [];
mock.module('@/lib/url', () => ({
  openExternalUrl: async (url: string) => {
    externalOpens.push(url);
    return true;
  },
}));

mock.module('./PluginPane', () => ({
  PluginPane: ({ mode }: { mode: string }) => React.createElement('div', { 'data-fake-plugin-pane': mode }),
}));

const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { ContextPanelHeaderSlotProvider } = await import('./contextPanelHeaderSlot');
const { XuangeneWorkspacePane } = await import('./XuangeneWorkspacePane');
const {
  XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY,
  resetXuangeneWorkspaceStoreForTests,
  useXuangeneWorkspaceStore,
} = await import('@/lib/guests/xuangene/workspaceStore');
const { useInputStore } = await import('@/sync/input-store');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { notifyPlatformAccountState } = await import('@/lib/platformAccount');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { getDefaultTheme } = await import('@/lib/theme/themes');

type HandoffBody = { origin?: string; returnTo?: string };
type HandoffResponseBody = { status: 'handoff' | 'direct' | 'signed-out'; centralUserId: string | null; origin: string; url: string };

const handoffResponse = (returnTo: string, centralUserId = 'central-user-1', status: HandoffResponseBody['status'] = 'handoff'): HandoffResponseBody => ({
  status,
  centralUserId,
  origin: ORIGIN,
  url: status === 'handoff'
    ? `${ORIGIN}/unihub?seamless_handoff=${'h'.repeat(43)}&returnTo=${encodeURIComponent(returnTo)}`
    : `${ORIGIN}${returnTo}`,
});

const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

const feedTask = (taskId: string, bucket: XgSidebarGroupId): XgSidebarTask => ({
  taskId,
  issueId: null,
  workspaceId: null,
  workspaceName: null,
  title: taskId,
  issueNumber: null,
  sessionId: null,
  directory: null,
  time: null,
  createdAt: null,
  status: null,
  attempt: null,
  projectId: null,
  projectTitle: null,
  runUrl: null,
  bucket,
});

const tasksSection = (groups: Partial<Record<XgSidebarGroupId, string[]>>): XgSidebarSection => {
  const buckets: XgSidebarGroupId[] = ['pending', 'running', 'completed'];
  const built = buckets.map((id) => {
    const ids = groups[id] ?? [];
    return {
      id,
      count: ids.length,
      projects: ids.length === 0
        ? []
        : [{ projectId: null, projectTitle: null, tasks: ids.map((taskId) => feedTask(taskId, id)), directories: [] }],
    };
  });
  return { kind: 'groups', total: built.reduce((sum, group) => sum + group.count, 0), groups: built };
};

const emitFeed = async (section: XgSidebarSection | null) => {
  feedSection = section;
  await act(async () => {
    feedListener?.();
    await wait(15);
  });
};

const makeThemeValue = (theme: 'light' | 'dark'): ThemeContextValue => {
  const currentTheme = getDefaultTheme(theme === 'dark');
  return {
    currentTheme,
    availableThemes: [currentTheme],
    customThemeIds: [],
    setTheme: () => {},
    customThemesLoading: false,
    reloadCustomThemes: async () => {},
    importTheme: async () => currentTheme,
    deleteImportedTheme: async () => {},
    isSystemPreference: false,
    setSystemPreference: () => {},
    themeMode: theme,
    setThemeMode: () => {},
    lightThemeId: currentTheme.metadata.id,
    darkThemeId: currentTheme.metadata.id,
    setLightThemePreference: () => {},
    setDarkThemePreference: () => {},
  };
};

type PaneHarnessOptions = {
  electron?: boolean;
  theme?: 'light' | 'dark';
  originResponse?: () => Response;
  handoffHandler?: (body: HandoffBody, call: number) => Response | Promise<Response>;
  initialSegment?: 'platform';
  staleOrigin?: string;
  serviceStatus?: () => Response | Promise<Response>;
  fastPlatformTimeout?: boolean;
};

async function withPaneHarness(
  options: PaneHarnessOptions,
  run: (ctx: {
    headerSlot: HTMLDivElement;
    container: HTMLDivElement;
    handoffCalls: HandoffBody[];
    fetchUrls: string[];
    rerender: (theme: 'light' | 'dark') => Promise<void>;
  }) => Promise<void>,
) {
  const dom = new Window({ url: 'http://xuangene-pane.test', settings: { disableIframePageLoading: true } });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    Event: dom.Event,
    MessageEvent: dom.MessageEvent,
    MouseEvent: dom.MouseEvent,
    KeyboardEvent: dom.KeyboardEvent,
    Node: dom.Node,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  if (options.electron) {
    window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron' };
  }
  dom.localStorage.clear();
  if (options.initialSegment) {
    dom.localStorage.setItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY, options.initialSegment);
  }
  resetXuangeneWorkspaceStoreForTests();
  if (options.staleOrigin) {
    useXuangeneWorkspaceStore.setState({ platformOrigin: options.staleOrigin });
  }
  externalOpens.length = 0;
  let restoreTimer: (() => void) | null = null;
  if (options.fastPlatformTimeout) {
    const realSetTimeout = dom.setTimeout.bind(dom);
    const timerSpy = spyOn(dom, 'setTimeout');
    timerSpy.mockImplementation((handler, timeout, ...args) => {
      return realSetTimeout(handler, timeout === 20_000 ? 25 : timeout, ...args);
    });
    restoreTimer = () => timerSpy.mockRestore();
  }

  const handoffCalls: HandoffBody[] = [];
  const fetchUrls: string[] = [];
  let currentTheme = options.theme ?? 'light';
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    fetchUrls.push(url);
    if (url.includes('/api/platform-account/xuangene/web-origin')) {
      return options.originResponse ? options.originResponse() : Response.json({ origin: ORIGIN });
    }
    if (url.includes('/api/platform-account/xuangene/web-handoff')) {
      // SAFETY: the component posts `{ origin, returnTo }`; the harness only reads those keys.
      const body = JSON.parse(String(init?.body ?? '{}')) as HandoffBody;
      handoffCalls.push(body);
      const handler = options.handoffHandler;
      if (handler) return handler(body, handoffCalls.length);
      return Response.json({
        ...handoffResponse(body.returnTo ?? '/login'),
        origin: body.origin ?? ORIGIN,
        url: handoffResponse(body.returnTo ?? '/login').url.replace(ORIGIN, body.origin ?? ORIGIN),
      });
    }
    if (url.includes('/api/guests/openchamber-builtin-xuangene/service/status')) {
      return options.serviceStatus ? options.serviceStatus() : Response.json({ status: 'ready' });
    }
    return Response.json({});
  });

  const headerSlot = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(headerSlot, container);
  const root = createRoot(container);
  const render = async (theme: 'light' | 'dark') => {
    currentTheme = theme;
    await act(async () => {
      root.render(
        <I18nProvider>
          <ThemeSystemContext.Provider value={makeThemeValue(theme)}>
            <ContextPanelHeaderSlotProvider value={headerSlot}>
              <XuangeneWorkspacePane mode="plugin:openchamber-builtin-xuangene" visible />
            </ContextPanelHeaderSlotProvider>
          </ThemeSystemContext.Provider>
        </I18nProvider>,
      );
    });
  };

  try {
    await render(currentTheme);
    await act(async () => { await wait(); });
    await run({
      headerSlot,
      container,
      handoffCalls,
      fetchUrls,
      rerender: render,
    });
  } finally {
    await act(async () => root.unmount());
    restoreTimer?.();
    fetchSpy.mockRestore();
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

beforeEach(() => {
  externalOpens.length = 0;
  feedSection = null;
  feedListener = null;
  useInputStore.getState().setPendingInputText(null);
  useInputStore.getState().setPendingSyntheticParts(null);
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
});

afterEach(() => {
  resetXuangeneWorkspaceStoreForTests();
  useInputStore.getState().setPendingInputText(null);
  useInputStore.getState().setPendingSyntheticParts(null);
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
});

test('defaults to the local workbench, renders one header toolbar, and keeps both layers mounted after the first platform visit', async () => {
  let resolveHandoff: ((response: Response) => void) | null = null;
  await withPaneHarness({
    handoffHandler: () => new Promise<Response>((resolve) => { resolveHandoff = resolve; }),
  }, async ({ headerSlot, container, handoffCalls }) => {
    const fakePane = container.querySelector('[data-fake-plugin-pane]');
    expect(fakePane?.getAttribute('data-fake-plugin-pane')).toBe('plugin:openchamber-builtin-xuangene');
    const localLayer = container.querySelector('[data-xuangene-layer="local"]');
    expect(localLayer?.getAttribute('aria-hidden')).toBe('false');
    expect(localLayer?.hasAttribute('inert')).toBe(false);
    expect(localLayer?.className).toContain('z-10');
    expect(localLayer?.className).not.toContain('opacity-0');
    expect(container.querySelector('[data-xuangene-layer="platform"]')).toBeNull();
    expect(headerSlot.querySelectorAll('[data-xuangene-toolbar]')).toHaveLength(1);
    expect(container.querySelector('[data-xuangene-toolbar]')).toBeNull();

    const tablist = headerSlot.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();
    const tabs = Array.from(tablist!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[0]?.getAttribute('aria-controls')).toBe(localLayer?.id);
    expect(tabs[0]?.querySelector('[data-xuangene-daemon-status]')?.getAttribute('data-xuangene-daemon-status')).toBe('ready');
    expect(headerSlot.querySelector('[data-xuangene-platform-actions]')).toBeNull();
    const brandMark = headerSlot.querySelector('[data-xuangene-brand-mark]');
    expect(brandMark?.className).toContain('bg-[#C45634]');
    expect(brandMark?.className).not.toContain('bg-gradient-to-br');
    expect(headerSlot.querySelector('[data-xuangene-brand-title]')?.textContent?.trim()).toBeTruthy();
    expect(headerSlot.querySelector('[data-xuangene-brand-title]')?.className).toContain('@min-[308px]/xuangene-toolbar:inline');

    await act(async () => {
      tabs[1]?.click();
      await wait(15);
    });
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    expect(localStorage.getItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY)).toBe('platform');
    expect(handoffCalls).toEqual([{ origin: ORIGIN, returnTo: '/login' }]);
    const platformLayer = container.querySelector('[data-xuangene-layer="platform"]');
    expect(platformLayer).not.toBeNull();
    expect(container.querySelector('[data-xuangene-loading]')).not.toBeNull();
    expect(container.querySelector('[data-xuangene-loading]')?.getAttribute('role')).toBe('status');
    expect(headerSlot.querySelector('[data-xuangene-platform-actions]')).not.toBeNull();

    expect(localLayer?.getAttribute('aria-hidden')).toBe('true');
    expect(localLayer?.hasAttribute('inert')).toBe(true);
    expect(localLayer?.className).toContain('z-0');
    expect(localLayer?.className).toContain('opacity-0');
    expect(localLayer?.className).toContain('pointer-events-none');
    expect(localLayer?.className).not.toContain('invisible');
    expect(platformLayer?.className).toContain('z-10');
    expect(platformLayer?.className).not.toContain('opacity-0');
    expect(container.querySelector('[data-fake-plugin-pane]')).toBe(fakePane);

    await act(async () => {
      resolveHandoff?.(Response.json(handoffResponse('/login')));
      await wait();
    });
    expect(container.querySelector('[data-xuangene-loading]')).toBeNull();
    const iframe = container.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('src')).toContain(`${ORIGIN}/unihub?seamless_handoff=`);
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-same-origin allow-popups');
    expect(iframe?.getAttribute('title')).toBeTruthy();

    const tabsAfter = Array.from(headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    await act(async () => {
      tabsAfter[0]?.click();
      await wait(15);
    });
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.hasAttribute('inert')).toBe(true);
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.className).toContain('opacity-0');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.className).toContain('z-0');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.className).not.toContain('invisible');
    expect(container.querySelector('[data-xuangene-layer="local"]')?.className).toContain('z-10');
    expect(container.querySelector('iframe')).toBe(iframe);
    expect(container.querySelector('[data-fake-plugin-pane]')).toBe(fakePane);

    await act(async () => {
      tabsAfter[1]?.click();
      await wait(15);
    });
    expect(handoffCalls).toHaveLength(1);
    expect(container.querySelector('iframe')).toBe(iframe);
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.getAttribute('aria-hidden')).toBe('false');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.className).toContain('z-10');
    expect(container.querySelector('[data-xuangene-layer="local"]')?.className).toContain('opacity-0');
  });
});

test('a queued platform work URL mints its handoff with that returnTo and preferLocal returns to local without unmounting the platform', async () => {
  await withPaneHarness({}, async ({ container, handoffCalls }) => {
    await act(async () => {
      useXuangeneWorkspaceStore.getState().requestPlatformUrl(`${ORIGIN}/wf/7?tab=runs&run=2`);
      await wait(50);
    });
    expect(handoffCalls).toEqual([{ origin: ORIGIN, returnTo: '/wf/7?tab=runs&run=2' }]);
    const iframe = container.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toContain(`returnTo=${encodeURIComponent('/wf/7?tab=runs&run=2')}`);

    await act(async () => {
      useXuangeneWorkspaceStore.getState().preferLocal();
      await wait(20);
    });
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');
    expect(container.querySelector('[data-xuangene-layer="local"]')?.getAttribute('aria-hidden')).toBe('false');
    expect(container.querySelector('[data-xuangene-layer="platform"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('iframe')).toBe(iframe);
    expect(handoffCalls).toHaveLength(1);
  });
});

test('supports roving tabs with arrow keys and hides the local layer after blurring it', async () => {
  await withPaneHarness({}, async ({ headerSlot, container }) => {
    const tablist = headerSlot.querySelector<HTMLElement>('[role="tablist"]')!;
    const localPane = container.querySelector<HTMLElement>('[data-fake-plugin-pane]')!;
    localPane.tabIndex = 0;
    localPane.focus();
    expect(document.activeElement).toBe(localPane);

    await act(async () => {
      tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await wait();
    });
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    const tabs = Array.from(headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.tabIndex).toBe(0);
    expect(tabs[0]?.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(tabs[1]);
    expect(document.activeElement).not.toBe(localPane);
  });
});

test('shows the fallback notice when handoff fails, retries with a fresh mint, and opens the browser with a fresh code', async () => {
  let stage = 0;
  await withPaneHarness({
    handoffHandler: async (body) => {
      stage += 1;
      if (stage === 1) return new Response(null, { status: 404 });
      return Response.json(handoffResponse(body.returnTo ?? '/login'));
    },
  }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/login`);
    const notice = container.querySelector('[data-xuangene-handoff-notice]');
    expect(notice).not.toBeNull();
    expect(notice?.getAttribute('role')).toBe('status');

    const retryButton = Array.from(notice!.querySelectorAll('button'))
      .find((button) => !button.getAttribute('aria-label'));
    expect(retryButton).toBeDefined();
    await act(async () => {
      retryButton?.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(2);
    expect(container.querySelector('[data-xuangene-handoff-notice]')).toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain('seamless_handoff=');

    const externalButton = headerSlot.querySelector<HTMLButtonElement>('[data-action="external"]')!;
    const before = externalOpens.length;
    await act(async () => {
      externalButton.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(3);
    expect(externalOpens.length).toBe(before + 1);
    expect(externalOpens.at(-1)).toContain('seamless_handoff=');
    expect(handoffCalls[2]?.returnTo).toBe('/login');
  });
});

test('clears the embedded platform session on sign-out and re-handshakes on account switch', async () => {
  let user = 1;
  await withPaneHarness({
    handoffHandler: async (body) => Response.json(handoffResponse(body.returnTo ?? '/login', `central-user-${user}`)),
  }, async ({ container, handoffCalls }) => {
    useXuangeneWorkspaceStore.getState().setSegment('platform');
    await act(async () => { await wait(40); });
    expect(handoffCalls).toHaveLength(1);
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain('seamless_handoff=');

    user = 2;
    await act(async () => {
      notifyPlatformAccountState({
        status: 'signed-in',
        deviceAccount: true,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        user: { id: 'central-user-2', name: 'Second', email: 'second@example.test' },
      }, getRuntimeKey());
      await wait(15);
    });
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/unihub?logout=1`);
    const logoutFrame = container.querySelector('iframe')!;
    await act(async () => {
      logoutFrame.dispatchEvent(new Event('load'));
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(2);
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain('seamless_handoff=');
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain(`${ORIGIN}/unihub?`);

    await act(async () => {
      notifyPlatformAccountState({ status: 'signed-out' }, getRuntimeKey());
      await wait(15);
    });
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/unihub?logout=1`);

    user = 3;
    await act(async () => {
      notifyPlatformAccountState({
        status: 'signed-in',
        deviceAccount: true,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        user: { id: 'central-user-3', name: 'Third', email: 'third@example.test' },
      }, getRuntimeKey());
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(3);
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain('seamless_handoff=');
  });
});

test('iframe login navigation triggers a cooled auto retry and the theme bridge posts on load and theme change', async () => {
  await withPaneHarness({}, async ({ headerSlot, container, handoffCalls, rerender }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    const iframe = container.querySelector('iframe')!;
    const themeMessages: Array<{ message: { type?: string; theme?: string }; target: string }> = [];
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: (message: { type?: string; theme?: string }, target: string) => themeMessages.push({ message, target }) },
    });
    await act(async () => {
      iframe.dispatchEvent(new Event('load'));
      await wait();
    });
    expect(themeMessages.at(-1)).toEqual({ message: { type: 'xuangene:theme', theme: 'light' }, target: ORIGIN });

    await rerender('dark');
    await act(async () => { await wait(); });
    expect(themeMessages.at(-1)).toEqual({ message: { type: 'xuangene:theme', theme: 'dark' }, target: ORIGIN });

    const source = iframe.contentWindow;
    const dispatchNavigate = async (pathname: string) => {
      const event = new MessageEvent('message', {
        data: { type: 'xuangene:navigate', pathname, search: '' },
        origin: ORIGIN,
        source,
      });
      await act(async () => {
        window.dispatchEvent(event);
        await wait(30);
      });
    };
    await dispatchNavigate('/login');
    expect(handoffCalls).toHaveLength(1);
    await act(async () => { await wait(8200); });
    expect(handoffCalls).toHaveLength(2);
    expect(handoffCalls[1]?.returnTo).toBe('/login');
    // Second /login after the grace is still blocked by the auto cooldown.
    await dispatchNavigate('/login');
    await act(async () => { await wait(8200); });
    expect(handoffCalls).toHaveLength(2);
  });
}, 30_000);

test('Electron waits out the login grace and cancels the retry when the workspace redirect arrives', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    const webview = container.querySelector<HTMLElement>('webview')!;
    const navigate = async (url: string) => {
      const event = new Event('did-navigate');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };

    await navigate(`${ORIGIN}/unihub?seamless_handoff=${'h'.repeat(43)}&returnTo=%2Flogin`);
    await navigate(`${ORIGIN}/login`);
    await navigate(`${ORIGIN}/workspace/projects`);
    await act(async () => { await wait(8200); });
    expect(handoffCalls).toHaveLength(1);

    await navigate(`${ORIGIN}/login`);
    await act(async () => { await wait(8200); });
    expect(handoffCalls).toHaveLength(2);
    expect(handoffCalls[1]?.returnTo).toBe('/login');
  });
}, 30_000);

test('Electron renders a webview, pushes the host theme on load, and uses the fallback default on an opaque origin failure', async () => {
  await withPaneHarness({ electron: true, theme: 'dark' }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    expect(webview.getAttribute('partition')).toBe('persist:openchamber-browser');
    expect(webview.getAttribute('title')).toBeTruthy();
    expect(webview.getAttribute('style') ?? '').toContain('background-color');
    const themeCalls: string[] = [];
    Object.assign(webview, {
      executeJavaScript: async (code: string) => { themeCalls.push(code); return true; },
    });
    await act(async () => {
      webview.dispatchEvent(new Event('dom-ready'));
      webview.dispatchEvent(new Event('did-finish-load'));
      await wait();
    });
    expect(themeCalls).toContain('window.__xuangeneEmbedBridge?.setTheme("dark")');
    expect(themeCalls).toContain('window.__openchamberHost = "electron"');
    expect(webview.getAttribute('src')).toContain('seamless_handoff=');
    expect(headerSlot.querySelector('[data-action="back"]')).not.toBeNull();
  });
});

test('origin fallback uses the product default when the server does not answer', async () => {
  await withPaneHarness({
    originResponse: () => new Response(null, { status: 404 }),
  }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls[0]?.origin).toBe(REAL_ORIGIN);
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain(`${REAL_ORIGIN}/unihub?seamless_handoff=`);
  });
});

test('an initial signed-out handoff clears the embedded platform session and suppresses automatic login retries', async () => {
  await withPaneHarness({
    handoffHandler: () => Response.json({
      status: 'signed-out',
      centralUserId: null,
      origin: ORIGIN,
      url: `${ORIGIN}/login`,
    }),
  }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    const iframe = container.querySelector<HTMLIFrameElement>('iframe')!;
    expect(iframe.getAttribute('src')).toBe(`${ORIGIN}/unihub?logout=1`);

    const source = iframe.contentWindow;
    await act(async () => {
      iframe.dispatchEvent(new Event('load'));
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'xuangene:navigate', pathname: '/login', search: '' },
        origin: ORIGIN,
        source,
      }));
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);

    const retry = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-xuangene-handoff-notice] button'))
      .find((button) => !button.getAttribute('aria-label'))!;
    await act(async () => {
      retry.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(2);
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/unihub?logout=1`);
  });
});

test('initial handshake ignores a stale cached origin and waits for the current runtime origin', async () => {
  await withPaneHarness({
    initialSegment: 'platform',
    staleOrigin: 'http://192.168.3.14:3000',
  }, async ({ container, handoffCalls, fetchUrls }) => {
    await act(async () => { await wait(40); });
    expect(fetchUrls.some((url) => url.includes('/api/platform-account/xuangene/web-origin'))).toBe(true);
    expect(handoffCalls).toEqual([{ origin: ORIGIN, returnTo: '/login' }]);
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain(`${ORIGIN}/unihub?seamless_handoff=`);
  });
});

test('a webview that finishes loading after the timeout clears the failure overlay', async () => {
  await withPaneHarness({ electron: true, fastPlatformTimeout: true }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(40);
    });
    expect(handoffCalls).toHaveLength(1);
    const webview = container.querySelector<HTMLElement>('webview')!;
    expect(webview).not.toBeNull();
    await act(async () => {
      webview.dispatchEvent(new Event('did-start-loading'));
    });
    await act(async () => { await wait(60); });
    expect(container.querySelector('[data-xuangene-failed]')).not.toBeNull();
    await act(async () => {
      webview.dispatchEvent(new Event('did-finish-load'));
    });
    await act(async () => { await wait(15); });
    expect(container.querySelector('[data-xuangene-failed]')).toBeNull();
    await act(async () => {
      webview.dispatchEvent(new Event('did-stop-loading'));
    });
    await act(async () => { await wait(15); });
    expect(container.querySelector('[data-xuangene-failed]')).toBeNull();
  });
});

test('a new pending task switches platform to local once, while baseline, same ids, and running/completed do not', async () => {
  feedSection = tasksSection({ pending: ['a'] });
  await withPaneHarness({ initialSegment: 'platform' }, async () => {
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    await emitFeed(tasksSection({ pending: ['a'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');

    await emitFeed(tasksSection({ pending: ['a', 'b'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');

    await act(async () => {
      useXuangeneWorkspaceStore.getState().setSegment('platform');
      await wait(15);
    });
    await emitFeed(tasksSection({ pending: ['a', 'b'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');

    await emitFeed(tasksSection({ pending: ['a', 'b'], running: ['r1'], completed: ['c1'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');

    // A task moved from running back to pending is a new pending task.
    await emitFeed(tasksSection({ pending: ['a', 'b', 'r1'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');

    // A message section resets the baseline; the next list only baselines again.
    await act(async () => {
      useXuangeneWorkspaceStore.getState().setSegment('platform');
      await wait(15);
    });
    await emitFeed({ kind: 'message', total: 0, messageId: 'unreachable' });
    await emitFeed(tasksSection({ pending: ['a', 'b', 'r1'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');

    // A successful empty list preserves an empty baseline so the next pending arrival switches to local.
    await emitFeed({ kind: 'message', total: 0, messageId: 'empty' });
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    await emitFeed(tasksSection({ pending: ['first-after-empty'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');
  });
});

test('a new pending task while already local does not switch when the user later returns to platform', async () => {
  feedSection = tasksSection({ pending: ['a'] });
  await withPaneHarness({}, async () => {
    await emitFeed(tasksSection({ pending: ['a', 'b'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');

    await act(async () => {
      useXuangeneWorkspaceStore.getState().setSegment('platform');
      await wait(15);
    });
    await emitFeed(tasksSection({ pending: ['a', 'b'] }));
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
  });
});

test('daemon status reads as checking before the first status response arrives', async () => {
  await withPaneHarness({
    serviceStatus: () => new Promise<Response>(() => {}),
  }, async ({ headerSlot }) => {
    const title = headerSlot.querySelector('[role="tab"]')?.getAttribute('title') ?? '';
    expect(title.includes('Checking Xuangene daemon') || title.includes('正在检查璇玑 daemon')).toBe(true);
    expect(title.includes('stopped') || title.includes('已停止')).toBe(false);
  });
});

test('Web iframe mention postMessage from the platform origin inserts into the origin session composer', async () => {
  await withPaneHarness({}, async ({ headerSlot, container }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const iframe = container.querySelector('iframe')!;
    expect(iframe).not.toBeNull();
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: () => {} },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({ sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null });
    useSessionUIStore.setState({ currentSessionId: 'ses_other' });
    const switchSpy = spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation((id, directoryHint) => {
      useSessionUIStore.setState({ currentSessionId: id, currentSessionDirectory: directoryHint ?? null });
    });

    try {
      const send = async (data: { type: string; nodeId?: string; nodeName?: string }, origin = ORIGIN, source: MessageEventSource | null = iframe.contentWindow) => {
        await act(async () => {
          window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
          await wait(15);
        });
      };

      await send({ type: 'xuangene:mention', nodeId: 'node-1', nodeName: '研发工程师' });
      expect(switchSpy).toHaveBeenCalledTimes(1);
      expect(useSessionUIStore.getState().currentSessionId).toBe('ses_origin');
      expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
      expect(useInputStore.getState().pendingInputMode).toBe('append-inline');
      expect(useInputStore.getState().pendingInputTarget).toBeNull();
      expect(useInputStore.getState().getPendingSyntheticParts(null)?.[0]?.text).toContain('agentId=node-1');

      // Invalid payload, wrong origin and wrong source are all ignored.
      for (const [data, origin, source] of [
        [{ type: 'xuangene:mention', nodeId: 'node-1', nodeName: 'a.b' }, ORIGIN, iframe.contentWindow],
        [{ type: 'xuangene:mention', nodeId: 'node-1', nodeName: '另一人' }, 'https://evil.example', iframe.contentWindow],
        [{ type: 'xuangene:mention', nodeId: 'node-1', nodeName: '另一人' }, ORIGIN, null],
      ] as const) {
        await send(data, origin, source);
      }
      // Still the first insertion (nothing new queued on top after consumption).
      expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
      expect(switchSpy).toHaveBeenCalledTimes(1);
    } finally {
      switchSpy.mockRestore();
    }
  });
});

test('Web iframe project_group mention postMessage inserts the target and group hint, and missing old node fields stay ignored', async () => {
  await withPaneHarness({}, async ({ headerSlot, container }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const iframe = container.querySelector('iframe')!;
    expect(iframe).not.toBeNull();
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: () => {} },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin',
      directory: '/repo/origin',
      issueId: null,
      workspaceId: null,
      taskId: null,
      projectGroup: { groupId: GROUP_ID, memberId: 'mem-self', workspaceId: WS_ID },
    });
    useSessionUIStore.setState({ currentSessionId: 'ses_other' });
    const switchSpy = spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation((id, directoryHint) => {
      useSessionUIStore.setState({ currentSessionId: id, currentSessionDirectory: directoryHint ?? null });
    });

    try {
      type MentionMessage = {
        type: string;
        kind?: string;
        nodeId?: string;
        nodeName?: string;
        groupId?: string;
        memberId?: string;
        memberName?: string;
        workspaceId?: string;
      };
      const send = async (data: MentionMessage) => {
        await act(async () => {
          window.dispatchEvent(new MessageEvent('message', { data, origin: ORIGIN, source: iframe.contentWindow }));
          await wait(15);
        });
      };

      await send({
        type: 'xuangene:mention',
        kind: 'project_group',
        groupId: GROUP_ID,
        memberId: 'mem-other',
        memberName: '开发工程师',
        workspaceId: WS_ID,
      });
      expect(switchSpy).toHaveBeenCalledTimes(1);
      expect(useSessionUIStore.getState().currentSessionId).toBe('ses_origin');
      expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
      expect(useInputStore.getState().pendingInputMode).toBe('append-inline');
      expect(useInputStore.getState().pendingInputTarget).toBeNull();
      const hint = useInputStore.getState().getPendingSyntheticParts(null)?.[0]?.text ?? '';
      expect(hint).toContain('本条用户消息中出现 @开发工程师 时');
      expect(hint).toContain('若 @ 的是你自己，直接在本会话回答即可，不要发协作消息。');
      expect(hint).toContain(`若当前会话不是项目组 ${GROUP_ID} 的成员会话，忽略这条 @ 指令。`);

      // Old schema branch still requires nodeId/nodeName, and mismatched group payloads are ignored.
      useInputStore.getState().setPendingInputText(null);
      useInputStore.getState().setPendingSyntheticParts(null);
      await send({ type: 'xuangene:mention' });
      await send({
        type: 'xuangene:mention',
        kind: 'project_group',
        groupId: GROUP_ID,
        memberId: 'mem-other',
        memberName: '开发工程师',
        workspaceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      });
      expect(useInputStore.getState().pendingInputText).toBeNull();
      expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toEqual([]);
      expect(switchSpy).toHaveBeenCalledTimes(1);
    } finally {
      switchSpy.mockRestore();
    }
  });
});

test('Electron project_group mention hash inserts once, clears the hash in-page and keeps activeUrl clean', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    const scripts: string[] = [];
    Object.assign(webview, {
      executeJavaScript: async (code: string) => {
        scripts.push(code);
        return true;
      },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId: 'ses_origin',
      directory: '/repo/origin',
      issueId: null,
      workspaceId: null,
      taskId: null,
      projectGroup: { groupId: GROUP_ID, memberId: 'mem-self', workspaceId: WS_ID },
    });
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });

    const cleanUrl = `${ORIGIN}/kf-group-collab?groupId=${GROUP_ID}&memberId=mem-other&workspaceId=${WS_ID}`;
    const hashUrl = `${cleanUrl}#xuangene-mention?kind=project_group&groupId=${GROUP_ID}&memberId=mem-other&memberName=${encodeURIComponent('开发工程师')}&workspaceId=${WS_ID}`;
    const dispatchInPage = async (url: string) => {
      const event = new Event('did-navigate-in-page');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };

    await dispatchInPage(hashUrl);
    expect(useInputStore.getState().pendingInputText).toBe('@开发工程师 ');
    expect(useInputStore.getState().getPendingSyntheticParts(null)?.[0]?.text).toContain(`若当前会话不是项目组 ${GROUP_ID} 的成员会话`);
    expect(scripts).toContain('history.replaceState(null, "", location.pathname + location.search)');

    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);
    await dispatchInPage(cleanUrl);
    expect(useInputStore.getState().pendingInputText).toBeNull();

    const reloadButton = headerSlot.querySelector<HTMLButtonElement>('[data-action="reload"]')!;
    await act(async () => {
      reloadButton.click();
      await wait(40);
    });
    expect(handoffCalls.at(-1)?.returnTo).toBe(`/kf-group-collab?groupId=${GROUP_ID}&memberId=mem-other&workspaceId=${WS_ID}`);
  });
});

test('Electron mention hash navigations insert once, clear the hash in-page and keep activeUrl clean', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    const scripts: string[] = [];
    Object.assign(webview, {
      executeJavaScript: async (code: string) => {
        scripts.push(code);
        return true;
      },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({ sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null });
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });

    const hashUrl = `${ORIGIN}/kf-collab?issueId=i1&workspaceId=w1#xuangene-mention?nodeId=node-1&nodeName=${encodeURIComponent('研发工程师')}`;
    const dispatchInPage = async (url: string) => {
      const event = new Event('did-navigate-in-page');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };

    await dispatchInPage(hashUrl);
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
    expect(scripts).toContain('history.replaceState(null, "", location.pathname + location.search)');

    // Consuming the first insertion and re-visiting the cleaned URL must not insert again.
    useInputStore.getState().setPendingInputText(null);
    await dispatchInPage(`${ORIGIN}/kf-collab?issueId=i1&workspaceId=w1`);
    expect(useInputStore.getState().pendingInputText).toBeNull();

    // Manual reload hands activeUrlRef to handoff as returnTo: the mention hash must be gone.
    const reloadButton = headerSlot.querySelector<HTMLButtonElement>('[data-action="reload"]')!;
    await act(async () => {
      reloadButton.click();
      await wait(40);
    });
    expect(handoffCalls.at(-1)?.returnTo).toBe('/kf-collab?issueId=i1&workspaceId=w1');
  });
});

test('Electron duplicate mention hash events insert once and clear the hash once', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container, handoffCalls }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    const scripts: string[] = [];
    const cleanUrl = `${ORIGIN}/kf-collab?issueId=i1&workspaceId=w1`;
    const hashUrl = `${cleanUrl}#xuangene-mention?nodeId=node-1&nodeName=${encodeURIComponent('研发工程师')}`;
    let currentUrl = hashUrl;
    Object.assign(webview, {
      getURL: () => currentUrl,
      getTitle: () => 'xuangene',
      canGoBack: () => false,
      canGoForward: () => false,
      executeJavaScript: async (code: string) => {
        scripts.push(code);
        return true;
      },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({ sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null });
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });

    const dispatchInPage = async (url: string) => {
      const event = new Event('did-navigate-in-page');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };
    const dispatchStopLoading = async () => {
      await act(async () => {
        webview.dispatchEvent(new Event('did-stop-loading'));
        await wait(20);
      });
    };

    // did-navigate-in-page and did-stop-loading both see the same hash URL while the guest is busy.
    await dispatchInPage(hashUrl);
    await dispatchStopLoading();
    await dispatchInPage(hashUrl);
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toHaveLength(1);
    expect(scripts.filter((code) => code === 'history.replaceState(null, "", location.pathname + location.search)')).toHaveLength(1);

    // Manual reload hands activeUrlRef to handoff as returnTo: the mention hash must be gone.
    currentUrl = cleanUrl;
    const reloadButton = headerSlot.querySelector<HTMLButtonElement>('[data-action="reload"]')!;
    await act(async () => {
      reloadButton.click();
      await wait(40);
    });
    expect(handoffCalls.at(-1)?.returnTo).toBe('/kf-collab?issueId=i1&workspaceId=w1');
  });
});

test('Electron mention hash inserts again after a clean URL resets the guard', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    const scripts: string[] = [];
    const cleanUrl = `${ORIGIN}/kf-collab?issueId=i1&workspaceId=w1`;
    const hashUrl = `${cleanUrl}#xuangene-mention?nodeId=node-1&nodeName=${encodeURIComponent('研发工程师')}`;
    const currentUrl = cleanUrl;
    Object.assign(webview, {
      getURL: () => currentUrl,
      getTitle: () => 'xuangene',
      canGoBack: () => false,
      canGoForward: () => false,
      executeJavaScript: async (code: string) => {
        scripts.push(code);
        return true;
      },
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({ sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null });
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });

    const dispatchInPage = async (url: string) => {
      const event = new Event('did-navigate-in-page');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };

    await dispatchInPage(hashUrl);
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
    await dispatchInPage(cleanUrl);
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);

    await dispatchInPage(hashUrl);
    expect(useInputStore.getState().pendingInputText).toBe('@研发工程师 ');
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toHaveLength(1);
    expect(scripts.filter((code) => code === 'history.replaceState(null, "", location.pathname + location.search)')).toHaveLength(2);
  });
});

test('Electron different mention hashes insert separately after a clean URL', async () => {
  await withPaneHarness({ electron: true }, async ({ headerSlot, container }) => {
    const platformTab = headerSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    await act(async () => {
      platformTab.click();
      await wait(60);
    });
    const webview = container.querySelector('webview')!;
    expect(webview).not.toBeNull();
    Object.assign(webview, {
      executeJavaScript: async () => true,
    });

    useXuangeneWorkspaceStore.getState().setCollabOrigin({ sessionId: 'ses_origin', directory: '/repo/origin', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1', projectGroup: null });
    useSessionUIStore.setState({ currentSessionId: 'ses_origin' });

    const cleanUrl = `${ORIGIN}/kf-collab?issueId=i1&workspaceId=w1`;
    const hashA = `${cleanUrl}#xuangene-mention?nodeId=node-1&nodeName=${encodeURIComponent('前端工程师')}`;
    const hashB = `${cleanUrl}#xuangene-mention?nodeId=node-2&nodeName=${encodeURIComponent('后端工程师')}`;
    const dispatchInPage = async (url: string) => {
      const event = new Event('did-navigate-in-page');
      Object.assign(event, { url });
      await act(async () => {
        webview.dispatchEvent(event);
        await wait(20);
      });
    };

    await dispatchInPage(hashA);
    expect(useInputStore.getState().pendingInputText).toBe('@前端工程师 ');
    await dispatchInPage(cleanUrl);
    useInputStore.getState().setPendingInputText(null);
    useInputStore.getState().setPendingSyntheticParts(null);

    await dispatchInPage(hashB);
    expect(useInputStore.getState().pendingInputText).toBe('@后端工程师 ');
    expect(useInputStore.getState().getPendingSyntheticParts(null) ?? []).toHaveLength(1);
  });
});
