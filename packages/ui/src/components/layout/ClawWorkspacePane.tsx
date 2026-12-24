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
import { readPlatformIdentitySession, subscribePlatformAccountState } from '@/lib/platformAccount';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import {
  DEFAULT_XIASHUO_WEB_URL,
  extractXiashuoAssertionSubject,
  isXiashuoAppUrl,
  isXiashuoSignedOutUrl,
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
const ADD_AGENT_HOOK_SCRIPT = [
  '(() => {',
  '  if (window.__ocBenmaAddAgentHook) return;',
  '  window.__ocBenmaAddAgentHook = true;',
  '  try { window.sessionStorage.setItem("xiashuo.benmaEmbed", "1"); } catch {}',
  '  if (!window.sessionStorage.getItem("xiashuo.benmaEmbedReloaded")) {',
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

const resolveLoginUrl = async (): Promise<ResolvedLoginUrl | null> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, { method: 'GET', path: '/login-url' });
    if (proxy.ok && 'body' in proxy.result) {
      const parsed = loginUrlSuccessSchema.safeParse(JSON.parse(proxy.result.body));
      if (parsed.success) {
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
  /** Launcher-minted login URL; when present it is used on first load. */
  url?: string | null;
};

export const ClawWorkspacePane = ({ visible = true, url = null }: ClawWorkspacePaneProps) => {
  const { t } = useI18n();
  const [mintedSrc, setMintedSrc] = React.useState<string | null>(null);
  const src = mintedSrc ?? url;
  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const activeUrlRef = React.useRef<string>(url || '');
  const workspaceOriginRef = React.useRef<string>(resolveXiashuoOrigin(url));
  const reloginInFlightRef = React.useRef(false);
  const lastAutoReloginAtRef = React.useRef(0);
  const consecutiveAutoReloginsRef = React.useRef(0);
  const syncedUserIdRef = React.useRef<string | null>(extractXiashuoAssertionSubject(url));
  const signedOutRef = React.useRef(false);
  const initialResolvedRef = React.useRef(false);
  const authEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  // 与被引用的虾说智能体直接对话：附加会话后，工具栏出现转发输入框，
  // 文本通过注入脚本写进内嵌 webview 的 composer 并发送（消息走虾说 IM 通道）。
  const [forwardTarget, setForwardTarget] = React.useState<{ conversationId: string; title: string } | null>(null);
  const [forwardText, setForwardText] = React.useState('');
  const [forwardBusy, setForwardBusy] = React.useState(false);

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
      const resolved = await resolveLoginUrl();
      if (!mountedRef.current || authEpochRef.current !== epoch || !resolved) return false;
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
    if (isXiashuoSignedOutUrl(nextUrl, origin)) {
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

  const handleBackToLauncher = React.useCallback(() => {
    useUIStore.getState().closeClawWorkspace();
  }, []);

  /**
   * 把文本写进内嵌虾说 webview 的 composer 并触发发送 —— 消息经虾说 IM 通道
   * 送达被引用会话的智能体。
   */
  const forwardToXiashuo = React.useCallback(async (text: string): Promise<boolean> => {
    const webview = webviewRef.current;
    if (!webview) return false;
    const script = [
      '(() => {',
      '  const textarea = document.querySelector(\'textarea\');',
      '  if (!textarea) { console.log(\'__OC_BENMA_SEND_FAIL__::no-textarea\'); return; }',
      '  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, \'value\');',
      '  if (!setter || !setter.set) { console.log(\'__OC_BENMA_SEND_FAIL__::no-setter\'); return; }',
      '  setter.call(textarea, ' + JSON.stringify(text) + ');',
      "  textarea.dispatchEvent(new Event('input', { bubbles: true }));",
      '  setTimeout(() => {',
      "    const btn = Array.from(document.querySelectorAll('button')).find((b) => {",
      "      const label = (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '');",
      "      return label.includes('发送');",
      '    });',
      '    if (btn) { btn.click(); console.log(\'__OC_BENMA_SEND_OK__\'); }',
      "    else { console.log('__OC_BENMA_SEND_FAIL__::no-send-button'); }",
      '  }, 400);',
    '})();',
    ].join("\n");
    try {
      await webview.executeJavaScript(script, false);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleForward = React.useCallback(async () => {
    const text = forwardText.trim();
    if (!text || !forwardTarget || forwardBusy) return;
    setForwardBusy(true);
    const sent = await forwardToXiashuo(text);
    setForwardBusy(false);
    if (sent) setForwardText('');
  }, [forwardText, forwardTarget, forwardBusy, forwardToXiashuo]);

  const openInBrowserWithCurrentUser = React.useCallback(async () => {
    let target = activeUrlRef.current || workspaceOriginRef.current || DEFAULT_XIASHUO_WEB_URL;
    const resolved = await resolveLoginUrl();
    if (resolved) target = resolved.url;
    void openExternalUrl(target);
  }, []);

  React.useEffect(() => {
    setMintedSrc(null);
    if (url) {
      initialResolvedRef.current = true;
      activeUrlRef.current = url;
      workspaceOriginRef.current = resolveXiashuoOrigin(url);
      const subject = extractXiashuoAssertionSubject(url);
      if (subject) {
        syncedUserIdRef.current = subject;
        return;
      }
      const epoch = authEpochRef.current;
      void readPlatformIdentitySession().then((session) => {
        if (!mountedRef.current || authEpochRef.current !== epoch) return;
        if (session.status === 'signed-in' && syncedUserIdRef.current === null) {
          syncedUserIdRef.current = session.user.id;
        }
      }).catch(() => {});
      return;
    }
    let cancelled = false;
    void resolveLoginUrl().then((resolved) => {
      if (cancelled) return;
      initialResolvedRef.current = true;
      if (!resolved) {
        activeUrlRef.current = DEFAULT_XIASHUO_WEB_URL;
        setMintedSrc(DEFAULT_XIASHUO_WEB_URL);
        return;
      }
      if (resolved.sub) syncedUserIdRef.current = resolved.sub;
      activeUrlRef.current = resolved.url;
      workspaceOriginRef.current = resolveXiashuoOrigin(resolved.url);
      setMintedSrc(resolved.url);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  React.useEffect(() => subscribePlatformAccountState((state, runtimeKey) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (state.status !== 'signed-in') {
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
    signedOutRef.current = false;
    if (!initialResolvedRef.current) return;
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
      if (message.startsWith(BENMA_ATTACH_PREFIX)) {
        try {
          const payload = JSON.parse(message.slice(BENMA_ATTACH_PREFIX.length)) as {
            kind?: string;
            id?: string;
            title?: string;
            url?: string;
            text?: string;
          };
          if (!payload.id || !payload.title) return;
          // 记录被引用的会话 id + 通知工具栏启用「发送到虾说」。
          const conversationId = payload.kind === undefined || payload.kind === 'conversation' ? payload.id : null;
          window.dispatchEvent(new CustomEvent('oc:benma-attached', { detail: { conversationId, title: payload.title } }));
          if (conversationId) {
            setForwardTarget({ conversationId, title: payload.title });
          } else {
            setForwardTarget(null);
          }
          useInputStore.getState().setPendingGuestIssue({
            providerId: CLAW_GUEST_ID,
            id: `${payload.kind ?? 'conversation'}:${payload.id}`,
            title: payload.title,
            url: payload.url ?? '',
            text: payload.text,
            kind: 'issue',
            data: { source: 'xiashuo', benmaKind: payload.kind ?? 'conversation' },
          });
          // 确认引用目标：把内嵌面板导航到被引用的会话，用户当场就能核对
          // 「引用的是不是这个 agent 的对话」。智能体（kind=agent）没有会话页，
          // 跳到通讯录。
          if (payload.url) {
            try {
              webview.loadURL(payload.url);
            } catch {
              // Not attached yet.
            }
          }
          toast.success('已在右侧面板打开该会话，请与被引用的智能体继续对话');
        } catch {
          // Malformed payload: ignore.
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
    <div className={cn('relative h-full w-full min-h-0 min-w-0 bg-background', !visible && 'invisible pointer-events-none')}>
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
      {forwardTarget ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-2 py-1.5">
          <span className="truncate text-[11px] text-muted-foreground" title={forwardTarget.title}>
            → {forwardTarget.title}
          </span>
          <input
            value={forwardText}
            onChange={(e) => setForwardText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleForward();
              }
            }}
            placeholder={forwardBusy ? '发送中…' : '发送消息到该智能体（虾说）…'}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-[var(--interactive-focus-ring)]"
          />
          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={forwardBusy || forwardText.trim() === ''}
            onClick={() => void handleForward()}
          >
            {forwardBusy ? '…' : '发送'}
          </Button>
        </div>
      ) : null}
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
