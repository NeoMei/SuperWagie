import { OpenChamberLogo } from '@/components/ui/OpenChamberLogo';
import React from 'react';
import { isDesktopShell, requestFileAccess, startDesktopWindowDrag } from '@/lib/desktop';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Icon } from "@/components/icon/Icon";
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { restartDesktopApp } from '@/lib/desktop';
import { cn } from '@/lib/utils';
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import { RemoteConnectionForm } from './RemoteConnectionForm';
import { desktopHostsGet, desktopHostsSet } from '@/lib/desktopHosts';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useEnterprisePolicyStore } from '@/stores/useEnterprisePolicyStore';

const POLL_INTERVAL_MS = 2500;

type ChooserScreenProps = {
  /** Callback when CLI becomes available */
  onCliAvailable?: () => void;
  localAvailable?: boolean;
};

// Its own component: the blink re-renders this dot once a second, not the whole screen.
function WatchingDot() {
  const blink = useWaitingBlink(true);
  return <span className={cn('absolute inset-0 rounded-full', blink)} style={{ backgroundColor: 'var(--primary-base)' }} />;
}

export function ChooserScreen({ onCliAvailable, localAvailable = true }: ChooserScreenProps) {
  const { t } = useI18n();
  const isDesktopApp = isDesktopShell();
  const [isApplyingPath, setIsApplyingPath] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [checking, setChecking] = React.useState(false);
  const [delayed, setDelayed] = React.useState(false);
  const [opencodeBinary, setOpencodeBinary] = React.useState('');
  // The server ignores the user's path while the administrator pins one.
  const pinnedBinary = useEnterprisePolicyStore((state) => state.opencodeBinary);
  const [selectedTab, setActiveTab] = React.useState<'local' | 'remote'>('local');
  const activeTab = localAvailable ? selectedTab : 'remote';
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const [troubleOpen, setTroubleOpen] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await loadDesktopSettings();
        if (!data || cancelled) return;
        const value = data.opencodeBinary ?? '';
        if (value) setOpencodeBinary(value);
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDragStart = React.useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.app-region-no-drag')) return;
    if (target.closest('button, a, input, select, textarea, code, summary, details')) return;
    if (e.button !== 0) return;
    if (isDesktopApp) {
      await startDesktopWindowDrag();
    }
  }, [isDesktopApp]);

  const checkCliAvailability = React.useCallback(async (): Promise<boolean> => {
    try {
      const response = await runtimeFetch('/health', { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return false;
      const data = await response.json();
      return data.openCodeRunning === true || data.isOpenCodeReady === true;
    } catch {
      return false;
    }
  }, []);

  const persistLocalChoice = React.useCallback(async (cancelled?: () => boolean) => {
    if (!isDesktopApp) return;
    const config = await desktopHostsGet();
    if (cancelled?.()) return;
    await desktopHostsSet({ ...config, defaultHostId: 'local', initialHostChoiceCompleted: true });
  }, [isDesktopApp]);

  // Probe immediately on first launch and on retry. Switching to Remote
  // invalidates the pending local check before it can select a default host.
  React.useEffect(() => {
    if (!localAvailable || activeTab !== 'local') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const tick = async () => {
      setChecking(true);
      try {
        if (await checkCliAvailability() && !cancelled) {
          await persistLocalChoice(() => cancelled);
          if (!cancelled) await onCliAvailable?.();
          return;
        }
      } catch {
        // A transient failure saving the host is retryable too.
      } finally {
        if (!cancelled) setChecking(false);
      }
      if (cancelled) return;
      failures += 1;
      if (attempt > 0 || failures >= 3) setDelayed(true);
      timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeTab, attempt, checkCliAvailability, localAvailable, onCliAvailable, persistLocalChoice]);

  const handleBrowse = React.useCallback(async () => {
    if (typeof window === 'undefined') return;
    if (!isDesktopApp) return;

    try {
      const selected = await requestFileAccess();
      if (selected.success && selected.path && selected.path.trim().length > 0) {
        setOpencodeBinary(selected.path.trim());
      }
    } catch {
      // ignore
    }
  }, [isDesktopApp]);

  const handleApplyPath = React.useCallback(async () => {
    setIsApplyingPath(true);
    try {
      await updateDesktopSettings({ opencodeBinary: opencodeBinary.trim() });
      if (isDesktopApp) {
        await persistLocalChoice();
        await restartDesktopApp();
        return;
      }
      await runtimeFetch('/api/config/reload', { method: 'POST' });
    } finally {
      setTimeout(() => setIsApplyingPath(false), 1000);
    }
  }, [isDesktopApp, opencodeBinary, persistLocalChoice]);

  const showLocal = localAvailable && (!isDesktopApp || activeTab === 'local');

  return (
    <div
      className="app-region-drag h-full flex items-center justify-center bg-transparent p-8 cursor-default select-none overflow-y-auto"
      onMouseDown={handleDragStart}
    >
      <div className="w-full max-w-md">
        <header className="flex flex-col items-center text-center">
          <OpenChamberLogo width={48} height={48} />
          <h1 className="mt-6 text-xl font-semibold tracking-tight text-foreground">
            {t('onboarding.chooser.title')}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('onboarding.chooser.description')}
          </p>
        </header>

        {isDesktopApp && localAvailable && (
          <div role="tablist" className="app-region-no-drag mt-7 flex gap-1 rounded-lg border border-border p-1">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'local'}
              className={cn(
                'flex-1 rounded-md px-3 py-1.5 text-sm transition-colors',
                activeTab === 'local'
                  ? 'bg-[var(--interactive-selection)] text-[var(--interactive-selection-foreground)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => setActiveTab('local')}
            >
              {t('onboarding.chooser.tabs.localInstall')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'remote'}
              className={cn(
                'flex-1 rounded-md px-3 py-1.5 text-sm transition-colors',
                activeTab === 'remote'
                  ? 'bg-[var(--interactive-selection)] text-[var(--interactive-selection-foreground)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => setActiveTab('remote')}
            >
              {t('onboarding.chooser.tabs.connectRemote')}
            </button>
          </div>
        )}

        {isDesktopApp && activeTab === 'remote' ? (
          <div className="app-region-no-drag mt-6">
            <RemoteConnectionForm
              onBack={() => localAvailable && setActiveTab('local')}
              showBackButton={false}
              showInstancePicker={!localAvailable}
              onSwitchToLocal={localAvailable ? () => setActiveTab('local') : undefined}
            />
          </div>
        ) : null}

        {showLocal && (
          <div className="mt-6">
            {delayed && (
              <p role="alert" className="text-sm text-muted-foreground">{t('onboarding.localSetup.errors.cliNotReady')}</p>
            )}
            <div className="app-region-no-drag mt-3 flex items-center gap-2.5 px-1" role="status" aria-live="polite">
              <span className="relative inline-flex h-2 w-2 shrink-0" aria-hidden>
                <WatchingDot />
              </span>
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                <span className="text-foreground">{t('onboarding.localSetup.status.watching')}</span>
                {' · '}
                {t('onboarding.localSetup.status.autoContinue')}
              </span>
              <button
                type="button"
                onClick={() => setAttempt((value) => value + 1)}
                disabled={checking}
                className="shrink-0 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              >
                {checking ? t('onboarding.localSetup.actions.checking') : t('onboarding.localSetup.actions.checkNow')}
              </button>
            </div>

            <div className="mt-6 divide-y divide-border/60 border-y border-border/60">
              <details
                className="app-region-no-drag group"
                open={advancedOpen}
                onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-sm text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <span>{t('onboarding.localSetup.advanced.title')}</span>
                  <Icon name="arrow-down-s" className="h-4 w-4 transition-transform group-open:rotate-180" />
                </summary>
                <div className="space-y-2 pb-4">
                  <div className="flex gap-2">
                    <Input
                      value={pinnedBinary ?? opencodeBinary}
                      onChange={(e) => setOpencodeBinary(e.target.value)}
                      placeholder={t('onboarding.localSetup.dialog.selectOpencodeBinary')}
                      disabled={isApplyingPath || pinnedBinary !== null}
                      className="flex-1 font-mono text-xs"
                    />
                    {pinnedBinary === null && (
                      <>
                        <Button type="button" variant="secondary" size="sm" onClick={handleBrowse} disabled={isApplyingPath || !isDesktopApp}>
                          {t('onboarding.localSetup.actions.browse')}
                        </Button>
                        <Button type="button" size="sm" onClick={handleApplyPath} disabled={isApplyingPath || !opencodeBinary.trim()}>
                          {t('onboarding.localSetup.actions.apply')}
                        </Button>
                      </>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground/70">
                    {t(pinnedBinary === null ? 'onboarding.localSetup.helper.saveAndReload' : 'onboarding.localSetup.helper.pinnedByAdministrator')}
                  </p>
                </div>
              </details>
              <details
                className="app-region-no-drag group"
                open={troubleOpen}
                onToggle={(e) => setTroubleOpen(e.currentTarget.open)}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-sm text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <span>{t('onboarding.localSetup.troubleshoot.title')}</span>
                  <Icon name="arrow-down-s" className="h-4 w-4 transition-transform group-open:rotate-180" />
                </summary>
                <ul className="list-disc space-y-1.5 pb-4 ps-4 text-xs text-muted-foreground">
                  <li>{t('onboarding.localSetup.hint.ensurePath')}</li>
                  <li>{t('onboarding.localSetup.hint.setEnv')}</li>
                </ul>
              </details>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
