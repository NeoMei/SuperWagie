import React from 'react';
import { z } from 'zod';

import { readEventPayload, useWebviewNavigation } from '@/components/browser/useWebviewNavigation';
import { openXiashuoAddAgentDialog } from '@/components/chat/xiashuoAddAgentDialogStore';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui';
import { isDesktopShell } from '@/lib/desktop';
import { invokeDesktopCommand } from '@/lib/desktopNative';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { useI18n } from '@/lib/i18n';
import { useInputStore } from '@/sync/input-store';
import { useGuestBadgeStore } from '@/lib/guests/badge-store';
import { applyXiashuoStreamUpdate, parseXiashuoAttachPayload, parseXiashuoStreamUpdate, parseXiashuoUnreadCount } from '@/lib/xiashuoRelay';
import { readPlatformIdentitySession, subscribePlatformAccountState } from '@/lib/platformAccount';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import {
  DEFAULT_XIASHUO_WEB_URL,
  isXiashuoAppUrl,
  isXiashuoOneShotLoginUrl,
  isXiashuoSignedOutUrl,
  isXiashuoUnihubLoginUrl,
  resolveXiashuoOrigin,
  withXiashuoBenmaEmbed,
} from '@/lib/xiashuoUrls';
import { useUIStore } from '@/stores/useUIStore';
import { ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';
const BROWSER_PARTITION = 'persist:openchamber-browser';
const AUTO_RELOGIN_COOLDOWN_MS = 10_000;
const MAX_CONSECUTIVE_AUTO_RELOGINS = 2;

const BENMA_ADD_AGENT_REQUEST = '__OC_BENMA_ADD_AGENT__';
const BENMA_ATTACH_PREFIX = '__OC_BENMA_ATTACH__::';
const BENMA_STREAM_PREFIX = '__OC_BENMA_STREAM__::';
const BENMA_UNREAD_PREFIX = '__OC_BENMA_UNREAD__::';
const ADD_AGENT_HOOK_SCRIPT = [
  '(() => {',
  '  if (window.__ocBenmaAddAgentHook) return;',
  '  window.__ocBenmaAddAgentHook = true;',
  '  let alreadyEmbed = false;',
  '  try { alreadyEmbed = window.sessionStorage.getItem("xiashuo.benmaEmbed") === "1"; window.sessionStorage.setItem("xiashuo.benmaEmbed", "1"); } catch {}',
  '  const atApp = String(window.location.pathname || "").replace(/\\/+$/, "") === "/app";',
  '  if (atApp && !alreadyEmbed && !window.sessionStorage.getItem("xiashuo.benmaEmbedReloaded")) {',
  '    window.sessionStorage.setItem("xiashuo.benmaEmbedReloaded", "1");',
  '    window.location.reload();',
  '    return;',
  '  }',
  "  const labels = new Set(['添加智能体', 'Add agent', 'Add Agent']);",
  '  const findTarget = (node) => {',
  '    let el = node && node.nodeType === 1 ? node : (node && node.parentElement) || null;',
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

const loginUrlSuccessSchema = z.object({
  ok: z.literal(true),
  url: z.string().min(1),
  sub: z.string().optional(),
});

type ResolvedLoginUrl = { url: string; sub: string | null };

const resolveLoginUrl = async (origin?: string | null): Promise<ResolvedLoginUrl | null> => {
  const handoffOrigin = resolveXiashuoOrigin(origin);
  try {
    const response = await runtimeFetch('/api/platform-account/xiashuo/web-handoff', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: handoffOrigin, returnTo: '/app' }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) {
      const payload = await response.json().catch(() => null) as {
        status?: string;
        centralUserId?: string | null;
        url?: string;
      } | null;
      if (payload?.status === 'handoff' && typeof payload.url === 'string' && payload.url) {
        const target = new URL(payload.url);
        if (target.hostname !== 'unihub.quukk.com'
          && target.pathname.replace(/\/+$/, '') !== '/api/auth/unihub/start') {
          return {
            url: withXiashuoBenmaEmbed(payload.url),
            sub: typeof payload.centralUserId === 'string' && payload.centralUserId ? payload.centralUserId : null,
          };
        }
      }
    }
  } catch {
    // Fall back to the local assertion flow below.
  }
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, { method: 'GET', path: '/login-url' });
    if (proxy.ok && 'body' in proxy.result) {
      const parsed = loginUrlSuccessSchema.safeParse(JSON.parse(proxy.result.body));
      if (parsed.success) {
        try {
          const target = new URL(parsed.data.url);
          if (target.hostname === 'unihub.quukk.com'
            || target.pathname.replace(/\/+$/, '') === '/api/auth/unihub/start') {
            return null;
          }
        } catch {
          return null;
        }
        return { url: withXiashuoBenmaEmbed(parsed.data.url), sub: parsed.data.sub ?? null };
      }
    }
  } catch {
    // Service unavailable.
  }
  return null;
};

