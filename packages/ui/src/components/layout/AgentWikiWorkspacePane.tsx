import React from 'react';
import { z } from 'zod';

import { useWebviewNavigation } from '@/components/browser/useWebviewNavigation';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { proxyGuestRequest } from '@/lib/guests/oauth';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { useI18n } from '@/lib/i18n';
import { subscribePlatformAccountState } from '@/lib/platformAccount';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { useInputStore } from '@/sync/input-store';
import { ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';

const AGENTWIKI_WORKSPACE_GUEST_ID = 'openchamber-builtin-agentwiki';
const DEFAULT_WEB_ORIGIN = 'https://agentwiki.quukk.com';
const BROWSER_PARTITION = 'persist:openchamber-browser';
const WEB_ORIGIN_STORAGE_KEY = 'openchamber.agentwiki.webOrigin';
const MISMATCH_DISMISS_STORAGE_KEY = 'openchamber.agentwiki.dismissedMismatchKey';

const isChromiumHost = (): boolean => Boolean(globalThis.window?.__OPENCHAMBER_ELECTRON__);

const handoffDiagnosticSchema = z.object({
  httpStatus: z.number().int().positive().optional(),
  code: z.string().min(1).max(64).optional(),
  requestId: z.string().min(1).max(128).optional(),
  authorityOrigin: z.string().min(1).max(256).optional(),
  targetOrigin: z.string().min(1).max(256).optional(),
});

const handoffResponseSchema = z.object({
  status: z.enum(['handoff', 'direct', 'signed-out']),
  centralUserId: z.string().nullable(),
  url: z.string().min(1),
  reason: z.enum(['legacy_password_required', 'environment_mismatch']).optional(),
  diagnostic: handoffDiagnosticSchema.optional(),
});

const serviceStatusSchema = z.object({
  connected: z.boolean(),
  defaultServerUrl: z.string().optional(),
  agentWikiHome: z.string(),
  connection: z.object({
    id: z.string(),
    serverUrl: z.string(),
    agentId: z.string().optional(),
    spaceId: z.string().optional(),
    hasCredential: z.boolean(),
  }).nullable(),
  runtime: z.object({
    installed: z.boolean(),
    version: z.string().nullable().optional(),
    electronRunAsNode: z.boolean().optional(),
  }),
  recommendedCommand: z.array(z.string()).nullable(),
});

const hostMcpStatusSchema = z.object({
  registered: z.boolean(),
  disabled: z.boolean(),
  ownedByAgentWiki: z.boolean(),
  conflict: z.boolean(),
});

const onboardSessionSchema = z.object({
  sessionId: z.string(),
  serverBaseUrl: z.string(),
  stage: z.enum(['authorization', 'input', 'completing', 'completed', 'failed']),
  authorizationUrl: z.string(),
  userCode: z.string().optional(),
  spaces: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  connection: z.object({
    id: z.string(),
    serverUrl: z.string(),
    spaceId: z.string().optional(),
  }).optional(),
  recommendedCommand: z.array(z.string()).nullable().optional(),
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }).nullable().optional(),
});

const installJobSchema = z.object({
  running: z.boolean().optional(),
  ok: z.boolean().nullable().optional(),
  error: z.string().nullable().optional(),
  command: z.array(z.string()).nullable().optional(),
  electronRunAsNode: z.boolean().optional(),
});

const errorPayloadSchema = z.object({
  error: z.string().optional(),
});

const attachCodePayloadSchema = z.object({
  connection: z.object({
    id: z.string().optional(),
    spaceId: z.string().optional(),
  }).optional(),
});

const agentRoleSchema = z.enum(['reader', 'editor', 'publisher']);

const doctorSchema = z.object({
  ok: z.boolean(),
  spacesCount: z.number(),
  checks: z.array(z.object({
    name: z.string(),
    status: z.enum(['pass', 'warn', 'fail']),
    detail: z.string(),
  })),
});

const pageSnapshotSchema = z.object({
  url: z.string(),
  title: z.string(),
  pageId: z.string().nullable(),
  spaceId: z.string().nullable(),
  content: z.string().nullable(),
});

type HandoffResponse = z.infer<typeof handoffResponseSchema>;
type ServiceStatus = z.infer<typeof serviceStatusSchema>;
type HostMcpStatus = z.infer<typeof hostMcpStatusSchema>;
type OnboardSession = z.infer<typeof onboardSessionSchema>;
type AgentRole = z.infer<typeof agentRoleSchema>;
type DoctorResult = z.infer<typeof doctorSchema>;
type PageSnapshot = z.infer<typeof pageSnapshotSchema>;

type AgentWikiLocation = {
  pageId: string | null;
  spaceId: string | null;
  pathname: string;
};

type McpSyncPayload = {
  command: string[];
  agentWikiHome?: string;
  electronRunAsNode?: boolean;
};

type HandoffDiagnostic = z.infer<typeof handoffDiagnosticSchema>;
type HandoffNoticeKind = 'legacy' | 'mismatch' | 'failed' | null;

function formatHandoffDiagnostic(diagnostic: HandoffDiagnostic | null): string {
  if (!diagnostic) return '';
  if (diagnostic.authorityOrigin && diagnostic.targetOrigin) {
    try {
      return ` (${new URL(diagnostic.authorityOrigin).host} → ${new URL(diagnostic.targetOrigin).host})`;
    } catch {
      return ` (${diagnostic.authorityOrigin} → ${diagnostic.targetOrigin})`;
    }
  }
  const parts: string[] = [];
  if (diagnostic.httpStatus) parts.push(`HTTP ${diagnostic.httpStatus}`);
  if (diagnostic.code) parts.push(diagnostic.code);
  if (diagnostic.requestId) parts.push(diagnostic.requestId);
  return parts.length > 0 ? ` (${parts.join(' · ')})` : '';
}

type AttachMetadata = {
  spaceId?: string;
  pageId?: string;
};

type AgentWikiWorkspacePaneProps = {
  directory?: string | null;
  visible?: boolean;
};

function parseJsonWithSchema<T>(raw: string, schema: z.ZodType<T>): T | null {
  if (!raw) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const originOfServerUrl = (rawUrl: string | undefined | null): string => {
  if (!rawUrl) return DEFAULT_WEB_ORIGIN;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Keep default origin.
  }
  return DEFAULT_WEB_ORIGIN;
};

const readStoredWebOrigin = (): string => {
  try {
    const saved = localStorage.getItem(WEB_ORIGIN_STORAGE_KEY);
    return saved ? originOfServerUrl(saved) : DEFAULT_WEB_ORIGIN;
  } catch {
    return DEFAULT_WEB_ORIGIN;
  }
};

const writeStoredWebOrigin = (origin: string): void => {
  try {
    localStorage.setItem(WEB_ORIGIN_STORAGE_KEY, origin);
  } catch {
    // Storage unavailable.
  }
};

const mismatchKeyFor = (diagnostic: HandoffDiagnostic | null): string | null => {
  if (!diagnostic?.authorityOrigin || !diagnostic?.targetOrigin) return null;
  return `${diagnostic.authorityOrigin}|${diagnostic.targetOrigin}`;
};

const readDismissedMismatchKey = (): string | null => {
  try {
    return localStorage.getItem(MISMATCH_DISMISS_STORAGE_KEY);
  } catch {
    return null;
  }
};

const writeDismissedMismatchKey = (key: string): void => {
  try {
    localStorage.setItem(MISMATCH_DISMISS_STORAGE_KEY, key);
  } catch {
    // Storage unavailable.
  }
};

const cleanDocumentTitle = (rawTitle: string): string => (
  rawTitle
    .replace(/\s*[-|·]\s*(天枢\s*·?\s*)?AgentWiki.*$/i, '')
    .replace(/\s*[-|·]\s*天枢.*$/i, '')
    .trim()
);

