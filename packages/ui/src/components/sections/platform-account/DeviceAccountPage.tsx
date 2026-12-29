import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { PlatformAccountIdentity } from './PlatformAccountIdentity';
import { PlatformAccountProfile } from './PlatformAccountProfile';
import { PlatformAccountApiKeys } from './PlatformAccountApiKeys';
import { DeviceAccountActivity } from './DeviceAccountActivity';
import { PlatformAccountLayout } from './PlatformAccountLayout';
import { DevicePricingCatalog } from './DevicePricingCatalog';
import { DeviceCheckoutDialog } from './DeviceCheckoutDialog';
import { DeviceProviderDot, DeviceQrCode } from './DeviceQrCode';
import { SETTINGS_HELPER_CLASS, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useConfigStore } from '@/stores/useConfigStore';
import { logoutPlatformAccount, PlatformAccountError, readPlatformIdentitySession, subscribePlatformAccountState } from '@/lib/platformAccount';
import { captureRuntimeInstance, getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { usePlatformAccountTabStore, type PlatformAccountTab } from './platformAccountTabs';
import {
  deviceMoney,
  deviceMoneyCompact,
  devicePurchaseError,
  deviceRecoveryKey,
  readDeviceIntent,
  readDeviceStore,
  readDeviceTopup,
  submitDeviceCheckout,
  submitDeviceTopup,
  type DeviceCheckoutTarget,
  type DeviceIntent,
  type DeviceOffer,
  type DevicePaymentProvider,
  type DeviceStore,
  type DeviceTopup,
} from './deviceCommerce';

const tabs: ReadonlyArray<readonly [PlatformAccountTab, I18nKey, IconName]> = [
  ['billing', 'platformAccount.billingTab', 'sparkling'],
  ['wallet', 'platformAccount.productWallet.tab', 'bank-card'],
  ['keys', 'platformAccount.apiKeysTab', 'key'],
  ['usage', 'platformAccount.usageTab', 'bar-chart'],
  ['orders', 'platformAccount.ordersTab', 'file-list-2'],
  ['profile', 'platformAccount.profileTab', 'user'],
];

const paymentLabels = {
  wechat: 'platformAccount.wechatPay',
  alipay: 'platformAccount.alipay',
} as const satisfies Record<DevicePaymentProvider, 'platformAccount.wechatPay' | 'platformAccount.alipay'>;

const statusKeys = {
  pending: 'platformAccount.paymentWaiting',
  succeeded: 'platformAccount.order.paid',
  failed: 'platformAccount.order.failed',
  canceled: 'platformAccount.order.cancelled',
  refunded: 'platformAccount.order.refunded',
  chargeback: 'platformAccount.shortState.review',
} as const;

const topupStatusBadgeClass = {
  succeeded: 'bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] text-[var(--status-success,var(--chart-2))]',
  pending: 'bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_16%,transparent)] text-[var(--status-warning-text,var(--status-warning))]',
  failed: 'bg-[color-mix(in_srgb,var(--status-error,var(--destructive))_12%,transparent)] text-[var(--status-error-text,var(--destructive))]',
  canceled: 'bg-muted text-muted-foreground',
  refunded: 'bg-muted text-muted-foreground',
  chargeback: 'bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_16%,transparent)] text-[var(--status-warning-text,var(--status-warning))]',
} as const satisfies Record<keyof typeof statusKeys, string>;

const WALLET_PRESETS_MINOR = [5000, 10000, 20000, 50000];

function AccountContents({ data, refresh, stale }: { data: DeviceStore; refresh: () => Promise<void>; stale: boolean }) {
  const { t, locale } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const refreshModelConfiguration = React.useCallback(() => {
    const runtimeCurrent = captureRuntimeInstance();
    void readPlatformIdentitySession()
      .catch(() => {})
      .then(() => {
        if (!runtimeCurrent()) return;
        return useConfigStore.getState().loadSessionDefaults({ fresh: true }).then(() => {
          if (runtimeCurrent()) return useConfigStore.getState().loadProviders({ directory: settingsDirectory, source: 'platform-account:key-setup', fresh: true });
        });
      });
  }, [settingsDirectory]);

  const [profileRevision, setProfileRevision] = React.useState(0);
  const currentTab = usePlatformAccountTabStore(state => state.tab);
  const setTab = usePlatformAccountTabStore(state => state.setTab);
  const tab = tabs.find(([id]) => id === currentTab) ?? tabs[0];

  // Unified in-place checkout modal state (no tab jumps!)
  const [checkoutOffer, setCheckoutOffer] = React.useState<DeviceOffer | null>(null);
  const [resumeTopup, setResumeTopup] = React.useState<DeviceTopup | null>(null);
  const [resumeTarget, setResumeTarget] = React.useState<DeviceCheckoutTarget | null>(null);

  // Standalone Wallet tab state
  const [topupAmount, setTopupAmount] = React.useState('100');
  const [walletProvider, setWalletProvider] = React.useState<DevicePaymentProvider | null>(() => data.providers?.[0] ?? null);
  const [walletPayment, setWalletPayment] = React.useState<DeviceTopup | null>(null);
  const [walletPaymentReadFailed, setWalletPaymentReadFailed] = React.useState(false);

  const [error, setError] = React.useState<I18nKey | null>(null);
  const [working, setWorking] = React.useState(false);
  const lock = React.useRef(false);
  const mounted = React.useRef(false);
  const storageKey = deviceRecoveryKey(data);
  const [original, setOriginal] = React.useState<DeviceIntent | null>(null);
  const [storageFailed, setStorageFailed] = React.useState(false);

  React.useEffect(() => {
    mounted.current = true;
    try { setOriginal(readDeviceIntent(storageKey)); }
    catch { setStorageFailed(true); }
    return () => { mounted.current = false; };
  }, [storageKey]);

  React.useEffect(() => {
    if (!data.providers?.length) return;
    if (!walletProvider || !data.providers.includes(walletProvider)) {
      setWalletProvider(data.providers[0]);
    }
  }, [data.providers, walletProvider]);

  const act = async (action: (current: () => boolean) => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setError(null);
    const runtime = captureRuntimeInstance();
    const current = () => mounted.current && runtime();
    try { await action(current); }
    catch (cause) { if (current()) setError(devicePurchaseError(cause)); }
    finally { if (current()) { lock.current = false; setWorking(false); } }
  };

  const submitStandaloneIntent = (intent: DeviceIntent) => act(async current => {
    try { localStorage.setItem(storageKey, JSON.stringify(intent)); }
    catch { setStorageFailed(true); return; }
    setOriginal(intent);
    try {
      if (intent.kind === 'checkout') {
        await submitDeviceCheckout(intent.input);
        if (!current()) return;
        refreshModelConfiguration();
      } else {
        let next = await submitDeviceTopup(intent.input);
        if (next.status === 'canceled') {
          const freshIntent: DeviceIntent = {
            ...intent,
            input: { ...intent.input, idempotencyKey: crypto.randomUUID() },
          };
          localStorage.setItem(storageKey, JSON.stringify(freshIntent));
          setOriginal(freshIntent);
          next = await submitDeviceTopup(freshIntent.input);
        }
        if (!current()) return;
        setWalletPayment(next);
        setWalletPaymentReadFailed(false);
      }
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof PlatformAccountError && devicePurchaseError(cause) !== 'platformAccount.commandUnknown'
          && (cause.status < 500 || ['payment_channel_disabled', 'payment_provider_unconfigured'].includes(cause.code))) {
        localStorage.removeItem(storageKey);
        setOriginal(null);
        await refresh();
      }
      throw cause;
    }
    localStorage.removeItem(storageKey);
    setOriginal(null);
    await refresh();
  });

  const readWalletPayment = (id: string) => act(async current => {
    try {
      const next = await readDeviceTopup(id);
      if (!current()) return;
      setWalletPayment(next);
      setWalletPaymentReadFailed(false);
      if (next.status !== 'pending') await refresh();
    } catch {
      if (current()) setWalletPaymentReadFailed(true);
    }
  });

  const resumeInterruptedPurchase = (intent: Extract<DeviceIntent, { kind: 'topup' }>) => act(async current => {
    if (!intent.pendingCheckout) return;
    const offer = data.catalog?.cards.find(c => c.tierId === intent.pendingCheckout?.input.tierId) ?? null;
    if (!offer) {
      localStorage.removeItem(storageKey);
      setOriginal(null);
      setError('platformAccount.error.offer');
      return;
    }
    let payment: DeviceTopup | null = null;
    if (intent.topupId) {
      payment = await readDeviceTopup(intent.topupId);
    } else {
      payment = await submitDeviceTopup(intent.input);
      if (!current()) return;
      const updated: DeviceIntent = { ...intent, topupId: payment.id };
      try { localStorage.setItem(storageKey, JSON.stringify(updated)); }
      catch { setStorageFailed(true); }
      setOriginal(updated);
    }
    if (!current()) return;
    if (payment.status !== 'pending' && payment.status !== 'succeeded') {
      localStorage.removeItem(storageKey);
      setOriginal(null);
      await refresh();
      setError(payment.status === 'canceled' ? 'platformAccount.checkoutClosed' : 'platformAccount.order.failed');
      return;
    }
    setResumeTopup(payment);
    setResumeTarget(intent.pendingCheckout);
    setCheckoutOffer(offer);
  });

  // Poll standalone wallet QR payment when on the Wallet tab.
  const walletPaymentId = walletPayment?.id;
  const walletPaymentPending = walletPayment?.status === 'pending';
  React.useEffect(() => {
    if (!walletPaymentId || !walletPaymentPending || tab[0] !== 'wallet' || walletPaymentReadFailed || working) return;
    const controller = new AbortController();
    const runtime = captureRuntimeInstance();
    let timer: number | undefined;
    let reading = false;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(check, 3500);
    };
    async function check() {
      if (!walletPaymentId || reading) return;
      reading = true;
      try {
        const next = await readDeviceTopup(walletPaymentId, controller.signal);
        if (controller.signal.aborted || !runtime()) return;
        setWalletPayment(next);
        if (next.status !== 'pending') { await refresh(); return; }
        schedule();
      } catch {
        if (!controller.signal.aborted && runtime()) setWalletPaymentReadFailed(true);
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
  }, [walletPaymentId, walletPaymentPending, walletPaymentReadFailed, refresh, tab, working]);

  const money = (minor: string | number | bigint) => deviceMoney(minor, data.currency);
  const compactMoney = (minor: string | number | bigint) => deviceMoneyCompact(minor, data.currency);
  const renewalTerms = (cycle: 'monthly' | 'yearly', amount: string) =>
    t(cycle === 'monthly' ? 'platformAccount.deviceMonthlyRenewal' : 'platformAccount.deviceYearlyRenewal', { amount });
  const unavailable = (section: I18nKey) => <p role="alert" className="typography-meta text-[var(--status-error-text)]">{t('platformAccount.deviceLoadError', { section: t(section) })}</p>;

  const active = data.memberships?.find(m => m.current);
  const hasPaidAccess = Boolean(
    active
    || (data.credits?.availableUnits && /^\d+$/.test(data.credits.availableUnits) && BigInt(data.credits.availableUnits) > 0n)
    || data.orders?.some(o => o.grantStatus === 'fulfilled'),
  );
  const fulfilledOrderKey = (data.orders ?? [])
    .filter(o => o.grantStatus === 'fulfilled')
    .map(o => o.id)
    .sort()
    .join(',');
  const previousPaidStateRef = React.useRef({ hasPaidAccess, fulfilledOrderKey });
  React.useEffect(() => {
    const previous = previousPaidStateRef.current;
    previousPaidStateRef.current = { hasPaidAccess, fulfilledOrderKey };
    if ((!previous.hasPaidAccess && hasPaidAccess) || (fulfilledOrderKey && fulfilledOrderKey !== previous.fulfilledOrderKey)) {
      refreshModelConfiguration();
    }
  }, [hasPaidAccess, fulfilledOrderKey, refreshModelConfiguration]);
  const pendingPlan = Boolean(data.orders?.some(o => o.orderType === 'subscribe' && o.grantStatus !== 'fulfilled'));
  const arrears = data.wallet ? BigInt(data.wallet.arrearsMinor) : 0n;
  const canAct = !working && !stale && !storageFailed && !original;
  const rechargeMinor = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(topupAmount.trim())
    ? BigInt(topupAmount.trim().split('.')[0]) * 100n + BigInt((topupAmount.trim().split('.')[1] ?? '').padEnd(2, '0'))
    : 0n;

  const openOfferCheckout = (card: DeviceOffer) => {
    setError(null);
    setResumeTopup(null);
    setResumeTarget(null);
    setCheckoutOffer(card);
  };

  const closeOfferCheckout = () => {
    setCheckoutOffer(null);
    setResumeTopup(null);
    setResumeTarget(null);
  };

  const showRecoveryBanner = Boolean(original && !checkoutOffer);

  const signOut = () => void act(async current => {
    try { await logoutPlatformAccount(); } catch { if (current()) setError('platformAccount.signOutFailed'); }
  });

  const accountKindLabel = t(data.account.kind === 'enterprise' ? 'platformAccount.team' : 'platformAccount.personal');
  const accountNameTrimmed = data.account.name.trim();
  const redundantKindLabel = data.account.kind === 'personal'
    && (accountNameTrimmed.toLowerCase() === accountKindLabel.toLowerCase() || accountNameTrimmed.includes(accountKindLabel));

  return (
    <PlatformAccountLayout
      navigationLayout="sidebar"
      tabs={tabs.map(([id, label, icon]) => ({ id, label: t(label), icon }))}
      visibleTab={tab[0]}
      setTab={setTab}
      showSaveStatus={tab[0] === 'profile'}
      sidebar={{
        identity: (
          <PlatformAccountIdentity
            user={data.user}
            revision={profileRevision}
            compact
            footer={(
              <>
                {active ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_12%,transparent)] px-1.5 py-0.5 typography-micro font-medium text-[var(--primary-text,var(--primary))]">
                    <Icon name="sparkling" className="size-3 shrink-0" />
                    <span className="max-w-28 truncate">{active.name}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 typography-micro font-medium text-muted-foreground">
                    {t('platformAccount.deviceFreePlan')}
                  </span>
                )}
                <span
                  className={`inline-flex max-w-full items-center rounded-md px-1.5 py-0.5 typography-micro font-medium ${
                    data.account.kind === 'enterprise'
                      ? 'bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_10%,transparent)] text-[var(--primary-text,var(--primary))]'
                      : 'bg-muted/80 text-muted-foreground'
                  }`}
                  title={accountNameTrimmed}
                >
                  <bdi className="truncate">
                    {redundantKindLabel ? accountNameTrimmed : `${accountKindLabel} · ${accountNameTrimmed}`}
                  </bdi>
                </span>
              </>
            )}
          />
        ),
        refresh: (
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            title={t('platformAccount.refreshAccount')}
            aria-label={t('platformAccount.refreshAccount')}
            onClick={() => { setProfileRevision(value => value + 1); void refresh(); }}
          >
            <Icon name="refresh" className="size-3.5" />
          </Button>
        ),
        footer: (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={working}
            className="h-8 w-full justify-start gap-2 rounded-lg px-3 typography-meta font-normal text-muted-foreground hover:bg-interactive-hover/70 hover:text-foreground"
            onClick={signOut}
          >
            <Icon name="arrow-go-back" className="size-3.5 shrink-0 opacity-75" />
            <span>{t('platformAccount.signOut')}</span>
          </Button>
        ),
      }}
    >
      {stale && <p role="alert" className="rounded-lg border border-[var(--status-error)]/35 bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] px-3.5 py-2.5 typography-meta text-[var(--status-error-text)]">{t('platformAccount.commerceFailed')}</p>}
      {error && <p role="alert" className="rounded-lg border border-[var(--status-error)]/35 bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] px-3.5 py-2.5 typography-meta text-[var(--status-error-text)]">{t(error)}</p>}
      {storageFailed && <p role="alert" className="rounded-lg border border-[var(--status-warning)]/40 bg-[color-mix(in_srgb,var(--status-warning)_10%,transparent)] px-3.5 py-2.5 typography-meta">{t('platformAccount.deviceStorage')}</p>}

      {showRecoveryBanner && original && (
        <section aria-label={t('platformAccount.originalRequest')} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--primary-base)]/45 bg-[color-mix(in_srgb,var(--primary-base)_5%,var(--surface-background))] px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <p className="typography-ui-label font-semibold">{t('platformAccount.originalRequest')}</p>
            <p className={SETTINGS_HELPER_CLASS}>
              {original.kind === 'checkout'
                ? t('platformAccount.purchase', { name: original.name, price: money(original.priceMinor) })
                : original.pendingCheckout
                  ? t('platformAccount.purchase', { name: original.pendingCheckout.name, price: money(original.pendingCheckout.priceMinor) })
                  : t('platformAccount.productWallet.confirmTopUp', { amount: money(original.input.amountMinor) })}
              {original.kind === 'checkout' && original.billingCycle && (
                <> · {original.input.autoRenew
                  ? renewalTerms(original.billingCycle, money(original.priceMinor))
                  : t('platformAccount.oneTimePurchase')}</>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {original.kind === 'topup' && original.pendingCheckout ? (
              <>
                <Button size="sm" disabled={working || stale} onClick={() => void resumeInterruptedPurchase(original)}>
                  {t('platformAccount.deviceResumePayment')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={working}
                  onClick={() => {
                    try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
                    setOriginal(null);
                  }}
                >
                  {t('platformAccount.deviceDismissPending')}
                </Button>
              </>
            ) : (
              <Button size="sm" disabled={working || stale} onClick={() => void submitStandaloneIntent(original)}>
                {t('platformAccount.retryOriginal')}
              </Button>
            )}
          </div>
        </section>
      )}

      {tab[0] === 'keys' && (
        <PlatformAccountApiKeys
          key={JSON.stringify([getRuntimeKey(), data.user.id, data.account.id])}
          accountId={data.account.id}
          onConfigured={refreshModelConfiguration}
          onOpenBilling={() => setTab('billing')}
        />
      )}

      {tab[0] === 'usage' && (
        <DeviceAccountActivity view="usage" userId={data.user.id} accountId={data.account.id} appId={data.appId} />
      )}

      {tab[0] === 'profile' && (
        <div className="space-y-5">
          <PlatformAccountProfile userId={data.user.id} allowPasswordChange={false} refreshRevision={profileRevision} />
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/60 p-5">
            <div className="min-w-0 space-y-0.5">
              <p className="typography-ui-label font-semibold text-foreground">{t('platformAccount.deviceProfileSignOutTitle')}</p>
              <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceProfileSignOutHint')}</p>
            </div>
            <Button
              size="sm"
              disabled={working}
              variant="outline"
              className="shrink-0 border border-border/70 bg-background hover:border-[var(--status-error)]/40 hover:text-[var(--status-error-text)]"
              onClick={signOut}
            >
              {t('platformAccount.signOut')}
            </Button>
          </div>
        </div>
      )}

      {tab[0] === 'billing' && (
        <DevicePricingCatalog
          data={data}
          activeMembership={active}
          pendingPlan={pendingPlan}
          canAct={canAct}
          onSelectOffer={openOfferCheckout}
          onOpenWallet={() => setTab('wallet')}
        />
      )}

      {tab[0] === 'wallet' && (
        <div className="space-y-6">
          {/* Wallet Balance Card */}
          <div className="oc-tile rounded-xl border border-border/60 p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 typography-meta text-muted-foreground">
                <Icon name="bank-card" className="size-4 shrink-0" />
                {t('platformAccount.productWallet.cash')}
              </span>
              <span className="rounded-md bg-muted px-2 py-0.5 typography-micro text-muted-foreground">{data.account.name}</span>
            </div>
            {data.wallet ? (
              <>
                <p className="text-3xl font-bold leading-none tracking-tight tabular-nums" dir="auto">
                  {money(data.wallet.availableMinor)}
                </p>
                {arrears > 0n && (
                  <p className="typography-meta text-[var(--status-error-text)]">
                    {t('platformAccount.deviceArrears')}: {money(data.wallet.arrearsMinor)}
                  </p>
                )}
                {data.wallet.frozenReason && (
                  <p role="status" className="typography-meta text-[var(--status-warning-text,var(--status-warning))]">
                    {t('platformAccount.walletFrozen')}
                  </p>
                )}
              </>
            ) : unavailable('platformAccount.productWallet.cash')}
          </div>

          {/* Standalone Cash Top-Up Form */}
          {data.account.canRecharge && data.wallet && data.providers && data.providers.length > 0 && (
            <SettingsSection title={t('platformAccount.productWallet.topUp')}>
              <div className="space-y-4">
                {/* Preset Amount Chips */}
                <div className="space-y-2">
                  <p className="typography-meta text-muted-foreground">{t('platformAccount.deviceWalletQuickAmounts')}</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {WALLET_PRESETS_MINOR.map(preset => {
                      const yuan = String(preset / 100);
                      const activePreset = topupAmount.trim() === yuan;
                      return (
                        <button
                          key={preset}
                          type="button"
                          disabled={!canAct}
                          aria-pressed={activePreset}
                          onClick={() => setTopupAmount(yuan)}
                          className={`rounded-xl border px-3 py-2.5 text-center typography-ui-label font-semibold tabular-nums transition-colors ${
                            activePreset
                              ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_7%,var(--surface-background,var(--background)))] text-foreground ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                              : 'border-border/70 text-foreground hover:border-border'
                          }`}
                        >
                          {compactMoney(preset)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Amount & Payment Provider */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="device-wallet-amount" className="block typography-meta text-muted-foreground">
                      {t('platformAccount.deviceWalletCustomAmount')}
                    </label>
                    <Input
                      id="device-wallet-amount"
                      value={topupAmount}
                      inputMode="decimal"
                      className="h-9 border border-border/70 bg-background tabular-nums"
                      aria-label={t('platformAccount.productWallet.topUpAmount')}
                      disabled={!canAct}
                      onChange={e => setTopupAmount(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <p className="typography-meta text-muted-foreground">{t('platformAccount.paymentChannel')}</p>
                    <div role="radiogroup" aria-label={t('platformAccount.paymentChannel')} className="grid grid-cols-2 gap-2">
                      {data.providers.map(provider => {
                        const selected = walletProvider === provider;
                        return (
                          <button
                            key={provider}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={!canAct}
                            onClick={() => setWalletProvider(provider)}
                            className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 typography-meta font-medium transition-colors ${
                              selected
                                ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_7%,var(--surface-background,var(--background)))] ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                                : 'border-border/70 hover:border-border'
                            }`}
                          >
                            <DeviceProviderDot provider={provider} />
                            <span>{t(paymentLabels[provider])}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  className="!border-transparent !bg-[var(--primary-base,var(--primary))] font-medium !text-[var(--primary-foreground)] hover:opacity-90"
                  disabled={!canAct || !rechargeMinor || !walletProvider}
                  onClick={() => {
                    if (!walletProvider || !rechargeMinor) return;
                    void submitStandaloneIntent({
                      kind: 'topup',
                      input: { provider: walletProvider, amountMinor: rechargeMinor.toString(), idempotencyKey: crypto.randomUUID() },
                    });
                  }}
                >
                  {walletProvider && rechargeMinor
                    ? t('platformAccount.devicePayWithProvider', {
                      provider: t(paymentLabels[walletProvider]),
                      amount: money(rechargeMinor),
                    })
                    : t('platformAccount.productWallet.topUp')}
                </Button>
              </div>
            </SettingsSection>
          )}
          {!data.providers && unavailable('platformAccount.paymentActions')}
          {data.providers?.length === 0 && <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.paymentUnconfigured')}</p>}

          {/* Active Standalone Wallet QR */}
          {walletPayment && (
            <div className="oc-tile rounded-xl border border-[var(--primary-base)]/40 p-5 space-y-4">
              <DeviceQrCode
                key={walletPayment.id}
                payment={walletPayment}
                amountLabel={money(walletPayment.amountMinor)}
                renewDisabled={!canAct}
                onRenew={() => void submitStandaloneIntent({
                  kind: 'topup',
                  input: {
                    provider: walletPayment.provider,
                    amountMinor: walletPayment.amountMinor,
                    idempotencyKey: walletPayment.status === 'pending' ? walletPayment.idempotencyKey : crypto.randomUUID(),
                  },
                })}
              />
              {walletPayment.status === 'succeeded' && (
                <p role="status" className="text-center typography-ui-label font-medium text-[var(--status-success)]">
                  {t('platformAccount.order.paid')}
                </p>
              )}
              {walletPayment.status !== 'pending' && walletPayment.status !== 'succeeded' && (
                <p role="status" className="text-center typography-ui-label font-medium text-muted-foreground">
                  {t(statusKeys[walletPayment.status])}
                </p>
              )}
              {walletPaymentReadFailed && unavailable('platformAccount.refreshPaymentStatus')}
              <div className="flex flex-wrap justify-center gap-2">
                {walletPayment.status === 'pending' && (
                  <Button size="sm" variant="outline" disabled={working} onClick={() => void readWalletPayment(walletPayment.id)}>
                    <Icon name="refresh" className="size-3.5" />
                    {t('platformAccount.refreshPaymentStatus')}
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setWalletPayment(null)}>
                  {t('dialog.common.actions.close')}
                </Button>
              </div>
            </div>
          )}

          {/* Recharge History */}
          <SettingsSection title={t('platformAccount.productWallet.transactions')}>
            {!data.topups && unavailable('platformAccount.productWallet.transactions')}
            {data.topups && data.topups.length === 0 && (
              <p className="oc-tile rounded-xl border border-border/60 p-4 typography-meta text-muted-foreground">
                {t('platformAccount.noOrders')}
              </p>
            )}
            {data.topups && data.topups.length > 0 && (
              <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60">
                {data.topups.map(p => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="typography-ui-label font-semibold tabular-nums">{money(p.amountMinor)}</span>
                        <span className={`inline-flex rounded-full px-2 py-0.5 typography-micro font-medium ${topupStatusBadgeClass[p.status]}`}>
                          {t(statusKeys[p.status])}
                        </span>
                      </div>
                      <p className="inline-flex items-center gap-1.5 typography-micro text-muted-foreground">
                        <DeviceProviderDot provider={p.provider} />
                        <span>{t(paymentLabels[p.provider])}</span>
                      </p>
                    </div>
                    <Button size="sm" variant="outline" disabled={working} onClick={() => void readWalletPayment(p.id)}>
                      {t('platformAccount.checkIntent')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </SettingsSection>
        </div>
      )}

      {tab[0] === 'orders' && (
        <SettingsSection divider={false} className="pt-0" title={t('platformAccount.productWallet.purchaseHistory')}>
          {!data.orders && unavailable('platformAccount.ordersTab')}
          {data.orders && data.orders.length === 0 && (
            <p className="oc-tile rounded-xl border border-border/60 p-4 typography-meta text-muted-foreground">
              {t('platformAccount.noOrders')}
            </p>
          )}
          {data.orders && data.orders.length > 0 && (
            <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60">
              {data.orders.map(order => (
                <li key={order.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3.5">
                  <div className="min-w-0 flex-1 basis-52 space-y-1">
                    <p dir="auto" className="break-words typography-ui-label font-semibold">{order.name}</p>
                    <p className={SETTINGS_HELPER_CLASS}>
                      {order.orderNo} · <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleDateString(locale)}</time>
                    </p>
                  </div>
                  <div className="space-y-1 text-end tabular-nums">
                    <div className="flex items-center justify-end gap-2">
                      <span className="typography-ui-label font-semibold">{money(order.paidMinor)}</span>
                      <span className={`inline-block rounded-full px-2 py-0.5 typography-micro font-medium ${
                        order.grantStatus === 'fulfilled'
                          ? 'bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] text-[var(--status-success,var(--chart-2))]'
                          : order.grantStatus === 'review'
                            ? 'bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_16%,transparent)] text-[var(--status-warning-text,var(--status-warning))]'
                            : 'bg-muted text-muted-foreground'
                      }`}>
                        {t(order.grantStatus === 'fulfilled'
                          ? 'platformAccount.order.fulfilled'
                          : order.grantStatus === 'review'
                            ? 'platformAccount.shortState.review'
                            : 'platformAccount.shortState.activating')}
                      </span>
                    </div>
                    {BigInt(order.refundedMinor) > 0n && (
                      <p className={SETTINGS_HELPER_CLASS}>
                        {t('platformAccount.productWallet.refundAmount', { amount: money(order.refundedMinor) })}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>
      )}

      {/* Unified Single-Screen Checkout Modal (WorkBuddy-style: configure -> scan QR -> auto-activate -> success, zero tab jumps!) */}
      <DeviceCheckoutDialog
        open={Boolean(checkoutOffer)}
        offer={checkoutOffer}
        versionId={data.catalog?.versionId ?? null}
        data={data}
        storageKey={storageKey}
        initialTopup={resumeTopup}
        initialTarget={resumeTarget}
        onClose={closeOfferCheckout}
        onIntentChange={setOriginal}
        onStorageError={() => setStorageFailed(true)}
        onRefreshStore={refresh}
        onOrderCompleted={refreshModelConfiguration}
        onViewOrders={() => setTab('orders')}
      />
    </PlatformAccountLayout>
  );
}

export function DeviceAccountPage() {
  const { t } = useI18n();
  const [data, setData] = React.useState<DeviceStore | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [logoutFailed, setLogoutFailed] = React.useState(false);
  const pendingRead = React.useRef<AbortController | null>(null);
  const cancelRead = React.useCallback(() => pendingRead.current?.abort(), []);
  const refresh = React.useCallback(async () => {
    cancelRead();
    const request = new AbortController();
    pendingRead.current = request;
    const runtime = captureRuntimeInstance();
    try {
      const next = await readDeviceStore(request.signal);
      if (!request.signal.aborted && runtime()) { setData(next); setFailed(false); }
    } catch (cause) {
      if (!request.signal.aborted && runtime()) {
        if (cause instanceof PlatformAccountError && [401, 403].includes(cause.status)) setData(null);
        setFailed(true);
      }
    }
  }, [cancelRead]);

  React.useEffect(() => {
    if (failed || !data?.orders?.some(o => o.grantStatus === 'pending')) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void refresh(), 5000);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', schedule); };
  }, [data, failed, refresh]);

  React.useEffect(() => {
    const reset = () => { cancelRead(); setData(null); setFailed(false); setLogoutFailed(false); };
    void refresh();
    const offRuntime = subscribeRuntimeEndpointChanged(() => { reset(); void refresh(); });
    const offIdentity = subscribePlatformAccountState((session, key) => {
      if (key !== getRuntimeKey()) return;
      reset();
      if (session.status === 'signed-in' && session.deviceAccount) void refresh();
    });
    return () => { cancelRead(); offRuntime(); offIdentity(); };
  }, [refresh, cancelRead]);

  if (!data) {
    return (
      <div className="space-y-3 p-6">
        <p role={failed ? 'alert' : 'status'}>{t(failed ? 'platformAccount.failed' : 'platformAccount.loading')}</p>
        {failed && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void refresh()}>{t('platformAccount.refresh')}</Button>
            <Button variant="ghost" onClick={() => void logoutPlatformAccount().catch(() => setLogoutFailed(true))}>
              {t('platformAccount.signOut')}
            </Button>
          </div>
        )}
        {logoutFailed && <p role="alert">{t('platformAccount.signOutFailed')}</p>}
      </div>
    );
  }
  return <AccountContents key={deviceRecoveryKey(data)} data={data} refresh={refresh} stale={failed} />;
}
