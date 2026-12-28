import React from 'react';
import { z } from 'zod';

import { useWebviewNavigation } from '@/components/browser/useWebviewNavigation';
import { Icon } from '@/components/icon/Icon';
import { XuangeneMark } from '@/components/session/sidebar/xuangene/XuangeneMark';
import { xuangeneGroupTasks } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import { loadGuestServiceStatus } from '@/lib/guests/service';
import {
  CLEAR_COLLAB_MENTION_HASH_SCRIPT,
  COLLAB_MENTION_TYPE,
  handleCollabMention,
  parseCollabMentionHash,
  stripCollabMentionHash,
} from '@/lib/guests/xuangene/collabMention';
import { getXuangeneTasks, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';
import {
  normalizeXuangeneWebOrigin,
  resolveXuangenePlatformOrigin,
  resetXuangenePlatformOriginCache,
  useXuangeneWorkspaceStore,
  type XuangeneWorkspaceSegment,
} from '@/lib/guests/xuangene/workspaceStore';
import { useI18n } from '@/lib/i18n';
import { subscribePlatformAccountState } from '@/lib/platformAccount';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import type { PluginContextPanelMode } from '@/lib/surfaces/modes';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { PluginPane } from './PluginPane';

const XUANGENE_WORKSPACE_GUEST_ID = 'openchamber-builtin-xuangene';
const BROWSER_PARTITION = 'persist:openchamber-browser';
const HANDOFF_REQUEST_TIMEOUT_MS = 15_000;
const AUTO_HANDOFF_COOLDOWN_MS = 10_000;
const MAX_CONSECUTIVE_AUTO_HANDOFFS = 2;
const PLATFORM_LOAD_TIMEOUT_MS = 20_000;
// Platform page cannot rely on UA (our webview session strips Electron from it) to choose its bridge.
const INJECT_HOST_MARKER_SCRIPT = 'window.__openchamberHost = "electron"';
const DAEMON_STATUS_POLL_MS = 5_000;
// The platform login page can take a few seconds to redirect to the workspace after /unihub.
const LOGIN_RETRY_GRACE_MS = 8_000;

const platformMessageSchema = z.union([
  z.object({
    type: z.literal('xuangene:navigate'),
    pathname: z.string(),
    search: z.string().optional(),
  }).passthrough(),
  z.object({ type: z.literal('xuangene:logout') }).passthrough(),
  z.object({
    type: z.literal(COLLAB_MENTION_TYPE),
    kind: z.literal('project_group'),
    groupId: z.string(),
    memberId: z.string(),
    memberName: z.string(),
    workspaceId: z.string(),
  }).passthrough(),
  z.object({
    type: z.literal(COLLAB_MENTION_TYPE),
    nodeId: z.string(),
    nodeName: z.string(),
  }).passthrough(),
]);

const handoffResponseSchema = z.object({
  status: z.enum(['handoff', 'direct', 'signed-out']),
  centralUserId: z.string().nullable(),
  origin: z.string().min(1),
  url: z.string().min(1),
});
type HandoffResponse = z.infer<typeof handoffResponseSchema>;

const isChromiumHost = (): boolean => Boolean(globalThis.window?.__OPENCHAMBER_ELECTRON__);

const isPlatformLoginUrl = (rawUrl: string, origin: string): boolean => {
  if (!origin) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== origin) return false;
    if (parsed.searchParams.has('cli_callback')) return false;
    return /^\/login(\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
};

const platformReturnTo = (rawUrl: string | null | undefined, origin: string): string => {
  if (!rawUrl) return '/login';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== origin) return '/login';
    const pathname = parsed.pathname.toLowerCase();
    if (parsed.searchParams.has('cli_callback')
      || /^\/login(\/|$)/i.test(parsed.pathname)
      || pathname === '/unihub' || pathname.startsWith('/unihub/')
      || pathname === '/api' || pathname.startsWith('/api/')) {
      return '/login';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/login';
  } catch {
    return '/login';
  }
};

async function requestXuangeneHandoff(origin: string, returnTo: string): Promise<HandoffResponse> {
  const safeReturnTo = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/login';
  const fallback: HandoffResponse = {
    status: 'direct',
    centralUserId: null,
    origin,
    url: `${origin}${safeReturnTo}`,
  };
  try {
    const response = await runtimeFetch('/api/platform-account/xuangene/web-handoff', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin, returnTo: safeReturnTo }),
      signal: AbortSignal.timeout(HANDOFF_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return fallback;
    const parsed = handoffResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return fallback;
    try {
      if (new URL(parsed.data.url).origin !== origin) return fallback;
    } catch {
      return fallback;
    }
    return { ...parsed.data, origin };
  } catch {
    return fallback;
  }
}

type XuangeneWorkspacePaneProps = {
  mode: PluginContextPanelMode;
  visible?: boolean;
};

