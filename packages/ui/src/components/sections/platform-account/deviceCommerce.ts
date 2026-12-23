import { z } from 'zod';
import { PlatformAccountError, requestPlatformAccount } from '@/lib/platformAccount';
import type { I18nKey } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';

const uuid = z.uuid();
const billingCycle = z.enum(['monthly', 'yearly']);
const units = z.string().regex(/^\d+$/);
const provider = z.enum(['wechat', 'alipay']);
const card = z.object({
  tierId: z.string(), tierRank: z.number().int(), productType: z.enum(['membership', 'credit_pack']),
  rule: z.object({
    priceMinor: z.number().int().nonnegative(), recurringPriceMinor: z.number().int().nonnegative().nullish(),
    memberPriceMinor: z.number().int().nonnegative().nullish(),
    billingCycle: billingCycle.optional(),
    baseCredits: z.number().int().optional(), bonusCredits: z.number().int().optional(),
    packCredits: z.number().int().optional(), validDays: z.number().int().optional(), validMonths: z.number().int().positive().optional(),
    packEligibility: z.enum(['any_user', 'active_member', 'min_tier_pro']).optional(), minTierRank: z.number().int().optional(),
  }),
  display: z.object({ name: z.string(), description: z.string(), benefits: z.array(z.string()) }),
});
const topupStatus = z.enum(['pending', 'succeeded', 'failed', 'canceled', 'refunded', 'chargeback']);
const topup = z.object({
  id: uuid, provider, amountMinor: units, status: topupStatus,
});
const receipt = topup.extend({
  idempotencyKey: uuid, checkoutSession: z.object({ kind: z.literal('qrcode'), codeUrl: z.string().min(1), expiresAt: z.iso.datetime({ offset: true }) }).nullable(),
});
const store = z.object({
  account: z.object({ id: uuid, name: z.string(), kind: z.enum(['enterprise', 'personal']), canPurchase: z.boolean(), canRecharge: z.boolean() }),
  user: z.object({ id: uuid, name: z.string(), email: z.string() }), appId: uuid, currency: z.enum(['USD', 'CNY']),
  catalog: z.object({ versionId: uuid.nullable(), cards: z.array(card) }).nullable(),
  wallet: z.object({ availableMinor: units, arrearsMinor: units, frozenReason: z.string().nullable() }).nullable(),
  credits: z.object({ availableUnits: units, heldUnits: units }).nullable(),
  memberships: z.array(z.object({ id: uuid, name: z.string(), tierRank: z.number().int(), seatCount: z.number().int(), tierId: z.string(), billingCycle: z.enum(['monthly', 'yearly']), current: z.boolean(), status: z.string(), periodEnd: z.string() })).nullable(),
  orders: z.array(z.object({
    id: uuid, orderNo: z.string(), name: z.string(), orderType: z.string(), paidMinor: units, refundedMinor: units,
    grantStatus: z.enum(['pending', 'fulfilled', 'review']), createdAt: z.string(),
  })).nullable(),
  providers: z.array(provider).nullable(), topups: z.array(topup).nullable(), errors: z.array(z.string()),
});

const base = '/api/platform-account/device';
export const readDeviceStore = (signal?: AbortSignal) => requestPlatformAccount(base + '/store', store, 'GET', undefined, signal);
export const readDeviceTopup = (id: string, signal?: AbortSignal) => requestPlatformAccount(base + '/topups/' + encodeURIComponent(id), receipt, 'GET', undefined, signal);
const upgrade = z.object({ oldSubscriptionId: uuid, estimatedReturnMinor: units });
const quote = upgrade.extend({ priceMinor: units });
export const quoteDeviceUpgrade = (versionId: string, tierId: string, autoRenew: boolean) => requestPlatformAccount(base + '/checkout', z.object({ quote }), 'POST',
  JSON.stringify({ operation: 'quote', versionId, tierId, autoRenew }));
export type DeviceQuote = z.infer<typeof quote>;
const checkout = z.object({ versionId: uuid, tierId: z.string(), quantity: z.number().int().positive(), idempotencyKey: uuid, autoRenew: z.boolean().optional(), upgrade: upgrade.optional() });
const funding = z.object({ amountMinor: units, provider, idempotencyKey: uuid });
const checkoutTarget = z.object({
  input: checkout,
  name: z.string(),
  priceMinor: units,
  billingCycle: billingCycle.optional(),
});
const intent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checkout'), input: checkout, name: z.string(), priceMinor: units, billingCycle: billingCycle.optional() }),
  z.object({ kind: z.literal('topup'), input: funding, topupId: uuid.optional(), pendingCheckout: checkoutTarget.optional() }),
]);
export type DeviceIntent = z.infer<typeof intent>;
export type DeviceCheckoutTarget = z.infer<typeof checkoutTarget>;
type DeviceCheckoutInput = z.infer<typeof checkout>;
export type DevicePaymentProvider = z.infer<typeof provider>;
export type DeviceTopupStatus = z.infer<typeof topupStatus>;
export type DeviceBillingCycle = z.infer<typeof billingCycle>;
export type DeviceStore = z.infer<typeof store>;
export type DeviceTopup = z.infer<typeof receipt>;
export type DeviceOffer = z.infer<typeof card>;
export type DeviceOrderResult = { id: string; orderNo: string; status: 'confirmed' | 'fulfilled'; paidMinor: string };

