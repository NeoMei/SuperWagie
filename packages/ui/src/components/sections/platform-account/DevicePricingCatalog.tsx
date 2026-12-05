import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { SettingsChipGroup, SETTINGS_HELPER_CLASS, SETTINGS_SECTION_TITLE_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import {
  deviceCreditPackEyebrow,
  deviceCreditPackPriceMinor,
  deviceCreditPackSummary,
  deviceDiscountPercent,
  deviceMoney,
  deviceMoneyCompact,
  deviceMonthlyEquivalent,
  devicePlanTitle,
  deviceRecommendedTierId,
  formatDeviceCredits,
  partitionDeviceCatalog,
  type DeviceBillingCycle,
  type DeviceOffer,
  type DeviceStore,
} from './deviceCommerce';

type DeviceStoreMembership = NonNullable<DeviceStore['memberships']>[number];

type DevicePricingCatalogProps = {
  data: DeviceStore;
  activeMembership?: DeviceStoreMembership;
  pendingPlan: boolean;
  canAct: boolean;
  onSelectOffer: (card: DeviceOffer) => void;
  onOpenWallet: () => void;
};

export function DevicePricingCatalog({
  data,
  activeMembership,
  pendingPlan,
  canAct,
  onSelectOffer,
  onOpenWallet,
}: DevicePricingCatalogProps) {
  const { t, locale } = useI18n();
  const rawCards = data.catalog?.cards;
  const catalog = React.useMemo(() => partitionDeviceCatalog(rawCards ?? []), [rawCards]);
  const [cycle, setCycle] = React.useState<DeviceBillingCycle>(() =>
    activeMembership?.billingCycle === 'yearly' && catalog.yearlyMemberships.length > 0 ? 'yearly' : 'monthly',
  );

  React.useEffect(() => {
    if (cycle === 'yearly' && catalog.yearlyMemberships.length === 0 && catalog.monthlyMemberships.length > 0) {
      setCycle('monthly');
    } else if (cycle === 'monthly' && catalog.monthlyMemberships.length === 0 && catalog.yearlyMemberships.length > 0) {
      setCycle('yearly');
    }
  }, [cycle, catalog.monthlyMemberships.length, catalog.yearlyMemberships.length]);

  const visibleMemberships = catalog.hasCycleToggle
    ? [...(cycle === 'yearly' ? catalog.yearlyMemberships : catalog.monthlyMemberships), ...catalog.otherMemberships]
    : catalog.memberships;

  const recommendedTierId = deviceRecommendedTierId(visibleMemberships, activeMembership?.tierId);
  const compactMoney = (minor: string | number | bigint) => deviceMoneyCompact(minor, data.currency);
  const exactMoney = (minor: string | number | bigint) => deviceMoney(minor, data.currency);
  const isEnterprise = data.account.kind === 'enterprise';

  // Format available & held credits as whole integers (exact value preserved in tooltip)
  const availableCredits = data.credits ? formatDeviceCredits(data.credits.availableUnits, locale, 'floor') : null;
  const heldPositive = data.credits ? BigInt(data.credits.heldUnits) > 0n : false;
  const heldCredits = data.credits && heldPositive ? formatDeviceCredits(data.credits.heldUnits, locale, 'ceil') : null;

  // Derive monthly plan credit quota for progress visualization when active plan matches catalog
  const activeOffer = activeMembership
    ? rawCards?.find(c => c.productType === 'membership' && c.tierId === activeMembership.tierId)
    : undefined;
  const planMonthlyQuota = activeOffer
    ? ((activeOffer.rule.baseCredits ?? 0) + (activeOffer.rule.bonusCredits ?? 0)) * (isEnterprise ? Math.max(1, activeMembership?.seatCount ?? 1) : 1)
    : 0;
  const quotaPct = availableCredits && planMonthlyQuota > 0
    ? Math.min(100, Math.max(0, (availableCredits.numeric / planMonthlyQuota) * 100))
    : null;

  const canBuyMembership = (card: DeviceOffer) => {
    if (!data.account.canPurchase || !data.memberships || !data.wallet || !data.orders || pendingPlan) return false;
    if (!activeMembership) return true;
    if (isEnterprise) return false;
    return card.tierRank > activeMembership.tierRank
      || (card.tierRank === activeMembership.tierRank && activeMembership.billingCycle === 'monthly' && card.rule.billingCycle === 'yearly');
  };

  const canBuyPack = (card: DeviceOffer) => {
    if (!data.account.canPurchase || !data.memberships || !data.wallet || !data.orders) return false;
    return card.rule.packEligibility === 'any_user'
      || Boolean(activeMembership && activeMembership.tierRank >= (card.rule.minTierRank ?? 0));
  };

  const packValidityLabel = (card: DeviceOffer) => {
    const { validMonths, validDays } = card.rule;
    if (validMonths != null) {
      return t(validMonths === 1 ? 'platformAccount.deviceValidMonth' : 'platformAccount.deviceValidMonths', { count: validMonths });
    }
    if (validDays != null) {
      const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(validDays);
      return t('platformAccount.deviceValidDuration', { duration });
    }
    return null;
  };

  const packNeedsMembership = catalog.creditPacks.length > 0
    && catalog.creditPacks.some(c => c.rule.packEligibility !== 'any_user')
    && !activeMembership;
  const hasAnyMemberPackDiscount = catalog.creditPacks.some(
    c => c.rule.memberPriceMinor != null && c.rule.memberPriceMinor < c.rule.priceMinor,
  );
  const showNonMemberHintRow = !activeMembership && hasAnyMemberPackDiscount;

  return (
    <div className="space-y-6">
      {/* Compact Account Benefits & Usage Overview Strip */}
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-3">
        {/* 1. Membership Card */}
        <div className="oc-tile flex min-w-0 flex-col justify-between rounded-xl border border-border/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon name="sparkling" className="size-3.5 shrink-0 text-[var(--primary-text,var(--primary))]" />
              {t('platformAccount.membership')}
            </span>
            {activeMembership ? (
              <span className="rounded-full bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] px-2 py-0.5 typography-micro font-medium text-[var(--status-success,var(--chart-2))]">
                {t('platformAccount.membershipStatusActive')}
              </span>
            ) : (
              <span className="rounded-full bg-muted px-2 py-0.5 typography-micro font-medium text-muted-foreground">
                {t('platformAccount.deviceFreePlan')}
              </span>
            )}
          </div>
          <div className="mt-2.5 min-w-0">
            <p className="truncate text-lg font-semibold leading-tight tracking-tight" dir="auto">
              {activeMembership
                ? activeMembership.name
                : data.memberships
                  ? t('platformAccount.deviceFreePlan')
                  : t('platformAccount.deviceLoadError', { section: t('platformAccount.membership') })}
            </p>
            <p className={`${SETTINGS_HELPER_CLASS} mt-1`}>
              {activeMembership
                ? <>
                  {t('platformAccount.paidThrough', { date: new Date(activeMembership.periodEnd).toLocaleDateString(locale) })}
                  {isEnterprise && ` · ${t('platformAccount.deviceSeats')} ${activeMembership.seatCount}`}
                </>
                : t('platformAccount.deviceUpgradeHint')}
            </p>
          </div>
        </div>

        {/* 2. Credits Balance & Progress Card */}
        <div className="oc-tile flex min-w-0 flex-col justify-between rounded-xl border border-border/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon name="flashlight" className="size-3.5 shrink-0 text-[var(--primary-text,var(--primary))]" />
              {t('platformAccount.remainingPoints')}
            </span>
            {heldCredits && (
              <span
                title={heldCredits.exact}
                className="rounded-full bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_14%,transparent)] px-2 py-0.5 typography-micro font-medium tabular-nums text-[var(--status-warning-text,var(--status-warning))]"
              >
                {t('platformAccount.deviceCreditsReservedBadge', { amount: heldCredits.display })}
              </span>
            )}
          </div>
          <div className="mt-2.5 min-w-0">
            {availableCredits ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span
                    title={availableCredits.exact !== availableCredits.display ? availableCredits.exact : undefined}
                    className="truncate text-2xl font-bold leading-none tracking-tight tabular-nums"
                  >
                    {availableCredits.display}
                  </span>
                  {planMonthlyQuota > 0 && (
                    <span className="typography-micro tabular-nums text-muted-foreground">
                      {t('platformAccount.deviceCreditsMonthlyQuota', { total: planMonthlyQuota.toLocaleString(locale) })}
                    </span>
                  )}
                </div>
                {quotaPct !== null && (
                  <div
                    role="progressbar"
                    aria-valuenow={Math.round(quotaPct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={t('platformAccount.remainingPoints')}
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-[var(--primary-base,var(--primary))] transition-[width] duration-300"
                      style={{ width: `${quotaPct}%` }}
                    />
                  </div>
                )}
              </>
            ) : (
              <p role="alert" className="typography-meta font-normal text-[var(--status-error-text,var(--destructive))]">
                {t('platformAccount.deviceLoadError', { section: t('platformAccount.remainingPoints') })}
              </p>
            )}
            <p className={`${SETTINGS_HELPER_CLASS} mt-1.5`}>
              {heldCredits
                ? `${t('platformAccount.reserved')}: ${heldCredits.display}`
                : t('platformAccount.deviceCreditsShortHint')}
            </p>
          </div>
        </div>

        {/* 3. Shared Cash Wallet Card */}
        <div className="oc-tile flex min-w-0 flex-col justify-between rounded-xl border border-border/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon name="bank-card" className="size-3.5 shrink-0 text-muted-foreground" />
              {t('platformAccount.productWallet.cash')}
            </span>
            {data.account.canRecharge && (
              <button
                type="button"
                className="inline-flex items-center gap-0.5 typography-micro font-medium text-[var(--primary-text,var(--primary))] hover:underline"
                onClick={onOpenWallet}
              >
                {t('platformAccount.deviceManageWallet')}
                <Icon name="arrow-right-s" className="size-3.5 shrink-0" />
              </button>
            )}
          </div>
          <div className="mt-2.5 min-w-0">
            <p className="truncate text-2xl font-bold leading-none tracking-tight tabular-nums">
              {data.wallet
                ? exactMoney(data.wallet.availableMinor)
                : <span role="alert" className="typography-meta font-normal text-[var(--status-error-text,var(--destructive))]">
                  {t('platformAccount.deviceLoadError', { section: t('platformAccount.productWallet.cash') })}
                </span>}
            </p>
            <p className={`${SETTINGS_HELPER_CLASS} mt-1.5`}>
              {data.wallet?.frozenReason
                ? t('platformAccount.walletFrozen')
                : data.wallet && BigInt(data.wallet.arrearsMinor) > 0n
                  ? `${t('platformAccount.deviceArrears')}: ${exactMoney(data.wallet.arrearsMinor)}`
                  : t('platformAccount.deviceWalletOffsetHint')}
            </p>
          </div>
        </div>
      </div>

      {/* Membership Plans Section */}
      {!data.account.canPurchase && (
        <p className="rounded-lg border border-border/60 bg-muted/40 px-3.5 py-2.5 typography-meta text-muted-foreground">
          {t('platformAccount.memberRestricted')}
        </p>
      )}
      {!data.catalog && (
        <p role="alert" className="typography-meta text-[var(--status-error-text,var(--destructive))]">
          {t('platformAccount.deviceLoadError', { section: t('platformAccount.offer') })}
        </p>
      )}
      {data.catalog && data.catalog.cards.length === 0 && (
        <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceNoOffers')}</p>
      )}

      {visibleMemberships.length > 0 && (
        <section aria-labelledby="device-membership-plans-heading" className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 id="device-membership-plans-heading" className={SETTINGS_SECTION_TITLE_CLASS}>
                {t('platformAccount.membershipPlans')}
              </h2>
              <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceMembershipSubtitle')}</p>
            </div>
            {catalog.hasCycleToggle && (
              <SettingsChipGroup<DeviceBillingCycle>
                value={cycle}
                onChange={setCycle}
                aria-label={t('platformAccount.deviceBillingCycle')}
                options={[
                  { value: 'monthly', label: t('platformAccount.deviceCycleMonthly') },
                  {
                    value: 'yearly',
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>{t('platformAccount.deviceCycleYearly')}</span>
                        {catalog.maxYearlySavingsPct > 0 && (
                          <span className="rounded-full bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_16%,transparent)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--status-success,var(--chart-2))]">
                            {t('platformAccount.deviceSavePercent', { percent: catalog.maxYearlySavingsPct })}
                          </span>
                        )}
                      </span>
                    ),
                  },
                ]}
              />
            )}
          </div>

          <div className={`grid grid-cols-1 gap-4 ${visibleMemberships.length >= 3 ? '@lg:grid-cols-2 @3xl:grid-cols-3' : '@lg:grid-cols-2'}`}>
            {visibleMemberships.map(card => {
              const isCurrent = activeMembership?.tierId === card.tierId;
              const eligible = canBuyMembership(card);
              const isUpgrade = Boolean(activeMembership && eligible);
              const isLower = Boolean(activeMembership && !isCurrent && !isUpgrade && !isEnterprise);
              const isRecommended = eligible && !isCurrent && recommendedTierId === card.tierId;
              const title = devicePlanTitle(card, catalog.hasCycleToggle);
              const isYearly = card.rule.billingCycle === 'yearly';
              const hasRecurringDiscount = card.rule.recurringPriceMinor != null && card.rule.recurringPriceMinor < card.rule.priceMinor;
              const heroMinor = hasRecurringDiscount ? card.rule.recurringPriceMinor! : card.rule.priceMinor;
              const savingsPct = hasRecurringDiscount ? deviceDiscountPercent(card.rule.priceMinor, card.rule.recurringPriceMinor) : 0;
              const baseCredits = card.rule.baseCredits ?? 0;
              const bonusCredits = card.rule.bonusCredits ?? 0;
              const totalCredits = baseCredits + bonusCredits;

              const ctaLabel = isCurrent
                ? t('platformAccount.currentPlan')
                : pendingPlan
                  ? t('platformAccount.shortState.activating')
                  : isUpgrade
                    ? isYearly && activeMembership?.tierRank === card.tierRank
                      ? t('platformAccount.deviceSwitchToYearly')
                      : t('platformAccount.deviceUpgradeToPlan', { name: title })
                    : isLower
                      ? t('platformAccount.deviceHigherPlanActive')
                      : isEnterprise
                        ? t('platformAccount.deviceSelectSeatsAndBuy')
                        : t('platformAccount.deviceSubscribeNow');

              return (
                <article
                  key={card.tierId}
                  data-device-offer={card.tierId}
                  className={`flex min-w-0 flex-col rounded-xl border p-4 transition-colors ${
                    isCurrent
                      ? 'border-[var(--primary-base,var(--primary))]/60 bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_4%,var(--surface-background,var(--background)))]'
                      : isRecommended
                        ? 'border-[var(--primary-base,var(--primary))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_4%,var(--surface-background,var(--background)))] shadow-xs'
                        : 'oc-tile border-border/70'
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold tracking-tight" dir="auto">
                        <bdi>{title}</bdi>
                      </h3>
                      {card.display.description && (
                        <p className={`${SETTINGS_HELPER_CLASS} mt-0.5 line-clamp-2`}>{card.display.description}</p>
                      )}
                    </div>
                    {isCurrent && (
                      <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_14%,transparent)] px-2.5 py-0.5 typography-micro font-semibold text-[var(--primary-text,var(--primary))]">
                        {t('platformAccount.currentPlan')}
                      </span>
                    )}
                    {isRecommended && (
                      <span className="shrink-0 rounded-full bg-[var(--primary-base,var(--primary))] px-2.5 py-0.5 typography-micro font-semibold text-[var(--primary-foreground)]">
                        {t('platformAccount.deviceRecommended')}
                      </span>
                    )}
                  </div>

                  {/* Hero Price Block */}
                  <div className="mt-4 space-y-1.5">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-bold leading-none tracking-tight tabular-nums" dir="auto">
                        {isYearly && !isEnterprise
                          ? deviceMonthlyEquivalent(heroMinor, data.currency)
                          : compactMoney(heroMinor)}
                      </span>
                      <span className="typography-meta text-muted-foreground">
                        {isEnterprise
                          ? (isYearly ? t('platformAccount.devicePerSeatYear') : t('platformAccount.devicePerSeatMonth'))
                          : t('platformAccount.devicePerMonthUnit')}
                      </span>
                      {!isYearly && hasRecurringDiscount && (
                        <span className="ms-1 typography-meta text-muted-foreground/70 line-through tabular-nums">
                          {compactMoney(card.rule.priceMinor)}
                        </span>
                      )}
                    </div>
                    <div className="flex min-h-10 flex-wrap content-start items-center gap-x-2 gap-y-1">
                      {savingsPct > 0 && (
                        <span className="rounded-md bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] px-1.5 py-0.5 typography-micro font-medium text-[var(--status-success,var(--chart-2))]">
                          {t(isYearly ? 'platformAccount.deviceAutoRenewYearlyBadge' : 'platformAccount.deviceAutoRenewMonthlyBadge', { percent: savingsPct })}
                        </span>
                      )}
                      <span className={`${SETTINGS_HELPER_CLASS} tabular-nums`}>
                        {isYearly
                          ? hasRecurringDiscount
                            ? t('platformAccount.deviceYearlyPriceBreakdown', {
                              recurring: compactMoney(card.rule.recurringPriceMinor!),
                              single: compactMoney(card.rule.priceMinor),
                            })
                            : t('platformAccount.deviceSingleYear', { amount: compactMoney(card.rule.priceMinor) })
                          : hasRecurringDiscount
                            ? t('platformAccount.deviceSingleMonth', { amount: compactMoney(card.rule.priceMinor) })
                            : isEnterprise
                              ? t('platformAccount.devicePerSeat')
                              : t('platformAccount.oneTimePurchase')}
                      </span>
                    </div>
                  </div>

                  {/* Credits Highlight Box */}
                  <div className="mt-3.5 rounded-lg border border-border/50 bg-muted/45 px-3 py-2.5">
                    <div className="flex items-center gap-1.5 typography-ui-label font-semibold">
                      <Icon name="flashlight" className="size-3.5 shrink-0 text-[var(--primary-text,var(--primary))]" />
                      <span className="tabular-nums">
                        {t('platformAccount.monthlyPoints', { points: totalCredits.toLocaleString(locale) })}
                      </span>
                    </div>
                    {bonusCredits > 0 && (
                      <p className={`${SETTINGS_HELPER_CLASS} mt-0.5 tabular-nums`}>
                        {t('platformAccount.deviceCreditsBreakdown', {
                          base: baseCredits.toLocaleString(locale),
                          bonus: bonusCredits.toLocaleString(locale),
                        })}
                      </p>
                    )}
                  </div>

                  {/* Benefits Checklist */}
                  {card.display.benefits.length > 0 && (
                    <ul className="mt-3.5 flex-1 space-y-2">
                      {card.display.benefits.map((benefit, index) => (
                        <li key={benefit + index} className="flex items-start gap-2 typography-meta text-muted-foreground">
                          <Icon name="check" className="mt-0.5 size-3.5 shrink-0 text-[var(--status-success,var(--chart-2))]" />
                          <span className="min-w-0 break-words">{benefit}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Pinned CTA */}
                  <div className="mt-4 pt-1">
                    <Button
                      type="button"
                      variant={eligible ? 'default' : 'outline'}
                      className={`w-full font-medium ${
                        isRecommended && eligible
                          ? '!border-transparent !bg-[var(--primary-base,var(--primary))] !text-[var(--primary-foreground)] hover:opacity-90'
                          : eligible
                            ? 'border-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                            : 'border border-border/70 bg-muted/40 text-muted-foreground'
                      }`}
                      disabled={!canAct || !eligible}
                      onClick={() => onSelectOffer(card)}
                    >
                      {ctaLabel}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Credit Add-on Packs Section */}
      {catalog.creditPacks.length > 0 && (
        <section aria-labelledby="device-credit-packs-heading" className="space-y-3.5 border-t border-border/60 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 id="device-credit-packs-heading" className={SETTINGS_SECTION_TITLE_CLASS}>
                {t('platformAccount.addonPlans')}
              </h2>
              <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceCreditPackSubtitle')}</p>
            </div>
            {packNeedsMembership && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2.5 py-1 typography-micro text-muted-foreground">
                <Icon name="lock" className="size-3 shrink-0" />
                {t('platformAccount.devicePackRequiresMembership')}
              </span>
            )}
          </div>

          <div
            className={`grid grid-cols-1 gap-3.5 ${
              catalog.creditPacks.length === 1
                ? ''
                : catalog.creditPacks.length === 2
                  ? '@lg:grid-cols-2'
                  : catalog.creditPacks.length === 4
                    ? '@lg:grid-cols-2 @3xl:grid-cols-4'
                    : '@lg:grid-cols-2 @3xl:grid-cols-3'
            }`}
          >
            {catalog.creditPacks.map(card => {
              const eligible = canBuyPack(card);
              const creditsCount = (card.rule.packCredits ?? 0).toLocaleString(locale);
              const validity = packValidityLabel(card);
              const singleWide = catalog.creditPacks.length === 1;
              const eyebrow = deviceCreditPackEyebrow(card);
              const summary = deviceCreditPackSummary(card);
              const hasMemberDiscount = card.rule.memberPriceMinor != null && card.rule.memberPriceMinor < card.rule.priceMinor;
              const memberDiscountActive = Boolean(activeMembership) && hasMemberDiscount;
              const effectivePriceMinor = deviceCreditPackPriceMinor(card.rule, Boolean(activeMembership));
              const memberSavingsPct = hasMemberDiscount
                ? deviceDiscountPercent(card.rule.priceMinor, card.rule.memberPriceMinor)
                : 0;
              const cardSurfaceClass = memberDiscountActive
                ? 'border-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,var(--border))] bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_3%,var(--surface-background,var(--background)))] hover:border-[color-mix(in_srgb,var(--primary-base,var(--primary))_55%,var(--border))]'
                : 'oc-tile border-border/70 hover:border-border';
              const ctaClass = eligible
                ? 'border-[color-mix(in_srgb,var(--primary-base,var(--primary))_35%,transparent)]'
                : 'border border-border/70 bg-muted/40 text-muted-foreground';

              if (singleWide) {
                return (
                  <article
                    key={card.tierId}
                    data-device-offer={card.tierId}
                    className={`flex min-w-0 flex-wrap items-center justify-between gap-4 rounded-xl border p-4 transition-colors ${cardSurfaceClass}`}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_12%,transparent)] text-[var(--primary-text,var(--primary))]">
                        <Icon name="flashlight" className="size-4" />
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="typography-ui-label font-semibold" dir="auto">
                            <bdi>{card.display.name}</bdi>
                          </h3>
                          {memberDiscountActive && memberSavingsPct > 0 && (
                            <span className="rounded-full bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] px-2 py-0.5 text-[11px] font-semibold leading-none text-[var(--status-success,var(--chart-2))]">
                              {t('platformAccount.deviceMemberPackDiscountBadge', { percent: memberSavingsPct })}
                            </span>
                          )}
                          {!activeMembership && hasMemberDiscount && memberSavingsPct > 0 && (
                            <span className="rounded-full bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_10%,transparent)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--primary-text,var(--primary))]">
                              {t('platformAccount.deviceMemberPackDiscountBadge', { percent: memberSavingsPct })}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="typography-meta font-semibold text-foreground tabular-nums" dir="auto">
                            {t('platformAccount.pointsAmount', { points: creditsCount })}
                          </span>
                          {validity && (
                            <span className="inline-flex items-center gap-1 typography-micro text-muted-foreground">
                              <Icon name="time" className="size-3 shrink-0 opacity-75" />
                              {validity}
                            </span>
                          )}
                        </div>
                        {summary && (
                          <p className={SETTINGS_HELPER_CLASS}>{summary}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3.5">
                      <div className="text-end">
                        <div className="flex items-baseline justify-end gap-1.5">
                          <span className="text-2xl font-bold leading-none tracking-tight tabular-nums" dir="auto">
                            {compactMoney(effectivePriceMinor)}
                          </span>
                          {memberDiscountActive && (
                            <span className="typography-micro text-muted-foreground/70 line-through tabular-nums">
                              {compactMoney(card.rule.priceMinor)}
                            </span>
                          )}
                        </div>
                        {hasMemberDiscount && !activeMembership && (
                          <p className="mt-1 typography-micro font-medium text-[var(--primary-text,var(--primary))] tabular-nums">
                            {t('platformAccount.deviceMemberPackHint', { price: compactMoney(card.rule.memberPriceMinor!) })}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant={eligible ? 'default' : 'outline'}
                        className={`px-4 font-medium ${ctaClass}`}
                        disabled={!canAct || !eligible}
                        onClick={() => onSelectOffer(card)}
                      >
                        {t('platformAccount.deviceBuyPack')}
                      </Button>
                    </div>
                  </article>
                );
              }

              return (
                <article
                  key={card.tierId}
                  data-device-offer={card.tierId}
                  className={`flex min-w-0 flex-col rounded-xl border p-4 transition-colors ${cardSurfaceClass}`}
                >
                  {/* Top Eyebrow + Anchored Member Savings Badge */}
                  <div className="flex min-h-5 items-center justify-between gap-1.5">
                    <span
                      className="min-w-0 truncate typography-micro font-medium text-muted-foreground"
                      title={card.display.name}
                      dir="auto"
                    >
                      <bdi>{eyebrow}</bdi>
                    </span>
                    {memberDiscountActive && memberSavingsPct > 0 && (
                      <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] px-2 py-0.5 text-[11px] font-semibold leading-none text-[var(--status-success,var(--chart-2))]">
                        {t('platformAccount.deviceMemberPackDiscountBadge', { percent: memberSavingsPct })}
                      </span>
                    )}
                    {!activeMembership && hasMemberDiscount && memberSavingsPct > 0 && (
                      <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_10%,transparent)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--primary-text,var(--primary))]">
                        {t('platformAccount.deviceMemberPackDiscountBadge', { percent: memberSavingsPct })}
                      </span>
                    )}
                  </div>

                  {/* Hero Credits */}
                  <h3 className="mt-2.5 flex items-center gap-2 min-w-0" dir="auto">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_12%,transparent)] text-[var(--primary-text,var(--primary))]">
                      <Icon name="flashlight" className="size-3.5" />
                    </span>
                    <span className="min-w-0 truncate text-xl font-bold leading-none tracking-tight tabular-nums">
                      {t('platformAccount.pointsAmount', { points: creditsCount })}
                    </span>
                  </h3>

                  {/* Validity */}
                  {validity && (
                    <p className="mt-2 flex items-center gap-1.5 typography-micro text-muted-foreground">
                      <Icon name="time" className="size-3 shrink-0 opacity-75" />
                      <span className="truncate">{validity}</span>
                    </p>
                  )}

                  {/* Pinned Price & Full-Width CTA */}
                  <div className="mt-auto pt-3.5">
                    <div className="border-t border-border/50 pt-3">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-2xl font-bold leading-none tracking-tight tabular-nums" dir="auto">
                          {compactMoney(effectivePriceMinor)}
                        </span>
                        {memberDiscountActive && (
                          <span className="typography-micro text-muted-foreground/70 line-through tabular-nums">
                            {compactMoney(card.rule.priceMinor)}
                          </span>
                        )}
                      </div>
                      {showNonMemberHintRow && (
                        <p className="mt-1 min-h-4 truncate typography-micro font-medium text-[var(--primary-text,var(--primary))] tabular-nums">
                          {hasMemberDiscount
                            ? t('platformAccount.deviceMemberPackHint', { price: compactMoney(card.rule.memberPriceMinor!) })
                            : ''}
                        </p>
                      )}
                      <Button
                        type="button"
                        variant={eligible ? 'default' : 'outline'}
                        className={`mt-3 w-full font-medium ${ctaClass}`}
                        disabled={!canAct || !eligible}
                        onClick={() => onSelectOffer(card)}
                      >
                        {t('platformAccount.deviceBuyPack')}
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
