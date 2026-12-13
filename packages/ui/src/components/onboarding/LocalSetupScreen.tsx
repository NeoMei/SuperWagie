import React from 'react';
import { isDesktopShell, requestFileAccess, startDesktopWindowDrag } from '@/lib/desktop';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { restartDesktopApp } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useEnterprisePolicyStore } from '@/stores/useEnterprisePolicyStore';

type LocalSetupScreenProps = {
  /** Callback when user goes back */
  onBack: () => void;
  /** Callback when CLI becomes available */
  onCliAvailable?: () => void;
  /** Whether this screen was entered from recovery flow (shows "Connect to Remote" link) */
  isFromRecovery?: boolean;
  /** Callback when user wants to switch to remote */
  onSwitchToRemote?: () => void;
};

export function LocalSetupScreen({
  onBack,
  onCliAvailable,
  isFromRecovery = false,
  onSwitchToRemote,
}: LocalSetupScreenProps) {
  const { t } = useI18n();
  const isDesktopApp = isDesktopShell();
  const [isRetrying, setIsRetrying] = React.useState(false);
  const [isChecking, setIsChecking] = React.useState(false);
  const [checkError, setCheckError] = React.useState<string | null>(null);
  const [opencodeBinary, setOpencodeBinary] = React.useState('');
  // The server ignores the user's path while the administrator pins one.
  const pinnedBinary = useEnterprisePolicyStore((state) => state.opencodeBinary);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await loadDesktopSettings();
        if (!data || cancelled) return;
        const value = data.opencodeBinary ?? '';
        if (value) {
          setOpencodeBinary(value);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDragStart = React.useCallback(async (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, code')) {
      return;
    }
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

  const handleBrowse = React.useCallback(async () => {
    if (typeof window === 'undefined') {
      return;
    }
    if (!isDesktopApp) {
      return;
    }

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
    setIsRetrying(true);
    try {
      await updateDesktopSettings({ opencodeBinary: opencodeBinary.trim() });

      // In desktop boot flow, restart the app so the native host can
      // re-evaluate the boot outcome with the updated binary path.
      if (isDesktopApp) {
        await restartDesktopApp();
        return;
      }

      await runtimeFetch('/api/config/reload', { method: 'POST' });
    } finally {
      setTimeout(() => setIsRetrying(false), 1000);
    }
  }, [isDesktopApp, opencodeBinary]);

  const handleCheckAndContinue = React.useCallback(async () => {
    setIsChecking(true);
    setCheckError(null);
    try {
      const available = await checkCliAvailability();
      if (available) {
        // CLI is available, proceed to main screen
        onCliAvailable?.();
      } else {
        setCheckError(t('onboarding.localSetup.errors.cliNotReady'));
      }
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : t('onboarding.localSetup.errors.detectionFailed'));
    } finally {
      setIsChecking(false);
    }
  }, [checkCliAvailability, onCliAvailable, t]);

  return (
    <div
      className="h-full flex items-center justify-center bg-transparent p-8 relative cursor-default select-none"
      onMouseDown={handleDragStart}
    >
      <div className="w-full max-w-lg space-y-4 text-center">
        <div className="flex items-center">
          <Button
            variant="ghost"
            onClick={onBack}
            className="p-0 text-muted-foreground hover:text-foreground"
          >
            {t('onboarding.common.actions.back')}
          </Button>
        </div>

        <div className="space-y-4">
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">
            {t('onboarding.localSetup.title')}
          </h1>
          <p className="text-muted-foreground">
            {t('onboarding.localSetup.description')}
          </p>
        </div>

        {checkError && (
          <div className="mx-auto max-w-md rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
            {checkError}
          </div>
        )}

        <div className="space-y-3">
          <Button
            type="button"
            onClick={handleCheckAndContinue}
            disabled={isChecking}
            className="w-full max-w-xs"
            size="lg"
          >
            {isChecking ? t('onboarding.localSetup.actions.checking') : t('onboarding.localSetup.actions.checkAndContinue')}
          </Button>

          <p className="text-xs text-muted-foreground">
            {t('onboarding.localSetup.helper.checkAndContinue')}
          </p>
        </div>

        <div className="mx-auto w-full max-w-xl pt-4">
          <div className="space-y-2">
            <div className="text-sm text-muted-foreground">{t('onboarding.localSetup.field.alreadyInstalled')}</div>
            <div className="flex gap-2">
              <Input
                value={pinnedBinary ?? opencodeBinary}
                onChange={(e) => setOpencodeBinary(e.target.value)}
                placeholder={t('onboarding.localSetup.dialog.selectOpencodeBinary')}
                disabled={isRetrying || pinnedBinary !== null}
                className="flex-1 font-mono text-xs"
              />
              {pinnedBinary === null && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleBrowse}
                    disabled={isRetrying || !isDesktopApp}
                  >
                    {t('onboarding.localSetup.actions.browse')}
                  </Button>
                  <Button
                    type="button"
                    onClick={handleApplyPath}
                    disabled={isRetrying}
                  >
                    {t('onboarding.localSetup.actions.apply')}
                  </Button>
                </>
              )}
            </div>
            <div className="text-xs text-muted-foreground/70">
              {t(pinnedBinary === null ? 'onboarding.localSetup.helper.saveAndReload' : 'onboarding.localSetup.helper.pinnedByAdministrator')}
            </div>
          </div>
        </div>

        {checkError && (
          <div className="text-center space-y-1">
            <p className="text-sm text-muted-foreground/70">{t('onboarding.localSetup.hint.ensurePath')}</p>
            <p className="text-sm text-muted-foreground/70">{t('onboarding.localSetup.hint.setEnv')}</p>
          </div>
        )}

        {isFromRecovery && onSwitchToRemote && (
          <div className="text-center pt-4">
            <p className="text-sm text-muted-foreground mb-2">
              {t('onboarding.localSetup.remotePreference')}
            </p>
            <Button
              variant="link"
              onClick={onSwitchToRemote}
            >
              {t('onboarding.localSetup.actions.connectRemoteServer')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