export const submitDeviceCheckout = (input: DeviceCheckoutInput) => requestPlatformAccount(base + '/checkout',
  z.object({ order: z.object({ id: uuid, orderNo: z.string(), status: z.enum(['confirmed', 'fulfilled']), paidMinor: units }) }), 'POST', JSON.stringify(input));
export const submitDeviceTopup = (input: z.infer<typeof funding>) => requestPlatformAccount(base + '/topups', receipt, 'POST', JSON.stringify(input));

export const deviceRecoveryKey = (value: DeviceStore) => 'superwagie.device-purchase.' + JSON.stringify([getRuntimeKey(), value.user.id, value.account.id, value.appId]);
export function readDeviceIntent(key: string) {
  const stored = localStorage.getItem(key);
  return stored ? intent.parse(JSON.parse(stored)) : null;
}

const currencyPrefix = (currency: string) => currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency + ' ';

export const deviceMoney = (minor: string | number | bigint, currency: string) => {
  const value = String(minor).padStart(3, '0');
  return currencyPrefix(currency) + value.slice(0, -2) + '.' + value.slice(-2);
};

export const deviceMoneyCompact = (minor: string | number | bigint, currency: string) => {
  const formatted = deviceMoney(minor, currency);
  return formatted.endsWith('.00') ? formatted.slice(0, -3) : formatted;
};

export const deviceMonthlyEquivalent = (yearlyMinor: number, currency: string) => {
  const perMonth = Math.round(yearlyMinor / 12);
  return deviceMoneyCompact(perMonth, currency);
};

export const deviceDiscountPercent = (standardMinor: number, discountedMinor: number | null | undefined) => {
  if (discountedMinor == null || standardMinor <= 0 || discountedMinor >= standardMinor) return 0;
  return Math.round(((standardMinor - discountedMinor) / standardMinor) * 100);
};

export function deviceCreditPackPriceMinor(rule: DeviceOffer['rule'], hasActiveMembership: boolean) {
  return hasActiveMembership && rule.memberPriceMinor != null && rule.memberPriceMinor < rule.priceMinor
    ? rule.memberPriceMinor
    : rule.priceMinor;
}

export function deviceCreditPackSummary(card: DeviceOffer): string {
  let text = card.display.description.trim();
  if (!text) return '';
  if (card.rule.validMonths != null || card.rule.validDays != null) {
    text = text.replace(/(?:^|[，,；;·\s]+)有效期\s*\d+\s*个?(?:日历)?[月天]/gu, '');
  }
  if (card.rule.memberPriceMinor != null && card.rule.memberPriceMinor < card.rule.priceMinor) {
    text = text.replace(/(?:^|[，,；;·\s]+)会员享\s*[\d.]+\s*折/gu, '');
  }
  return text.replace(/^[，,；;·\s]+|[，,；;·\s]+$/gu, '').trim();
}

export function deviceCreditPackEyebrow(card: DeviceOffer): string {
  const name = card.display.name.trim();
  const summary = deviceCreditPackSummary(card);
  const isGenericCreditTitle = card.rule.packCredits != null && /^(?:加量)?积分包\s*[\d,]+$/u.test(name);
  if (isGenericCreditTitle && summary) return summary;
  return name || summary;
}

export type FormattedDeviceCredits = {
  display: string;
  exact: string;
  numeric: number;
};

/**
 * Formats scale-6 credit units as whole integers for display:
 * - `display`: grouped whole integer (`floor` by default so spendable balances are never overstated)
 * - `exact`: grouped thousands with full non-zero precision for tooltips
 * - `numeric`: numeric value for quota/progress bars
 */
export function formatDeviceCredits(
  units: string,
  locale: string,
  rounding: 'floor' | 'ceil' | 'round' = 'floor',
): FormattedDeviceCredits {
  const negative = units.startsWith('-');
  const digits = (negative ? units.slice(1) : units).replace(/\D/g, '') || '0';
  const padded = digits.padStart(7, '0');
  const wholeRaw = padded.slice(0, -6);
  const fracRaw = padded.slice(-6);
  const wholeBig = BigInt(wholeRaw);
  const fracBig = BigInt(fracRaw);
  const signExact = negative && (wholeBig > 0n || fracBig > 0n) ? '-' : '';
  const fracTrimmed = fracRaw.replace(/0+$/, '');
  const exact = fracTrimmed
    ? `${signExact}${wholeBig.toLocaleString(locale)}.${fracTrimmed}`
    : `${signExact}${wholeBig.toLocaleString(locale)}`;
  const numeric = (negative ? -1 : 1) * (Number(wholeBig) + Number(fracBig) / 1_000_000);

  let whole = wholeBig;
  if (rounding === 'ceil' && fracBig > 0n) {
    whole += 1n;
  } else if (rounding === 'round' && fracBig >= 500_000n) {
    whole += 1n;
  }
  const sign = negative && whole > 0n ? '-' : '';
  return { display: `${sign}${whole.toLocaleString(locale)}`, exact, numeric };
}

