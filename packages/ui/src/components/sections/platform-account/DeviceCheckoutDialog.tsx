import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { Spinner } from '@/components/ui/spinner';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { PlatformAccountError } from '@/lib/platformAccount';
import { DeviceProviderDot, DeviceQrCode } from './DeviceQrCode';
import {
  deviceCreditPackPriceMinor,
  deviceDiscountPercent,
  deviceMoney,
  deviceMoneyCompact,
  devicePurchaseError,
  quoteDeviceUpgrade,
  readDeviceTopup,
  submitDeviceCheckout,
  submitDeviceTopup,
  type DeviceCheckoutTarget,
  type DeviceIntent,
  type DeviceOffer,
  type DeviceOrderResult,
  type DevicePaymentProvider,
  type DeviceQuote,
  type DeviceStore,
  type DeviceTopup,
} from './deviceCommerce';

type CheckoutStage = 'configure' | 'qr' | 'activating' | 'success';

type DeviceCheckoutDialogProps = {
  open: boolean;
  offer: DeviceOffer | null;
  versionId: string | null;
  data: DeviceStore;
  storageKey: string;
  initialTopup?: DeviceTopup | null;
  initialTarget?: DeviceCheckoutTarget | null;
  onClose: () => void;
  onIntentChange: (intent: DeviceIntent | null) => void;
  onStorageError: () => void;
  onRefreshStore: () => Promise<void>;
  onOrderCompleted?: () => void;
  onViewOrders: () => void;
};

const PROVIDER_LABELS = {
  wechat: 'platformAccount.wechatPay',
  alipay: 'platformAccount.alipay',
} as const satisfies Record<DevicePaymentProvider, 'platformAccount.wechatPay' | 'platformAccount.alipay'>;

const PROVIDER_STORAGE_KEY = 'superwagie.device-preferred-provider';

function readPreferredProvider(providers: DevicePaymentProvider[] | null): DevicePaymentProvider | null {
  if (!providers || providers.length === 0) return null;
  try {
    const saved = localStorage.getItem(PROVIDER_STORAGE_KEY);
    const matched = providers.find(item => item === saved);
    if (matched) return matched;
  } catch { /* ignore */ }
  return providers[0];
}