type DaemonStatus = 'unknown' | 'ready' | 'starting' | 'stopped';

const toolbarIconClass = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary-base)] disabled:pointer-events-none disabled:opacity-40';
const tabClass = 'inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11.5px] font-semibold leading-none text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary-base)] focus-visible:ring-offset-1 data-[selected=true]:bg-background data-[selected=true]:text-foreground data-[selected=true]:shadow-xs';
const hiddenLayerClass = 'z-0 opacity-0 pointer-events-none';

export const XuangeneWorkspacePane: React.FC<XuangeneWorkspacePaneProps> = ({
  mode,
  visible = true,
}) => {
  const { t } = useI18n();
  const segment = useXuangeneWorkspaceStore((state) => state.segment);
  const platformRequest = useXuangeneWorkspaceStore((state) => state.platformRequest);
  const themeSystem = useOptionalThemeSystem();
  const theme: 'light' | 'dark' = themeSystem?.currentTheme?.metadata?.variant === 'dark' ? 'dark' : 'light';
  const [chromium] = React.useState(isChromiumHost);
  const [runtimeEpoch, setRuntimeEpoch] = React.useState(0);
  const runtimeEpochRef = React.useRef(runtimeEpoch);
  runtimeEpochRef.current = runtimeEpoch;

  const [webOrigin, setWebOrigin] = React.useState<string | null>(null);
  const webOriginRef = React.useRef<string | null>(webOrigin);
  webOriginRef.current = webOrigin;

  const platformActive = segment === 'platform';
  const localActive = !platformActive;
  const [platformMounted, setPlatformMounted] = React.useState(segment === 'platform');
  const [platformReady, setPlatformReady] = React.useState(false);
  const platformReadyRef = React.useRef(false);
  const [handoffPending, setHandoffPending] = React.useState(false);

  const [initialSrc, setInitialSrc] = React.useState<string | null>(null);
  const [iframeSrc, setIframeSrc] = React.useState<string | null>(null);
  const [platformReloadNonce, setPlatformReloadNonce] = React.useState(0);
  const [iframeLoaded, setIframeLoaded] = React.useState(false);
  const iframeLoadedRef = React.useRef(false);
  const [iframeTimedOut, setIframeTimedOut] = React.useState(false);
  const [webviewTimedOut, setWebviewTimedOut] = React.useState(false);
  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const webviewElementRef = React.useRef<WebviewElement | null>(null);
  webviewElementRef.current = webviewElement;
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const localLayerRef = React.useRef<HTMLDivElement | null>(null);
  const platformLayerRef = React.useRef<HTMLDivElement | null>(null);
  const localTabRef = React.useRef<HTMLButtonElement | null>(null);
  const platformTabRef = React.useRef<HTMLButtonElement | null>(null);
  const focusSegmentTabRef = React.useRef(false);
  const panelId = React.useId();
  const localTabId = `${panelId}-local-tab`;
  const platformTabId = `${panelId}-platform-tab`;
  const localPanelId = `${panelId}-local-panel`;
  const platformPanelId = `${panelId}-platform-panel`;

  const activeUrlRef = React.useRef(`${webOrigin ?? 'https://www.xuangene.com'}/login`);
  const lastHandledMentionRef = React.useRef<string | null>(null);
  const initialStartedRef = React.useRef(false);
  const initialResolvedRef = React.useRef(false);
  const syncedCentralUserRef = React.useRef<string | null>(null);
  const signedOutRef = React.useRef(false);
  const handoffInFlightRef = React.useRef(false);
  const loginRetryTimerRef = React.useRef<number | null>(null);
  const consecutiveAutoRef = React.useRef(0);
  const lastAutoRef = React.useRef(0);
  const pendingResyncRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const [handoffNotice, setHandoffNotice] = React.useState(false);
  const [noticeDismissed, setNoticeDismissed] = React.useState(false);

  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
    setWebviewElement(node);
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearLoginRetryTimer = React.useCallback(() => {
    if (loginRetryTimerRef.current !== null) {
      window.clearTimeout(loginRetryTimerRef.current);
      loginRetryTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    if (segment !== 'platform') clearLoginRetryTimer();
    return clearLoginRetryTimer;
  }, [clearLoginRetryTimer, segment]);

  const navigatePlatform = React.useCallback((targetUrl: string) => {
    clearLoginRetryTimer();
    activeUrlRef.current = targetUrl;
    setIframeTimedOut(false);
    setWebviewTimedOut(false);
    setPlatformReloadNonce((nonce) => nonce + 1);
    if (!chromium) {
      iframeLoadedRef.current = false;
      setIframeLoaded(false);
      setIframeSrc(targetUrl);
      return;
    }
    const webview = webviewRef.current;
    if (!webview) {
      setInitialSrc(targetUrl);
      return;
    }
    try {
      webview.loadURL(targetUrl);
    } catch {
      setInitialSrc(targetUrl);
    }
  }, [chromium, clearLoginRetryTimer]);

  const applyHandoffOutcome = React.useCallback((handoff: HandoffResponse, navigate: boolean): boolean => {
    if (handoff.status === 'handoff') {
      signedOutRef.current = false;
      syncedCentralUserRef.current = handoff.centralUserId;
      setHandoffNotice(false);
      setNoticeDismissed(false);
      navigatePlatform(handoff.url);
      return true;
    }
    if (handoff.status === 'signed-out') {
      signedOutRef.current = true;
      syncedCentralUserRef.current = null;
      setHandoffNotice(true);
      setNoticeDismissed(false);
      const origin = webOriginRef.current ?? handoff.origin;
      navigatePlatform(`${origin}/unihub?logout=1`);
      return false;
    }
    setHandoffNotice(true);
    setNoticeDismissed(false);
    if (navigate) navigatePlatform(handoff.url);
    return false;
  }, [navigatePlatform]);

  const attemptHandoff = React.useCallback(async (reason: 'auto' | 'manual'): Promise<boolean> => {
    const origin = webOriginRef.current;
    if (!origin || handoffInFlightRef.current) return false;
    const now = Date.now();
    if (reason === 'auto') {
      if (consecutiveAutoRef.current >= MAX_CONSECUTIVE_AUTO_HANDOFFS) return false;
      if (now - lastAutoRef.current < AUTO_HANDOFF_COOLDOWN_MS) return false;
      lastAutoRef.current = now;
      consecutiveAutoRef.current += 1;
    } else {
      signedOutRef.current = false;
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
    }
    const epoch = runtimeEpochRef.current;
    handoffInFlightRef.current = true;
    setHandoffPending(true);
    try {
      const returnTo = platformReturnTo(activeUrlRef.current, origin);
      const handoff = await requestXuangeneHandoff(origin, returnTo);
      if (!mountedRef.current || runtimeEpochRef.current !== epoch) return false;
      const shouldNavigate = handoff.status === 'handoff' || reason === 'manual';
      return applyHandoffOutcome(handoff, shouldNavigate);
    } finally {
      if (runtimeEpochRef.current === epoch) {
        handoffInFlightRef.current = false;
        if (mountedRef.current) setHandoffPending(false);
      }
    }
  }, [applyHandoffOutcome]);

  const scheduleLoginRetry = React.useCallback((origin: string) => {
    if (loginRetryTimerRef.current !== null) return;
    if (pendingResyncRef.current || signedOutRef.current) return;
    if (useXuangeneWorkspaceStore.getState().segment !== 'platform') return;
    loginRetryTimerRef.current = window.setTimeout(() => {
      loginRetryTimerRef.current = null;
      if (!mountedRef.current || !initialResolvedRef.current) return;
      if (pendingResyncRef.current || signedOutRef.current) return;
      if (useXuangeneWorkspaceStore.getState().segment !== 'platform') return;
      if (webOriginRef.current !== origin) return;
      if (!isPlatformLoginUrl(activeUrlRef.current, origin)) return;
      void attemptHandoff('auto');
    }, LOGIN_RETRY_GRACE_MS);
  }, [attemptHandoff]);

  const handleNavigationUrlChange = React.useCallback((rawNextUrl: string) => {
    if (!rawNextUrl) return;
    let nextUrl = rawNextUrl;
    const mention = parseCollabMentionHash(rawNextUrl);
    if (mention) {
      nextUrl = stripCollabMentionHash(rawNextUrl);
      // did-navigate-in-page and did-stop-loading can both report the same mention
      // URL before the guest runs the clear script; insert and clear it only once.
      const mentionKey = rawNextUrl.slice(rawNextUrl.indexOf('#'));
      if (lastHandledMentionRef.current !== mentionKey) {
        lastHandledMentionRef.current = mentionKey;
        handleCollabMention(mention);
        const webview = webviewRef.current;
        if (webview) {
          try {
            void Promise.resolve(webview.executeJavaScript(CLEAR_COLLAB_MENTION_HASH_SCRIPT)).catch(() => {});
          } catch {
            // Webview not ready; activeUrlRef already carries the clean URL.
          }
        }
      }
    } else {
      lastHandledMentionRef.current = null;
    }
    activeUrlRef.current = nextUrl;
    if (!initialResolvedRef.current) return;
    const origin = webOriginRef.current;
    if (!origin) return;
    if (isPlatformLoginUrl(nextUrl, origin)) {
      if (!pendingResyncRef.current && !signedOutRef.current && useXuangeneWorkspaceStore.getState().segment === 'platform') {
        scheduleLoginRetry(origin);
      } else {
        clearLoginRetryTimer();
      }
      return;
    }
    clearLoginRetryTimer();
    try {
      const parsed = new URL(nextUrl);
      if (parsed.origin === origin && !parsed.pathname.toLowerCase().startsWith('/unihub')) {
        consecutiveAutoRef.current = 0;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }, [clearLoginRetryTimer, scheduleLoginRetry]);

  const navigation = useWebviewNavigation(webviewElement, {
    initialUrl: initialSrc ?? '',
    onUrlChange: handleNavigationUrlChange,
  });

  const pushIframeTheme = React.useCallback(() => {
    const frame = iframeRef.current;
    const origin = webOriginRef.current;
    if (!origin || !frame?.contentWindow) return;
    try {
      frame.contentWindow.postMessage({ type: 'xuangene:theme', theme }, origin);
    } catch {
      // Frame not attached yet.
    }
  }, [theme]);

  const handleIframeLoad = React.useCallback(() => {
    iframeLoadedRef.current = true;
    setIframeLoaded(true);
    setIframeTimedOut(false);
    pushIframeTheme();
    if (pendingResyncRef.current) {
      pendingResyncRef.current = false;
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
      void attemptHandoff('auto');
    }
  }, [attemptHandoff, pushIframeTheme]);

  // Only the first time the platform view is selected is the origin fetched and the handoff minted.
  React.useEffect(() => {
    if (!platformMounted) return;
    let cancelled = false;
    void resolveXuangenePlatformOrigin().then((origin) => {
      if (cancelled || !mountedRef.current) return;
      setWebOrigin(normalizeXuangeneWebOrigin(origin) ?? 'https://www.xuangene.com');
    });
    return () => {
      cancelled = true;
    };
  }, [platformMounted, runtimeEpoch]);

  React.useEffect(() => {
    if (!platformMounted || !webOrigin || initialStartedRef.current) return;
    initialStartedRef.current = true;
    const responsibilityEpoch = runtimeEpochRef.current;
    const request = useXuangeneWorkspaceStore.getState().consumePlatformRequest();
    const returnTo = platformReturnTo(request?.url ?? null, webOrigin);
    handoffInFlightRef.current = true;
    setHandoffPending(true);
    void requestXuangeneHandoff(webOrigin, returnTo).then((handoff) => {
      handoffInFlightRef.current = false;
      if (!mountedRef.current || runtimeEpochRef.current !== responsibilityEpoch) return;
      initialResolvedRef.current = true;
      platformReadyRef.current = true;
      setPlatformReady(true);
      setHandoffPending(false);
      applyHandoffOutcome(handoff, true);
    });
  }, [applyHandoffOutcome, platformMounted, runtimeEpoch, webOrigin]);

  // First mount of the platform layer: only this initial handshake shows the skeleton.
  const platformBootstrapping = !platformReady;

  React.useEffect(() => {
    if (!platformReady || !webOrigin || !platformRequest) return;
    const request = useXuangeneWorkspaceStore.getState().consumePlatformRequest();
    if (!request) return;
    try {
      const parsed = new URL(request.url);
      if (parsed.origin !== webOrigin) return;
      navigatePlatform(parsed.href);
    } catch {
      // Ignore malformed URLs from the queue.
    }
  }, [navigatePlatform, platformReady, platformRequest, webOrigin]);

  // Platform account changes: sign-out clears the embedded platform token and
  // account switches clear it before minting the next handoff.
  React.useEffect(() => subscribePlatformAccountState((state) => {
    if (state.status !== 'signed-in') {
      const hadSyncedUser = syncedCentralUserRef.current !== null;
      signedOutRef.current = true;
      clearLoginRetryTimer();
      syncedCentralUserRef.current = null;
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
      pendingResyncRef.current = false;
      const origin = webOriginRef.current;
      if (hadSyncedUser && platformReadyRef.current && origin) {
        setHandoffNotice(false);
        setNoticeDismissed(false);
        navigatePlatform(`${origin}/unihub?logout=1`);
      }
      return;
    }
    signedOutRef.current = false;
    const syncedUser = syncedCentralUserRef.current;
    if (syncedUser === state.user.id) return;
    const origin = webOriginRef.current;
    if (!platformReadyRef.current || !origin) return;
    if (syncedUser !== null) {
      clearLoginRetryTimer();
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
      pendingResyncRef.current = true;
      setHandoffNotice(false);
      setNoticeDismissed(false);
      navigatePlatform(`${origin}/unihub?logout=1`);
      return;
    }
    void attemptHandoff('manual');
  }), [attemptHandoff, clearLoginRetryTimer, navigatePlatform]);

  // Runtime switch keeps the panel mounted: reset and handshake again on the new runtime.
  React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
    resetXuangenePlatformOriginCache();
    clearLoginRetryTimer();
    syncedCentralUserRef.current = null;
    signedOutRef.current = false;
    initialStartedRef.current = false;
    initialResolvedRef.current = false;
    platformReadyRef.current = false;
    handoffInFlightRef.current = false;
    consecutiveAutoRef.current = 0;
    lastAutoRef.current = 0;
    pendingResyncRef.current = false;
    iframeLoadedRef.current = false;
    setPlatformReady(false);
    setHandoffPending(false);
    setHandoffNotice(false);
    setNoticeDismissed(false);
    setIframeLoaded(false);
    setIframeTimedOut(false);
    setWebviewTimedOut(false);
    setIframeSrc(null);
    setInitialSrc(null);
    setWebOrigin(null);
    activeUrlRef.current = 'https://www.xuangene.com/login';
    useXuangeneWorkspaceStore.setState({ platformOrigin: null });
    setRuntimeEpoch((epoch) => epoch + 1);
  }), [clearLoginRetryTimer]);

  // Hidden platform layer retries a login page when shown again.
  const wasPlatformShownRef = React.useRef(platformActive && visible);
  React.useEffect(() => {
    const shown = platformActive && visible;
    const becameShown = shown && !wasPlatformShownRef.current;
    wasPlatformShownRef.current = shown;
    if (!becameShown || !platformReadyRef.current || !webOriginRef.current) return;
    if (signedOutRef.current) return;
    if (isPlatformLoginUrl(activeUrlRef.current, webOriginRef.current) || syncedCentralUserRef.current === null) {
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
      void attemptHandoff('auto');
    }
  }, [attemptHandoff, platformActive, visible]);

  // Electron webview: reload handoff on iframe-like refresh and push the host theme on every load.
  React.useEffect(() => {
    if (!chromium || !webviewElement) return;
    const pushTheme = () => {
      for (const script of [
        INJECT_HOST_MARKER_SCRIPT,
        `window.__xuangeneEmbedBridge?.setTheme(${JSON.stringify(theme)})`,
      ]) {
        try {
          void Promise.resolve(webviewElement.executeJavaScript(script)).catch(() => {});
        } catch {
          // View not ready.
        }
      }
    };
    const onDomReady = () => pushTheme();
    const onFinishLoad = () => {
      setWebviewTimedOut(false);
      pushTheme();
      if (pendingResyncRef.current) {
        pendingResyncRef.current = false;
        consecutiveAutoRef.current = 0;
        lastAutoRef.current = 0;
        void attemptHandoff('auto');
      }
    };
    webviewElement.addEventListener('dom-ready', onDomReady);
    webviewElement.addEventListener('did-finish-load', onFinishLoad);
    pushTheme();
    return () => {
      webviewElement.removeEventListener('dom-ready', onDomReady);
      webviewElement.removeEventListener('did-finish-load', onFinishLoad);
    };
  }, [attemptHandoff, chromium, theme, webviewElement]);

  // Web iframe: theme on load and on host theme changes; platform navigation messages.
  React.useEffect(() => {
    if (chromium) return;
    pushIframeTheme();
  }, [chromium, iframeSrc, pushIframeTheme]);

  React.useEffect(() => {
    if (chromium || !platformMounted) return;
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const origin = webOriginRef.current;
      if (!origin || event.origin !== origin) return;
      const parsedMessage = platformMessageSchema.safeParse(event.data);
      if (!parsedMessage.success) return;
      const data = parsedMessage.data;
      if (data.type === 'xuangene:navigate') {
        const pathname = data.pathname;
        const search = data.search ?? '';
        if (!pathname.startsWith('/') || pathname.startsWith('//')) return;
        let nextUrl: URL;
        try {
          nextUrl = new URL(`${pathname}${search}`, origin);
        } catch {
          return;
        }
        if (nextUrl.origin !== origin) return;
        activeUrlRef.current = nextUrl.href;
        if (isPlatformLoginUrl(nextUrl.href, origin)) {
          if (!pendingResyncRef.current && !signedOutRef.current
            && useXuangeneWorkspaceStore.getState().segment === 'platform') {
            scheduleLoginRetry(origin);
          } else {
            clearLoginRetryTimer();
          }
        } else {
          clearLoginRetryTimer();
        }
        return;
      }
      if (data.type === COLLAB_MENTION_TYPE) {
        handleCollabMention(data);
        return;
      }
      // Platform page cleared its own session; drop our sync marker so the next
      // account state or manual reload mints a fresh handoff.
      syncedCentralUserRef.current = null;
      consecutiveAutoRef.current = 0;
      lastAutoRef.current = 0;
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [chromium, clearLoginRetryTimer, platformMounted, scheduleLoginRetry]);

  React.useEffect(() => {
    if (chromium || !platformMounted || !iframeSrc) return;
    const timer = window.setTimeout(() => {
      if (!iframeLoadedRef.current) setIframeTimedOut(true);
    }, PLATFORM_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [chromium, iframeSrc, platformMounted, platformReloadNonce]);

  React.useEffect(() => {
    if (navigation.status.kind === 'ready') setWebviewTimedOut(false);
  }, [navigation.status.kind]);

  React.useEffect(() => {
    if (!chromium || !platformMounted || !initialSrc || navigation.status.kind !== 'loading') return;
    const timer = window.setTimeout(() => setWebviewTimedOut(true), PLATFORM_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [chromium, initialSrc, navigation.status.kind, platformMounted, platformReloadNonce]);

  const platformLoadFailed = chromium
    ? navigation.status.kind === 'failed' || webviewTimedOut
    : iframeTimedOut;
  const platformLoading = chromium
    ? Boolean(initialSrc) && navigation.status.kind === 'loading' && !platformLoadFailed
    : Boolean(iframeSrc) && !iframeLoaded && !platformLoadFailed;
  const reloadBusy = platformLoading || handoffPending;

  const blurLayer = React.useCallback((layer: HTMLElement | null) => {
    const active = document.activeElement;
    if (!layer || !(active instanceof HTMLElement) || active === document.body) return;
    if (layer.contains(active)) active.blur();
  }, []);

  const switchSegment = React.useCallback((next: XuangeneWorkspaceSegment, focusTab = false) => {
    const store = useXuangeneWorkspaceStore.getState();
    if (store.segment === next) return;
    blurLayer(store.segment === 'local' ? localLayerRef.current : platformLayerRef.current);
    focusSegmentTabRef.current = focusTab;
    store.setSegment(next);
  }, [blurLayer]);

  // A new pending task while the platform tab is showing brings the user back
  // to the local workbench once; the first list (including an empty list) only sets the baseline.
  React.useEffect(() => {
    let pendingIds: Set<string> | null = null;
    const syncPending = () => {
      const section = getXuangeneTasks().section;
      const isEmptyList = section?.kind === 'message' && section.messageId === 'empty';
      if (section?.kind !== 'groups' && !isEmptyList) {
        pendingIds = null;
        return;
      }
      const pending = section.kind === 'groups'
        ? section.groups.find((group) => group.id === 'pending')
        : undefined;
      const current = new Set(pending ? xuangeneGroupTasks(pending).map((task) => task.taskId) : []);
      const previous = pendingIds;
      if (previous !== null
        && [...current].some((taskId) => !previous.has(taskId))
        && useXuangeneWorkspaceStore.getState().segment === 'platform') {
        switchSegment('local');
      }
      pendingIds = current;
    };
    syncPending();
    return subscribeXuangeneTasks(syncPending);
  }, [switchSegment]);

  const previousSegmentRef = React.useRef(segment);
  React.useEffect(() => {
    const previous = previousSegmentRef.current;
    previousSegmentRef.current = segment;
    if (previous !== segment) {
      blurLayer(previous === 'local' ? localLayerRef.current : platformLayerRef.current);
    }
    if (segment === 'platform') setPlatformMounted(true);
    if (focusSegmentTabRef.current) {
      focusSegmentTabRef.current = false;
      (segment === 'platform' ? platformTabRef : localTabRef).current?.focus();
    }
  }, [blurLayer, segment]);

  const handleTabListKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const next: XuangeneWorkspaceSegment = event.key === 'Home'
      ? 'local'
      : event.key === 'End'
        ? 'platform'
        : segment === 'local' ? 'platform' : 'local';
    switchSegment(next, true);
  }, [segment, switchSegment]);

  const handleBack = React.useCallback(() => {
    if (!chromium) return;
    try {
      webviewRef.current?.goBack();
    } catch {
      // Not attached yet.
    }
  }, [chromium]);

  const handleReload = React.useCallback(() => {
    if (chromium && platformLoading) {
      try {
        webviewRef.current?.stop();
      } catch {
        // Not attached yet.
      }
      return;
    }
    void attemptHandoff('manual');
  }, [attemptHandoff, chromium, platformLoading]);

  const openInBrowserRef = React.useRef(false);
  const handleOpenExternal = React.useCallback(async () => {
    if (openInBrowserRef.current) return;
    openInBrowserRef.current = true;
    try {
      const origin = webOriginRef.current
        ?? normalizeXuangeneWebOrigin(await resolveXuangenePlatformOrigin());
      if (!origin) return;
      const handoff = await requestXuangeneHandoff(origin, platformReturnTo(activeUrlRef.current, origin));
      if (!mountedRef.current) return;
      await openExternalUrl(handoff.url);
    } finally {
      openInBrowserRef.current = false;
    }
  }, []);

  const [daemonStatus, setDaemonStatus] = React.useState<DaemonStatus>('unknown');
  const startingBlink = useWaitingBlink(daemonStatus === 'starting');
  React.useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let timer: number | null = null;
    const read = async () => {
      try {
        const result = await loadGuestServiceStatus(XUANGENE_WORKSPACE_GUEST_ID);
        if (cancelled) return;
        const status = result.ok ? result.result.status : 'failed';
        setDaemonStatus(status === 'ready' ? 'ready' : status === 'starting' ? 'starting' : 'stopped');
      } catch {
        if (!cancelled) setDaemonStatus('stopped');
      }
      if (!cancelled) timer = window.setTimeout(read, DAEMON_STATUS_POLL_MS);
    };
    void read();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [visible]);

  const daemonTitleKey = daemonStatus === 'unknown'
    ? 'sessions.sidebar.xuangene.workspace.daemonUnknown'
    : daemonStatus === 'ready'
      ? 'sessions.sidebar.xuangene.workspace.daemonReady'
      : daemonStatus === 'starting'
        ? 'sessions.sidebar.xuangene.workspace.daemonStarting'
        : 'sessions.sidebar.xuangene.workspace.daemonStopped';
  const platformViewTitle = t('sessions.sidebar.xuangene.workspace.platformTitle');
  const showNotice = handoffNotice && !noticeDismissed;

  return (
    <div
      data-xuangene-workspace=""
      data-xuangene-segment={segment}
      className="relative flex h-full w-full min-h-0 min-w-0 flex-col bg-background"
    >
      <ContextPanelHeaderToolbar>
        <div
          data-xuangene-toolbar=""
          className="@container/xuangene-toolbar flex min-w-0 flex-1 items-center gap-1 overflow-hidden pe-1 ps-1.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <span
              data-xuangene-brand-mark=""
              title={t('sessions.sidebar.xuangene.workspace.title')}
              className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-[7px] bg-[#C45634] text-white shadow-sm"
            >
              <XuangeneMark className="size-3.5" />
            </span>
            <span
              data-xuangene-brand-title=""
              // The host panel header reserves 72px for expand/close, so a
              // 380px pane leaves a 308px toolbar; below that only the mark fits.
              className="hidden truncate typography-ui-label text-foreground @min-[308px]/xuangene-toolbar:inline"
            >
              {t('sessions.sidebar.xuangene.workspace.title')}
            </span>
            <div
              data-xuangene-segment=""
              role="tablist"
              aria-label={t('sessions.sidebar.xuangene.workspace.segmentLabel')}
              onKeyDown={handleTabListKeyDown}
              className="ms-1 inline-flex h-7 shrink-0 items-center gap-px rounded-lg border border-border bg-muted/60 p-0.5"
            >
              <button
                ref={localTabRef}
                id={localTabId}
                type="button"
                role="tab"
                aria-selected={localActive}
                aria-controls={localPanelId}
                tabIndex={localActive ? 0 : -1}
                data-selected={localActive}
                title={`${t('sessions.sidebar.xuangene.workspace.local')} · ${t(daemonTitleKey)}`}
                onClick={() => switchSegment('local')}
                className={tabClass}
              >
                <span
                  data-xuangene-daemon-status={daemonStatus}
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    daemonStatus === 'ready'
                      ? 'bg-[var(--status-success)]'
                      : daemonStatus === 'starting'
                        ? cn('bg-[var(--status-warning)]', startingBlink)
                        : 'bg-muted-foreground/40',
                  )}
                />
                <span>{t('sessions.sidebar.xuangene.workspace.local')}</span>
              </button>
              <button
                ref={platformTabRef}
                id={platformTabId}
                type="button"
                role="tab"
                aria-selected={platformActive}
                aria-controls={platformPanelId}
                tabIndex={platformActive ? 0 : -1}
                data-selected={platformActive}
                onClick={() => switchSegment('platform')}
                className={tabClass}
              >
                <span>{t('sessions.sidebar.xuangene.workspace.platform')}</span>
              </button>
            </div>
            {platformActive ? (
              <div data-xuangene-platform-actions="" className="ms-auto flex shrink-0 items-center">
                {chromium ? (
                  <button
                    type="button"
                    data-action="back"
                    onClick={handleBack}
                    disabled={!navigation.canGoBack}
                    title={t('sessions.sidebar.xuangene.workspace.back')}
                    aria-label={t('sessions.sidebar.xuangene.workspace.back')}
                    className={toolbarIconClass}
                  >
                    <Icon name="arrow-left" className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  data-action="reload"
                  onClick={handleReload}
                  title={platformLoading ? t('sessions.sidebar.xuangene.workspace.stop') : t('sessions.sidebar.xuangene.workspace.reload')}
                  aria-label={platformLoading ? t('sessions.sidebar.xuangene.workspace.stop') : t('sessions.sidebar.xuangene.workspace.reload')}
                  className={toolbarIconClass}
                >
                  <Icon name="refresh" className={cn('size-3.5', reloadBusy && 'motion-safe:animate-spin')} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-action="external"
                  onClick={() => void handleOpenExternal()}
                  title={t('sessions.sidebar.xuangene.workspace.openInBrowser')}
                  aria-label={t('sessions.sidebar.xuangene.workspace.openInBrowser')}
                  className={toolbarIconClass}
                >
                  <Icon name="external-link" className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
          <div className="sr-only" role="status" aria-live="polite">
            {reloadBusy && platformReady ? t('sessions.sidebar.xuangene.workspace.loadingStatus') : ''}
          </div>
        </div>
      </ContextPanelHeaderToolbar>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
        <div
          ref={localLayerRef}
          id={localPanelId}
          role="tabpanel"
          aria-labelledby={localTabId}
          aria-hidden={!localActive}
          inert={!localActive || undefined}
          data-xuangene-layer="local"
          className={cn(
            'absolute inset-0 min-h-0 min-w-0 bg-background',
            localActive ? 'z-10' : hiddenLayerClass,
          )}
        >
          <PluginPane mode={mode} />
        </div>

        {platformMounted ? (
          <div
            ref={platformLayerRef}
            id={platformPanelId}
            role="tabpanel"
            aria-labelledby={platformTabId}
            aria-hidden={!platformActive}
            inert={!platformActive || undefined}
            data-xuangene-layer="platform"
            className={cn(
              'absolute inset-0 min-h-0 min-w-0 bg-background',
              platformActive ? 'z-10' : hiddenLayerClass,
            )}
          >
            {showNotice ? (
              <div
                data-xuangene-handoff-notice=""
                role="status"
                className="absolute inset-x-2 top-2 z-20 flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-warning)_35%,transparent)] bg-background/95 px-2.5 py-2 text-xs text-foreground shadow-sm backdrop-blur-sm"
              >
                <span
                  aria-hidden="true"
                  className="mt-1 size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium leading-snug">{t('sessions.sidebar.xuangene.workspace.handoffFailedTitle')}</div>
                  <div className="text-[11px] leading-snug text-muted-foreground">{t('sessions.sidebar.xuangene.workspace.handoffFailedBody')}</div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={handoffPending}
                  onClick={() => void attemptHandoff('manual')}
                  className="h-6 shrink-0 px-2 text-[11px]"
                >
                  {t('sessions.sidebar.xuangene.workspace.retry')}
                </Button>
                <button
                  type="button"
                  aria-label={t('sessions.sidebar.xuangene.workspace.dismiss')}
                  title={t('sessions.sidebar.xuangene.workspace.dismiss')}
                  onClick={() => setNoticeDismissed(true)}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary-base)]"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            ) : null}

            {platformBootstrapping ? (
              <div
                data-xuangene-loading=""
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center"
              >
                <div className="absolute inset-0 overflow-hidden p-4" aria-hidden="true">
                  <div className="grid h-full grid-cols-2 gap-4 opacity-60">
                    <div className="flex flex-col gap-3">
                      <Skeleton className="h-5 w-2/3 rounded" />
                      <Skeleton className="h-24 rounded-lg" />
                      <Skeleton className="h-16 rounded-lg" />
                    </div>
                    <div className="flex flex-col gap-3">
                      <Skeleton className="h-5 w-1/2 rounded" />
                      <Skeleton className="h-12 rounded-lg" />
                      <Skeleton className="h-28 rounded-lg" />
                    </div>
                  </div>
                </div>
                <div className="relative z-10 flex flex-col items-center gap-2 rounded-xl border border-border bg-background/90 px-4 py-3 shadow-sm">
                  <Spinner className="size-5" aria-hidden />
                  <div className="typography-ui-header text-foreground">
                    {t('sessions.sidebar.xuangene.workspace.connecting')}
                  </div>
                  <div className="typography-micro text-muted-foreground">
                    {t('sessions.sidebar.xuangene.workspace.connectingHint')}
                  </div>
                </div>
              </div>
            ) : null}

            {platformLoadFailed ? (
              <div
                data-xuangene-failed=""
                role="alert"
                className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center"
              >
                <div className="typography-ui-header text-foreground">
                  {t('sessions.sidebar.xuangene.workspace.loadFailed')}
                </div>
                <div className="typography-micro text-muted-foreground">
                  {t('sessions.sidebar.xuangene.workspace.loadFailedHint')}
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={handoffPending}
                    onClick={handleReload}
                  >
                    {t('sessions.sidebar.xuangene.workspace.retry')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => void handleOpenExternal()}
                  >
                    {t('sessions.sidebar.xuangene.workspace.openInBrowser')}
                  </Button>
                </div>
              </div>
            ) : null}

            {chromium ? (
              initialSrc ? (
                <webview
                  ref={attachWebview}
                  src={initialSrc}
                  title={platformViewTitle}
                  partition={BROWSER_PARTITION}
                  allowpopups
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    backgroundColor: 'var(--background)',
                  }}
                />
              ) : null
            ) : iframeSrc ? (
              <iframe
                ref={iframeRef}
                key={`${iframeSrc}|${platformReloadNonce}`}
                src={iframeSrc}
                title={platformViewTitle}
                onLoad={handleIframeLoad}
                className="h-full w-full border-none bg-background"
                sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};