export type PartitionedCatalog = {
  memberships: DeviceOffer[];
  monthlyMemberships: DeviceOffer[];
  yearlyMemberships: DeviceOffer[];
  otherMemberships: DeviceOffer[];
  creditPacks: DeviceOffer[];
  hasCycleToggle: boolean;
  maxYearlySavingsPct: number;
};

export function partitionDeviceCatalog(cards: DeviceOffer[]): PartitionedCatalog {
  const memberships = cards.filter(c => c.productType === 'membership').sort((a, b) => a.tierRank - b.tierRank);
  const creditPacks = cards.filter(c => c.productType === 'credit_pack').sort((a, b) => a.tierRank - b.tierRank);
  const monthlyMemberships = memberships.filter(c => c.rule.billingCycle === 'monthly');
  const yearlyMemberships = memberships.filter(c => c.rule.billingCycle === 'yearly');
  const otherMemberships = memberships.filter(c => !c.rule.billingCycle);
  const hasCycleToggle = monthlyMemberships.length > 0 && yearlyMemberships.length > 0;

  let maxYearlySavingsPct = 0;
  if (hasCycleToggle) {
    for (const yearly of yearlyMemberships) {
      const baseKey = yearly.tierId.replace(/_yearly$|_annual$/i, '');
      const pairedMonthly = monthlyMemberships.find(m => m.tierId.replace(/_monthly$/i, '') === baseKey);
      if (!pairedMonthly) continue;
      const yearlyEffective = yearly.rule.recurringPriceMinor ?? yearly.rule.priceMinor;
      const monthlyAnnualized = (pairedMonthly.rule.recurringPriceMinor ?? pairedMonthly.rule.priceMinor) * 12;
      const pct = deviceDiscountPercent(monthlyAnnualized, yearlyEffective);
      if (pct > maxYearlySavingsPct) maxYearlySavingsPct = pct;
    }
  }
  return {
    memberships,
    monthlyMemberships,
    yearlyMemberships,
    otherMemberships,
    creditPacks,
    hasCycleToggle,
    maxYearlySavingsPct,
  };
}

export function devicePlanTitle(card: DeviceOffer, stripCycleSuffix: boolean) {
  const raw = card.display.name.trim();
  if (!stripCycleSuffix || card.productType !== 'membership') return raw;
  const cleaned = raw
    .replace(/\s*(?:月付|年付|连续包月|连续包年)$/u, '')
    .replace(/\s*(?:Monthly|Annual|Yearly)$/i, '')
    .trim();
  return cleaned || raw;
}

export function deviceRecommendedTierId(visibleMemberships: DeviceOffer[], activeTierId?: string) {
  if (visibleMemberships.length < 2) return null;
  const explicitMax = visibleMemberships.find(c => /^max(?:_|$)/i.test(c.tierId));
  const candidate = explicitMax
    ?? (visibleMemberships.length >= 3 ? visibleMemberships[1] : activeTierId === visibleMemberships[0].tierId ? visibleMemberships[1] : null);
  return candidate && candidate.tierId !== activeTierId ? candidate.tierId : null;
}

export function devicePurchaseError(cause: unknown): I18nKey {
  if (!(cause instanceof PlatformAccountError)) return 'platformAccount.commandUnknown';
  switch (cause.code) {
    case 'insufficient_funds': return 'platformAccount.error.insufficientFunds';
    case 'purchase_forbidden': case 'account_forbidden': case 'recharge_forbidden': return 'platformAccount.error.forbidden';
    case 'quote_changed': return 'platformAccount.quoteInvalidated';
    case 'upgrade_not_allowed': return 'platformAccount.quoteUnavailable';
    case 'offer_changed': case 'product_not_found': return 'platformAccount.error.offer';
    case 'membership_required': return 'platformAccount.subscriptionRequired';
    case 'membership_tier_too_low': return 'platformAccount.error.offer';
    case 'membership_pending': return 'platformAccount.checkoutActivating';
    case 'subscription_active': return 'platformAccount.membershipActive';
    case 'invalid_checkout': case 'invalid_quantity': case 'invalid_payment_order': return 'platformAccount.error.invalidRequest';
    case 'idempotency_conflict': return 'platformAccount.error.idempotency';
    case 'payment_channel_disabled': case 'payment_provider_unconfigured': return 'platformAccount.paymentUnconfigured';
    default: return 'platformAccount.commandUnknown';
  }
}