const clearEmbeddedOriginStorage = async (origin: string): Promise<void> => {
  if (!isDesktopShell() || !origin) return;
  try {
    await invokeDesktopCommand('desktop_browser_clear_data', {
      partition: BROWSER_PARTITION,
      origin,
      cookies: true,
      cache: true,
    });
  } catch {
    // Fall through if native IPC is unavailable in test or non-desktop hosts.
  }
};

type ClawWorkspacePaneProps = {
  /** Whether this panel slot is the active tab in its zone. */
  visible?: boolean;
  /** Workspace hint from the launcher; credentials are never reused from it. */
  url?: string | null;
};

export const ClawWorkspacePane = ({ visible = true, url = null }: ClawWorkspacePaneProps) => {
  const { t } = useI18n();
  const [mintedSrc, setMintedSrc] = React.useState<string | null>(null);
  const src = mintedSrc;
  // Why the automatic sign-in could not mint a handoff URL. Surfaced as a
  // non-blocking banner above the webview so a failed login shows its cause
  // instead of silently landing on the 虾说 home page.
  const [loginNotice, setLoginNotice] = React.useState('');
  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const activeUrlRef = React.useRef<string>(url || '');
  const workspaceOriginRef = React.useRef<string>(resolveXiashuoOrigin(url));
  const reloginInFlightRef = React.useRef(false);
  const lastAutoReloginAtRef = React.useRef(0);
  const consecutiveAutoReloginsRef = React.useRef(0);
  const syncedUserIdRef = React.useRef<string | null>(null);
  const platformUserIdRef = React.useRef<string | null>(null);
  const signedOutRef = React.useRef(false);
  const initialResolvedRef = React.useRef(false);
  const authEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      authEpochRef.current += 1;
    };
  }, []);

  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
    setWebviewElement(node);
  }, []);

  const navigateWorkspace = React.useCallback((targetUrl: string) => {
    activeUrlRef.current = targetUrl;
    workspaceOriginRef.current = resolveXiashuoOrigin(targetUrl, workspaceOriginRef.current);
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
    if (reloginInFlightRef.current || signedOutRef.current) return false;
    const now = Date.now();
    if (reason === 'auto') {
      if (consecutiveAutoReloginsRef.current >= MAX_CONSECUTIVE_AUTO_RELOGINS) return false;
      if (now - lastAutoReloginAtRef.current < AUTO_RELOGIN_COOLDOWN_MS) return false;
      lastAutoReloginAtRef.current = now;
      consecutiveAutoReloginsRef.current += 1;
    } else {
      consecutiveAutoReloginsRef.current = 0;
      lastAutoReloginAtRef.current = 0;
    }
    const epoch = authEpochRef.current;
    reloginInFlightRef.current = true;
    try {
      const resolved = await resolveLoginUrl(workspaceOriginRef.current);
      if (!mountedRef.current || authEpochRef.current !== epoch) return false;
      if (!resolved) {
        syncedUserIdRef.current = null;
        setLoginNotice(t('builtins.clawmessenger.loginNoticeSignedOut'));
        // Recover from an old/stale UniHub login page inside the server webview.
        if (isXiashuoUnihubLoginUrl(activeUrlRef.current)) {
          navigateWorkspace(withXiashuoBenmaEmbed(`${workspaceOriginRef.current}/`));
        }
        return false;
      }
      if (resolved.sub) syncedUserIdRef.current = resolved.sub;
      navigateWorkspace(resolved.url);
      return true;
    } finally {
      if (authEpochRef.current === epoch) {
        reloginInFlightRef.current = false;
      }
    }
  }, [navigateWorkspace]);

  const handleNavigationUrlChange = React.useCallback((nextUrl: string) => {
    if (!nextUrl) return;
    activeUrlRef.current = nextUrl;
    if (!initialResolvedRef.current || signedOutRef.current) return;
    const origin = workspaceOriginRef.current;
    if (isXiashuoAppUrl(nextUrl, origin)) {
      consecutiveAutoReloginsRef.current = 0;
      return;
    }
    if (isXiashuoSignedOutUrl(nextUrl, origin) || isXiashuoUnihubLoginUrl(nextUrl)) {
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
      const currentUrl = webviewRef.current?.getURL() || activeUrlRef.current;
      if (isXiashuoSignedOutUrl(currentUrl, workspaceOriginRef.current) || isXiashuoUnihubLoginUrl(currentUrl)) {
        void attemptRelogin('manual');
        return;
      }
      webviewRef.current?.reload();
    } catch {
      // Not attached yet.
    }
  }, [attemptRelogin]);

  const handleBackToLauncher = React.useCallback(() => {
    useUIStore.getState().closeClawWorkspace();
  }, []);

  const openInBrowserWithCurrentUser = React.useCallback(async () => {
    let target = activeUrlRef.current || workspaceOriginRef.current || DEFAULT_XIASHUO_WEB_URL;
    const resolved = await resolveLoginUrl(workspaceOriginRef.current);
    if (resolved) target = resolved.url;
    else if (isXiashuoOneShotLoginUrl(target)) target = withXiashuoBenmaEmbed(`${resolveXiashuoOrigin(target)}/`);
    void openExternalUrl(target);
  }, []);

  React.useEffect(() => {
    setMintedSrc(null);
    syncedUserIdRef.current = null;
    initialResolvedRef.current = false;
    consecutiveAutoReloginsRef.current = 0;
    lastAutoReloginAtRef.current = 0;
    // The launcher's URL (and any cached workspace URL) may still contain a
    // one-shot assertion. Mint a fresh login URL for every mount/remount so a
    // tab switch or reload never replays an already consumed assertion.
    const fallbackUrl = withXiashuoBenmaEmbed(
      url && !isXiashuoOneShotLoginUrl(url) ? url : `${resolveXiashuoOrigin(url)}/`,
    );
    const epoch = authEpochRef.current;
    const handoffOrigin = resolveXiashuoOrigin(url, workspaceOriginRef.current);
    let cancelled = false;
    void resolveLoginUrl(handoffOrigin).then(async (resolved) => {
      if (cancelled) return;
      if (authEpochRef.current !== epoch) {
        // The platform account was signed out or switched while the login URL
        // was in flight. Clear any persisted cookies for the embedded origin
        // before mounting the fallback or re-authenticating so the previous
        // user's AgentsBB session cannot reopen from the shared partition.
        initialResolvedRef.current = true;
        const currentEpoch = authEpochRef.current;
        const fallbackOrigin = resolveXiashuoOrigin(fallbackUrl);
        const originsToClear = new Set([workspaceOriginRef.current, fallbackOrigin]);
        if (resolved?.url) {
          originsToClear.add(resolveXiashuoOrigin(resolved.url, fallbackOrigin));
        }
        for (const origin of originsToClear) {
          await clearEmbeddedOriginStorage(origin);
        }
        if (cancelled || !mountedRef.current || authEpochRef.current !== currentEpoch) return;
        if (signedOutRef.current) {
          activeUrlRef.current = fallbackUrl;
          workspaceOriginRef.current = fallbackOrigin;
          setMintedSrc(fallbackUrl);
        } else {
          const recovered = await attemptRelogin('manual');
          if (cancelled || !mountedRef.current || authEpochRef.current !== currentEpoch) return;
          if (!recovered) {
            activeUrlRef.current = fallbackUrl;
            workspaceOriginRef.current = fallbackOrigin;
            setMintedSrc(fallbackUrl);
          }
        }
        return;
      }
      initialResolvedRef.current = true;
      if (!resolved) {
        activeUrlRef.current = fallbackUrl;
        workspaceOriginRef.current = resolveXiashuoOrigin(fallbackUrl);
        setLoginNotice(t('builtins.clawmessenger.loginNoticeSignedOut'));
        setMintedSrc(fallbackUrl);
        return;
      }
      if (resolved.sub) syncedUserIdRef.current = resolved.sub;
      activeUrlRef.current = resolved.url;
      workspaceOriginRef.current = resolveXiashuoOrigin(resolved.url);
      setLoginNotice('');
      setMintedSrc(resolved.url);
    });
    return () => {
      cancelled = true;
    };
  }, [attemptRelogin, url]);

  React.useEffect(() => subscribePlatformAccountState((state, runtimeKey) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (state.status !== 'signed-in') {
      platformUserIdRef.current = null;
      const hadSession = syncedUserIdRef.current !== null || initialResolvedRef.current;
      authEpochRef.current += 1;
      reloginInFlightRef.current = false;
      signedOutRef.current = true;
      syncedUserIdRef.current = null;
      consecutiveAutoReloginsRef.current = 0;
      lastAutoReloginAtRef.current = 0;
      if (hadSession) {
        const origin = workspaceOriginRef.current;
        const epoch = authEpochRef.current;
        void clearEmbeddedOriginStorage(origin).then(() => {
          if (!mountedRef.current || authEpochRef.current !== epoch) return;
          navigateWorkspace(`${origin}/login`);
        });
      }
      return;
    }
    const previousPlatformUser = platformUserIdRef.current;
    platformUserIdRef.current = state.user.id;
    signedOutRef.current = false;
    if (!initialResolvedRef.current) {
      if (previousPlatformUser !== null && previousPlatformUser !== state.user.id) {
        authEpochRef.current += 1;
        reloginInFlightRef.current = false;
      }
      return;
    }
    const previousUser = syncedUserIdRef.current;
    if (previousUser === state.user.id) return;
    authEpochRef.current += 1;
    reloginInFlightRef.current = false;
    const epoch = authEpochRef.current;
    syncedUserIdRef.current = null;
    consecutiveAutoReloginsRef.current = 0;
    lastAutoReloginAtRef.current = 0;
    const nextUserId = state.user.id;
    const origin = workspaceOriginRef.current;
    void (async () => {
      if (previousUser !== null) {
        await clearEmbeddedOriginStorage(origin);
        if (!mountedRef.current || authEpochRef.current !== epoch) return;
      }
      const recovered = await attemptRelogin('manual');
      if (!mountedRef.current || authEpochRef.current !== epoch) return;
      if (recovered) {
        syncedUserIdRef.current = nextUserId;
      } else if (previousUser !== null) {
        // Keep syncedUserIdRef null so a subsequent state notification or visibility retry recovers,
        // and leave the cleared webview on the login page rather than the previous user's view.
        navigateWorkspace(`${origin}/login`);
      }
    })();
  }), [attemptRelogin, navigateWorkspace]);

  React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
    authEpochRef.current += 1;
    reloginInFlightRef.current = false;
    syncedUserIdRef.current = null;
    signedOutRef.current = false;
    consecutiveAutoReloginsRef.current = 0;
    lastAutoReloginAtRef.current = 0;
    if (initialResolvedRef.current) {
      void attemptRelogin('manual');
    }
  }), [attemptRelogin]);

  React.useEffect(() => {
    if (!visible || !initialResolvedRef.current || signedOutRef.current) return;
    if (syncedUserIdRef.current !== null) return;
    void readPlatformIdentitySession().then(async (session) => {
      if (!mountedRef.current || session.status !== 'signed-in' || syncedUserIdRef.current !== null) return;
      const recovered = await attemptRelogin('manual');
      if (mountedRef.current && recovered) {
        syncedUserIdRef.current = session.user.id;
      }
    }).catch(() => {});
  }, [attemptRelogin, visible]);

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
      const message = String(detail.message ?? '');
      if (message.startsWith(BENMA_STREAM_PREFIX)) {
        try {
          const payload = parseXiashuoStreamUpdate(JSON.parse(message.slice(BENMA_STREAM_PREFIX.length)));
          if (payload?.target) applyXiashuoStreamUpdate(payload);
        } catch {
          // Malformed stream payload: ignore.
        }
      }
      if (message.startsWith(BENMA_ATTACH_PREFIX)) {
        try {
          const payload = parseXiashuoAttachPayload(JSON.parse(message.slice(BENMA_ATTACH_PREFIX.length)));
          if (!payload) return;
          // 记录被引用的会话 id + 通知工具栏启用「发送到虾说」。
          const conversationId = payload.kind === undefined || payload.kind === 'conversation' ? payload.id : null;
          window.dispatchEvent(new CustomEvent('oc:benma-attached', { detail: { conversationId, title: payload.title } }));
          // 引用后的消息统一走犇马输入框里的直连转发；不再在面板顶栏另起转发输入框。
          useInputStore.getState().setPendingGuestIssue({
            providerId: CLAW_GUEST_ID,
            id: `${payload.kind ?? 'conversation'}:${payload.id}`,
            title: payload.title,
            url: '',
            text: payload.text,
            kind: 'issue',
            data: { source: 'xiashuo', benmaKind: payload.kind ?? 'conversation' },
          });
          // 引用只把目标放进犇马输入框，不再驱动内嵌 webview 跳转或刷新。
          toast.success((payload.kind ?? 'conversation') === 'agent'
            ? '已引用该智能体；直接在犇马输入框发送消息即可对话'
            : '已引用该会话；直接在犇马输入框发送消息即可');
        } catch {
          // Malformed payload: ignore.
        }
      }
      if (message.startsWith(BENMA_UNREAD_PREFIX)) {
        try {
          const count = parseXiashuoUnreadCount(JSON.parse(message.slice(BENMA_UNREAD_PREFIX.length)));
          if (count !== null) {
            useGuestBadgeStore.getState().setBadge(CLAW_GUEST_ID, count);
          }
        } catch {
          // Malformed unread payload: ignore.
        }
      }
      if (message === '__OC_BENMA_SEND_OK__') {
        toast.success('已发送到虾说智能体');
      }
      if (message.startsWith('__OC_BENMA_SEND_FAIL__')) {
        toast.error('发送失败：' + message.split('::').slice(1).join('::'));
      }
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

  const nav = navigation ?? undefined;
  const isLoading = Boolean(nav?.status && nav.status.kind === 'loading');
  const reloadLabel = isLoading
    ? t('builtins.clawmessenger.stopLoading')
    : t('builtins.clawmessenger.reload');

  const toolbar = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={handleBackToLauncher}
        className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
        title={t('builtins.clawmessenger.backToLauncher')}
        aria-label={t('builtins.clawmessenger.backToLauncher')}
      >
        <Icon name="arrow-left" className="size-3.5" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={handleReload}
        className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
        title={reloadLabel}
        aria-label={reloadLabel}
      >
        <Icon name="refresh" className={cn('size-3.5', isLoading && 'animate-spin')} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => void openInBrowserWithCurrentUser()}
        className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
        title={t('builtins.clawmessenger.openInBrowser')}
        aria-label={t('builtins.clawmessenger.openInBrowser')}
      >
        <Icon name="external-link" className="size-3.5" aria-hidden="true" />
      </Button>
    </>
  );

  return (
    <div className={cn('relative flex h-full w-full min-h-0 min-w-0 flex-col bg-background', !visible && 'invisible pointer-events-none')}>
      <ContextPanelHeaderToolbar>
        <div className="flex min-w-0 flex-1 items-center gap-1 pe-1">
          <div className="flex min-w-0 items-center gap-1.5 ps-1.5 pe-1">
            <span className="truncate typography-ui-label text-foreground">
              {t('builtins.clawmessenger.workspaceTitle')}
            </span>
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-1">
            {toolbar}
          </div>
        </div>
      </ContextPanelHeaderToolbar>
      {src ? (
        <div className="min-h-0 min-w-0 flex-1">
          <webview
            ref={attachWebview}
            src={src}
            partition={BROWSER_PARTITION}
            allowpopups
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        </div>
      ) : null}
      {loginNotice ? (
        <div role="alert" className="shrink-0 border-t border-border bg-warning/10 px-3 py-2 text-xs text-warning">
          {loginNotice}
        </div>
      ) : null}
    </div>
  );
};