export function DeviceCheckoutDialog({
  open,
  offer,
  versionId,
  data,
  storageKey,
  initialTopup,
  initialTarget,
  onClose,
  onIntentChange,
  onStorageError,
  onRefreshStore,
  onOrderCompleted,
  onViewOrders,
}: DeviceCheckoutDialogProps) {
  const { t, locale } = useI18n();
  const activeMembership = data.memberships?.find(m => m.current);
  const isEnterpriseSeats = data.account.kind === 'enterprise' && offer?.productType === 'membership';
  const isUpgrade = Boolean(activeMembership && offer?.productType === 'membership' && data.account.kind === 'personal');
  const renewalCycle = offer?.productType === 'membership' ? offer.rule.billingCycle : undefined;
  const hasRecurringOption = Boolean(renewalCycle && offer?.rule.recurringPriceMinor != null);

  const [stage, setStage] = React.useState<CheckoutStage>('configure');
  const [autoRenew, setAutoRenew] = React.useState(false);
  const [seats, setSeats] = React.useState('1');
  const [provider, setProvider] = React.useState<DevicePaymentProvider | null>(() => readPreferredProvider(data.providers));
  const [quote, setQuote] = React.useState<DeviceQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = React.useState(false);
  const [quoteError, setQuoteError] = React.useState<I18nKey | null>(null);
  const [payment, setPayment] = React.useState<DeviceTopup | null>(null);
  const [paymentReadFailed, setPaymentReadFailed] = React.useState(false);
  const [pendingTarget, setPendingTarget] = React.useState<DeviceCheckoutTarget | null>(null);
  const [completedOrder, setCompletedOrder] = React.useState<DeviceOrderResult | null>(null);
  const [paidTopupNotice, setPaidTopupNotice] = React.useState(false);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Cache unexpired QR sessions per (provider:amountMinor) in this modal session so switching channels doesn't spam orders.
  const sessionCache = React.useRef<Map<string, DeviceTopup>>(new Map());
  const checkoutLock = React.useRef(false);
  const mounted = React.useRef(true);
  const quoteSeq = React.useRef(0);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Reset modal state whenever opened for a new offer or resumed top-up.
  const resetKey = open ? `${offer?.tierId ?? ''}:${initialTopup?.id ?? ''}:${initialTarget?.input.idempotencyKey ?? ''}` : '';
  React.useEffect(() => {
    if (!open || !offer) return;
    sessionCache.current.clear();
    checkoutLock.current = false;
    setError(null);
    setPaymentReadFailed(false);
    setCompletedOrder(null);
    setPaidTopupNotice(false);
    setBusy(false);
    setQuote(null);
    setQuoteError(null);

    if (initialTarget) {
      setAutoRenew(Boolean(initialTarget.input.autoRenew));
      setSeats(String(initialTarget.input.quantity));
      setPendingTarget(initialTarget);
      if (initialTarget.input.upgrade) {
        setQuote({
          oldSubscriptionId: initialTarget.input.upgrade.oldSubscriptionId,
          estimatedReturnMinor: initialTarget.input.upgrade.estimatedReturnMinor,
          priceMinor: initialTarget.priceMinor,
        });
      }
    } else {
      setAutoRenew(false);
      setSeats('1');
      setPendingTarget(null);
    }

    if (initialTopup) {
      setProvider(initialTopup.provider);
      setPayment(initialTopup);
      if (initialTopup.status === 'succeeded' && initialTarget) {
        setStage('activating');
      } else {
        setStage('qr');
      }
    } else {
      setProvider(readPreferredProvider(data.providers));
      setPayment(null);
      setStage('configure');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // Keep selected provider valid if providers list loads/updates.
  React.useEffect(() => {
    if (!data.providers?.length) return;
    if (!provider || !data.providers.includes(provider)) {
      setProvider(readPreferredProvider(data.providers));
    }
  }, [data.providers, provider]);

  const quantity = isEnterpriseSeats ? Number(seats) : 1;
  const validQuantity = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 100000;
  const recurringUnitPrice = offer?.rule.recurringPriceMinor ?? offer?.rule.priceMinor ?? 0;
  const standardUnitPrice = offer?.rule.priceMinor ?? 0;
  const effectiveAutoRenew = Boolean(renewalCycle && autoRenew);
  const memberPackDiscountActive = Boolean(
    offer?.productType === 'credit_pack'
    && activeMembership
    && offer.rule.memberPriceMinor != null
    && offer.rule.memberPriceMinor < offer.rule.priceMinor,
  );
  const unitPrice = offer?.productType === 'credit_pack'
    ? deviceCreditPackPriceMinor(offer.rule, Boolean(activeMembership))
    : (effectiveAutoRenew ? recurringUnitPrice : standardUnitPrice);
  const price = offer && validQuantity ? BigInt(unitPrice) * BigInt(quantity) : 0n;
  const available = data.wallet ? BigInt(data.wallet.availableMinor) : 0n;
  const arrears = data.wallet ? BigInt(data.wallet.arrearsMinor) : 0n;
  const walletOffset = price > available ? available : price;
  const shortfall = (price > available ? price - available : 0n) + arrears;
  const walletFrozen = Boolean(data.wallet?.frozenReason);

  const exactMoney = (minor: string | number | bigint) => deviceMoney(minor, data.currency);
  const compactMoney = (minor: string | number | bigint) => deviceMoneyCompact(minor, data.currency);

  const activeMembershipId = activeMembership?.id ?? null;
  const offerTierId = offer?.tierId ?? null;
  const offerStandardPrice = offer?.rule.priceMinor ?? 0;
  const offerRecurringPrice = offer?.rule.recurringPriceMinor ?? offerStandardPrice;

  const fetchUpgradeQuote = React.useCallback(async (nextAutoRenew: boolean) => {
    if (!isUpgrade || !offerTierId || !versionId || !activeMembershipId) return;
    const seq = ++quoteSeq.current;
    const runtime = captureRuntimeInstance();
    setQuoteLoading(true);
    setQuoteError(null);
    setQuote(null);
    try {
      const next = await quoteDeviceUpgrade(versionId, offerTierId, nextAutoRenew);
      if (!mounted.current || !runtime() || seq !== quoteSeq.current) return;
      const expectedPrice = BigInt(nextAutoRenew ? offerRecurringPrice : offerStandardPrice);
      if (next.quote.oldSubscriptionId !== activeMembershipId || BigInt(next.quote.priceMinor) !== expectedPrice) {
        setQuoteError('platformAccount.quoteInvalidated');
        return;
      }
      setQuote(next.quote);
    } catch (cause) {
      if (!mounted.current || !runtime() || seq !== quoteSeq.current) return;
      setQuoteError(devicePurchaseError(cause));
    } finally {
      if (mounted.current && runtime() && seq === quoteSeq.current) setQuoteLoading(false);
    }
  }, [activeMembershipId, isUpgrade, offerRecurringPrice, offerStandardPrice, offerTierId, versionId]);

  // Auto-fetch upgrade quote whenever in configure stage for an upgrade.
  React.useEffect(() => {
    if (!open || stage !== 'configure' || !isUpgrade || !offerTierId || !versionId) return;
    void fetchUpgradeQuote(effectiveAutoRenew);
  }, [open, stage, isUpgrade, offerTierId, versionId, effectiveAutoRenew, fetchUpgradeQuote]);

  const persistIntent = React.useCallback((next: DeviceIntent | null) => {
    try {
      if (next) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
      onIntentChange(next);
      return true;
    } catch {
      onStorageError();
      return false;
    }
  }, [onIntentChange, onStorageError, storageKey]);

  const executeCheckout = React.useCallback(async (target: DeviceCheckoutTarget, afterTopup: boolean) => {
    if (checkoutLock.current) return;
    checkoutLock.current = true;
    setBusy(true);
    setError(null);
    setStage('activating');
    const runtime = captureRuntimeInstance();
    const checkoutIntent: DeviceIntent = {
      kind: 'checkout',
      input: target.input,
      name: target.name,
      priceMinor: target.priceMinor,
      billingCycle: target.billingCycle,
    };
    if (!persistIntent(checkoutIntent)) {
      checkoutLock.current = false;
      setBusy(false);
      setStage('configure');
      return;
    }
    try {
      const { order } = await submitDeviceCheckout(target.input);
      if (!mounted.current || !runtime()) return;
      persistIntent(null);
      setCompletedOrder(order);
      setStage('success');
      onOrderCompleted?.();
      await onRefreshStore();
    } catch (cause) {
      if (!mounted.current || !runtime()) return;
      const key = devicePurchaseError(cause);
      const isExplicitRejection = cause instanceof PlatformAccountError
        && key !== 'platformAccount.commandUnknown'
        && (cause.status < 500 || ['payment_channel_disabled', 'payment_provider_unconfigured'].includes(cause.code));
      if (isExplicitRejection) {
        persistIntent(null);
        setPaidTopupNotice(afterTopup);
        await onRefreshStore();
        setStage('configure');
        if (isUpgrade && cause.code === 'quote_changed') {
          void fetchUpgradeQuote(Boolean(target.input.autoRenew));
        }
      } else {
        // Keep the idempotent checkout intent in localStorage for safe retry.
        setPaidTopupNotice(afterTopup);
      }
      setError(key);
    } finally {
      if (mounted.current && runtime()) {
        checkoutLock.current = false;
        setBusy(false);
      }
    }
  }, [fetchUpgradeQuote, isUpgrade, onOrderCompleted, onRefreshStore, persistIntent]);

  // If resumed with an already-succeeded top-up and pending checkout target, auto-complete immediately.
  React.useEffect(() => {
    if (!open || stage !== 'activating' || !pendingTarget || completedOrder || error || checkoutLock.current) return;
    if (payment?.status === 'succeeded') {
      void executeCheckout(pendingTarget, true);
    }
  }, [open, stage, pendingTarget, completedOrder, error, payment?.status, executeCheckout]);

  const openRef = React.useRef(open);
  openRef.current = open;

  // Poll the active QR payment right inside the modal (no tab jump!).
  const paymentId = payment?.id;
  const paymentPending = payment?.status === 'pending';
  React.useEffect(() => {
    if (!open || stage !== 'qr' || !paymentId || !paymentPending || paymentReadFailed || busy) return;
    const controller = new AbortController();
    const runtime = captureRuntimeInstance();
    let timer: number | undefined;
    let reading = false;

    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(check, 3500);
    };

    async function check() {
      if (!paymentId || reading) return;
      reading = true;
      try {
        const next = await readDeviceTopup(paymentId, controller.signal);
        if (controller.signal.aborted || !mounted.current || !runtime() || !openRef.current) return;
        setPayment(next);
        if (next.status === 'succeeded') {
          await onRefreshStore();
          if (!mounted.current || !runtime() || !openRef.current) return;
          if (pendingTarget) {
            void executeCheckout(pendingTarget, true);
          } else {
            persistIntent(null);
            setStage('configure');
          }
          return;
        }
        if (next.status !== 'pending') {
          persistIntent(null);
          await onRefreshStore();
          if (mounted.current && runtime() && openRef.current) {
            setError(next.status === 'canceled' ? 'platformAccount.checkoutClosed' : 'platformAccount.order.failed');
            setStage('configure');
          }
          return;
        }
        schedule();
      } catch {
        if (!controller.signal.aborted && mounted.current && runtime()) setPaymentReadFailed(true);
      } finally {
        reading = false;
      }
    }

    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [open, stage, paymentId, paymentPending, paymentReadFailed, busy, pendingTarget, executeCheckout, onRefreshStore, persistIntent]);

  if (!offer || !versionId) return null;

  const buildCheckoutTarget = (): DeviceCheckoutTarget => ({
    name: offer.display.name,
    priceMinor: price.toString(),
    billingCycle: offer.rule.billingCycle,
    input: {
      versionId,
      tierId: offer.tierId,
      quantity,
      autoRenew: effectiveAutoRenew,
      idempotencyKey: crypto.randomUUID(),
      upgrade: quote && isUpgrade
        ? { oldSubscriptionId: quote.oldSubscriptionId, estimatedReturnMinor: quote.estimatedReturnMinor }
        : undefined,
    },
  });

  const startQrPayment = async (
    targetProvider: DevicePaymentProvider,
    target: DeviceCheckoutTarget,
    amountMinor: string,
    reuseKey?: string,
  ) => {
    if (busy) return;
    try { localStorage.setItem(PROVIDER_STORAGE_KEY, targetProvider); } catch { /* ignore */ }
    setProvider(targetProvider);
    setError(null);
    setPaymentReadFailed(false);

    const cacheKey = `${targetProvider}:${amountMinor}`;
    const cached = !reuseKey ? sessionCache.current.get(cacheKey) : undefined;
    if (cached && cached.status === 'pending' && cached.checkoutSession && Date.parse(cached.checkoutSession.expiresAt) > Date.now() + 10_000) {
      setPayment(cached);
      setPendingTarget(target);
      persistIntent({
        kind: 'topup',
        input: { provider: targetProvider, amountMinor, idempotencyKey: cached.idempotencyKey },
        topupId: cached.id,
        pendingCheckout: target,
      });
      setStage('qr');
      return;
    }

    setBusy(true);
    const runtime = captureRuntimeInstance();
    const idempotencyKey = reuseKey ?? crypto.randomUUID();
    const topupIntent: DeviceIntent = {
      kind: 'topup',
      input: { provider: targetProvider, amountMinor, idempotencyKey },
      pendingCheckout: target,
    };
    if (!persistIntent(topupIntent)) {
      setBusy(false);
      return;
    }
    let handedOff = false;
    try {
      let activeIntent = topupIntent;
      let next = await submitDeviceTopup(activeIntent.input);
      if (reuseKey && next.status === 'canceled') {
        activeIntent = {
          ...topupIntent,
          input: { ...topupIntent.input, idempotencyKey: crypto.randomUUID() },
        };
        if (!persistIntent(activeIntent)) return;
        next = await submitDeviceTopup(activeIntent.input);
      }
      if (!mounted.current || !runtime()) return;
      if (next.status === 'pending') {
        sessionCache.current.set(cacheKey, next);
      } else {
        sessionCache.current.delete(cacheKey);
      }
      setPayment(next);
      setPendingTarget(target);
      persistIntent({ ...activeIntent, topupId: next.id });
      if (next.status === 'succeeded') {
        await onRefreshStore();
        if (!mounted.current || !runtime()) return;
        handedOff = true;
        void executeCheckout(target, true);
        return;
      }
      if (next.status !== 'pending') {
        persistIntent(null);
        await onRefreshStore();
        if (!mounted.current || !runtime()) return;
        setError(next.status === 'canceled' ? 'platformAccount.checkoutClosed' : 'platformAccount.order.failed');
        setStage('configure');
        return;
      }
      setStage('qr');
    } catch (cause) {
      if (!mounted.current || !runtime()) return;
      const key = devicePurchaseError(cause);
      if (cause instanceof PlatformAccountError && key !== 'platformAccount.commandUnknown'
        && (cause.status < 500 || ['payment_channel_disabled', 'payment_provider_unconfigured'].includes(cause.code))) {
        persistIntent(null);
        await onRefreshStore();
      }
      setError(key);
    } finally {
      if (!handedOff && mounted.current && runtime()) setBusy(false);
    }
  };

  const handleManualCheck = async () => {
    if (!payment || busy) return;
    setBusy(true);
    setPaymentReadFailed(false);
    setError(null);
    const runtime = captureRuntimeInstance();
    let handedOff = false;
    try {
      const next = await readDeviceTopup(payment.id);
      if (!mounted.current || !runtime()) return;
      setPayment(next);
      if (next.status === 'succeeded') {
        await onRefreshStore();
        if (!mounted.current || !runtime()) return;
        if (pendingTarget) {
          handedOff = true;
          void executeCheckout(pendingTarget, true);
        } else {
          persistIntent(null);
          setStage('configure');
        }
        return;
      }
      if (next.status !== 'pending') {
        persistIntent(null);
        await onRefreshStore();
        if (mounted.current && runtime()) {
          setError(next.status === 'canceled' ? 'platformAccount.checkoutClosed' : 'platformAccount.order.failed');
          setStage('configure');
        }
      }
    } catch {
      if (mounted.current && runtime()) setPaymentReadFailed(true);
    } finally {
      if (!handedOff && mounted.current && runtime()) setBusy(false);
    }
  };

  const handlePrimaryConfirm = () => {
    if (!validQuantity || walletFrozen || busy) return;
    if (isUpgrade && !quote) return;
    const target = buildCheckoutTarget();
    setPendingTarget(target);
    if (shortfall === 0n) {
      void executeCheckout(target, false);
    } else if (provider) {
      void startQrPayment(provider, target, shortfall.toString());
    }
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (nextOpen) return;
    if (stage === 'activating' && busy) return;
    if (stage === 'qr' && payment?.status === 'pending') {
      // Allow closing freely without trapping the user; unpaid QR can still be inspected in Wallet history.
      persistIntent(null);
    }
    onClose();
  };

  const creditsGrantLabel = () => {
    if (offer.productType === 'membership') {
      const perUnit = BigInt(offer.rule.baseCredits ?? 0) + BigInt(offer.rule.bonusCredits ?? 0);
      return t('platformAccount.monthlyPoints', { points: (perUnit * BigInt(validQuantity ? quantity : 1)).toLocaleString(locale) });
    }
    return t('platformAccount.pointsAmount', { points: BigInt(offer.rule.packCredits ?? 0).toLocaleString(locale) });
  };

  const packValidity = () => {
    if (offer.productType !== 'credit_pack') return null;
    if (offer.rule.validMonths != null) {
      return t(offer.rule.validMonths === 1 ? 'platformAccount.deviceValidMonth' : 'platformAccount.deviceValidMonths', { count: offer.rule.validMonths });
    }
    if (offer.rule.validDays != null) {
      const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(offer.rule.validDays);
      return t('platformAccount.deviceValidDuration', { duration });
    }
    return null;
  };

  const recurringDiscountPct = hasRecurringOption
    ? deviceDiscountPercent(offer.rule.priceMinor, offer.rule.recurringPriceMinor)
    : 0;
  const availableProviders = data.providers ?? [];
  const needsRecharge = shortfall > 0n;
  const rechargeBlocked = needsRecharge && (!data.account.canRecharge || availableProviders.length === 0 || !provider);
  const confirmDisabled = busy || !validQuantity || walletFrozen || (isUpgrade && (!quote || quoteLoading)) || rechargeBlocked;

  const modalTitle = stage === 'success'
    ? t('platformAccount.deviceCheckoutSuccessTitle')
    : isUpgrade
      ? t('platformAccount.deviceUpgradeModalTitle', { name: offer.display.name })
      : offer.productType === 'credit_pack'
        ? t('platformAccount.deviceBuyPackModalTitle', { name: offer.display.name })
        : t('platformAccount.deviceSubscribeModalTitle', { name: offer.display.name });

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent
        className="max-h-[min(46rem,88dvh)] max-w-[34rem] gap-4 overflow-y-auto p-5"
        showCloseButton={!(stage === 'activating' && busy)}
      >
        <DialogHeader className="space-y-1 pe-6">
          <DialogTitle className="text-base font-semibold tracking-tight" dir="auto">
            {modalTitle}
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 typography-meta text-muted-foreground">
            <span>{creditsGrantLabel()}</span>
            {packValidity() && <><span>·</span><span>{packValidity()}</span></>}
            <span>·</span>
            <span>{t('platformAccount.account')}: <bdi className="text-foreground">{data.account.name}</bdi></span>
          </DialogDescription>
        </DialogHeader>

        {paidTopupNotice && (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-info,var(--chart-1))_35%,transparent)] bg-[color-mix(in_srgb,var(--status-info,var(--chart-1))_8%,transparent)] px-3 py-2.5 typography-meta">
            <Icon name="information" className="mt-0.5 size-4 shrink-0 text-[var(--status-info,var(--chart-1))]" />
            <span>{t('platformAccount.deviceTopupSavedInWallet')}</span>
          </div>
        )}

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-error,var(--destructive))_35%,transparent)] bg-[color-mix(in_srgb,var(--status-error,var(--destructive))_8%,transparent)] px-3 py-2.5 typography-meta text-[var(--status-error-text,var(--destructive))]">
            <Icon name="error-warning" className="mt-0.5 size-4 shrink-0" />
            <span>{t(error)}</span>
          </div>
        )}

        {/* STAGE 1: CONFIGURE & CONFIRM */}
        {stage === 'configure' && (
          <div className="space-y-4">
            {/* Auto-renew vs Single-term choice cards */}
            {hasRecurringOption && renewalCycle && (
              <div className="space-y-2">
                <p className="typography-meta font-medium">{t('platformAccount.deviceBillingOption')}</p>
                <div role="radiogroup" aria-label={t('platformAccount.deviceBillingOption')} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={effectiveAutoRenew}
                    disabled={busy}
                    onClick={() => { setAutoRenew(true); setError(null); }}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-start ${
                      effectiveAutoRenew
                        ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_7%,var(--surface-background,var(--background)))] ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                        : 'border-border/70 hover:border-border'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 typography-ui-label font-semibold">
                        <Icon
                          name={effectiveAutoRenew ? 'checkbox-circle' : 'checkbox-blank-circle'}
                          className={`size-4 shrink-0 ${effectiveAutoRenew ? 'text-[var(--primary-base,var(--primary))]' : 'text-muted-foreground/60'}`}
                        />
                        {t(renewalCycle === 'yearly' ? 'platformAccount.deviceOptionAutoYearly' : 'platformAccount.deviceOptionAutoMonthly')}
                      </span>
                      {recurringDiscountPct > 0 && (
                        <span className="rounded-md bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_15%,transparent)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-success,var(--chart-2))]">
                          {t('platformAccount.deviceSavePercent', { percent: recurringDiscountPct })}
                        </span>
                      )}
                    </div>
                    <span className="ps-5.5 text-lg font-bold leading-tight tabular-nums">
                      {compactMoney(BigInt(recurringUnitPrice) * BigInt(validQuantity ? quantity : 1))}
                      <span className="typography-micro font-normal text-muted-foreground">
                        /{t(renewalCycle === 'yearly' ? 'platformAccount.deviceUnitYear' : 'platformAccount.deviceUnitMonth')}
                      </span>
                    </span>
                    <span className="ps-5.5 typography-micro text-muted-foreground">{t('platformAccount.deviceAutoRenewShortHint')}</span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={!effectiveAutoRenew}
                    disabled={busy}
                    onClick={() => { setAutoRenew(false); setError(null); }}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-start ${
                      !effectiveAutoRenew
                        ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_7%,var(--surface-background,var(--background)))] ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                        : 'border-border/70 hover:border-border'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 typography-ui-label font-semibold">
                      <Icon
                        name={!effectiveAutoRenew ? 'checkbox-circle' : 'checkbox-blank-circle'}
                        className={`size-4 shrink-0 ${!effectiveAutoRenew ? 'text-[var(--primary-base,var(--primary))]' : 'text-muted-foreground/60'}`}
                      />
                      {t(renewalCycle === 'yearly' ? 'platformAccount.deviceOptionSingleYear' : 'platformAccount.deviceOptionSingleMonth')}
                    </span>
                    <span className="ps-5.5 text-lg font-bold leading-tight tabular-nums">
                      {compactMoney(BigInt(standardUnitPrice) * BigInt(validQuantity ? quantity : 1))}
                    </span>
                    <span className="ps-5.5 typography-micro text-muted-foreground">{t('platformAccount.oneTimePurchase')}</span>
                  </button>
                </div>
                {effectiveAutoRenew && (
                  <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceRenewFromToday')}</p>
                )}
              </div>
            )}

            {/* Enterprise Seat Stepper */}
            {isEnterpriseSeats && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 px-3.5 py-3">
                <div>
                  <p className="typography-ui-label font-medium">{t('platformAccount.deviceSeats')}</p>
                  <p className={SETTINGS_HELPER_CLASS}>
                    {compactMoney(unitPrice)} {t('platformAccount.devicePerSeat')}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label="-"
                    disabled={busy || !validQuantity || quantity <= 1}
                    onClick={() => setSeats(String(Math.max(1, quantity - 1)))}
                  >
                    -
                  </Button>
                  <Input
                    type="number"
                    aria-label={t('platformAccount.deviceSeats')}
                    className="h-8 w-20 text-center tabular-nums"
                    min={1}
                    max={100000}
                    step={1}
                    value={seats}
                    disabled={busy}
                    onChange={e => setSeats(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label="+"
                    disabled={busy || !validQuantity || quantity >= 100000}
                    onClick={() => setSeats(String(Math.min(100000, quantity + 1)))}
                  >
                    +
                  </Button>
                </div>
              </div>
            )}

            {/* Upgrade Quote Summary (auto-fetched, zero dead-end button) */}
            {isUpgrade && (
              <div className="rounded-xl border border-border/60 bg-muted/35 px-3.5 py-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="typography-meta font-medium">{t('platformAccount.deviceUpgradeBreakdown')}</span>
                  {quoteLoading && <Spinner className="size-3.5 text-muted-foreground" />}
                </div>
                {quoteLoading && (
                  <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceLoadingUpgradeQuote')}</p>
                )}
                {quoteError && (
                  <div className="flex items-center justify-between gap-2">
                    <p role="alert" className="typography-meta text-[var(--status-error-text)]">{t(quoteError)}</p>
                    <Button size="sm" variant="outline" onClick={() => void fetchUpgradeQuote(effectiveAutoRenew)}>
                      {t('platformAccount.refresh')}
                    </Button>
                  </div>
                )}
                {quote && !quoteLoading && (
                  <div className="space-y-1 typography-meta">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('platformAccount.productWallet.estimatedRefund')}</span>
                      <span className="font-medium text-[var(--status-success)] tabular-nums">
                        +{exactMoney(quote.estimatedReturnMinor)}
                      </span>
                    </div>
                    <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.productWallet.walletRefund')}</p>
                  </div>
                )}
              </div>
            )}

            {/* Price & Balance Breakdown */}
            <div className="rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2 typography-meta">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span>{t('platformAccount.price')}</span>
                  {memberPackDiscountActive && (
                    <span className="rounded-md bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success,var(--chart-2))]">
                      {t('platformAccount.deviceMemberPriceApplied')}
                    </span>
                  )}
                </span>
                <span className="inline-flex items-baseline gap-1.5 tabular-nums">
                  {memberPackDiscountActive && offer && (
                    <span className="typography-micro text-muted-foreground/70 line-through">
                      {exactMoney(BigInt(offer.rule.priceMinor) * BigInt(validQuantity ? quantity : 1))}
                    </span>
                  )}
                  <span>{validQuantity ? exactMoney(price) : '--'}</span>
                </span>
              </div>
              {available > 0n && (
                <div className="flex items-center justify-between gap-2 typography-meta">
                  <span className="text-muted-foreground">
                    {t('platformAccount.deviceWalletDeduction', { balance: exactMoney(available) })}
                  </span>
                  <span className="font-medium text-[var(--status-success)] tabular-nums">
                    -{exactMoney(walletOffset)}
                  </span>
                </div>
              )}
              {arrears > 0n && (
                <div className="flex items-center justify-between gap-2 typography-meta">
                  <span className="text-muted-foreground">{t('platformAccount.deviceArrears')}</span>
                  <span className="tabular-nums">+{exactMoney(arrears)}</span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-2 border-t border-border/60 pt-2">
                <span className="typography-ui-label font-medium">
                  {needsRecharge ? t('platformAccount.payAmount') : t('platformAccount.deviceWalletPayAmount')}
                </span>
                <span className="text-2xl font-bold leading-none tabular-nums" dir="auto">
                  {validQuantity ? exactMoney(needsRecharge ? shortfall : price) : '--'}
                </span>
              </div>
            </div>

            {walletFrozen && (
              <p role="status" className="rounded-lg border border-[var(--status-warning)]/40 bg-[color-mix(in_srgb,var(--status-warning)_10%,transparent)] px-3 py-2 typography-meta">
                {t('platformAccount.walletFrozen')}
              </p>
            )}

            {/* Payment Channel Selector (only when external scan payment is needed) */}
            {needsRecharge && !walletFrozen && (
              <div className="space-y-2">
                <p className="typography-meta font-medium">{t('platformAccount.paymentChannel')}</p>
                {!data.account.canRecharge ? (
                  <p role="alert" className="typography-meta text-[var(--status-error-text)]">
                    {t('platformAccount.error.forbidden')}
                  </p>
                ) : !data.providers ? (
                  <p role="alert" className="typography-meta text-[var(--status-error-text)]">
                    {t('platformAccount.deviceLoadError', { section: t('platformAccount.paymentActions') })}
                  </p>
                ) : availableProviders.length === 0 ? (
                  <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.paymentUnconfigured')}</p>
                ) : (
                  <div role="radiogroup" aria-label={t('platformAccount.paymentChannel')} className="grid grid-cols-2 gap-2">
                    {availableProviders.map(item => {
                      const selected = provider === item;
                      return (
                        <button
                          key={item}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={busy}
                          onClick={() => setProvider(item)}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 typography-ui-label font-medium ${
                            selected
                              ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_7%,var(--surface-background,var(--background)))] ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                              : 'border-border/70 hover:border-border'
                          }`}
                        >
                          <DeviceProviderDot provider={item} />
                          <span>{t(PROVIDER_LABELS[item])}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Primary Action */}
            <div className="space-y-2 pt-1">
              <Button
                type="button"
                className="h-10 w-full !border-transparent !bg-[var(--primary-base,var(--primary))] font-semibold !text-[var(--primary-foreground)] hover:opacity-90"
                disabled={confirmDisabled}
                onClick={handlePrimaryConfirm}
              >
                {busy && <Spinner className="size-4" />}
                {!needsRecharge
                  ? isUpgrade
                    ? t('platformAccount.confirmUpgrade', { price: exactMoney(price) })
                    : t('platformAccount.purchase', { name: offer.display.name, price: exactMoney(price) })
                  : provider
                    ? t('platformAccount.devicePayWithProvider', {
                      provider: t(PROVIDER_LABELS[provider]),
                      amount: exactMoney(shortfall),
                    })
                    : t('platformAccount.payAmount')}
              </Button>
              <p className={`${SETTINGS_HELPER_CLASS} text-center`}>
                {needsRecharge
                  ? t('platformAccount.deviceAutoActivateAfterScan', { name: offer.display.name })
                  : t('platformAccount.deviceInstantWalletDebitHint')}
              </p>
            </div>
          </div>
        )}

        {/* STAGE 2: IN-PLACE QR SCANNING (ZERO TAB JUMP!) */}
        {stage === 'qr' && payment && (
          <div className="space-y-4">
            {/* Switch payment channel inline without leaving the modal */}
            {availableProviders.length > 1 && pendingTarget && (
              <div className="flex justify-center">
                <div role="radiogroup" aria-label={t('platformAccount.paymentChannel')} className="oc-recessed inline-flex items-center gap-1 rounded-lg bg-muted/60 p-1">
                  {availableProviders.map(item => {
                    const active = payment.provider === item;
                    return (
                      <Button
                        key={item}
                        type="button"
                        size="sm"
                        variant="ghost"
                        role="radio"
                        aria-checked={active}
                        disabled={busy}
                        className={`gap-1.5 rounded-md ${active ? 'oc-raised bg-[var(--surface-background)] text-foreground' : 'text-muted-foreground'}`}
                        onClick={() => {
                          if (!active) void startQrPayment(item, pendingTarget, payment.amountMinor);
                        }}
                      >
                        <DeviceProviderDot provider={item} />
                        <span>{t(PROVIDER_LABELS[item])}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}

            <DeviceQrCode
              key={payment.id}
              payment={payment}
              amountLabel={exactMoney(payment.amountMinor)}
              waitingHint={t('platformAccount.deviceWaitingScanAutoActivate')}
              renewDisabled={busy}
              onRenew={() => {
                if (pendingTarget) {
                  void startQrPayment(
                    payment.provider,
                    pendingTarget,
                    payment.amountMinor,
                    payment.status === 'pending' ? payment.idempotencyKey : undefined,
                  );
                }
              }}
            />

            {paymentReadFailed && (
              <p role="alert" className="text-center typography-meta text-[var(--status-error-text)]">
                {t('platformAccount.deviceLoadError', { section: t('platformAccount.refreshPaymentStatus') })}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2 border-t border-border/60 pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void handleManualCheck()}
              >
                {busy ? <Spinner className="size-3.5" /> : <Icon name="refresh" className="size-3.5" />}
                {t('platformAccount.deviceAlreadyPaidCheck')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  persistIntent(null);
                  setError(null);
                  setPaymentReadFailed(false);
                  setStage('configure');
                }}
              >
                <Icon name="arrow-left" className="size-3.5" />
                {t('platformAccount.deviceBackToOptions')}
              </Button>
            </div>
          </div>
        )}

        {/* STAGE 3: AUTO-ACTIVATING MEMBERSHIP / PACK */}
        {stage === 'activating' && (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            {busy ? (
              <>
                <Spinner className="size-8 text-[var(--primary-base)]" />
                <p className="typography-ui-label font-semibold">
                  {t('platformAccount.deviceActivatingPlan', { name: offer.display.name })}
                </p>
                <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceDoNotCloseHint')}</p>
              </>
            ) : (
              <>
                <Icon name="error-warning" className="size-8 text-[var(--status-warning)]" />
                <p className="typography-ui-label font-semibold">
                  {t('platformAccount.deviceActivationInterrupted')}
                </p>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  {pendingTarget && (
                    <Button type="button" onClick={() => void executeCheckout(pendingTarget, paidTopupNotice)}>
                      {t('platformAccount.retryOriginal')}
                    </Button>
                  )}
                  <Button type="button" variant="outline" onClick={onClose}>
                    {t('dialog.common.actions.close')}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* STAGE 4: IN-PLACE SUCCESS RECEIPT (ZERO TAB JUMP!) */}
        {stage === 'success' && completedOrder && (
          <div className="space-y-4 py-2">
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] text-[var(--status-success,var(--chart-2))]">
                <Icon name="checkbox-circle" className="size-7" />
              </div>
              <p className="text-base font-semibold">
                {t(completedOrder.status === 'fulfilled'
                  ? 'platformAccount.deviceOrderFulfilledHeadline'
                  : 'platformAccount.checkoutActivating')}
              </p>
              <p className={SETTINGS_HELPER_CLASS}>
                {t('platformAccount.purchaseApplied')}
              </p>
            </div>

            <div className="rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3 space-y-1.5 typography-meta">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t('platformAccount.offer')}</span>
                <span className="font-medium" dir="auto">{offer.display.name}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t('platformAccount.amountPaid')}</span>
                <span className="font-semibold tabular-nums">{exactMoney(completedOrder.paidMinor)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t('platformAccount.deviceOrderNo')}</span>
                <span className="font-mono text-xs">{completedOrder.orderNo}</span>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                type="button"
                className="flex-1 !border-transparent !bg-[var(--primary-base,var(--primary))] font-medium !text-[var(--primary-foreground)] hover:opacity-90"
                onClick={onClose}
              >
                {t('platformAccount.deviceDone')}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => {
                  onClose();
                  onViewOrders();
                }}
              >
                {t('platformAccount.deviceViewOrders')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
