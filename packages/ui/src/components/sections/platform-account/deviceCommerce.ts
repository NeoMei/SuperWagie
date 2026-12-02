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
    billingCycle: billingCycle.optional(),
    baseCredits: z.number().int().optional(), bonusCredits: z.number().int().optional(),
    packCredits: z.number().int().optional(), validDays: z.number().int().optional(), validMonths: z.number().int().positive().optional(),
    packEligibility: z.enum(['any_user', 'active_member', 'min_tier_pro']).optional(), minTierRank: z.number().int().optional(),
  }),
  display: z.object({ name: z.string(), description: z.string(), benefits: z.array(z.string()) }),
});
const topup = z.object({
  id: uuid, provider, amountMinor: units, status: z.enum(['pending', 'succeeded', 'failed', 'refunded', 'chargeback']),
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
  memberships: z.array(z.object({ id: uuid, name: z.string(), tierRank: z.number().int(), seatCount: z.number().int(), tierId: z.string(), billingCycle: z.enum(['monthly','yearly']), current: z.boolean(), status: z.string(), periodEnd: z.string() })).nullable(),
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
const intent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checkout'), input: checkout, name: z.string(), priceMinor: units, billingCycle: billingCycle.optional() }),
  z.object({ kind: z.literal('topup'), input: funding }),
]);
export type DeviceIntent = z.infer<typeof intent>;
export type DeviceStore = z.infer<typeof store>;
export type DeviceTopup = z.infer<typeof receipt>;
export type DeviceOffer = z.infer<typeof card>;
export const submitDeviceCheckout = (input: z.infer<typeof checkout>) => requestPlatformAccount(base + '/checkout',
  z.object({ order: z.object({ id: uuid, orderNo: z.string(), status: z.enum(['confirmed', 'fulfilled']), paidMinor: units }) }), 'POST', JSON.stringify(input));
export const submitDeviceTopup = (input: z.infer<typeof funding>) => requestPlatformAccount(base + '/topups', receipt, 'POST', JSON.stringify(input));

export const deviceRecoveryKey = (value: DeviceStore) => 'superwagie.device-purchase.' + JSON.stringify([getRuntimeKey(), value.user.id, value.account.id, value.appId]);
export function readDeviceIntent(key: string) {
  const stored = localStorage.getItem(key);
  return stored ? intent.parse(JSON.parse(stored)) : null;
}
export const deviceMoney = (minor: string | number, currency: string) => {
  const value = String(minor).padStart(3, '0');
  return currency + ' ' + value.slice(0, -2) + '.' + value.slice(-2);
};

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
