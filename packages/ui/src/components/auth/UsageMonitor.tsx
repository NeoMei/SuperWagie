import { UsageContext } from './platformServicesContext';
import React from 'react';
import { getClientPlatform } from '@/lib/platform';
import { getDesktopWindowVisibility, isDesktopShell } from '@/lib/desktop';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { generateUuid } from '@/lib/uuid';
import { startFeatureCounts } from '@/lib/featureUsage';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';

declare const __APP_VERSION__: string | undefined;

function clientPlatform() {
  const platform = getClientPlatform();
  if (platform !== 'desktop') return platform;
  if (/Mac/i.test(navigator.platform)) return 'macos';
  if (/Win/i.test(navigator.platform)) return 'windows';
  return 'linux';
}

const withdrawn = new Set<string>();

function readInstallation(key: string) {
  if (withdrawn.has(key)) return null;
  try { return localStorage.getItem(key); } catch { return null; }
}

function subscribe(listener: () => void) {
  window.addEventListener('storage', listener);
  window.addEventListener('superwagie-usage-change', listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener('superwagie-usage-change', listener);
  };
}

export function UsageMonitor({ user, children }: React.PropsWithChildren<{ user: string | null }>) {
  const enterprise = useEnterpriseMode();
  const scope = user && !enterprise && getClientPlatform() !== 'vscode'
    ? JSON.stringify(['superwagie.usage.v1', getRuntimeKey(), user]) : null;
  const installationId = React.useSyncExternalStore(subscribe, () => scope ? readInstallation(scope) : null, () => null);
  const change = React.useCallback((enabled: boolean) => {
    if (!scope) return;
    try {
      if (enabled) {
        localStorage.setItem(scope, generateUuid());
        withdrawn.delete(scope);
      } else {
        localStorage.removeItem(scope);
      }
    } catch {
      // Stop even if this browser has revoked access to persistent storage.
      withdrawn.add(scope);
    }
    window.dispatchEvent(new Event('superwagie-usage-change'));
  }, [scope]);

  React.useEffect(() => {
    if (!scope || !installationId || !__APP_VERSION__) return;
    const version = __APP_VERSION__;
    const platform = clientPlatform();
    const abort = new AbortController();
    const current = captureRuntimeInstance();
    const permitted = () => current() && !abort.signal.aborted && readInstallation(scope) === installationId;
    const features = startFeatureCounts(async (events) => {
      if (!permitted()) return false;
      const response = await runtimeFetch('/api/platform-account/monitor', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
        keepalive: true, body: JSON.stringify({ consent: true, platform, version, events, installationId }),
      });
      return response.ok;
    });
    let opened = false;
    let resumeAfter = 0;
    let errorAfter = 0;
    const report = (event: 'workspace_opened' | 'app_error' | 'app_resumed') => {
      if (!permitted()) return;
      void runtimeFetch('/api/platform-account/monitor', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
        body: JSON.stringify({ consent: true, platform, version, event, installationId }),
      }).catch(() => undefined);
    };
    const desktop = isDesktopShell();
    let shown = !desktop;
    let left = false;
    const foreground = () => {
      const visible = shown && !left && document.visibilityState === 'visible';
      features.visibility(visible);
      if (!visible || Date.now() < resumeAfter) return;
      report(opened ? 'app_resumed' : 'workspace_opened');
      opened = true;
      resumeAfter = Date.now() + 300_000;
    };
    const fault = () => {
      if (!opened || Date.now() < errorAfter) return;
      errorAfter = Date.now() + 300_000;
      report('app_error');
    };
    const start = window.setTimeout(foreground, 0);
    let notified = false;
    const nativeChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || (event.detail !== true && event.detail !== false)) return;
      notified = true;
      shown = event.detail;
      foreground();
    };
    if (desktop) {
      // Electron keeps document.visibilityState visible in the tray.
      window.addEventListener('openchamber:window-visibility', nativeChange);
      void getDesktopWindowVisibility().then(visible => {
        if (notified || !permitted()) return;
        shown = visible === true;
        foreground();
      }).catch(() => undefined);
    }
    const leave = () => {
      left = true;
      features.visibility(false);
      features.flush();
    };
    const restore = () => {
      left = false;
      foreground();
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('error', fault);
    window.addEventListener('unhandledrejection', fault);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('openchamber:window-visibility', nativeChange);
      features.stop();
      abort.abort();
      window.clearTimeout(start);
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('error', fault);
      window.removeEventListener('unhandledrejection', fault);
    };
  }, [scope, installationId]);

  const value = React.useMemo(() => scope ? { enabled: Boolean(installationId), change } : null, [scope, installationId, change]);
  return <UsageContext.Provider value={value}>{children}</UsageContext.Provider>;
}
