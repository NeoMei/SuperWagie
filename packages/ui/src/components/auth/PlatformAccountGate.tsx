import React from 'react';
import { UsageMonitor } from './UsageMonitor';
import { DeviceAccountContext, PlatformServicesContext } from './platformServicesContext';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { SuperWagieWordmark } from '@/components/ui/SuperWagieWordmark';
import { DesktopHostSwitcherInline } from '@/components/desktop/DesktopHostSwitcher';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { getRuntimeKey, isSameRuntimeEndpoint, subscribeRuntimeEndpointChanged, captureRuntimeInstance } from '@/lib/runtime-switch';
import { syncDesktopSettings, initializeAppearancePreferences } from '@/lib/persistence';
import { applyPersistedDirectoryPreferences } from '@/lib/directoryPersistence';
import { ensureHomeDirectoryResolved } from '@/stores/useDirectoryStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { getDesktopQuitAction, isDesktopShell } from '@/lib/desktop';
import { ensureDesktopClientIdentity } from '@/lib/desktopClientIdentity';
import { PlatformAccountAuth } from '@/components/sections/platform-account/PlatformAccountAuth';
import { platformAccountErrorKey } from '@/components/sections/platform-account/platformAccountErrors';
import {
  notifyPlatformAccountState,
  readPlatformIdentitySession,
  logoutPlatformAccount,
  PlatformAccountError,
  subscribePlatformAccountState,
  type PlatformIdentitySession,
} from '@/lib/platformAccount';

const workspaceState = (state: PlatformIdentitySession): PlatformIdentitySession => {
  if (state.status === 'disabled' && isDesktopShell()) return { status: 'unconfigured' };
  if (state.status === 'signed-in' && !(Date.parse(state.expiresAt) > Date.now())) {
    return { status: 'expired', deviceAccount: state.deviceAccount };
  }
  return state;
};

// A rejected runtime device credential says nothing about the account. The
// desktop mints a fresh one and reads again; a server whose client store lost
// this window's record would otherwise keep refusing the bearer it started
// with, and the gate could only offer "refresh" forever.
const RUNTIME_CREDENTIAL_ERROR = 'platform_runtime_auth_required';
// No authoritative answer from the account service: offline, backend still
// starting, gateway down, rate limited, or a refused non-auth refresh action.
// None of these is a statement that the signed-in user must sign in again.
const unreachablePlatform = (cause: unknown): boolean => cause instanceof PlatformAccountError
  && ['platform_unavailable', 'platform_access_unavailable', 'rate_limited', 'platform_account_forbidden'].includes(cause.code);

const readIdentity = async (renewCredential: boolean, current: () => boolean): Promise<PlatformIdentitySession> => {
  try {
    return await readPlatformIdentitySession();
  } catch (cause) {
    if (!(cause instanceof PlatformAccountError) || cause.code !== RUNTIME_CREDENTIAL_ERROR || !isDesktopShell() || !renewCredential || !current()) throw cause;
    if (!await ensureDesktopClientIdentity() || !current()) throw cause;
    return readPlatformIdentitySession();
  }
};

const retainDeviceMode = (next: PlatformIdentitySession | null, previous: PlatformIdentitySession | null): PlatformIdentitySession | null => {
  if ((next?.status === 'signed-out' || next?.status === 'expired') && previous && previous.status !== 'disabled' && previous.deviceAccount) {
    return { ...next, deviceAccount: true };
  }
  return next;
};

const DeviceAccountModelSync: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  React.useEffect(() => {
    if (!enabled) return;
    return subscribeOpenchamberEvents((event) => {
      if (event.type !== 'account-key-configured') return;
      const runtimeCurrent = captureRuntimeInstance();
      void readPlatformIdentitySession()
        .catch(() => {})
        .then(() => {
          if (!runtimeCurrent()) return;
          return useConfigStore.getState().loadSessionDefaults({ fresh: true }).then(() => {
            if (runtimeCurrent()) return useConfigStore.getState().loadProviders({ source: 'platform-account:key-setup', fresh: true });
          });
        });
    });
  }, [enabled]);
  return null;
};

