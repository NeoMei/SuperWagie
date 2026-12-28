import { expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { z } from 'zod';

import { I18nProvider } from '@/lib/i18n';
import { notifyPlatformAccountState } from '@/lib/platformAccount';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useInputStore } from '@/sync/input-store';
import { ContextPanelHeaderSlotProvider } from './contextPanelHeaderSlot';
import { AgentWikiWorkspacePane } from './AgentWikiWorkspacePane';

const stringBodySchema = z.string();
const handoffMockReqSchema = z.object({
  returnTo: z.string().optional(),
});
const serviceProxyReqSchema = z.object({
  method: z.string().optional(),
  path: z.string().optional(),
});

async function withDomHarness(
  options: {
    electron?: boolean;
    initialStorage?: Record<string, string>;
    handoffPayload?: {
      status: 'handoff' | 'direct' | 'signed-out';
      centralUserId: string | null;
      url?: string;
      reason?: 'legacy_password_required' | 'environment_mismatch';
      diagnostic?: {
        httpStatus?: number;
        code?: string;
        requestId?: string;
        authorityOrigin?: string;
        targetOrigin?: string;
      };
    };
  },
  run: (ctx: { headerSlot: HTMLDivElement; container: HTMLDivElement; requests: Array<{ url: string; body: string }> }) => Promise<void>,
) {
  const dom = new Window({ url: 'http://agentwiki-pane.test', settings: { disableIframePageLoading: true } });
  for (const [k, v] of Object.entries(options.initialStorage ?? {})) {
    dom.localStorage.setItem(k, v);
  }
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    Event: dom.Event,
    MouseEvent: dom.MouseEvent,
    KeyboardEvent: dom.KeyboardEvent,
    Node: dom.Node,
    HTMLElement: dom.HTMLElement,
    MessageEvent: dom.MessageEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  if (options.electron) {
    window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron' };
  }

  const requests: Array<{ url: string; body: string }> = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const parsedBody = stringBodySchema.safeParse(init?.body);
    const body = parsedBody.success ? parsedBody.data : '';
    requests.push({ url, body });

    if (url.includes('/api/platform-account/agentwiki/web-handoff')) {
      const parsedReq = body ? handoffMockReqSchema.safeParse(JSON.parse(body)) : null;
      const returnTo = parsedReq?.success && parsedReq.data.returnTo ? parsedReq.data.returnTo : '/dashboard';
      if (options.handoffPayload) {
        return Response.json({
          ...options.handoffPayload,
          url: options.handoffPayload.url ?? `https://agentwiki.quukk.com${returnTo}`,
        });
      }
      return Response.json({
        status: 'handoff',
        centralUserId: 'central-user-1',
        url: `https://agentwiki.quukk.com/unihub?seamless_handoff=${'h'.repeat(43)}&returnTo=${encodeURIComponent(returnTo)}`,
      });
    }

    if (url.includes('/api/guests/openchamber-builtin-agentwiki/service/request')) {
      const parsedServiceReq = body ? serviceProxyReqSchema.safeParse(JSON.parse(body)) : null;
      const reqPath = parsedServiceReq?.success ? parsedServiceReq.data.path : '';
      if (reqPath === '/status') {
        return Response.json({
          status: 200,
          body: JSON.stringify({
            connected: false,
            defaultServerUrl: 'https://agentwiki.quukk.com/api',
            agentWikiHome: '/Users/test',
            connection: null,
            runtime: { installed: true, version: '0.13.8' },
            recommendedCommand: null,
          }),
        });
      }
      if (reqPath === '/onboard/start') {
        return Response.json({
          status: 200,
          body: JSON.stringify({
            sessionId: 'sess-1',
            serverBaseUrl: 'https://agentwiki.quukk.com/api',
            stage: 'authorization',
            authorizationUrl: 'https://agentwiki.quukk.com/onboard/device?user_code=ABCD-1234',
            userCode: 'ABCD-1234',
          }),
        });
      }
    }

    if (url.includes('/api/guests/openchamber-builtin-agentwiki/request')) {
      return Response.json({
        status: 200,
        body: JSON.stringify({
          registered: false,
          disabled: false,
          ownedByAgentWiki: false,
          conflict: false,
        }),
      });
    }

    return Response.json({});
  });

  const previousPendingIssue = useInputStore.getState().pendingGuestIssue;
  useInputStore.setState({ pendingGuestIssue: null });

  const headerSlot = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(headerSlot, container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <ContextPanelHeaderSlotProvider value={headerSlot}>
            <AgentWikiWorkspacePane directory="/synthetic/project" visible />
          </ContextPanelHeaderSlotProvider>
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await run({ headerSlot, container, requests });
  } finally {
    await act(async () => root.unmount());
    fetchSpy.mockRestore();
    useInputStore.setState({ pendingGuestIssue: previousPendingIssue });
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('renders native AgentWiki webview with UniHub handoff URL and portals controls into the 40px panel header', async () => {
  await withDomHarness({ electron: true }, async ({ headerSlot, container }) => {
    const webview = container.querySelector('webview');
    expect(webview).not.toBeNull();
    expect(webview?.getAttribute('partition')).toBe('persist:openchamber-browser');
    expect(webview?.getAttribute('src')).toContain('https://agentwiki.quukk.com/unihub?seamless_handoff=');

    // Header controls are portalled into the ContextPanel header slot, leaving zero duplicate chrome in container
    expect(headerSlot.querySelector('[data-context-panel-toolbar]')).not.toBeNull();
    expect(container.querySelector('[data-context-panel-toolbar]')).toBeNull();
    expect(['天枢工作台', 'AgentWiki']).toContain(
      headerSlot.querySelector('.typography-ui-label')?.textContent?.trim(),
    );

    // Attach current page to chat via executeJavaScript snapshot
    const loadedUrls: string[] = [];
    Object.assign(webview!, {
      loadURL: (url: string) => { loadedUrls.push(url); },
      executeJavaScript: async () => ({
        url: 'https://agentwiki.quukk.com/pages/page_42',
        title: '修复缺陷 - 天枢 · AgentWiki',
        pageId: 'page_42',
        spaceId: 'space_9',
        content: '| 缺陷编号 | 状态 |\n| --- | --- |\n| BUG-01 | 已修复 |',
      }),
    });

    const buttons = Array.from(headerSlot.querySelectorAll('button'));
    const attachButton = buttons.find((b) => b.textContent?.includes('引用到对话') || b.textContent?.includes('Attach'));
    expect(attachButton).toBeDefined();

    await act(async () => {
      attachButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const attached = useInputStore.getState().pendingGuestIssue;
    expect(attached).not.toBeNull();
    expect(attached?.title).toBe('修复缺陷');
    expect(attached?.url).toBe('https://agentwiki.quukk.com/pages/page_42');
    expect(attached?.text).toContain('| 缺陷编号 | 状态 |');

    // Open MCP popover and start in-panel device authorization
    const mcpButton = buttons.find((b) => b.textContent?.includes('MCP'));
    expect(mcpButton).toBeDefined();
    await act(async () => {
      mcpButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const authBtn = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('一键授权') || b.textContent?.includes('Authorize'),
    );
    expect(authBtn).toBeDefined();

    await act(async () => {
      authBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(loadedUrls).toContain('https://agentwiki.quukk.com/onboard/device?user_code=ABCD-1234');

    // Switching SuperWagie UniHub user triggers a fresh handoff navigation
    await act(async () => {
      notifyPlatformAccountState({
        status: 'signed-in',
        deviceAccount: true,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        user: { id: 'central-user-2', name: 'Second User', email: 'second@example.com' },
      }, getRuntimeKey());
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(loadedUrls.some((u) => u.includes('seamless_handoff='))).toBe(true);
  });
});

test('falls back to iframe on non-Electron web hosts', async () => {
  await withDomHarness({ electron: false }, async ({ container }) => {
    expect(container.querySelector('webview')).toBeNull();
    const iframe = container.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('src')).toContain('https://agentwiki.quukk.com/unihub?seamless_handoff=');
  });
});

test('recovers AgentWiki login on reload after an initial direct fallback without locking synced user', async () => {
  await withDomHarness({ electron: true }, async ({ headerSlot, container }) => {
    const webview = container.querySelector('webview');
    expect(webview).not.toBeNull();

    const loadedUrls: string[] = [];
    const reloadCalls: number[] = [];
    Object.assign(webview!, {
      loadURL: (url: string) => { loadedUrls.push(url); },
      reload: () => { reloadCalls.push(1); },
      getURL: () => 'https://agentwiki.quukk.com/?intent=workspace#login',
    });

    // Simulate landing on AgentWiki login page, then user clicking Reload in toolbar
    const buttons = Array.from(headerSlot.querySelectorAll('button'));
    const reloadButton = buttons.find((b) => b.getAttribute('title') === '刷新' || b.getAttribute('title') === 'Reload');
    expect(reloadButton).toBeDefined();

    // First clear synced state by notifying sign-out, then sign-in or reload on unauthenticated URL
    await act(async () => {
      notifyPlatformAccountState({ status: 'signed-out' }, getRuntimeKey());
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    await act(async () => {
      reloadButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(loadedUrls.some((u) => u.includes('/unihub?logout=1'))).toBe(true);
    expect(loadedUrls.some((u) => u.includes('seamless_handoff='))).toBe(true);
    expect(reloadCalls).toHaveLength(0);
  });
});

test('shows dismissible legacy account notice when web-handoff reports legacy_password_required', async () => {
  await withDomHarness(
    {
      electron: true,
      handoffPayload: {
        status: 'direct',
        centralUserId: 'central-legacy-1',
        reason: 'legacy_password_required',
      },
    },
    async ({ container }) => {
    const notice = container.querySelector('[data-agentwiki-handoff-notice="legacy"]');
      expect(notice).not.toBeNull();

      // Simulate fallback /dashboard navigation before AgentWiki redirects to login:
      // notice must remain visible when in-page auth is not confirmed, then clear once confirmed.
      const webview = container.querySelector('webview');
      expect(webview).not.toBeNull();
      let isAuthenticatedInPage = false;
      Object.assign(webview!, {
        getURL: () => 'https://agentwiki.quukk.com/dashboard',
        executeJavaScript: async () => isAuthenticatedInPage,
      });

      await act(async () => {
        webview!.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://agentwiki.quukk.com/dashboard' }));
        await new Promise((resolve) => setTimeout(resolve, 160));
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice="legacy"]')).not.toBeNull();

      isAuthenticatedInPage = true;
      await act(async () => {
        webview!.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: 'https://agentwiki.quukk.com/dashboard' }));
        await new Promise((resolve) => setTimeout(resolve, 160));
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
    },
  );
});

test('allows manually dismissing legacy account notice', async () => {
  await withDomHarness(
    {
      electron: true,
      handoffPayload: {
        status: 'direct',
        centralUserId: 'central-legacy-2',
        reason: 'legacy_password_required',
      },
    },
    async ({ container }) => {
      const notice = container.querySelector('[data-agentwiki-handoff-notice="legacy"]');
      expect(notice).not.toBeNull();
      const dismissBtn = Array.from(notice!.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label') === '关闭' || b.getAttribute('aria-label') === 'Dismiss',
      );
      expect(dismissBtn).toBeDefined();
      await act(async () => {
        dismissBtn?.click();
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
    },
  );
});

test('ignores platform account sign-out events emitted for an inactive runtime key', async () => {
  await withDomHarness({ electron: true }, async ({ container }) => {
    const webview = container.querySelector('webview');
    expect(webview).not.toBeNull();

    const loadedUrls: string[] = [];
    Object.assign(webview!, {
      loadURL: (url: string) => { loadedUrls.push(url); },
      getURL: () => 'https://agentwiki.quukk.com/dashboard',
    });

    await act(async () => {
      notifyPlatformAccountState({ status: 'signed-out' }, `${getRuntimeKey()}::inactive-previous-runtime`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(loadedUrls.some((u) => u.includes('/unihub?logout=1'))).toBe(false);
  });
});

test('does not interrupt active #register flow with automatic login retry timer', async () => {
  await withDomHarness(
    {
      electron: true,
      handoffPayload: {
        status: 'direct',
        centralUserId: null,
        url: 'https://agentwiki.quukk.com/?intent=workspace#login',
      },
    },
    async ({ container, requests }) => {
      const webview = container.querySelector('webview');
      expect(webview).not.toBeNull();

      const initialHandoffCalls = requests.filter((r) => r.url.includes('/api/platform-account/agentwiki/web-handoff')).length;
      Object.assign(webview!, {
        getURL: () => 'https://agentwiki.quukk.com/?intent=workspace#register',
      });

      await act(async () => {
        webview!.dispatchEvent(
          Object.assign(new Event('did-navigate-in-page'), {
            url: 'https://agentwiki.quukk.com/?intent=workspace#register',
          }),
        );
      });

      const afterRegisterNavCalls = requests.filter((r) => r.url.includes('/api/platform-account/agentwiki/web-handoff')).length;
      expect(afterRegisterNavCalls).toBe(initialHandoffCalls);
    },
  );
});

test('stays silent on environment mismatch when AgentWiki is already signed in, shows dismissible notice when signed out, and remembers dismissal', async () => {
  const mismatchKey = 'https://unihub-test.quukk.com|https://agentwiki.quukk.com';
  const mismatchPayload = {
    status: 'direct' as const,
    centralUserId: 'central-mismatch-1',
    reason: 'environment_mismatch' as const,
    diagnostic: {
      code: 'environment_mismatch',
      authorityOrigin: 'https://unihub-test.quukk.com',
      targetOrigin: 'https://agentwiki.quukk.com',
    },
  };

  // Case 1: Already signed into AgentWiki -> no banner even after auth confirmation
  await withDomHarness(
    { electron: true, handoffPayload: mismatchPayload },
    async ({ container }) => {
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
      const webview = container.querySelector('webview');
      expect(webview).not.toBeNull();
      Object.assign(webview!, {
        getURL: () => 'https://agentwiki.quukk.com/dashboard',
        executeJavaScript: async () => true,
      });
      await act(async () => {
        webview!.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://agentwiki.quukk.com/dashboard' }));
        await new Promise((resolve) => setTimeout(resolve, 160));
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
    },
  );

  // Case 2: Signed out of AgentWiki -> shows mismatch notice and persists dismiss key
  await withDomHarness(
    { electron: true, handoffPayload: mismatchPayload },
    async ({ container }) => {
      const webview = container.querySelector('webview');
      expect(webview).not.toBeNull();
      await act(async () => {
        webview!.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://agentwiki.quukk.com/?intent=workspace#login' }));
      });
      const notice = container.querySelector('[data-agentwiki-handoff-notice="mismatch"]');
      expect(notice).not.toBeNull();
      expect(notice?.textContent).toContain('unihub-test.quukk.com → agentwiki.quukk.com');

      const dismissBtn = Array.from(notice!.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label') === '关闭' || b.getAttribute('aria-label') === 'Dismiss',
      );
      expect(dismissBtn).toBeDefined();
      await act(async () => {
        dismissBtn?.click();
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
      expect(globalThis.localStorage.getItem('openchamber.agentwiki.dismissedMismatchKey')).toBe(mismatchKey);
    },
  );

  // Case 3: Subsequent mount stays silent when dismissed mismatch key is persisted
  await withDomHarness(
    {
      electron: true,
      initialStorage: { 'openchamber.agentwiki.dismissedMismatchKey': mismatchKey },
      handoffPayload: mismatchPayload,
    },
    async ({ container }) => {
      const webview = container.querySelector('webview');
      expect(webview).not.toBeNull();
      await act(async () => {
        webview!.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://agentwiki.quukk.com/?intent=workspace#login' }));
      });
      expect(container.querySelector('[data-agentwiki-handoff-notice]')).toBeNull();
    },
  );

  // Case 4: Standard failed handoff shows diagnostic details immediately
  await withDomHarness(
    {
      electron: true,
      handoffPayload: {
        status: 'direct',
        centralUserId: 'central-fail-1',
        diagnostic: {
          httpStatus: 401,
          code: 'UNAUTHENTICATED',
          requestId: 'req-401-xyz',
        },
      },
    },
    async ({ container }) => {
      const notice = container.querySelector('[data-agentwiki-handoff-notice="failed"]');
      expect(notice).not.toBeNull();
      expect(notice?.textContent).toContain('HTTP 401 · UNAUTHENTICATED · req-401-xyz');
    },
  );
});
