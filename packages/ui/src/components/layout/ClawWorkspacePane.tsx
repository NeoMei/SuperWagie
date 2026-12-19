import React from 'react';

import { readEventPayload, useWebviewNavigation } from '@/components/browser/useWebviewNavigation';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { openXiashuoAddAgentDialog } from '@/components/chat/xiashuoAddAgentDialogStore';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { subscribePlatformAccountState } from '@/lib/platformAccount';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { useUIStore } from '@/stores/useUIStore';

/**
 * The ClawMessenger workbench panel renders the real agentsbb web app in a
 * Chromium webview instead of the sandboxed guest iframe. Guest frames run
 * with an opaque origin under a CSP that forbids external `frame-src`, so they
 * can never host a third-party site; a webview is a real top-level page and is
 * the only way to show the app inside this panel slot.
 *
 * The webview shares the built-in browser's persistent partition, so a login
 * established in either place carries over. The local service mints a fresh
 * login URL from 犇马's current UniHub session (assertion, legacy ticket, or
 * UniHub OAuth): we use it on first load, when the webview lands on a signed-out
 * 虾说 page (e.g. after the in-app logout redirect to `/`), and when 犇马's
 * platform account changes, so the embedded app is logged back in automatically
 * instead of showing a signed-out screen inside 犇马.
 */
const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';
const WEB_URL = 'https://agentsbb.quukk.com';
const BROWSER_PARTITION = 'persist:openchamber-browser';
const AUTO_RELOGIN_COOLDOWN_MS = 10_000;
const MAX_CONSECUTIVE_AUTO_RELOGINS = 2;
// 犇马 special handling for 虾说's 「添加智能体」 menu: instead of opening the
// pairing-code guide drawer, the host lets the user pick local agent platforms
// and binds them directly. The webview is sandboxed without a preload bridge,
// so an injected capture listener intercepts that click and reports back with
// a tagged console message.
const BENMA_ADD_AGENT_REQUEST = '__OC_BENMA_ADD_AGENT__';
const ADD_AGENT_HOOK_SCRIPT = [
  '(() => {',
  '  if (window.__ocBenmaAddAgentHook) return;',
  '  window.__ocBenmaAddAgentHook = true;',
  "  const labels = new Set(['添加智能体', 'Add agent', 'Add Agent']);",
  '  const findTarget = (node) => {',
  "    let el = node && node.nodeType === 1 ? node : (node && node.parentElement) || null;",
  '    for (let depth = 0; el && depth < 4; depth += 1, el = el.parentElement) {',
  "      if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'menuitem') {",
  "        const text = String(el.textContent || '').trim();",
  '        if (labels.has(text)) return el;',
  '      }',
  '    }',
  '    return null;',
  '  };',
  "  document.addEventListener('click', (event) => {",
  '    const target = findTarget(event.target);',
  '    if (!target) return;',
  '    event.preventDefault();',
  '    event.stopPropagation();',
  '    event.stopImmediatePropagation();',
  "    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch {}",
  '    console.log(' + JSON.stringify(BENMA_ADD_AGENT_REQUEST) + ');',
  '  }, true);',
  '})();',
].join('\n');

type LoginUrlResult = { ok: true; url: string; sub?: string } | { ok: false; code?: string };

type ResolvedLoginUrl = { url: string; sub: string | null };

const resolveLoginUrl = async (): Promise<ResolvedLoginUrl | null> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, { method: 'GET', path: '/login-url' });
    if (proxy.ok) {
      const parsed = JSON.parse(proxy.result.body) as LoginUrlResult;
      if (parsed?.ok && typeof parsed.url === 'string' && parsed.url) {
        return { url: parsed.url, sub: typeof parsed.sub === 'string' ? parsed.sub : null };
      }
    }
  } catch {
    // Service unavailable.
  }
  return null;
};

const normalizedPath = (url: URL): string => url.pathname.replace(/\/+$/, '') || '/';

/** True when the webview is showing the signed-in 虾说 workbench. */
export const isXiashuoAppUrl = (rawUrl: string, webBase = WEB_URL): boolean => {
  try {
    const url = new URL(rawUrl);
    const base = new URL(webBase);
    return url.origin === base.origin && normalizedPath(url) === '/app';
  } catch {
    return false;
  }
};

/**
 * True when the webview landed on a signed-out 虾说 page: the marketing home
 * (`/`) after the in-app logout redirect, or a login route. The transient
 * `/?login_ticket=...` landing used by LoginTicketBootstrap is not signed-out.
 */
export const isXiashuoSignedOutUrl = (rawUrl: string, webBase = WEB_URL): boolean => {
  try {
    const url = new URL(rawUrl);
    const base = new URL(webBase);
    if (url.origin !== base.origin) return false;
    if (url.searchParams.get('login_ticket')) return false;
    const path = normalizedPath(url);
    return path === '/' || path === '/login';
  } catch {
    return false;
  }
};