const AuthenticatedRuntimeBootstrap: React.FC<React.PropsWithChildren<{ bootstrap: boolean; onBootstrap: () => void }>> = ({ children, bootstrap, onBootstrap }) => {
  const { t } = useI18n();
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    const runtimeKey = getRuntimeKey();
    let cancelled = false;
    const isActive = () => !cancelled && runtimeKey === getRuntimeKey();
    const settle = () => { if (isActive()) setReady(true); };
    const timeout = setTimeout(settle, 10_000);
    void (async () => {
      await initializeAppearancePreferences();
      if (!isActive()) return;
      await syncDesktopSettings({ bootstrap });
      if (!isActive()) return;
      if (bootstrap) {
        await applyPersistedDirectoryPreferences();
        if (!isActive()) return;
        onBootstrap();
      }
      await ensureHomeDirectoryResolved();
    })().catch(() => undefined).finally(settle);
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [bootstrap, onBootstrap]);
  return ready ? <>{children}</> : <div className="flex h-full items-center justify-center bg-background text-muted-foreground" role="status">{t('common.loading')}</div>;
};

export const PlatformAccountGate: React.FC<React.PropsWithChildren<{ bootstrapRuntime?: boolean; unsupported?: boolean; unsupportedActions?: React.ReactNode; legacyView?: React.ReactNode }>> = ({ children, bootstrapRuntime = false, unsupported = false, unsupportedActions, legacyView }) => {
  const { t } = useI18n();
  const [state, setState] = React.useState<PlatformIdentitySession | null>(unsupported ? { status: 'unsupported' } : null);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const [busy, setBusy] = React.useState(false);
  const generation = React.useRef(0);
  const hasMountedAuthenticatedApp = React.useRef(false);
  const invalidatePendingRead = React.useCallback(() => { generation.current += 1; }, []);
  const hasBootstrapped = React.useRef(false);
  const markBootstrapped = React.useCallback(() => { hasBootstrapped.current = true; }, []);

  const receiveAccountState = React.useCallback((next: PlatformIdentitySession) => {
    invalidatePendingRead();
    const resolved = workspaceState(next);
    if (resolved.status !== 'expired') hasMountedAuthenticatedApp.current = resolved.status === 'signed-in';
    setState((current) => retainDeviceMode(resolved, current));
    setError(null);
    setBusy(false);
  }, [invalidatePendingRead]);

  const refresh = React.useCallback(async (renewCredential = true) => {
    const runtimeKey = getRuntimeKey();
    const revision = ++generation.current;
    const current = () => runtimeKey === getRuntimeKey() && revision === generation.current;
    setBusy(true);
    setError(null);
    try {
      const next = await readIdentity(renewCredential, current);
      if (current()) {
        const resolved = workspaceState(next);
        if (resolved.status !== 'expired') hasMountedAuthenticatedApp.current = resolved.status === 'signed-in';
        setState(resolved);
        if (resolved.status === 'expired' || resolved.status === 'signed-out') {
          notifyPlatformAccountState(resolved, runtimeKey);
        }
      }
    } catch (cause) {
      if (current()) {
        const recoverableSession = cause instanceof PlatformAccountError && ['platform_session_changed', 'platform_session_expired', 'unauthenticated'].includes(cause.code);
        const expiredSession = cause instanceof PlatformAccountError && cause.code === 'platform_session_expired';
        const platformUnreachable = unreachablePlatform(cause);
        // The workspace is already running on a session the backend verified.
        // Losing the account service must not take it away; the access gate
        // still answers every API request on its own.
        if (platformUnreachable && hasMountedAuthenticatedApp.current) return;
        // Without an identity answer there is no state to show, and the gate
        // hides the sign-in form when the state is unknown. Keep it open so a
        // user can still sign in while the service or network recovers.
        const failedState: PlatformIdentitySession | null = recoverableSession
          ? { status: expiredSession ? 'expired' : 'signed-out' }
          : platformUnreachable ? { status: 'signed-out' } : null;
        setState((current) => platformUnreachable && current?.status === 'disabled' ? current : retainDeviceMode(failedState, current));
        if (recoverableSession && failedState) {
          notifyPlatformAccountState(failedState, runtimeKey);
        }
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.failed'));
      }
    } finally {
      if (current()) setBusy(false);
    }
  }, []);

  const signInAgain = async () => {
    if (busy) return;
    const runtimeKey = getRuntimeKey();
    const revision = ++generation.current;
    setBusy(true);
    try {
      await logoutPlatformAccount();
    } catch {
      if (runtimeKey === getRuntimeKey() && revision === generation.current) setError('platformAccount.error.signOut');
    } finally {
      if (runtimeKey === getRuntimeKey() && revision === generation.current) setBusy(false);
    }
  };

  React.useEffect(() => {
    if (unsupported) return;
    void refresh();
    const unsubscribeState = subscribePlatformAccountState((next, runtimeKey) => {
      if (runtimeKey === getRuntimeKey()) receiveAccountState(next);
    });
    const unsubscribeRuntime = subscribeRuntimeEndpointChanged((detail) => {
      invalidatePendingRead();
      setState(null);
      hasMountedAuthenticatedApp.current = false;
      setError(null);
      hasBootstrapped.current = false;
      // Installing a replacement credential also emits this event. Read it once.
      const sameEndpoint = detail ? isSameRuntimeEndpoint(detail) : false;
      void refresh(!sameEndpoint);
    });
    const focus = () => { void refresh(); };
    window.addEventListener('focus', focus);
    return () => {
      invalidatePendingRead();
      unsubscribeState();
      unsubscribeRuntime();
      window.removeEventListener('focus', focus);
    };
  }, [invalidatePendingRead, receiveAccountState, refresh, unsupported]);

  const expiresAt = state?.status === 'signed-in' ? state.expiresAt : null;
  React.useEffect(() => {
    if (!expiresAt) return;
    const deadline = Date.parse(expiresAt);
    const remaining = deadline - Date.now();
    const early = remaining > 5 * 60_000
      ? setTimeout(() => { void refresh(); }, Math.min(remaining - 5 * 60_000, 2_147_483_647))
      : undefined;
    // The server can return the same expiry on refresh. Keep the hard deadline
    // even if the renewal fails or returns the original identity.
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const delay = deadline - Date.now();
      if (delay > 0) {
        timer = setTimeout(expire, Math.min(delay, 2_147_483_647));
      } else {
        // Ask the server to renew the session with its refresh token before
        // replacing the mounted workspace with the re-authentication overlay.
        void refresh();
      }
    };
    expire();
    return () => { clearTimeout(early); clearTimeout(timer); };
  }, [expiresAt, refresh]);

  React.useEffect(() => { document.getElementById('initial-loading')?.remove(); }, []);

  if (state === null && error === null) {
    return <div className="flex h-full items-center justify-center bg-background text-muted-foreground" role="status">{t('common.loading')}</div>;
  }
  if (legacyView !== undefined && state && state.status !== 'disabled' && !state.deviceAccount) return <>{legacyView}</>;

  const quit = getDesktopQuitAction();
  const quitButton = quit && <Button
    type="button"
    variant="ghost"
    size="icon"
    className="app-region-no-drag fixed inset-e-3 top-3 z-[201] text-muted-foreground"
    aria-label={t('platformAccount.quit')}
    title={t('platformAccount.quit')}
    onClick={() => { void quit(); }}
  ><Icon name="close" className="size-4" /></Button>;

  const preserveWorkspaceDuringReauth = hasMountedAuthenticatedApp.current && state?.status === 'expired';
  if (!unsupported && state && (state.status === 'disabled' || state.status === 'signed-in' || preserveWorkspaceDuringReauth)) {
    const deviceAccount = state.status === 'signed-in' && state.deviceAccount === true;
    const managed = state.status !== 'disabled' && !state.deviceAccount;
    const workspace = (
      <DeviceAccountContext.Provider value={deviceAccount}>
        <PlatformServicesContext.Provider value={managed}>
          <DeviceAccountModelSync enabled={deviceAccount} />
          <UsageMonitor user={state.status === 'signed-in' && deviceAccount ? state.user.id : null}>{children}</UsageMonitor>
        </PlatformServicesContext.Provider>
      </DeviceAccountContext.Provider>
    );
    return <>
      <div className="contents" inert={preserveWorkspaceDuringReauth}>
        {bootstrapRuntime
          ? <AuthenticatedRuntimeBootstrap bootstrap={!hasBootstrapped.current} onBootstrap={markBootstrapped}>{workspace}</AuthenticatedRuntimeBootstrap>
          : workspace}
      </div>
      {preserveWorkspaceDuringReauth && (
        <div className="oc-glass-backdrop fixed inset-0 z-[200] flex flex-col items-center overflow-y-auto bg-black/25 px-6 py-10 backdrop-blur-sm dark:bg-black/45" role="dialog" aria-modal="true" aria-labelledby="platform-account-expired-title">
          {quitButton}
          <div className="oc-glass-popover oc-glass-floating my-auto flex w-full max-w-[400px] shrink-0 flex-col items-center rounded-2xl border border-border/60 px-8 py-8 text-center">
            <h1 id="platform-account-expired-title" className="text-lg font-semibold tracking-tight">{t('platformAccount.sessionExpiredOverlayTitle')}</h1>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground text-balance">{t('platformAccount.sessionExpiredOverlayDescription')}</p>
            <div className="mt-6 w-full"><PlatformAccountAuth key={getRuntimeKey()} onSignedIn={receiveAccountState} /></div>
          </div>
        </div>
      )}
    </>;
  }

  const titleId = 'platform-account-gate-title';
  const unavailable = state?.status === 'unconfigured' || state?.status === 'unsupported';
  return (
    <section
      className="app-region-drag flex h-full min-h-0 flex-col items-center overflow-y-auto bg-background bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--primary-base)_9%,transparent),transparent_58%)] px-6 py-10 text-foreground"
      aria-labelledby={titleId}
    >
      {quitButton}
      <div className="app-region-no-drag my-auto flex w-full max-w-[400px] shrink-0 flex-col items-center">
        <div className="flex w-full flex-col items-center rounded-2xl border border-border/70 bg-background px-8 pb-7 pt-8 text-center shadow-[0_14px_40px_-14px_rgba(0,0,0,0.08)] dark:bg-card dark:shadow-[0_18px_48px_-14px_rgba(0,0,0,0.45)]">
          <SuperWagieWordmark width={124} className="-my-3.5" />
          <h1 id={titleId} className="sr-only">{t('platformAccount.loginRequired')}</h1>
          {!unavailable && (
            <p className="mt-1 text-xs tracking-wide text-muted-foreground/85">{t('platformAccount.brandTagline')}</p>
          )}
          {unavailable && (
            <p className="mt-4 text-sm leading-relaxed text-muted-foreground text-balance">
              {t(state.status === 'unsupported' ? 'platformAccount.unsupported' : 'platformAccount.unconfigured')}
            </p>
          )}
          {unsupported && <div className="mt-4">{unsupportedActions}</div>}
          {error && <p className="mt-5 w-full rounded-xl bg-[var(--status-error-background)] px-3.5 py-2.5 text-xs text-[var(--status-error-text)]" role="alert">{t(error)}</p>}
          {!unavailable && state && <div className="mt-5 w-full"><PlatformAccountAuth key={getRuntimeKey()} onSignedIn={receiveAccountState} /></div>}
          {!unavailable && (
            <p className="mt-6 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground/65">
              <Icon name="shield-check" className="size-3.5 shrink-0" />
              <span>{t('platformAccount.trustFooter')}</span>
            </p>
          )}
        </div>
        <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          {!unsupported && (error === 'platformAccount.error.authorizationUnknown' || error === 'platformAccount.error.signOut') && <Button variant="outline" size="sm" disabled={busy} onClick={() => void signInAgain()}>{t('platformAccount.signInAgain')}</Button>}
          {!unsupported && (
            <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground" disabled={busy} onClick={() => void refresh()}>
              <Icon name="refresh" className="size-3.5" />
              <span>{t('platformAccount.refresh')}</span>
            </Button>
          )}
          <DesktopHostSwitcherInline className="w-auto" />
        </div>
      </div>
    </section>
  );
};
