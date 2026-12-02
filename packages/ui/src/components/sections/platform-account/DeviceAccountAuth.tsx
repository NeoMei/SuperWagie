import React from 'react';
import { Button } from '@/components/ui/button';
import { invokeDesktop, isDesktopShell } from '@/lib/desktop';
import { useI18n, type I18nKey } from '@/lib/i18n';
import {
  notifyPlatformAccountState, PlatformAccountError, pollDeviceAccountLogin, startDeviceAccountLogin,
  type PlatformIdentitySession,
} from '@/lib/platformAccount';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { openExternalUrl } from '@/lib/url';
import { platformAccountErrorKey } from './platformAccountErrors';

type Challenge = Awaited<ReturnType<typeof startDeviceAccountLogin>>;

export function DeviceAccountAuth({ onSignedIn }: { onSignedIn: (state: PlatformIdentitySession) => void }) {
  const { t } = useI18n();
  const [starting, setStarting] = React.useState(false);
  const [challenge, setChallenge] = React.useState<Challenge | null>(null);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const active = React.useRef<AbortController | null>(null);
  const reopen = React.useRef<(() => Promise<void>) | null>(null);

  React.useLayoutEffect(() => () => { active.current?.abort(); }, []);

  const start = async (intent: 'login' | 'register') => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const ownsRuntime = captureRuntimeInstance();
    const current = () => !signal.aborted && ownsRuntime();
    const runtimeKey = getRuntimeKey();
    const desktop = isDesktopShell();
    const windowId = desktop ? crypto.randomUUID() : null;
    let pollTimer: ReturnType<typeof setTimeout>;
    let expiryTimer: ReturnType<typeof setTimeout>;
    signal.addEventListener('abort', () => {
      clearTimeout(pollTimer);
      clearTimeout(expiryTimer);
      reopen.current = null;
      if (windowId) void invokeDesktop('desktop_close_account_window', { windowId }).catch(() => {});
    }, { once: true });

    setStarting(true);
    setChallenge(null);
    setError(null);
    const fail = (message: I18nKey) => {
      if (!current()) return;
      controller.abort();
      setStarting(false);
      setChallenge(null);
      setError(message);
    };
    const failedRequest = (cause: unknown) => fail(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.deviceFailed'));

    try {
      const issued = await startDeviceAccountLogin(intent, signal);
      if (!current()) return;
      const deadline = Date.now() + issued.expiresIn * 1000;
      expiryTimer = setTimeout(() => fail('platformAccount.deviceExpired'), issued.expiresIn * 1000);
      setChallenge(issued);
      setStarting(false);
      const open = async () => {
        try {
          const opened = windowId
            ? await invokeDesktop('desktop_open_account_window', { windowId, url: issued.authorizationUrl })
            : await openExternalUrl(issued.authorizationUrl);
          if (opened !== true) fail('platformAccount.deviceFailed');
        } catch { fail('platformAccount.deviceFailed'); }
      };
      reopen.current = open;
      void open();

      const poll = async () => {
        if (!current()) return;
        if (Date.now() >= deadline) return fail('platformAccount.deviceExpired');
        try {
          const next = await pollDeviceAccountLogin(signal);
          if (!current()) return;
          if (Date.now() >= deadline) return fail('platformAccount.deviceExpired');
          if (next.status === 'pending') {
            pollTimer = setTimeout(() => void poll(), issued.interval * 1000);
            return;
          }
          if (!(Date.parse(next.expiresAt) > Date.now())) return fail('platformAccount.expired');
          controller.abort();
          notifyPlatformAccountState(next, runtimeKey);
          onSignedIn(next);
        } catch (cause) { failedRequest(cause); }
      };
      pollTimer = setTimeout(() => void poll(), issued.interval * 1000);
    } catch (cause) { failedRequest(cause); }
  };

  return <div className="w-full space-y-3">
    <div className="flex flex-wrap gap-2">
      <Button className="flex-1" disabled={starting} onClick={() => void start('login')}>{t('platformAccount.signIn')}</Button>
      <Button className="flex-1" variant="outline" disabled={starting} onClick={() => void start('register')}>{t('platformAccount.register')}</Button>
    </div>
    {starting && <p role="status" className="text-sm text-muted-foreground">{t('platformAccount.loading')}</p>}
    {challenge && <div className="space-y-2 text-center">
      <div role="status">
        <p className="text-sm text-muted-foreground">{t('platformAccount.deviceCode')}</p>
        <bdi dir="ltr" className="select-all break-all font-mono text-lg font-semibold">{challenge.userCode}</bdi>
      </div>
      <Button size="sm" variant="link" onClick={() => void reopen.current?.()}>{t('platformAccount.deviceOpen')}</Button>
    </div>}
    {error && <p role="alert" className="text-sm text-[var(--status-error-text)]">{t(error)}</p>}
  </div>;
}