const parseAgentWikiLocation = (rawUrl: string): AgentWikiLocation => {
  try {
    const parsed = new URL(rawUrl);
    const pageMatch = parsed.pathname.match(/^\/pages\/([^/?#]+)/);
    if (pageMatch?.[1]) {
      return { pageId: decodeURIComponent(pageMatch[1]), spaceId: null, pathname: parsed.pathname };
    }
    const spaceMatch = parsed.pathname.match(/^\/spaces\/([^/?#]+)/);
    if (spaceMatch?.[1]) {
      return { pageId: null, spaceId: decodeURIComponent(spaceMatch[1]), pathname: parsed.pathname };
    }
    return { pageId: null, spaceId: null, pathname: parsed.pathname };
  } catch {
    return { pageId: null, spaceId: null, pathname: '/dashboard' };
  }
};

const TianshuMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 256 256"
    aria-hidden="true"
    className={cn('size-4 shrink-0', className)}
  >
    <g transform="translate(128 128) rotate(45)" fill="none" stroke="#155DFC" strokeWidth="28" strokeLinecap="butt" strokeLinejoin="round">
      <path d="M -40 -18 L -59 -18 A 22 22 0 0 1 -81 -40 L -81 -59 A 22 22 0 0 1 -59 -81 L -40 -81 A 22 22 0 0 1 -18 -59 L -18 -4" />
      <path d="M -40 -18 L -59 -18 A 22 22 0 0 1 -81 -40 L -81 -59 A 22 22 0 0 1 -59 -81 L -40 -81 A 22 22 0 0 1 -18 -59 L -18 -4" transform="rotate(90)" />
      <path d="M -40 -18 L -59 -18 A 22 22 0 0 1 -81 -40 L -81 -59 A 22 22 0 0 1 -59 -81 L -40 -81 A 22 22 0 0 1 -18 -59 L -18 -4" transform="rotate(180)" />
      <path d="M -40 -18 L -59 -18 A 22 22 0 0 1 -81 -40 L -81 -59 A 22 22 0 0 1 -59 -81 L -40 -81 A 22 22 0 0 1 -18 -59 L -18 -4" transform="rotate(270)" />
    </g>
  </svg>
);

const buildInPageAuthCheckScript = (): string => `
(() => {
  try {
    const path = String(window.location.pathname || '');
    const hash = String(window.location.hash || '').toLowerCase();
    if (
      path.startsWith('/unihub')
      || path.startsWith('/login')
      || path.startsWith('/register')
      || hash.includes('login')
      || hash.includes('register')
    ) {
      return false;
    }
    let token = '';
    const rawSession = window.localStorage.getItem('agentwiki.auth.session');
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed && typeof parsed.token === 'string') {
        token = parsed.token.trim();
      }
    }
    if (!token) {
      token = String(window.localStorage.getItem('token') || '').trim();
    }
    if (!token) return false;
    const segments = token.split('.');
    if (segments.length === 3 && segments[1]) {
      const base64 = segments[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(base64));
      if (payload && typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
})();
`;

const buildInPageSnapshotScript = (): string => `
(async () => {
  const url = String(window.location.href || '');
  const title = String(document.title || '');
  const pageMatch = window.location.pathname.match(/^\\/pages\\/([^/?#]+)/);
  const spaceMatch = window.location.pathname.match(/^\\/spaces\\/([^/?#]+)/);
  const pageId = pageMatch && pageMatch[1] ? decodeURIComponent(pageMatch[1]) : null;
  let spaceId = spaceMatch && spaceMatch[1] ? decodeURIComponent(spaceMatch[1]) : null;
  if (!pageId) {
    return { url, title, pageId: null, spaceId, content: null };
  }
  let token = '';
  try {
    const rawSession = window.localStorage.getItem('agentwiki.auth.session');
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed && typeof parsed.token === 'string') token = parsed.token;
    }
    if (!token) {
      token = window.localStorage.getItem('token') || '';
    }
  } catch {}
  try {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch('/api/pages/' + encodeURIComponent(pageId), { headers });
    if (res.ok) {
      const data = await res.json();
      const resolvedTitle = typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : title;
      const resolvedContent = typeof data?.content === 'string'
        ? data.content
        : (typeof data?.currentVersion?.content === 'string' ? data.currentVersion.content : null);
      if (typeof data?.spaceId === 'string' && data.spaceId) spaceId = data.spaceId;
      return { url, title: resolvedTitle, pageId, spaceId, content: resolvedContent };
    }
  } catch {}
  return { url, title, pageId, spaceId, content: null };
})()
`;

const HANDOFF_REQUEST_TIMEOUT_MS = 15_000;
const AUTO_HANDOFF_COOLDOWN_MS = 10_000;
const MAX_CONSECUTIVE_AUTO_HANDOFFS = 2;
const LOGIN_RETRY_GRACE_MS = 8_000;
const AUTH_CONFIRM_SETTLE_MS = 120;

function isAgentWikiRegisterUrl(rawUrl: string, webOrigin: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== webOrigin) return false;
    if (parsed.pathname === '/register') return true;
    return parsed.hash.toLowerCase().includes('register')
      || parsed.searchParams.get('mode') === 'register';
  } catch {
    return false;
  }
}

function isAgentWikiUnauthenticatedUrl(rawUrl: string, webOrigin: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== webOrigin) return false;
    if (parsed.pathname === '/login' || parsed.pathname === '/register') return true;
    if (parsed.pathname === '/' || parsed.pathname === '') {
      const lowerHash = parsed.hash.toLowerCase();
      return lowerHash.includes('login')
        || lowerHash.includes('register')
        || parsed.searchParams.get('mode') === 'register'
        || parsed.searchParams.get('intent') === 'workspace'
        || parsed.searchParams.has('returnTo')
        || parsed.search === '';
    }
    return false;
  } catch {
    return false;
  }
}

function resolveHandoffReturnTo(rawUrl: string, webOrigin: string): string {
  try {
    const current = new URL(rawUrl);
    if (
      current.origin === webOrigin
      && !current.pathname.startsWith('/unihub')
      && !isAgentWikiUnauthenticatedUrl(rawUrl, webOrigin)
    ) {
      return `${current.pathname}${current.search}${current.hash}` || '/dashboard';
    }
  } catch {
    // Fall back to dashboard.
  }
  return '/dashboard';
}

async function requestWebHandoff(origin: string, returnTo = '/dashboard'): Promise<HandoffResponse> {
  const fallback: HandoffResponse = { status: 'direct', centralUserId: null, url: `${origin}${returnTo}` };
  try {
    const response = await runtimeFetch('/api/platform-account/agentwiki/web-handoff', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin, returnTo }),
      signal: AbortSignal.timeout(HANDOFF_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      return fallback;
    }
    const parsed = handoffResponseSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export const AgentWikiWorkspacePane: React.FC<AgentWikiWorkspacePaneProps> = ({ directory = null, visible = true }) => {
  const { locale, t } = useI18n();
  const zh = locale !== 'en';
  const effectiveDirectory = directory ?? '';
  const [chromium] = React.useState(isChromiumHost);

  const [webOrigin, setWebOrigin] = React.useState<string>(readStoredWebOrigin);
  const webOriginRef = React.useRef<string>(webOrigin);
  webOriginRef.current = webOrigin;
  const [runtimeEpoch, setRuntimeEpoch] = React.useState(0);
  const runtimeEpochRef = React.useRef(runtimeEpoch);
  runtimeEpochRef.current = runtimeEpoch;
  const [initialSrc, setInitialSrc] = React.useState<string | null>(null);
  const [iframeSrc, setIframeSrc] = React.useState<string | null>(null);
  const [iframeReloadNonce, setIframeReloadNonce] = React.useState(0);
  const [handoffPending, setHandoffPending] = React.useState(false);
  const [handoffNoticeKind, setHandoffNoticeKind] = React.useState<HandoffNoticeKind>(null);
  const [handoffDiagnostic, setHandoffDiagnostic] = React.useState<HandoffDiagnostic | null>(null);
  const [noticeDismissed, setNoticeDismissed] = React.useState(false);

  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const syncedCentralUserRef = React.useRef<string | null>(null);
  const signedOutRef = React.useRef(false);
  const environmentMismatchRef = React.useRef(false);
  const pendingMismatchDiagnosticRef = React.useRef<HandoffDiagnostic | null>(null);
  const activeUrlRef = React.useRef<string>(`${webOrigin}/dashboard`);
  const handoffInFlightRef = React.useRef(false);
  const initialHandoffResolvedRef = React.useRef(false);
  const loginRetryTimerRef = React.useRef<number | null>(null);
  const authConfirmTimerRef = React.useRef<number | null>(null);
  const lastAutoHandoffAtRef = React.useRef(0);
  const consecutiveAutoHandoffsRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const wasVisibleRef = React.useRef(visible);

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

  const clearAuthConfirmTimer = React.useCallback(() => {
    if (authConfirmTimerRef.current !== null) {
      window.clearTimeout(authConfirmTimerRef.current);
      authConfirmTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => () => {
    clearLoginRetryTimer();
    clearAuthConfirmTimer();
  }, [clearAuthConfirmTimer, clearLoginRetryTimer]);

  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
    setWebviewElement(node);
  }, []);

  const navigateWorkspace = React.useCallback((targetUrl: string) => {
    clearLoginRetryTimer();
    activeUrlRef.current = targetUrl;
    if (!chromium) {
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

  const clearHandoffNotice = React.useCallback(() => {
    setHandoffNoticeKind(null);
    setHandoffDiagnostic(null);
  }, []);

  const revealPendingMismatchNotice = React.useCallback(() => {
    const diagnostic = pendingMismatchDiagnosticRef.current;
    if (!environmentMismatchRef.current) return;
    const key = mismatchKeyFor(diagnostic);
    if (key && readDismissedMismatchKey() === key) return;
    setHandoffNoticeKind('mismatch');
    setHandoffDiagnostic(diagnostic);
    setNoticeDismissed(false);
  }, []);

  const updateNoticeFromDirectHandoff = React.useCallback((handoff: HandoffResponse, showWhenSignedOut: boolean) => {
    if (handoff.reason === 'legacy_password_required') {
      environmentMismatchRef.current = false;
      pendingMismatchDiagnosticRef.current = null;
      setHandoffNoticeKind('legacy');
      setHandoffDiagnostic(null);
      setNoticeDismissed(false);
      return;
    }
    if (handoff.reason === 'environment_mismatch') {
      const diagnostic = handoff.diagnostic ?? null;
      environmentMismatchRef.current = true;
      pendingMismatchDiagnosticRef.current = diagnostic;
      if (showWhenSignedOut) {
        setHandoffNoticeKind('mismatch');
        setHandoffDiagnostic(diagnostic);
        setNoticeDismissed(false);
        return;
      }
      const key = mismatchKeyFor(diagnostic);
      if (key && readDismissedMismatchKey() === key) {
        clearHandoffNotice();
        return;
      }
      // On Chromium hosts, wait for in-page navigation/auth check before showing
      // the notice so users already signed into AgentWiki enter silently.
      if (!chromium) {
        setHandoffNoticeKind('mismatch');
        setHandoffDiagnostic(diagnostic);
        setNoticeDismissed(false);
      } else {
        clearHandoffNotice();
      }
      return;
    }
    environmentMismatchRef.current = false;
    pendingMismatchDiagnosticRef.current = null;
    if (handoff.centralUserId !== null || showWhenSignedOut) {
      setHandoffNoticeKind('failed');
      setHandoffDiagnostic(handoff.diagnostic ?? null);
      setNoticeDismissed(false);
    }
  }, [chromium, clearHandoffNotice]);

  const attemptHandoffRecovery = React.useCallback(async (reason: 'auto' | 'manual'): Promise<boolean> => {
    if (handoffInFlightRef.current) return false;
    const now = Date.now();
    if (reason === 'auto') {
      if (consecutiveAutoHandoffsRef.current >= MAX_CONSECUTIVE_AUTO_HANDOFFS) return false;
      if (now - lastAutoHandoffAtRef.current < AUTO_HANDOFF_COOLDOWN_MS) return false;
      lastAutoHandoffAtRef.current = now;
      consecutiveAutoHandoffsRef.current += 1;
    } else {
      signedOutRef.current = false;
      consecutiveAutoHandoffsRef.current = 0;
      lastAutoHandoffAtRef.current = 0;
    }
    const epoch = runtimeEpochRef.current;
    handoffInFlightRef.current = true;
    setHandoffPending(true);
    try {
      const returnTo = resolveHandoffReturnTo(activeUrlRef.current, webOrigin);
      const handoff = await requestWebHandoff(webOrigin, returnTo);
      if (!mountedRef.current || runtimeEpochRef.current !== epoch) return false;
      if (handoff.status === 'handoff') {
        signedOutRef.current = false;
        environmentMismatchRef.current = false;
        pendingMismatchDiagnosticRef.current = null;
        syncedCentralUserRef.current = handoff.centralUserId;
        clearHandoffNotice();
        setNoticeDismissed(false);
        navigateWorkspace(handoff.url);
        return true;
      }
      if (handoff.status === 'signed-out') {
        signedOutRef.current = true;
        environmentMismatchRef.current = false;
        pendingMismatchDiagnosticRef.current = null;
        syncedCentralUserRef.current = null;
        clearHandoffNotice();
        setNoticeDismissed(false);
        return false;
      }
      syncedCentralUserRef.current = null;
      updateNoticeFromDirectHandoff(handoff, reason === 'manual');
      if (reason === 'manual') {
        navigateWorkspace(handoff.url);
      }
      return false;
    } finally {
      if (runtimeEpochRef.current === epoch) {
        handoffInFlightRef.current = false;
        if (mountedRef.current) setHandoffPending(false);
      }
    }
  }, [clearHandoffNotice, navigateWorkspace, updateNoticeFromDirectHandoff, webOrigin]);

  const scheduleLoginRetry = React.useCallback((origin: string) => {
    if (loginRetryTimerRef.current !== null || signedOutRef.current || environmentMismatchRef.current) return;
    loginRetryTimerRef.current = window.setTimeout(() => {
      loginRetryTimerRef.current = null;
      if (!mountedRef.current || !initialHandoffResolvedRef.current || signedOutRef.current || environmentMismatchRef.current) return;
      if (webOriginRef.current !== origin) return;
      if (!isAgentWikiUnauthenticatedUrl(activeUrlRef.current, origin)) return;
      if (isAgentWikiRegisterUrl(activeUrlRef.current, origin)) return;
      void attemptHandoffRecovery('auto');
    }, LOGIN_RETRY_GRACE_MS);
  }, [attemptHandoffRecovery]);

  const handleNavigationUrlChange = React.useCallback((nextUrl: string) => {
    if (!nextUrl) return;
    activeUrlRef.current = nextUrl;
    if (!initialHandoffResolvedRef.current) return;
    if (isAgentWikiRegisterUrl(nextUrl, webOrigin)) {
      clearAuthConfirmTimer();
      clearLoginRetryTimer();
      return;
    }
    if (isAgentWikiUnauthenticatedUrl(nextUrl, webOrigin)) {
      clearAuthConfirmTimer();
      // When cross-environment handoff is suppressed, keep the AgentWiki session
      // independent and surface the gentle mismatch notice only on login pages.
      if (environmentMismatchRef.current) {
        clearLoginRetryTimer();
        revealPendingMismatchNotice();
        return;
      }
      // Wait for redirects or in-flight handoffs to settle before minting a
      // recovery handoff, preventing premature exhaustion of the retry budget.
      if (!signedOutRef.current) {
        scheduleLoginRetry(webOrigin);
      } else {
        clearLoginRetryTimer();
      }
      return;
    }
    clearLoginRetryTimer();
    try {
      const parsed = new URL(nextUrl);
      if (parsed.origin === webOrigin && !parsed.pathname.startsWith('/unihub')) {
        if (syncedCentralUserRef.current !== null) {
          clearAuthConfirmTimer();
          consecutiveAutoHandoffsRef.current = 0;
          clearHandoffNotice();
          return;
        }
        if (chromium) {
          clearAuthConfirmTimer();
          const epoch = runtimeEpochRef.current;
          const expectedOrigin = webOrigin;
          authConfirmTimerRef.current = window.setTimeout(() => {
            authConfirmTimerRef.current = null;
            if (!mountedRef.current || runtimeEpochRef.current !== epoch) return;
            if (isAgentWikiUnauthenticatedUrl(activeUrlRef.current, expectedOrigin)) return;
            const webview = webviewRef.current;
            if (!webview) return;
            void Promise.race([
              webview.executeJavaScript(buildInPageAuthCheckScript(), false),
              new Promise<false>((resolve) => window.setTimeout(() => resolve(false), 1500)),
            ]).then((confirmed) => {
              if (!mountedRef.current || runtimeEpochRef.current !== epoch) return;
              if (confirmed === true && !isAgentWikiUnauthenticatedUrl(activeUrlRef.current, expectedOrigin)) {
                consecutiveAutoHandoffsRef.current = 0;
                clearHandoffNotice();
              } else if (environmentMismatchRef.current) {
                revealPendingMismatchNotice();
              }
            }).catch(() => undefined);
          }, AUTH_CONFIRM_SETTLE_MS);
        }
      }
    } catch {
      // Ignore malformed URLs.
    }
  }, [chromium, clearAuthConfirmTimer, clearHandoffNotice, clearLoginRetryTimer, revealPendingMismatchNotice, scheduleLoginRetry, webOrigin]);

  const navigation = useWebviewNavigation(webviewElement, {
    initialUrl: initialSrc ?? '',
    onUrlChange: handleNavigationUrlChange,
  });

  // Resolve initial URL with automatic SuperWagie UniHub handoff (or direct persistent session).
  React.useEffect(() => {
    let cancelled = false;
    const epoch = runtimeEpochRef.current;
    handoffInFlightRef.current = true;
    setHandoffPending(true);
    void requestWebHandoff(webOrigin, '/dashboard').then((handoff) => {
      if (runtimeEpochRef.current === epoch) {
        handoffInFlightRef.current = false;
        if (mountedRef.current) setHandoffPending(false);
      }
      if (cancelled || !mountedRef.current || runtimeEpochRef.current !== epoch) return;
      initialHandoffResolvedRef.current = true;
      if (handoff.status === 'handoff') {
        signedOutRef.current = false;
        environmentMismatchRef.current = false;
        pendingMismatchDiagnosticRef.current = null;
        syncedCentralUserRef.current = handoff.centralUserId;
        clearHandoffNotice();
        setNoticeDismissed(false);
      } else if (handoff.status === 'signed-out') {
        signedOutRef.current = true;
        environmentMismatchRef.current = false;
        pendingMismatchDiagnosticRef.current = null;
        syncedCentralUserRef.current = null;
        clearHandoffNotice();
        setNoticeDismissed(false);
      } else {
        signedOutRef.current = false;
        updateNoticeFromDirectHandoff(handoff, false);
      }
      activeUrlRef.current = handoff.url;
      if (chromium) {
        if (webviewRef.current) {
          if (handoff.status === 'handoff') navigateWorkspace(handoff.url);
        } else {
          setInitialSrc((prev) => (prev === null || handoff.status === 'handoff' ? handoff.url : prev));
        }
      } else {
        setIframeSrc((prev) => (prev === null || handoff.status === 'handoff' ? handoff.url : prev));
      }
    });
    return () => {
      cancelled = true;
      handoffInFlightRef.current = false;
    };
  }, [chromium, clearHandoffNotice, navigateWorkspace, runtimeEpoch, updateNoticeFromDirectHandoff, webOrigin]);

  // Re-attempt seamless handoff when reopening the kept-alive panel if it is
  // currently unauthenticated or never completed a handoff.
  React.useEffect(() => {
    const becameVisible = visible && !wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!becameVisible || !initialHandoffResolvedRef.current || signedOutRef.current || environmentMismatchRef.current) return;
    if (isAgentWikiRegisterUrl(activeUrlRef.current, webOrigin)) return;
    if (isAgentWikiUnauthenticatedUrl(activeUrlRef.current, webOrigin) || syncedCentralUserRef.current === null) {
      consecutiveAutoHandoffsRef.current = 0;
      lastAutoHandoffAtRef.current = 0;
      void attemptHandoffRecovery('auto');
    }
  }, [attemptHandoffRecovery, visible, webOrigin]);

  // Keep embedded AgentWiki signed into the same UniHub account when SuperWagie's user signs in, switches, or signs out.
  React.useEffect(() => subscribePlatformAccountState((state, runtimeKey) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (state.status !== 'signed-in') {
      const hadSyncedUser = syncedCentralUserRef.current !== null;
      signedOutRef.current = true;
      clearLoginRetryTimer();
      clearAuthConfirmTimer();
      syncedCentralUserRef.current = null;
      consecutiveAutoHandoffsRef.current = 0;
      lastAutoHandoffAtRef.current = 0;
      clearHandoffNotice();
      setNoticeDismissed(false);
      if (hadSyncedUser && initialHandoffResolvedRef.current) {
        navigateWorkspace(`${webOrigin}/unihub?logout=1`);
      }
      return;
    }
    signedOutRef.current = false;
    const previousSyncedUser = syncedCentralUserRef.current;
    if (previousSyncedUser === state.user.id) return;
    const returnTo = resolveHandoffReturnTo(activeUrlRef.current, webOrigin);
    const epoch = runtimeEpochRef.current;
    void requestWebHandoff(webOrigin, returnTo).then((handoff) => {
      if (!mountedRef.current || runtimeEpochRef.current !== epoch) return;
      if (handoff.status === 'handoff') {
        environmentMismatchRef.current = false;
        pendingMismatchDiagnosticRef.current = null;
        syncedCentralUserRef.current = handoff.centralUserId ?? state.user.id;
        consecutiveAutoHandoffsRef.current = 0;
        lastAutoHandoffAtRef.current = 0;
        clearHandoffNotice();
        setNoticeDismissed(false);
        navigateWorkspace(handoff.url);
        return;
      }
      syncedCentralUserRef.current = null;
      if (handoff.status === 'direct') {
        updateNoticeFromDirectHandoff(handoff, false);
      }
      if (previousSyncedUser !== null) {
        navigateWorkspace(`${webOrigin}/unihub?logout=1&returnTo=${encodeURIComponent(returnTo)}`);
      }
    });
  }), [clearAuthConfirmTimer, clearHandoffNotice, clearLoginRetryTimer, navigateWorkspace, updateNoticeFromDirectHandoff, webOrigin]);

  // --- MCP status & lightweight header popover state ------------------------
  const [popoverOpen, setPopoverOpen] = React.useState(false);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);

  const [serviceStatus, setServiceStatus] = React.useState<ServiceStatus | null>(null);
  const [hostMcpStatus, setHostMcpStatus] = React.useState<HostMcpStatus | null>(null);
  const [mcpLoading, setMcpLoading] = React.useState(false);
  const [mcpBusy, setMcpBusy] = React.useState(false);
  const [mcpProgress, setMcpProgress] = React.useState('');
  const [mcpError, setMcpError] = React.useState<string | null>(null);
  const [doctorResult, setDoctorResult] = React.useState<DoctorResult | null>(null);
  const [disconnectConfirm, setDisconnectConfirm] = React.useState(false);

  const [onboardSession, setOnboardSession] = React.useState<OnboardSession | null>(null);
  const [showCodeEntry, setShowCodeEntry] = React.useState(false);
  const [installCode, setInstallCode] = React.useState('');
  const [spaceMode, setSpaceMode] = React.useState<'existing' | 'create'>('existing');
  const [selectedSpaceId, setSelectedSpaceId] = React.useState('');
  const [newSpaceName, setNewSpaceName] = React.useState('');
  const [agentName, setAgentName] = React.useState('SuperWagie');
  const [agentRole, setAgentRole] = React.useState<AgentRole>('editor');

  const [attaching, setAttaching] = React.useState(false);

  const mcpReady = Boolean(
    serviceStatus?.connected
    && hostMcpStatus?.registered
    && !hostMcpStatus.disabled
    && hostMcpStatus.ownedByAgentWiki,
  );

  const refreshMcpState = React.useCallback(async () => {
    setMcpLoading(true);
    try {
      const [svcProxy, hostProxy] = await Promise.all([
        proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, { method: 'GET', path: '/status' }),
        proxyGuestRequest(AGENTWIKI_WORKSPACE_GUEST_ID, { method: 'GET', path: '/api/agentwiki/mcp-status' }),
      ]);
      if (svcProxy.ok && svcProxy.result.status < 400) {
        const parsed = parseJsonWithSchema(svcProxy.result.body, serviceStatusSchema);
        if (parsed) {
          setServiceStatus(parsed);
          const discoveredOrigin = originOfServerUrl(parsed.connection?.serverUrl ?? parsed.defaultServerUrl);
          if (discoveredOrigin !== webOrigin) {
            writeStoredWebOrigin(discoveredOrigin);
            setWebOrigin(discoveredOrigin);
          }
        }
      }
      if (hostProxy.ok && hostProxy.result.status < 400) {
        const parsedHost = parseJsonWithSchema(hostProxy.result.body, hostMcpStatusSchema);
        if (parsedHost) {
          setHostMcpStatus(parsedHost);
        }
      }
    } finally {
      setMcpLoading(false);
    }
  }, [webOrigin]);

  React.useEffect(() => {
    void refreshMcpState();
  }, [refreshMcpState, runtimeEpoch]);

  // Reset handoff and MCP state when switching between local and remote host runtimes.
  React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
    clearLoginRetryTimer();
    clearAuthConfirmTimer();
    syncedCentralUserRef.current = null;
    signedOutRef.current = false;
    environmentMismatchRef.current = false;
    pendingMismatchDiagnosticRef.current = null;
    initialHandoffResolvedRef.current = false;
    handoffInFlightRef.current = false;
    consecutiveAutoHandoffsRef.current = 0;
    lastAutoHandoffAtRef.current = 0;
    setHandoffPending(false);
    clearHandoffNotice();
    setNoticeDismissed(false);
    setRuntimeEpoch((epoch) => epoch + 1);
  }), [clearAuthConfirmTimer, clearHandoffNotice, clearLoginRetryTimer]);

  // Dismiss MCP popover on outside click or Escape.
  React.useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setPopoverOpen(false);
      setDisconnectConfirm(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPopoverOpen(false);
        setDisconnectConfirm(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [popoverOpen]);

  // Poll active onboarding device authorization session while waiting for in-panel approval.
  React.useEffect(() => {
    if (!onboardSession || onboardSession.stage !== 'authorization') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const pollProxy = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/onboard/poll',
        body: JSON.stringify({ sessionId: onboardSession.sessionId }),
      });
      if (cancelled || !pollProxy.ok || pollProxy.result.status >= 400) return;
      const next = parseJsonWithSchema(pollProxy.result.body, onboardSessionSchema);
      if (!next) return;
      setOnboardSession(next);
      if (next.stage === 'input') {
        const spaces = next.spaces ?? [];
        if (spaces.length > 0) {
          setSpaceMode('existing');
          setSelectedSpaceId(spaces[0]?.id ?? '');
        } else {
          setSpaceMode('create');
        }
        setPopoverOpen(true);
      } else if (next.stage === 'failed' && next.error?.message) {
        setMcpError(next.error.message);
      }
    }, 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onboardSession]);

  const ensureRuntimeAndSyncHostMcp = React.useCallback(async (connectionId: string): Promise<boolean> => {
    setMcpProgress(zh ? '正在准备本地 MCP 网关…' : 'Preparing local MCP gateway…');
    const statusRes = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
      method: 'GET',
      path: `/status?connectionId=${encodeURIComponent(connectionId)}`,
    });
    const statusData = statusRes.ok && statusRes.result.status < 400
      ? parseJsonWithSchema(statusRes.result.body, serviceStatusSchema)
      : null;

    let command = statusData?.recommendedCommand ?? null;
    let electronRunAsNode = statusData?.runtime.electronRunAsNode === true;
    const agentWikiHome = statusData?.agentWikiHome ?? '';

    if (!command) {
      setMcpProgress(zh ? '正在安装 @neomei/agentwiki-local-sync 运行时…' : 'Installing @neomei/agentwiki-local-sync runtime…');
      await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/runtime/install',
        body: JSON.stringify({ connectionId }),
      });
      for (let attempt = 0; attempt < 45; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        const jobRes = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
          method: 'GET',
          path: '/runtime/install-status',
        });
        if (!jobRes.ok) continue;
        const job = parseJsonWithSchema(jobRes.result.body, installJobSchema);
        if (job?.running) continue;
        if (job?.ok && job.command) {
          command = job.command;
          electronRunAsNode = job.electronRunAsNode === true;
          break;
        }
        throw new Error(job?.error || (zh ? '本地网关运行时安装失败' : 'Gateway runtime installation failed'));
      }
    }

    if (!command) {
      throw new Error(zh ? '未能生成本地 MCP 启动命令' : 'Could not resolve local MCP gateway command');
    }

    setMcpProgress(zh ? '正在注册到对话 Agent MCP…' : 'Registering MCP with chat agent…');
    const syncBody: McpSyncPayload = { command };
    if (agentWikiHome) {
      syncBody.agentWikiHome = agentWikiHome;
    }
    if (electronRunAsNode) {
      syncBody.electronRunAsNode = true;
    }
    const syncRes = await proxyGuestRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
      method: 'POST',
      path: '/api/agentwiki/mcp-sync',
      body: JSON.stringify(syncBody),
    });
    if (!syncRes.ok || syncRes.result.status >= 400) {
      throw new Error(zh ? '写入对话 MCP 配置失败' : 'Failed to register chat MCP configuration');
    }
    await refreshMcpState();
    return true;
  }, [refreshMcpState, zh]);

  const handleStartInPanelAuth = React.useCallback(async () => {
    if (mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    setDoctorResult(null);
    try {
      const startRes = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/onboard/start',
        body: JSON.stringify({ serverUrl: `${webOrigin}/api` }),
      });
      if (!startRes.ok || startRes.result.status >= 400) {
        const errBody = startRes.ok ? parseJsonWithSchema(startRes.result.body, errorPayloadSchema) : null;
        throw new Error(errBody?.error || (zh ? '无法发起设备授权' : 'Could not start device authorization'));
      }
      const session = parseJsonWithSchema(startRes.result.body, onboardSessionSchema);
      if (!session) {
        throw new Error(zh ? '授权响应格式无效' : 'Invalid authorization session payload');
      }
      setOnboardSession(session);
      // Open the device confirmation page directly inside the embedded AgentWiki webview.
      navigateWorkspace(session.authorizationUrl);
      toast.info(zh ? '请在下方 AgentWiki 页面点击确认授权' : 'Confirm authorization in the AgentWiki view below');
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : String(error));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy, navigateWorkspace, webOrigin, zh]);

  const handleCompleteOnboarding = React.useCallback(async () => {
    if (!onboardSession || mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    try {
      const completeRes = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/onboard/complete',
        body: JSON.stringify({
          sessionId: onboardSession.sessionId,
          spaceMode,
          spaceId: spaceMode === 'existing' ? selectedSpaceId : undefined,
          spaceName: spaceMode === 'create' ? newSpaceName.trim() : undefined,
          agentName: agentName.trim() || 'SuperWagie',
          role: agentRole,
        }),
      });
      if (!completeRes.ok || completeRes.result.status >= 400) {
        const errBody = completeRes.ok ? parseJsonWithSchema(completeRes.result.body, errorPayloadSchema) : null;
        throw new Error(errBody?.error || (zh ? '完成接入失败' : 'Failed to complete onboarding'));
      }
      const completed = parseJsonWithSchema(completeRes.result.body, onboardSessionSchema);
      const connId = completed?.connection?.id;
      const targetSpaceId = completed?.connection?.spaceId ?? (spaceMode === 'existing' ? selectedSpaceId : undefined);
      if (connId) {
        await ensureRuntimeAndSyncHostMcp(connId);
      } else {
        await refreshMcpState();
      }
      setOnboardSession(null);
      setMcpProgress('');
      setPopoverOpen(false);
      navigateWorkspace(targetSpaceId ? `${webOrigin}/spaces/${encodeURIComponent(targetSpaceId)}` : `${webOrigin}/dashboard`);
      toast.success(zh ? 'AgentWiki MCP 已接入当前对话 Agent' : 'AgentWiki MCP connected to chat agent');
    } catch (error) {
      setMcpProgress('');
      setMcpError(error instanceof Error ? error.message : String(error));
    } finally {
      setMcpBusy(false);
    }
  }, [agentName, agentRole, ensureRuntimeAndSyncHostMcp, mcpBusy, navigateWorkspace, newSpaceName, onboardSession, refreshMcpState, selectedSpaceId, spaceMode, webOrigin, zh]);

  const handleAttachByCode = React.useCallback(async () => {
    const code = installCode.trim();
    if (!code || mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    try {
      const attachRes = await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/onboard/attach-code',
        body: JSON.stringify({ serverUrl: `${webOrigin}/api`, code }),
      });
      if (!attachRes.ok || attachRes.result.status >= 400) {
        const errBody = attachRes.ok ? parseJsonWithSchema(attachRes.result.body, errorPayloadSchema) : null;
        throw new Error(errBody?.error || (zh ? '安装码兑换失败' : 'Installation code exchange failed'));
      }
      const payload = parseJsonWithSchema(attachRes.result.body, attachCodePayloadSchema);
      const connId = payload?.connection?.id;
      if (connId) {
        await ensureRuntimeAndSyncHostMcp(connId);
      } else {
        await refreshMcpState();
      }
      setInstallCode('');
      setShowCodeEntry(false);
      setMcpProgress('');
      setPopoverOpen(false);
      toast.success(zh ? 'AgentWiki MCP 已接入当前对话 Agent' : 'AgentWiki MCP connected to chat agent');
    } catch (error) {
      setMcpProgress('');
      setMcpError(error instanceof Error ? error.message : String(error));
    } finally {
      setMcpBusy(false);
    }
  }, [ensureRuntimeAndSyncHostMcp, installCode, mcpBusy, refreshMcpState, webOrigin, zh]);

  const handleRepairMcpSync = React.useCallback(async () => {
    const connId = serviceStatus?.connection?.id;
    if (!connId || mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    try {
      await ensureRuntimeAndSyncHostMcp(connId);
      setMcpProgress('');
      toast.success(zh ? '已同步 AgentWiki MCP 到对话配置' : 'Synced AgentWiki MCP configuration');
    } catch (error) {
      setMcpProgress('');
      setMcpError(error instanceof Error ? error.message : String(error));
    } finally {
      setMcpBusy(false);
    }
  }, [ensureRuntimeAndSyncHostMcp, mcpBusy, serviceStatus?.connection?.id, zh]);

  const handleDoctor = React.useCallback(async () => {
    if (mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    try {
      const [docRes] = await Promise.all([
        proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, { method: 'GET', path: '/doctor' }),
        refreshMcpState(),
      ]);
      if (docRes.ok && docRes.result.status < 400) {
        const parsed = parseJsonWithSchema(docRes.result.body, doctorSchema);
        if (parsed) setDoctorResult(parsed);
      }
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy, refreshMcpState]);

  const handleDisconnectMcp = React.useCallback(async () => {
    if (!disconnectConfirm) {
      setDisconnectConfirm(true);
      return;
    }
    setDisconnectConfirm(false);
    setMcpBusy(true);
    setMcpError(null);
    try {
      await proxyGuestRequest(AGENTWIKI_WORKSPACE_GUEST_ID, { method: 'DELETE', path: '/api/agentwiki/mcp-sync' });
      await proxyGuestServiceRequest(AGENTWIKI_WORKSPACE_GUEST_ID, {
        method: 'POST',
        path: '/connections/disconnect',
        body: JSON.stringify({ connectionId: serviceStatus?.connection?.id, deleteCredential: true }),
      });
      setDoctorResult(null);
      await refreshMcpState();
      toast.success(zh ? '已断开本地 MCP 连接' : 'Disconnected local MCP connection');
    } finally {
      setMcpBusy(false);
    }
  }, [disconnectConfirm, refreshMcpState, serviceStatus?.connection?.id, zh]);

  const handleComposeProjectSync = React.useCallback(() => {
    if (!effectiveDirectory) return;
    const currentUrl = navigation.url || activeUrlRef.current;
    const { spaceId } = parseAgentWikiLocation(currentUrl);
    const spaceHint = spaceId ? ` (Space ID: ${spaceId})` : '';
    const promptText = zh
      ? `请使用 agentwiki MCP 检查并规划将当前项目目录 \`${effectiveDirectory}\` 的核心文档与架构说明同步到 AgentWiki 知识库${spaceHint}（先列出拟新增/更新的页面清单供我确认，再提交提案）。`
      : `Use the agentwiki MCP tools to plan syncing key documentation from \`${effectiveDirectory}\` into AgentWiki${spaceHint} (list proposed page creations/updates for my confirmation before submitting).`;
    useInputStore.getState().setPendingInputText(promptText, 'append');
    setPopoverOpen(false);
    toast.success(zh ? '已填入对话输入框' : 'Added sync prompt to chat input');
  }, [effectiveDirectory, navigation.url, zh]);

  // --- Attach current page / space in the webview to chat -------------------
  const handleAttachCurrentToChat = React.useCallback(async () => {
    if (attaching) return;
    setAttaching(true);
    try {
      const fallbackUrl = navigation.url || iframeSrc || initialSrc || `${webOrigin}/dashboard`;
      let snapshot: PageSnapshot | null = null;

      if (chromium && webviewRef.current) {
        try {
          const raw = await Promise.race([
            webviewRef.current.executeJavaScript(buildInPageSnapshotScript(), true),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2500)),
          ]);
          const parsed = pageSnapshotSchema.safeParse(raw);
          if (parsed.success) snapshot = parsed.data;
        } catch {
          snapshot = null;
        }
      }

      const resolvedUrl = snapshot?.url || fallbackUrl;
      const loc = parseAgentWikiLocation(resolvedUrl);
      const pageId = snapshot?.pageId ?? loc.pageId;
      const spaceId = snapshot?.spaceId ?? loc.spaceId;
      const title = cleanDocumentTitle(snapshot?.title || navigation.title || '')
        || (pageId ? `Page ${pageId}` : spaceId ? `Space ${spaceId}` : 'AgentWiki');

      const lines = [`# ${title}`, ''];
      if (spaceId) lines.push(`Space ID: ${spaceId}`);
      if (pageId) lines.push(`Page ID: ${pageId}`);
      lines.push(`URL: ${resolvedUrl}`);
      if (snapshot?.content) {
        lines.push('', snapshot.content);
      }

      const attachData: AttachMetadata = {};
      if (spaceId) attachData.spaceId = spaceId;
      if (pageId) attachData.pageId = pageId;

      useInputStore.getState().setPendingGuestIssue({
        providerId: AGENTWIKI_WORKSPACE_GUEST_ID,
        id: pageId ? `${spaceId ?? 'page'}:${pageId}` : spaceId ? `space:${spaceId}` : resolvedUrl,
        title,
        url: resolvedUrl,
        text: lines.join('\n').slice(0, 12_000),
        data: attachData,
      });
      toast.success(
        pageId
          ? (zh ? `已引用《${title}》到对话` : `Attached "${title}" to chat`)
          : (zh ? '已引用当前 AgentWiki 视图到对话' : 'Attached current AgentWiki view to chat'),
      );
    } finally {
      setAttaching(false);
    }
  }, [attaching, chromium, iframeSrc, initialSrc, navigation.title, navigation.url, webOrigin, zh]);

  const isLoading = chromium && navigation.status.kind === 'loading';
  const currentUrl = navigation.url || iframeSrc || initialSrc || `${webOrigin}/dashboard`;

  const handleBack = React.useCallback(() => {
    if (!chromium) return;
    try {
      webviewRef.current?.goBack();
    } catch {
      // Not attached yet.
    }
  }, [chromium]);

  const handleReload = React.useCallback(() => {
    if (!chromium) {
      if (isAgentWikiUnauthenticatedUrl(currentUrl, webOrigin) || syncedCentralUserRef.current === null) {
        void attemptHandoffRecovery('manual').then((recovered) => {
          if (!recovered) setIframeReloadNonce((n) => n + 1);
        });
        return;
      }
      setIframeReloadNonce((n) => n + 1);
      return;
    }
    try {
      if (isLoading) {
        webviewRef.current?.stop();
        return;
      }
      if (isAgentWikiUnauthenticatedUrl(currentUrl, webOrigin) || syncedCentralUserRef.current === null) {
        void attemptHandoffRecovery('manual').then((recovered) => {
          if (!recovered) {
            try {
              webviewRef.current?.reload();
            } catch {
              // Not attached yet.
            }
          }
        });
        return;
      }
      webviewRef.current?.reload();
    } catch {
      // Not attached yet.
    }
  }, [attemptHandoffRecovery, chromium, currentUrl, isLoading, webOrigin]);

  return (
    <div className={cn('relative flex h-full w-full min-h-0 min-w-0 flex-col bg-background', !visible && 'invisible pointer-events-none')}>
      <ContextPanelHeaderToolbar>
        <div className="flex min-w-0 flex-1 items-center gap-1 pe-1">
          <div className="flex min-w-0 items-center gap-1.5 ps-1.5 pe-1">
            <TianshuMark />
            <span className="truncate typography-ui-label text-foreground">{t('builtins.agentwiki.name')}</span>
          </div>
          {chromium ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleBack}
              disabled={!navigation.canGoBack}
              className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
              title={zh ? '后退' : 'Back'}
              aria-label={zh ? '后退' : 'Back'}
            >
              <Icon name="arrow-left" className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={handleReload}
            className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
            title={isLoading ? (zh ? '停止加载' : 'Stop') : (zh ? '刷新' : 'Reload')}
            aria-label={isLoading ? (zh ? '停止加载' : 'Stop') : (zh ? '刷新' : 'Reload')}
          >
            <Icon name="refresh" className={cn('size-3.5', isLoading && 'animate-spin')} aria-hidden="true" />
          </Button>

          <div className="ms-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void handleAttachCurrentToChat()}
              disabled={attaching}
              title={zh ? '将当前浏览的 AgentWiki 页面或空间引用到对话输入框' : 'Attach current AgentWiki page or space to chat'}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <span>{zh ? '引用到对话' : 'Attach'}</span>
            </button>

            <button
              ref={triggerRef}
              type="button"
              onClick={() => {
                const next = !popoverOpen;
                setPopoverOpen(next);
                setDisconnectConfirm(false);
                if (next) void refreshMcpState();
              }}
              aria-expanded={popoverOpen}
              title={mcpReady
                ? (zh ? 'AgentWiki MCP 已接入对话 Agent（点击查看或同步）' : 'AgentWiki MCP connected (click for options)')
                : (zh ? '一键接入 AgentWiki MCP，让对话 Agent 直接读写知识库' : 'Connect AgentWiki MCP for chat agent')}
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors',
                mcpReady
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('size-1.5 rounded-full', mcpReady ? 'bg-emerald-500' : 'bg-amber-500')}
              />
              <span>{mcpReady ? 'MCP' : (zh ? '接入 MCP' : 'Connect MCP')}</span>
            </button>

            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void openExternalUrl(currentUrl)}
              className="h-6 w-6 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
              title={zh ? '在系统浏览器中打开' : 'Open in browser'}
              aria-label={zh ? '在系统浏览器中打开' : 'Open in browser'}
            >
              <Icon name="external-link" className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </ContextPanelHeaderToolbar>

      {popoverOpen ? (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={zh ? 'AgentWiki MCP 连接设置' : 'AgentWiki MCP Connection'}
          className="absolute end-2 top-2 z-30 flex w-[min(336px,calc(100%-16px))] flex-col gap-2.5 rounded-xl border border-border bg-background p-3 text-xs text-foreground shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <span className={cn('size-2 rounded-full', mcpReady ? 'bg-emerald-500' : 'bg-amber-500')} />
              <span>{mcpReady ? (zh ? '对话 MCP 已就绪' : 'Chat MCP Ready') : (zh ? '接入对话 MCP 工具' : 'Connect Chat MCP')}</span>
            </div>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={zh ? '关闭' : 'Close'}
            >
              ×
            </button>
          </div>

          {mcpError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
              {mcpError}
            </div>
          ) : null}

          {mcpProgress ? (
            <div className="rounded-lg border border-border bg-muted/50 px-2.5 py-1.5 text-[11px] text-muted-foreground">
              {mcpProgress}
            </div>
          ) : null}

          {onboardSession?.stage === 'authorization' ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
              <div className="text-[11px] text-muted-foreground">
                {zh
                  ? '已在下方 AgentWiki 页面打开设备授权，请点击「确认授权」完成绑定。'
                  : 'Device authorization is open in the AgentWiki view below. Click Confirm there to continue.'}
              </div>
              {onboardSession.userCode ? (
                <div className="rounded-md border border-border bg-background px-2 py-1 text-center font-mono text-sm font-semibold tracking-widest">
                  {onboardSession.userCode}
                </div>
              ) : null}
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setOnboardSession(null)}
                >
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => navigateWorkspace(onboardSession.authorizationUrl)}
                >
                  {zh ? '重新打开授权页' : 'Reopen Auth Page'}
                </Button>
              </div>
            </div>
          ) : onboardSession?.stage === 'input' ? (
            <div className="flex flex-col gap-2">
              <div className="text-[11px] text-muted-foreground">
                {zh ? '授权成功，选择要接入对话 Agent 的知识空间与权限：' : 'Authorized. Choose Space and role for the chat agent:'}
              </div>
              {(onboardSession.spaces?.length ?? 0) > 0 ? (
                <div className="flex gap-1 rounded-lg bg-muted p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSpaceMode('existing')}
                    className={cn('flex-1 rounded-md py-1', spaceMode === 'existing' ? 'bg-background font-medium shadow-xs' : 'text-muted-foreground')}
                  >
                    {zh ? '已有空间' : 'Existing Space'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpaceMode('create')}
                    className={cn('flex-1 rounded-md py-1', spaceMode === 'create' ? 'bg-background font-medium shadow-xs' : 'text-muted-foreground')}
                  >
                    {zh ? '新建空间' : 'New Space'}
                  </button>
                </div>
              ) : null}

              {spaceMode === 'existing' && (onboardSession.spaces?.length ?? 0) > 0 ? (
                <select
                  value={selectedSpaceId}
                  onChange={(e) => setSelectedSpaceId(e.target.value)}
                  className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs"
                >
                  {(onboardSession.spaces ?? []).map((sp) => (
                    <option key={sp.id} value={sp.id}>{sp.name}</option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={newSpaceName}
                  onChange={(e) => setNewSpaceName(e.target.value)}
                  placeholder={zh ? '输入新知识空间名称' : 'New Space name'}
                  className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs"
                />
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder="Agent"
                  className="h-7 rounded-md border border-border bg-background px-2 text-xs"
                />
                <select
                  value={agentRole}
                  onChange={(e) => {
                    const parsedRole = agentRoleSchema.safeParse(e.target.value);
                    if (parsedRole.success) setAgentRole(parsedRole.data);
                  }}
                  className="h-7 rounded-md border border-border bg-background px-2 text-xs"
                >
                  <option value="editor">{zh ? '编辑者 (提案)' : 'Editor'}</option>
                  <option value="publisher">{zh ? '发布者 (直发)' : 'Publisher'}</option>
                  <option value="reader">{zh ? '只读' : 'Reader'}</option>
                </select>
              </div>

              <div className="flex justify-end gap-1.5 pt-0.5">
                <Button type="button" variant="ghost" size="xs" onClick={() => setOnboardSession(null)} disabled={mcpBusy}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  onClick={() => void handleCompleteOnboarding()}
                  disabled={mcpBusy || (spaceMode === 'existing' ? !selectedSpaceId : !newSpaceName.trim())}
                >
                  {mcpBusy ? '…' : (zh ? '完成接入' : 'Complete')}
                </Button>
              </div>
            </div>
          ) : serviceStatus?.connected ? (
            <div className="flex flex-col gap-2">
              <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-[11px] leading-relaxed">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{zh ? '服务端' : 'Server'}</span>
                  <span className="truncate font-mono">{webOrigin}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{zh ? '对话 MCP' : 'Chat MCP'}</span>
                  <span>{mcpReady ? (zh ? '已启用' : 'Active') : (zh ? '待同步' : 'Needs sync')}</span>
                </div>
                {serviceStatus.runtime.version ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Gateway</span>
                    <span className="font-mono">v{serviceStatus.runtime.version}</span>
                  </div>
                ) : null}
              </div>

              {!mcpReady ? (
                <Button type="button" size="xs" onClick={() => void handleRepairMcpSync()} disabled={mcpBusy}>
                  {mcpBusy ? '…' : (zh ? '一键同步到对话 MCP' : 'Sync MCP to Chat Agent')}
                </Button>
              ) : null}

              {effectiveDirectory ? (
                <Button type="button" variant="secondary" size="xs" onClick={handleComposeProjectSync}>
                  {zh ? '在对话中同步当前项目文档' : 'Sync Current Project in Chat'}
                </Button>
              ) : null}

              {doctorResult ? (
                <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-[11px]">
                  {doctorResult.checks.map((item) => (
                    <div key={item.name} className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{item.name}</span>
                      <span className={cn(
                        item.status === 'pass' ? 'text-emerald-600' : item.status === 'warn' ? 'text-amber-600' : 'text-destructive',
                      )}>
                        {item.status.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-1.5 pt-0.5">
                <Button type="button" variant="ghost" size="xs" onClick={() => void handleDoctor()} disabled={mcpBusy || mcpLoading}>
                  {zh ? '健康检查' : 'Health Check'}
                </Button>
                <Button
                  type="button"
                  variant={disconnectConfirm ? 'destructive' : 'ghost'}
                  size="xs"
                  onClick={() => void handleDisconnectMcp()}
                  disabled={mcpBusy}
                >
                  {disconnectConfirm ? (zh ? '确认断开' : 'Confirm Disconnect') : (zh ? '断开 MCP' : 'Disconnect')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                {zh
                  ? '接入后，SuperWagie 对话 Agent 可直接检索、提案更新与同步你的 AgentWiki 知识空间。'
                  : 'Once connected, SuperWagie chat agents can search, propose updates, and sync your AgentWiki spaces.'}
              </p>
              <Button type="button" size="xs" onClick={() => void handleStartInPanelAuth()} disabled={mcpBusy}>
                {mcpBusy ? '…' : (zh ? '在面板内一键授权接入' : 'Authorize in Panel')}
              </Button>
              <button
                type="button"
                onClick={() => setShowCodeEntry((v) => !v)}
                className="self-start text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {zh ? '已有 AW-... 安装码？' : 'Have an AW-... install code?'}
              </button>
              {showCodeEntry ? (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={installCode}
                    onChange={(e) => setInstallCode(e.target.value)}
                    placeholder="AW-XXXX-XXXX"
                    className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs"
                  />
                  <Button type="button" variant="secondary" size="xs" onClick={() => void handleAttachByCode()} disabled={mcpBusy || !installCode.trim()}>
                    {zh ? '绑定' : 'Bind'}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-background">
        {handoffNoticeKind && !noticeDismissed ? (
          <div
            data-agentwiki-handoff-notice={handoffNoticeKind}
            role="status"
            className="absolute inset-x-2 top-2 z-20 flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-warning)_35%,transparent)] bg-background/95 px-2.5 py-2 text-xs text-foreground shadow-sm backdrop-blur-sm"
          >
            <span
              aria-hidden="true"
              className="mt-1 size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]"
            />
            <div className="min-w-0 flex-1">
              <div className="font-medium leading-snug">
                {handoffNoticeKind === 'legacy'
                  ? t('builtins.agentwiki.handoff.legacyTitle')
                  : handoffNoticeKind === 'mismatch'
                    ? t('builtins.agentwiki.handoff.mismatchTitle')
                    : t('builtins.agentwiki.handoff.failedTitle')}
              </div>
              <div className="text-[11px] leading-snug text-muted-foreground">
                {handoffNoticeKind === 'legacy'
                  ? t('builtins.agentwiki.handoff.legacyBody')
                  : handoffNoticeKind === 'mismatch'
                    ? t('builtins.agentwiki.handoff.mismatchBody')
                    : t('builtins.agentwiki.handoff.failedBody')}
                {handoffNoticeKind !== 'legacy' ? formatHandoffDiagnostic(handoffDiagnostic) : ''}
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={handoffPending}
              onClick={() => void attemptHandoffRecovery('manual')}
              className="h-6 shrink-0 px-2 text-[11px]"
            >
              {t('builtins.agentwiki.handoff.retry')}
            </Button>
            <button
              type="button"
              aria-label={t('builtins.agentwiki.handoff.dismiss')}
              title={t('builtins.agentwiki.handoff.dismiss')}
              onClick={() => {
                if (handoffNoticeKind === 'mismatch') {
                  const key = mismatchKeyFor(handoffDiagnostic);
                  if (key) writeDismissedMismatchKey(key);
                }
                setNoticeDismissed(true);
              }}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary-base)]"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        ) : null}
        {chromium ? (
          initialSrc ? (
            <webview
              ref={attachWebview}
              src={initialSrc}
              partition={BROWSER_PARTITION}
              allowpopups
              style={{ width: '100%', height: '100%', border: 'none' }}
            />
          ) : null
        ) : iframeSrc ? (
          <iframe
            key={`${iframeSrc}|${iframeReloadNonce}`}
            src={iframeSrc}
            title={t('builtins.agentwiki.name')}
            className="h-full w-full border-none bg-white"
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          />
        ) : null}
      </div>
    </div>
  );
};
