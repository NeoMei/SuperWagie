import React from 'react';
import QRCode from 'qrcode';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { Spinner } from '@/components/ui/spinner';
import { useDurationTickerNow, useWaitingBlink } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import type { DevicePaymentProvider, DeviceTopup } from './deviceCommerce';

const PROVIDER_META = {
  wechat: {
    nameKey: 'platformAccount.wechatPay',
    scanKey: 'platformAccount.scanWithWechat',
    accentClass: 'bg-[#07C160]',
  },
  alipay: {
    nameKey: 'platformAccount.alipay',
    scanKey: 'platformAccount.scanWithAlipay',
    accentClass: 'bg-[#1677FF]',
  },
} as const satisfies Record<DevicePaymentProvider, {
  nameKey: 'platformAccount.wechatPay' | 'platformAccount.alipay';
  scanKey: 'platformAccount.scanWithWechat' | 'platformAccount.scanWithAlipay';
  accentClass: string;
}>;

function formatClock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

function QrCountdown({ expiresAt, onExpire }: { expiresAt: string; onExpire?: () => void }) {
  const { t, locale } = useI18n();
  const target = Date.parse(expiresAt);
  const validTarget = Number.isFinite(target);
  const active = validTarget && target > Date.now();
  const now = useDurationTickerNow(active);
  const remaining = validTarget ? Math.max(0, target - now) : 0;
  const expired = validTarget && remaining <= 0;

  React.useEffect(() => {
    if (expired) onExpire?.();
  }, [expired, onExpire]);

  if (!validTarget) return null;
  if (expired) {
    return (
      <span className="inline-flex items-center gap-1 typography-meta text-[var(--status-warning-text,var(--chart-5))]">
        <Icon name="time" className="size-3.5 shrink-0" />
        {t('platformAccount.qrExpired')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 typography-meta text-muted-foreground tabular-nums">
      <Icon name="time" className="size-3.5 shrink-0" />
      {remaining > 86_400_000
        ? t('platformAccount.qrValidUntil', { date: new Date(expiresAt).toLocaleString(locale) })
        : t('platformAccount.qrValidFor', { time: formatClock(remaining) })}
    </span>
  );
}

function WaitingPulse({ label }: { label: string }) {
  const blink = useWaitingBlink(true);
  return (
    <span role="status" className="inline-flex items-center gap-1.5 typography-meta text-muted-foreground">
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-[var(--status-warning,var(--chart-5))] ${blink ?? ''}`} />
      <span>{label}</span>
    </span>
  );
}

export function DeviceProviderDot({ provider }: { provider: DevicePaymentProvider }) {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${PROVIDER_META[provider].accentClass}`} />;
}

export function DeviceQrCode({
  payment,
  amountLabel,
  waitingHint,
  onRenew,
  renewDisabled,
}: {
  payment: DeviceTopup;
  amountLabel: string;
  waitingHint?: string;
  onRenew?: () => void;
  renewDisabled?: boolean;
}) {
  const { t } = useI18n();
  const [image, setImage] = React.useState('');
  const [renderFailed, setRenderFailed] = React.useState(false);
  const [expired, setExpired] = React.useState(false);
  const codeUrl = payment.checkoutSession?.codeUrl;
  const expiresAt = payment.checkoutSession?.expiresAt;
  const meta = PROVIDER_META[payment.provider];

  React.useEffect(() => {
    setImage('');
    setRenderFailed(false);
    setExpired(Boolean(expiresAt && Date.parse(expiresAt) <= Date.now()));
    if (!codeUrl || !expiresAt || Date.parse(expiresAt) <= Date.now()) return;
    let active = true;
    void QRCode.toDataURL(codeUrl, { width: 208, margin: 2 }).then(
      url => { if (active) setImage(url); },
      () => { if (active) setRenderFailed(true); },
    );
    return () => { active = false; };
  }, [codeUrl, expiresAt]);

  const handleExpire = React.useCallback(() => setExpired(true), []);
  const showExpired = payment.status === 'pending' && (!codeUrl || !expiresAt || expired);

  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <div className="flex items-baseline gap-1.5">
        <span className="text-3xl font-semibold leading-none tracking-tight tabular-nums" dir="auto">
          {amountLabel}
        </span>
        <span className="inline-flex items-center gap-1 typography-meta text-muted-foreground">
          <DeviceProviderDot provider={payment.provider} />
          {t(meta.nameKey)}
        </span>
      </div>

      {payment.status === 'pending' && (
        <>
          <div className="relative flex size-52 items-center justify-center rounded-xl border border-border/70 bg-white p-3 shadow-xs">
            {showExpired ? (
              <div className="flex flex-col items-center justify-center gap-2.5 px-3 text-center">
                <Icon name="time" className="size-6 text-neutral-500" />
                <p className="typography-meta text-neutral-700">{t('platformAccount.qrExpired')}</p>
                {onRenew && (
                  <Button size="sm" disabled={renewDisabled} onClick={onRenew}>
                    <Icon name="refresh" className="size-3.5" />
                    {t('platformAccount.renewPaymentCode')}
                  </Button>
                )}
              </div>
            ) : renderFailed ? (
              <p role="alert" className="typography-meta text-neutral-700">{t('platformAccount.failed')}</p>
            ) : image ? (
              <img
                src={image}
                width={192}
                height={192}
                className="size-48 max-w-full rounded-md"
                alt={t(meta.scanKey)}
              />
            ) : (
              <Spinner className="size-6 text-neutral-500" aria-label={t('platformAccount.loading')} />
            )}
          </div>

          {!showExpired && (
            <div className="flex flex-col items-center gap-1">
              <p className="typography-ui-label font-medium">{t(meta.scanKey)}</p>
              {expiresAt && <QrCountdown expiresAt={expiresAt} onExpire={handleExpire} />}
              <WaitingPulse label={waitingHint ?? t('platformAccount.paymentWaiting')} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
