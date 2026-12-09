import React from 'react';

import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';

/**
 * The ClawMessenger workbench panel renders the real agentsbb web app in a
 * Chromium webview instead of the sandboxed guest iframe. Guest frames run
 * with an opaque origin under a CSP that forbids external `frame-src`, so they
 * can never host a third-party site; a webview is a real top-level page and is
 * the only way to show the app inside this panel slot.
 *
 * The webview shares the built-in browser's persistent partition, so a login
 * established in either place carries over. When the app's secret is present,
 * the local service mints a one-time `login_ticket` URL so the page signs in
 * automatically; otherwise we fall back to the plain URL.
 */
const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';
const WEB_URL = 'https://agentsbb.quukk.com';
const BROWSER_PARTITION = 'persist:openchamber-browser';

type LoginUrlResult = { ok: true; url: string } | { ok: false; code?: string };

const resolveLoginUrl = async (): Promise<string> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, { method: 'GET', path: '/login-url' });
    if (proxy.ok) {
      const parsed = JSON.parse(proxy.result.body) as LoginUrlResult;
      if (parsed?.ok && typeof parsed.url === 'string' && parsed.url) return parsed.url;
    }
  } catch {
    // Fall through to the plain URL.
  }
  return WEB_URL;
};

type ClawWorkspacePaneProps = {
  /** Whether this panel slot is the active tab in its zone. */
  visible?: boolean;
  /** Launcher-minted login URL; when present it is used instead of minting one here. */
  url?: string | null;
};

export const ClawWorkspacePane = ({ visible = true, url = null }: ClawWorkspacePaneProps) => {
  const [mintedSrc, setMintedSrc] = React.useState<string | null>(null);
  const src = url || mintedSrc;
  const closeClawWorkspace = useUIStore((state) => state.closeClawWorkspace);
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
  }, []);

  React.useEffect(() => {
    if (url) return;
    let cancelled = false;
    void resolveLoginUrl().then((next) => {
      if (!cancelled) setMintedSrc(next);
    });
    return () => { cancelled = true; };
  }, [url]);

  return (
    <div className={cn('relative h-full w-full min-h-0 min-w-0 bg-background', !visible && 'invisible pointer-events-none')}>
      {src ? (
        <webview
          ref={attachWebview}
          src={src}
          partition={BROWSER_PARTITION}
          allowpopups
          style={{ width: '100%', height: '100%', border: 'none' }}
        />
      ) : null}
      {url ? (
        <button
          type="button"
          title="Back to ClawMessenger launcher"
          onClick={closeClawWorkspace}
          className="absolute right-2 top-2 z-10 rounded-md border border-border bg-background/90 px-2 py-1 text-xs text-foreground shadow-sm hover:bg-muted"
        >
          ← 虾说启动卡
        </button>
      ) : null}
    </div>
  );
};