type ClawWorkspacePaneProps = {
  /** Whether this panel slot is the active tab in its zone. */
  visible?: boolean;
  /** Launcher-minted login URL; when present it is used instead of minting one here. */
  url?: string | null;
};

const isChromiumHost = (): boolean => Boolean(globalThis.window?.__OPENCHAMBER_ELECTRON__);

export const ClawWorkspacePane = ({ visible = true, url = null }: ClawWorkspacePaneProps) => {
  const [mintedSrc, setMintedSrc] = React.useState<string | null>(null);
  const [chromium] = React.useState(isChromiumHost);
  const src = url || mintedSrc;
  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const activeUrlRef = React.useRef<string>(url || '');
  const reloginInFlightRef = React.useRef(false);
  const lastAutoReloginAtRef = React.useRef(0);
  const consecutiveAutoReloginsRef = React.useRef(0);
  const syncedUserIdRef = React.useRef<string | null>(null);
  const initialResolvedRef = React.useRef(false);

  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
    setWebviewElement(node);
  }, []);

  const navigateWorkspace = React.useCallback((targetUrl: string) => {
    activeUrlRef.current = targetUrl;
    const webview = webviewRef.current;
    if (!webview) {
      setMintedSrc(targetUrl);
      return;
    }
    try {
      webview.loadURL(targetUrl);
    } catch {
      setMintedSrc(targetUrl);
    }
  }, []);

  const attemptRelogin = React.useCallback(async (reason: 'auto' | 'manual'): Promise<boolean> => {
    if (reloginInFlightRef.current) return false;
    const now = Date.now();
    if (reason === 'auto') {
      if (consecutiveAutoReloginsRef.current >= MAX_CONSECUTIVE_AUTO_RELOGINS) return false;
      if (now - lastAutoReloginAtRef.current < AUTO_RELOGIN_COOLDOWN_MS) return false;
      lastAutoReloginAtRef.current = now;
      consecutiveAutoReloginsRef.current += 1;
    } else {
      consecutiveAutoReloginsRef.current = 0;
    }
    reloginInFlightRef.current = true;
    try {
      const resolved = await resolveLoginUrl();
      if (!resolved) return false;
      if (resolved.sub) syncedUserIdRef.current = resolved.sub;
      navigateWorkspace(resolved.url);
      return true;
    } finally {
      reloginInFlightRef.current = false;
    }
  }, [navigateWorkspace]);

  const handleNavigationUrlChange = React.useCallback((nextUrl: string) => {
    if (!nextUrl) return;
    activeUrlRef.current = nextUrl;
    if (!initialResolvedRef.current) return;
    if (isXiashuoAppUrl(nextUrl)) {
      consecutiveAutoReloginsRef.current = 0;
      return;
    }
    if (isXiashuoSignedOutUrl(nextUrl)) {
      // The 虾说 SPA redirects to `/` after an in-app logout. Mint a fresh
      // login URL for the 犇马 user and navigate back into the workbench.
      void attemptRelogin('auto');
    }
  }, [attemptRelogin]);

  const navigation = useWebviewNavigation(webviewElement, {
    initialUrl: src ?? '',
    onUrlChange: handleNavigationUrlChange,
  });

  const handleReload = React.useCallback(() => {
    try {
      if (webviewRef.current?.isLoading()) {
        webviewRef.current?.stop();
        return;
      }
      webviewRef.current?.reload();
    } catch {
      // Not attached yet.
    }
  }, []);

  // 返回启动卡：把面板槽位切回虾说启动卡（host 保存的 clawWorkspaceUrl 置空）。
  const handleBackToLauncher = React.useCallback(() => {
    useUIStore.getState().closeClawWorkspace();
  }, []);

  /**
   * 系统浏览器有自己独立的虾说会话（可能登着别的账号）。打开前先向本地 service
   * 要一枚带当前犇马用户身份的登录 URL（断言 / 票据 / OAuth），让那个浏览器
   * 的会话被切到犇马用户——保证浏览器里看到的一定是犇马当前账号。
   */
  const openInBrowserWithCurrentUser = React.useCallback(async () => {
    let target = activeUrlRef.current || WEB_URL;
    try {
      const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, { method: 'GET', path: '/login-url' });
      if (proxy.ok) {
        const parsed = JSON.parse(proxy.result.body) as LoginUrlResult;
        if (parsed?.ok && typeof parsed.url === 'string' && parsed.url) target = parsed.url;
      }
    } catch {
      // 兜底：仍打开当前地址。
    }
    void openExternalUrl(target);
  }, []);

  // Initial URL: mint a login URL from the local service (assertion / ticket / OAuth).
  React.useEffect(() => {
    if (url) {
      initialResolvedRef.current = true;
      activeUrlRef.current = url;
      return;
    }
    let cancelled = false;
    void resolveLoginUrl().then((resolved) => {
      if (cancelled) return;
      initialResolvedRef.current = true;
      if (!resolved) {
        activeUrlRef.current = WEB_URL;
        setMintedSrc(WEB_URL);
        return;
      }
      if (resolved.sub) syncedUserIdRef.current = resolved.sub;
      activeUrlRef.current = resolved.url;
      setMintedSrc(resolved.url);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  // Keep the embedded 虾说 app signed into 犇马's current UniHub account when
  // that account signs in, signs out, or switches.
  React.useEffect(() => subscribePlatformAccountState((state) => {
    if (state.status !== 'signed-in') {
      syncedUserIdRef.current = null;
      consecutiveAutoReloginsRef.current = 0;
      return;
    }
    if (syncedUserIdRef.current === state.user.id) return;
    syncedUserIdRef.current = state.user.id;
    if (!initialResolvedRef.current) return;
    consecutiveAutoReloginsRef.current = 0;
    void attemptRelogin('manual');
  }), [attemptRelogin]);

  // 犇马 special handling for 虾说's 「添加智能体」 entry (see ADD_AGENT_HOOK_SCRIPT).
  React.useEffect(() => {
    const webview = webviewElement;
    if (!webview) return;
    const injectHook = (): void => {
      try {
        void webview.executeJavaScript(ADD_AGENT_HOOK_SCRIPT).catch(() => {});
      } catch {
        // Webview not attached yet.
      }
    };
    const onDomReady = (): void => { injectHook(); };
    const onConsoleMessage = (event: Event): void => {
      const detail = readEventPayload<{ message?: string }>(event);
      if (String(detail.message ?? '') === BENMA_ADD_AGENT_REQUEST) openXiashuoAddAgentDialog();
    };
    webview.addEventListener('dom-ready', onDomReady);
    webview.addEventListener('console-message', onConsoleMessage);
    try {
      if (!webview.isLoading()) injectHook();
    } catch {
      // Not attached yet.
    }
    return () => {
      webview.removeEventListener('dom-ready', onDomReady);
      webview.removeEventListener('console-message', onConsoleMessage);
    };
   }, [webviewElement]);
 
   // navigation 可能在 webview 尚未挂载时是 undefined（首次渲染），工具栏
   // 各项都必须容忍缺省：加载态用 isLoading 本地变量，URL 回落到最近已知值。
   const nav = navigation ?? undefined;
   const isLoading = Boolean(nav?.status && nav.status.kind === 'loading');
   const currentUrl = nav?.url || activeUrlRef.current || WEB_URL;
 
   const toolbar = (
     <>
       <Button
         type="button"
         variant="ghost"
         size="xs"
         onClick={handleBackToLauncher}
         className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
         title="返回启动页"
         aria-label="返回启动页"
       >
         <Icon name="arrow-left" className="size-3.5" aria-hidden="true" />
       </Button>
       <Button
         type="button"
         variant="ghost"
         size="xs"
         onClick={handleReload}
         className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
         title={isLoading ? '停止加载' : '刷新'}
         aria-label={isLoading ? '停止加载' : '刷新'}
       >
         <Icon name="refresh" className={cn('size-3.5', isLoading && 'animate-spin')} aria-hidden="true" />
       </Button>
       <Button
         type="button"
         variant="ghost"
         size="xs"
         onClick={() => void openInBrowserWithCurrentUser()}
         className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
         title="在浏览器中打开"
         aria-label="在浏览器中打开"
       >
         <Icon name="external-link" className="size-3.5" aria-hidden="true" />
       </Button>
     </>
   );
 
   return (
     <div className={cn('relative h-full w-full min-h-0 min-w-0 bg-background', !visible && 'invisible pointer-events-none')}>
       <ContextPanelHeaderToolbar>
         <div className="flex min-w-0 flex-1 items-center gap-1 pe-1">
           <div className="flex min-w-0 items-center gap-1.5 ps-1.5 pe-1">
             <span className="truncate typography-ui-label text-foreground">虾说工作台</span>
           </div>
           <div className="ms-auto flex shrink-0 items-center gap-1">
             {toolbar}
           </div>
         </div>
       </ContextPanelHeaderToolbar>
       {src ? (
         <webview
           ref={attachWebview}
           src={src}
           partition={BROWSER_PARTITION}
           allowpopups
           style={{ width: '100%', height: '100%', border: 'none' }}
         />
       ) : null}
     </div>
   );
};

