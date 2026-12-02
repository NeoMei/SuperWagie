import React from 'react';
import QRCode from 'qrcode';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { PlatformAccountIdentity } from './PlatformAccountIdentity';
import { PlatformAccountProfile } from './PlatformAccountProfile';
import { PlatformAccountApiKeys } from './PlatformAccountApiKeys';
import { DeviceAccountActivity } from './DeviceAccountActivity';
import { PlatformAccountLayout } from './PlatformAccountLayout';
import { AccountBalanceCard, AccountBenefitsSummary } from './AccountSummaryCards';
import { SETTINGS_SECTION_TITLE_CLASS, SettingsSection, SettingsFieldRow, SettingsCheckboxRow } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useConfigStore } from '@/stores/useConfigStore';
import { useModelConfigurationTabStore } from '../model-configuration/modelConfigurationTabs';
import { formatPlatformQuantity, logoutPlatformAccount, PlatformAccountError, subscribePlatformAccountState } from '@/lib/platformAccount';
import { captureRuntimeInstance, getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { usePlatformAccountTabStore } from './platformAccountTabs';
import {
  deviceMoney, devicePurchaseError, deviceRecoveryKey, quoteDeviceUpgrade, readDeviceIntent, readDeviceStore,
  readDeviceTopup, submitDeviceCheckout, submitDeviceTopup,
  type DeviceIntent, type DeviceOffer, type DeviceQuote, type DeviceStore, type DeviceTopup,
} from './deviceCommerce';

type DeviceStoreMembership = NonNullable<DeviceStore['memberships']>[number];

const tabs = [
  ['billing', 'platformAccount.billingTab', 'bank-card'],
  ['wallet', 'platformAccount.productWallet.tab', 'bank-card'],
  ['keys', 'platformAccount.apiKeysTab', 'key'],
  ['usage', 'platformAccount.usageTab', 'bar-chart'],
  ['orders', 'platformAccount.ordersTab', 'file-list-2'],
  ['profile', 'platformAccount.profileTab', 'user'],
] as const;

const paymentLabels = {
  wechat: { name: 'platformAccount.wechatPay', scan: 'platformAccount.scanWithWechat' },
  alipay: { name: 'platformAccount.alipay', scan: 'platformAccount.scanWithAlipay' },
} as const;

const statusKeys = {
  pending: 'platformAccount.paymentWaiting', succeeded: 'platformAccount.order.paid', failed: 'platformAccount.order.failed',
  refunded: 'platformAccount.order.refunded', chargeback: 'platformAccount.shortState.review',
} as const;

function QrPayment({ payment }: { payment: DeviceTopup }) {
  const { t, locale } = useI18n();
  const [image, setImage] = React.useState('');
  const [expired, setExpired] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const codeUrl = payment.checkoutSession?.codeUrl;
  const expiresAt = payment.checkoutSession?.expiresAt;
  React.useEffect(() => {
    setImage(''); setFailed(false); setExpired(false);
    if (!codeUrl || !expiresAt) return;
    const remaining = Date.parse(expiresAt) - Date.now();
    if (remaining <= 0) { setExpired(true); return; }
    let active = true;
    const timer = window.setTimeout(() => setExpired(true), remaining);
    void QRCode.toDataURL(codeUrl, { width: 208, margin: 4 }).then(
      code => { if (active) setImage(code); }, () => { if (active) setFailed(true); },
    );
    return () => { active = false; window.clearTimeout(timer); };
  }, [codeUrl, expiresAt]); // QR contents stay stable across status reads.
  return <>
    <p role="status">{t(statusKeys[payment.status])}</p>
    {payment.status === 'pending' && expiresAt && (expired ? <p>{t('platformAccount.qrExpired')}</p> :
      <div className="space-y-2">
        {image && <img className="size-48 max-w-full" src={image} alt={t('platformAccount.scanToBuy')} />}
        {failed && <p role="alert">{t('platformAccount.failed')}</p>}
        <p>{t(paymentLabels[payment.provider].scan)}</p>
        <p className="text-muted-foreground">{t('platformAccount.qrValidUntil', { date: new Date(expiresAt).toLocaleString(locale) })}</p>
      </div>)}
  </>;
}

function AccountContents({ data, refresh, stale }: { data: DeviceStore; refresh: () => Promise<void>; stale: boolean }) {
  const { t, locale } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const refreshModelConfiguration = React.useCallback(() => {
    useModelConfigurationTabStore.getState().requestRefresh();
    const runtimeCurrent = captureRuntimeInstance();
    void useConfigStore.getState().loadSessionDefaults({ fresh: true }).then(() => {
      if (runtimeCurrent()) return useConfigStore.getState().loadProviders({ directory: settingsDirectory, source: 'platform-account:key-setup', fresh: true });
    });
  }, [settingsDirectory]);
  const [profileRevision, setProfileRevision] = React.useState(0);
  const currentTab = usePlatformAccountTabStore(state => state.tab);
  const setTab = usePlatformAccountTabStore(state => state.setTab);
  const tab = tabs.find(([id]) => id === currentTab) ?? tabs[0];
  const [selection, setSelection] = React.useState<{ tierId: string; version: string; autoRenew: boolean } | null>(null);
  const confirmationHeading = React.useRef<HTMLHeadingElement>(null);
  const focusOnSelection = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!focusOnSelection.current) return;
    focusOnSelection.current = false;
    const heading = confirmationHeading.current;
    if (heading) {
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    }
  }, [selection]);
  const [topupAmount, setTopupAmount] = React.useState('');
  const [seats, setSeats] = React.useState('1');
  const [savedQuote, setQuote] = React.useState<DeviceQuote | null>(null);
  const [payment, setPayment] = React.useState<DeviceTopup | null>(null);
  const [paymentReadFailed, setPaymentReadFailed] = React.useState(false);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const [result, setResult] = React.useState<string | null>(null);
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

  const act = async (action: (current: () => boolean) => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setWorking(true); setError(null);
    const runtime = captureRuntimeInstance();
    const current = () => mounted.current && runtime();
    try { await action(current); }
    catch (cause) { if (current()) setError(devicePurchaseError(cause)); }
    finally { if (current()) { lock.current = false; setWorking(false); } }
  };
  const submit = (intent: DeviceIntent) => act(async current => {
    try { localStorage.setItem(storageKey, JSON.stringify(intent)); }
    catch { setStorageFailed(true); return; }
    setOriginal(intent); setResult(null);
    try {
      if (intent.kind === 'checkout') {
        const { order } = await submitDeviceCheckout(intent.input);
        if (!current()) return;
        setResult(order.id); setSelection(null); setQuote(null); setTab('orders');
        refreshModelConfiguration();
      } else {
        const next = await submitDeviceTopup(intent.input);
        if (!current()) return;
        setPayment(next); setPaymentReadFailed(false); setTab('wallet');
      }
    } catch (cause) {
      if (!current()) return;
      // Only an explicit admission failure permits a different purchase.
      if (cause instanceof PlatformAccountError && devicePurchaseError(cause) !== 'platformAccount.commandUnknown'
          && (cause.status < 500 || ['payment_channel_disabled', 'payment_provider_unconfigured'].includes(cause.code))) {
        localStorage.removeItem(storageKey); setOriginal(null); setQuote(null);
        await refresh();
      }
      throw cause;
    }
    localStorage.removeItem(storageKey); setOriginal(null);
    await refresh();
  });
  const readPayment = (id: string) => act(async current => {
    setTab('wallet');
    try {
      const next = await readDeviceTopup(id);
      if (!current()) return;
      setPayment(next); setPaymentReadFailed(false); setTab('wallet');
      if (next.status !== 'pending') await refresh();
    } catch { if (current()) setPaymentReadFailed(true); }
  });

  // Poll one open payment. Stop on read failure, hide, tab change, or unmount.
  const paymentId = payment?.id;
  const paymentPending = payment?.status === 'pending';
  React.useEffect(() => {
    if (!paymentId || !paymentPending || tab[0] !== 'wallet' || paymentReadFailed || working) return;
    const controller = new AbortController();
    const runtime = captureRuntimeInstance();
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(check, 4000);
    };
    let reading = false;
    async function check() {
      if (!paymentId || reading) return;
      reading = true;
      try {
        const next = await readDeviceTopup(paymentId, controller.signal);
        if (controller.signal.aborted || !runtime()) return;
        setPayment(next);
        if (next.status !== 'pending') { await refresh(); return; }
        schedule();
      } catch { if (!controller.signal.aborted && runtime()) setPaymentReadFailed(true); }
      finally { reading = false; }
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener('visibilitychange', schedule); };
  }, [paymentId, paymentPending, paymentReadFailed, refresh, tab, working]);

  const money = (minor: string | number) => deviceMoney(minor, data.currency);
  const renewalTerms = (cycle: 'monthly' | 'yearly', amount: string) =>
    t(cycle === 'monthly' ? 'platformAccount.deviceMonthlyRenewal' : 'platformAccount.deviceYearlyRenewal', { amount });
  const packValidity = (card: DeviceOffer) => {
    if (card.productType !== 'credit_pack') return null;
    const { validMonths, validDays } = card.rule;
    if (validMonths != null) return <p>{t(validMonths === 1 ? 'platformAccount.deviceValidMonth' : 'platformAccount.deviceValidMonths', { count: validMonths })}</p>;
    if (validDays == null) return null;
    const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(validDays);
    return <p>{t('platformAccount.deviceValidDuration', { duration })}</p>;
  };
  const grant = (card: DeviceOffer, count: number) => {
    const membership = card.productType === 'membership';
    const points = membership ? BigInt(card.rule.baseCredits ?? 0) + BigInt(card.rule.bonusCredits ?? 0) : BigInt(card.rule.packCredits ?? 0);
    return t(membership ? 'platformAccount.monthlyPoints' : 'platformAccount.pointsAmount', {
      points: (points * BigInt(count)).toLocaleString(locale),
    });
  };
  const credits = (units: string) => formatPlatformQuantity({ value: units, scale: 6 }).replace(/\.?0+$/, '') || '0';
  const unavailable = (section: I18nKey) => <p role="alert">{t('platformAccount.deviceLoadError', { section: t(section) })}</p>;
  const active = data.memberships?.find(m => m.current);
  const quote = active && savedQuote?.oldSubscriptionId === active.id ? savedQuote : null;
  const pendingPlan = data.orders?.some(o => o.orderType === 'subscribe' && o.grantStatus !== 'fulfilled');
  const offer = selection?.version === data.catalog?.versionId ? data.catalog?.cards.find(c => c.tierId === selection?.tierId) : undefined;
  const enterpriseSeats = data.account.kind === 'enterprise' && offer?.productType === 'membership';
  const quantity = enterpriseSeats ? Number(seats) : 1;
  const validQuantity = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 100000;
  const renewalCycle = offer?.productType === 'membership' ? offer.rule.billingCycle : undefined;
  const recurringUnitPrice = offer?.rule.recurringPriceMinor ?? offer?.rule.priceMinor;
  const autoRenew = Boolean(renewalCycle && selection?.autoRenew);
  const unitPrice = autoRenew ? recurringUnitPrice : offer?.rule.priceMinor;
  const recurringRate = renewalCycle && recurringUnitPrice != null && validQuantity
    ? renewalTerms(renewalCycle, money((BigInt(recurringUnitPrice) * BigInt(quantity)).toString())) : null;
  const price = unitPrice != null && validQuantity ? BigInt(unitPrice) * BigInt(quantity) : 0n;
  const available = data.wallet ? BigInt(data.wallet.availableMinor) : 0n;
  const arrears = data.wallet ? BigInt(data.wallet.arrearsMinor) : 0n;
  const shortfall = (price > available ? price - available : 0n) + arrears;
  const pendingTopup = data.topups?.find(o => o.status === 'pending');
  const canAct = !working && !stale && !storageFailed && !original;
  const eligible = (card: DeviceOffer) => {
    if (!data.account.canPurchase || !data.memberships || !data.wallet || !data.orders) return false;
    if (card.productType === 'credit_pack') return card.rule.packEligibility === 'any_user'
      || Boolean(active && active.tierRank >= (card.rule.minTierRank ?? 0));
    return !pendingPlan && (!active || (data.account.kind === 'personal' && (card.tierRank > active.tierRank
      || (card.tierRank === active.tierRank && active.billingCycle === 'monthly' && card.rule.billingCycle === 'yearly'))));
  };
  const choose = (card: DeviceOffer) => {
    if (!data.catalog?.versionId) return;
    focusOnSelection.current = true;
    setSelection({ tierId: card.tierId, version: data.catalog.versionId, autoRenew: false }); setSeats('1'); setQuote(null); setError(null); setResult(null);
  };
  const latest = active ?? data.memberships?.reduce<DeviceStoreMembership | undefined>(
    (last, item) => !last || Date.parse(last.periodEnd) < Date.parse(item.periodEnd) ? item : last, undefined,
  );
  const membershipStatus = (m: DeviceStoreMembership) => m.current ? t('platformAccount.membershipStatusActive')
    : m.status === 'expired' || Date.parse(m.periodEnd) <= Date.now() ? t('platformAccount.membershipExpired')
    : t('platformAccount.order.remoteStatus', { status: m.status });
  const selectedVersion = data.catalog?.versionId;
  const total = money(price.toString());
  const upgrade = Boolean(active && offer?.productType === 'membership');
  const rechargeMinor = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(topupAmount)
    ? BigInt(topupAmount.split('.')[0]) * 100n + BigInt((topupAmount.split('.')[1] ?? '').padEnd(2, '0')) : 0n;
  const receipt = data.orders?.find(o => o.id === result);
  const shortfallControls = offer && eligible(offer) && validQuantity && data.wallet && shortfall > 0n && <>
    <p>{t('platformAccount.insufficientWallet')}</p>
    {pendingTopup ? <Button disabled={working} onClick={() => void readPayment(pendingTopup.id)}>{t('platformAccount.refreshPaymentStatus')}</Button>
    : data.account.canRecharge && data.topups && data.providers?.map(provider => <Button key={provider} variant="outline" disabled={!canAct}
      onClick={() => void submit({ kind: 'topup', input: { provider, amountMinor: shortfall.toString(), idempotencyKey: crypto.randomUUID() } })}>
      {t(paymentLabels[provider].name)} · {t('platformAccount.productWallet.confirmTopUp', { amount: money(shortfall.toString()) })}
    </Button>)}
    {!data.topups && unavailable('platformAccount.productWallet.transactions')}
    {!data.providers && unavailable('platformAccount.paymentActions')}
    {data.providers?.length === 0 && <p>{t('platformAccount.paymentUnconfigured')}</p>}
    {!data.account.canRecharge && <p>{t('platformAccount.error.forbidden')}</p>}
  </>;
  return <PlatformAccountLayout tabs={tabs.map(([id, label, icon]) => ({ id, label: t(label), icon }))} visibleTab={tab[0]} setTab={setTab} showSaveStatus={tab[0] === 'profile'}
    sidebar={{
      identity: <PlatformAccountIdentity user={data.user} revision={profileRevision} />,
      account: <p className="wrap-anywhere typography-ui-label"><bdi>{data.account.name}</bdi> <span className="text-muted-foreground">{t(data.account.kind === 'enterprise' ? 'platformAccount.team' : 'platformAccount.personal')}</span></p>,
      benefits: <AccountBenefitsSummary points={data.credits ? credits(data.credits.availableUnits) : unavailable('platformAccount.remainingPoints')}
        membership={latest?.name ?? (data.memberships ? t('platformAccount.noMembership') : unavailable('platformAccount.membership'))}
        status={latest && !latest.current ? membershipStatus(latest) : undefined}
        expiry={latest?.periodEnd} date={latest && new Date(latest.periodEnd).toLocaleDateString(locale)} />,
      refresh: <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label={t('platformAccount.refreshAccount')} onClick={() => { setProfileRevision(value => value + 1); void refresh(); }}>
        <Icon name="refresh" className="size-4" />
      </Button>,
    }}>
    {stale && <p role="alert">{t('platformAccount.commerceFailed')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    {storageFailed && <p role="alert">{t('platformAccount.deviceStorage')}</p>}
    {original && <SettingsSection title={t('platformAccount.originalRequest')}>
      <p>{original.kind === 'checkout' ? t('platformAccount.purchase', { name: original.name, price: money(original.priceMinor) })
        : t('platformAccount.productWallet.confirmTopUp', { amount: money(original.input.amountMinor) })}</p>
      {original.kind === 'checkout' && original.billingCycle && <p>{original.input.autoRenew
        ? renewalTerms(original.billingCycle, money(original.priceMinor)) : t('platformAccount.oneTimePurchase')}</p>}
      <Button disabled={working || stale} onClick={() => void submit(original)}>{t('platformAccount.retryOriginal')}</Button>
    </SettingsSection>}
    {tab[0] === 'keys' && (
      <PlatformAccountApiKeys
        key={JSON.stringify([getRuntimeKey(), data.user.id, data.account.id])}
        accountId={data.account.id}
        onConfigured={refreshModelConfiguration}
        onOpenBilling={() => setTab('billing')}
      />
    )}
    {tab[0] === 'usage' && <DeviceAccountActivity view="usage" userId={data.user.id} accountId={data.account.id} appId={data.appId} />}
    {tab[0] === 'profile' && <>
      <PlatformAccountProfile userId={data.user.id} allowPasswordChange={false} refreshRevision={profileRevision} />
      <div className="flex justify-end border-t border-border/60 pt-4">
        <Button size="sm" disabled={working} variant="outline" onClick={() => void act(async current => {
          try { await logoutPlatformAccount(); } catch { if (current()) setError('platformAccount.signOutFailed'); }
        })}>{t('platformAccount.signOut')}</Button>
      </div>
    </>}
    {tab[0] === 'billing' && <>
      <SettingsSection title={t('platformAccount.membership')}>
        {data.memberships?.map(m => <p key={m.id}>{t('platformAccount.membershipItem', { name: m.name,
          status: membershipStatus(m),
          date: new Date(m.periodEnd).toLocaleDateString(locale) })}{data.account.kind === 'enterprise' && ' · ' + t('platformAccount.deviceSeats') + ' ' + m.seatCount}</p>)}
        {data.memberships?.length === 0 && <p>{t('platformAccount.noMembership')}</p>}
        {!data.memberships && unavailable('platformAccount.membership')}
        {!data.orders && unavailable('platformAccount.ordersTab')}
        {!data.wallet && unavailable('platformAccount.productWallet.cash')}
        {data.credits && <dl className="grid grid-cols-2 gap-3">
          <AccountBalanceCard label={t('platformAccount.remainingPoints')} value={credits(data.credits.availableUnits)} />
          <AccountBalanceCard label={t('platformAccount.reserved')} value={credits(data.credits.heldUnits)} />
        </dl>}
      </SettingsSection>
      <SettingsSection title={t('platformAccount.offer')}>
        {!data.account.canPurchase && <p>{t('platformAccount.memberRestricted')}</p>}
        {!data.catalog && unavailable('platformAccount.offer')}
        {data.catalog?.cards.length === 0 && <p>{t('platformAccount.deviceNoOffers')}</p>}
        <div className="grid gap-2 @xl:grid-cols-2">{data.catalog?.cards.map(card =>
          <button key={card.tierId} type="button" disabled={!canAct || !eligible(card)} aria-pressed={offer?.tierId === card.tierId} onClick={() => choose(card)}
            className="oc-tile oc-tile-hover min-w-0 space-y-1 rounded-lg p-3 text-start aria-pressed:bg-interactive-selection disabled:opacity-65">
            <strong><bdi>{card.display.name}</bdi></strong>
            {card.productType === 'membership' && data.account.kind === 'enterprise' && <p>{t('platformAccount.devicePerSeat')}</p>}
            <p>{card.productType === 'membership' && card.rule.billingCycle
              ? t(card.rule.billingCycle === 'monthly' ? 'platformAccount.deviceSingleMonth' : 'platformAccount.deviceSingleYear', { amount: money(card.rule.priceMinor) })
              : money(card.rule.priceMinor)}</p>
            {card.productType === 'membership' && card.rule.billingCycle && card.rule.recurringPriceMinor != null &&
              <p>{renewalTerms(card.rule.billingCycle, money(card.rule.recurringPriceMinor))}</p>}
            <p>{grant(card, 1)}</p>
            {packValidity(card)}
            {card.display.description && <p className="text-muted-foreground">{card.display.description}</p>}
            {card.display.benefits.length > 0 && <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
              {card.display.benefits.map((benefit, index) => <li key={benefit + index}>{benefit}</li>)}
            </ul>}
          </button>)}</div>
      </SettingsSection>
      {offer && selectedVersion && <SettingsSection title={
        <h2 ref={confirmationHeading} tabIndex={-1} className={`${SETTINGS_SECTION_TITLE_CLASS} rounded-sm focus-visible:bg-interactive-hover`}>
          {t('platformAccount.reviewPurchase', { name: offer.display.name })}
        </h2>
      }>
        {enterpriseSeats && <SettingsFieldRow label={t('platformAccount.deviceSeats')}><Input type="number" aria-label={t('platformAccount.deviceSeats')}
          className="max-w-28" min={1} max={100000} step={1} value={seats} disabled={working || !!original} onChange={e => setSeats(e.target.value)} /></SettingsFieldRow>}
        <SettingsFieldRow label={t('platformAccount.account')}><bdi>{data.account.name}</bdi></SettingsFieldRow>
        {validQuantity && <SettingsFieldRow label={t('platformAccount.payAmount')}>{total}</SettingsFieldRow>}
        {packValidity(offer)}
        {validQuantity && offer.productType === 'membership' && <>
          <p>{grant(offer, quantity)}</p>
          {recurringRate && selection && <SettingsCheckboxRow checked={autoRenew} disabled={!canAct || !eligible(offer)}
            label={recurringRate} ariaLabel={recurringRate}
            onChange={checked => { setSelection({ ...selection, autoRenew: checked }); setQuote(null); setError(null); }} />}
          <p>{t(autoRenew ? 'platformAccount.deviceRenewFromToday' : 'platformAccount.oneTimePurchase')}</p>
        </>}
        {data.wallet && <SettingsFieldRow label={t('platformAccount.productWallet.cash')}>{money(data.wallet.availableMinor)}</SettingsFieldRow>}
        {data.wallet?.frozenReason && <p role="status">{t('platformAccount.walletFrozen')}</p>}
        {shortfallControls}
        {quote && <SettingsFieldRow label={t('platformAccount.productWallet.estimatedRefund')}>{money(quote.estimatedReturnMinor)}</SettingsFieldRow>}
        {upgrade && !quote ? <Button disabled={!canAct || !eligible(offer)} onClick={() => void act(async current => {
          const next = await quoteDeviceUpgrade(selectedVersion, offer.tierId, autoRenew);
          if (!current()) return;
          if (next.quote.oldSubscriptionId !== active?.id || BigInt(next.quote.priceMinor) !== price) {
            setError('platformAccount.quoteInvalidated');
            return;
          }
          setQuote(next.quote);
        })}>{t('platformAccount.getUpgradeQuote')}</Button> :
        <Button disabled={!validQuantity || !canAct || !eligible(offer) || shortfall > 0n || !!data.wallet?.frozenReason} onClick={() => void submit({
          kind: 'checkout', name: offer.display.name, priceMinor: price.toString(), billingCycle: offer.rule.billingCycle,
          input: { versionId: selectedVersion, tierId: offer.tierId, quantity, autoRenew, idempotencyKey: crypto.randomUUID(),
            upgrade: quote && upgrade ? { oldSubscriptionId: quote.oldSubscriptionId, estimatedReturnMinor: quote.estimatedReturnMinor } : undefined },
        })}>{upgrade ? t('platformAccount.confirmUpgrade', { price: total }) : t('platformAccount.purchase', { name: offer.display.name, price: total })}</Button>}
      </SettingsSection>}
    </>}
    {tab[0] === 'wallet' && <>
      <SettingsSection title={t('platformAccount.productWallet.cash')}>
        {data.wallet ? <><p className="text-xl tabular-nums">{money(data.wallet.availableMinor)}</p>
          {arrears > 0n && <SettingsFieldRow label={t('platformAccount.deviceArrears')}>{money(data.wallet.arrearsMinor)}</SettingsFieldRow>}</> : unavailable('platformAccount.productWallet.cash')}
      </SettingsSection>
      {!pendingTopup && data.topups && data.providers && data.providers.length > 0 && data.account.canRecharge && data.wallet && <SettingsSection title={t('platformAccount.productWallet.topUp')}>
        <SettingsFieldRow label={t('platformAccount.productWallet.topUpAmount')}><Input value={topupAmount} inputMode="decimal" className="max-w-36"
          aria-label={t('platformAccount.productWallet.topUpAmount')} disabled={!canAct} onChange={e => setTopupAmount(e.target.value)} /></SettingsFieldRow>
        <div className="flex flex-wrap gap-2">{data.providers.map(provider => <Button variant="outline" key={provider} disabled={!canAct || !rechargeMinor}
          onClick={() => void submit({ kind: 'topup', input: { provider, amountMinor: rechargeMinor.toString(), idempotencyKey: crypto.randomUUID() } })}>
          {t(paymentLabels[provider].name)} · {t('platformAccount.productWallet.confirmTopUp', { amount: money(rechargeMinor.toString()) })}
        </Button>)}</div>
      </SettingsSection>}
      {!data.providers && unavailable('platformAccount.paymentActions')}
      {data.providers?.length === 0 && <p>{t('platformAccount.paymentUnconfigured')}</p>}
      {payment && <SettingsSection title={t('platformAccount.productWallet.confirmTopUp', { amount: money(payment.amountMinor) })}>
        <QrPayment key={payment.id} payment={payment} />
        {payment.status === 'pending' && <Button disabled={working} variant="outline" onClick={() => void readPayment(payment.id)}>{t('platformAccount.refreshPaymentStatus')}</Button>}
        {payment.status === 'pending' && (!payment.checkoutSession || Date.parse(payment.checkoutSession.expiresAt) <= Date.now()) &&
          <Button disabled={!canAct} onClick={() => void submit({ kind: 'topup', input: { provider: payment.provider, amountMinor: payment.amountMinor, idempotencyKey: payment.idempotencyKey } })}>{t('platformAccount.renewPaymentCode')}</Button>}
        {payment.status === 'succeeded' && offer && <Button onClick={() => setTab('billing')}>{t('platformAccount.continueToPurchase')}</Button>}
      </SettingsSection>}
      {paymentReadFailed && unavailable('platformAccount.refreshPaymentStatus')}
      <SettingsSection title={t('platformAccount.productWallet.transactions')}>
        {data.topups?.map(p => <SettingsFieldRow key={p.id} label={money(p.amountMinor)} description={t(statusKeys[p.status])}>
          <Button variant="outline" disabled={working} onClick={() => void readPayment(p.id)}>{t('platformAccount.checkIntent')}</Button></SettingsFieldRow>)}
        {!data.topups && unavailable('platformAccount.productWallet.transactions')}
        {data.topups?.length === 0 && <p>{t('platformAccount.noOrders')}</p>}
      </SettingsSection>
    </>}
    {tab[0] === 'orders' && <SettingsSection title={t('platformAccount.productWallet.purchaseHistory')}>
      {receipt && <p role="status">{t(receipt.grantStatus === 'fulfilled' ? 'platformAccount.order.fulfilled' : receipt.grantStatus === 'review' ? 'platformAccount.checkoutReview' : 'platformAccount.checkoutActivating')}</p>}
      {data.orders?.map(order => <SettingsFieldRow key={order.id} label={order.name} description={order.orderNo + ' · ' + new Date(order.createdAt).toLocaleDateString(locale)}>
        <span className="text-end">{money(order.paidMinor)} · {t(order.grantStatus === 'fulfilled' ? 'platformAccount.order.fulfilled' : order.grantStatus === 'review' ? 'platformAccount.shortState.review' : 'platformAccount.shortState.activating')}
          {BigInt(order.refundedMinor) > 0n && <p>{t('platformAccount.productWallet.refundAmount', { amount: money(order.refundedMinor) })}</p>}</span>
      </SettingsFieldRow>)}
      {data.orders?.length === 0 && <p>{t('platformAccount.noOrders')}</p>}
      {!data.orders && unavailable('platformAccount.ordersTab')}
    </SettingsSection>}
  </PlatformAccountLayout>;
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
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void refresh(), 5000);
    };
    let timer: number | undefined;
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
  if (!data) return <div className="space-y-3 p-6"><p role={failed ? 'alert' : 'status'}>{t(failed ? 'platformAccount.failed' : 'platformAccount.loading')}</p>
    {failed && <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void refresh()}>{t('platformAccount.refresh')}</Button>
      <Button variant="ghost" onClick={() => void logoutPlatformAccount().catch(() => setLogoutFailed(true))}>{t('platformAccount.signOut')}</Button></div>}
    {logoutFailed && <p role="alert">{t('platformAccount.signOutFailed')}</p>}</div>;
  return <AccountContents key={deviceRecoveryKey(data)} data={data} refresh={refresh} stale={failed} />;
}
