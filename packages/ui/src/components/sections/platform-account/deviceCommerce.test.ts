import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  deviceCreditPackEyebrow,
  deviceCreditPackPriceMinor,
  deviceCreditPackSummary,
  deviceDiscountPercent,
  partitionDeviceCatalog,
  readDeviceStore,
  readDeviceTopup,
  type DeviceOffer,
} from './deviceCommerce';

const fourPacks: DeviceOffer[] = [
  {
    tierId: 'pack_10000',
    tierRank: 110,
    productType: 'credit_pack',
    rule: { priceMinor: 50000, memberPriceMinor: 42000, packCredits: 10000, validMonths: 1, packEligibility: 'any_user' },
    display: { name: '加量积分包 10,000', description: '重度使用，会员享 8.4 折，有效期 1 个月', benefits: ['到账即可使用'] },
  },
  {
    tierId: 'pack_200',
    tierRank: 80,
    productType: 'credit_pack',
    rule: { priceMinor: 1000, packCredits: 200, validMonths: 1, packEligibility: 'any_user' },
    display: { name: '加量积分包 200', description: '灵活补充，有效期 1 个月', benefits: ['到账即可使用'] },
  },
  {
    tierId: 'pack_5000',
    tierRank: 100,
    productType: 'credit_pack',
    rule: { priceMinor: 25000, memberPriceMinor: 22000, packCredits: 5000, validMonths: 1, packEligibility: 'any_user' },
    display: { name: '加量积分包 5,000', description: '高频使用，会员享 8.8 折，有效期 1 个月', benefits: ['到账即可使用'] },
  },
  {
    tierId: 'pack_1000',
    tierRank: 90,
    productType: 'credit_pack',
    rule: { priceMinor: 5000, packCredits: 1000, validMonths: 1, packEligibility: 'any_user' },
    display: { name: '加量积分包 1,000', description: '日常加量，有效期 1 个月', benefits: ['到账即可使用'] },
  },
];

describe('deviceCreditPackPriceMinor', () => {
  test('applies memberPriceMinor only for active members when lower than priceMinor', () => {
    const pack5000 = fourPacks.find((p) => p.tierId === 'pack_5000')!;
    const pack10000 = fourPacks.find((p) => p.tierId === 'pack_10000')!;
    const pack200 = fourPacks.find((p) => p.tierId === 'pack_200')!;

    expect(deviceCreditPackPriceMinor(pack5000.rule, false)).toBe(25000);
    expect(deviceCreditPackPriceMinor(pack5000.rule, true)).toBe(22000);
    expect(deviceDiscountPercent(pack5000.rule.priceMinor, pack5000.rule.memberPriceMinor)).toBe(12);

    expect(deviceCreditPackPriceMinor(pack10000.rule, false)).toBe(50000);
    expect(deviceCreditPackPriceMinor(pack10000.rule, true)).toBe(42000);
    expect(deviceDiscountPercent(pack10000.rule.priceMinor, pack10000.rule.memberPriceMinor)).toBe(16);

    expect(deviceCreditPackPriceMinor(pack200.rule, false)).toBe(1000);
    expect(deviceCreditPackPriceMinor(pack200.rule, true)).toBe(1000);

    expect(deviceCreditPackPriceMinor({ priceMinor: 5000, memberPriceMinor: 5000 }, true)).toBe(5000);
    expect(deviceCreditPackPriceMinor({ priceMinor: 5000, memberPriceMinor: 6000 }, true)).toBe(5000);
    expect(deviceCreditPackPriceMinor({ priceMinor: 5000, memberPriceMinor: null }, true)).toBe(5000);
  });
});

describe('partitionDeviceCatalog credit packs', () => {
  test('orders all four personal credit packs by tierRank', () => {
    const partitioned = partitionDeviceCatalog(fourPacks);
    expect(partitioned.creditPacks.map((p) => p.tierId)).toEqual([
      'pack_200',
      'pack_1000',
      'pack_5000',
      'pack_10000',
    ]);
  });
});

describe('deviceCreditPackSummary & deviceCreditPackEyebrow', () => {
  test('strips redundant validity and discount phrases already rendered as structured card elements', () => {
    const ordered = partitionDeviceCatalog(fourPacks).creditPacks;
    expect(ordered.map(deviceCreditPackSummary)).toEqual(['灵活补充', '日常加量', '高频使用', '重度使用']);
    expect(ordered.map(deviceCreditPackEyebrow)).toEqual(['灵活补充', '日常加量', '高频使用', '重度使用']);
  });

  test('preserves custom non-generic pack names and descriptions', () => {
    const customPack: DeviceOffer = {
      tierId: 'day_pack',
      tierRank: 95,
      productType: 'credit_pack',
      rule: { priceMinor: 3000, packCredits: 600, validDays: 31, packEligibility: 'any_user' },
      display: { name: 'Day pack', description: 'Short term pack', benefits: [] },
    };
    expect(deviceCreditPackSummary(customPack)).toBe('Short term pack');
    expect(deviceCreditPackEyebrow(customPack)).toBe('Day pack');
  });
});

describe('readDeviceStore & readDeviceTopup canceled topup contract', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('accepts UniHub canceled topups in /api/platform-account/device/store and /topups/:id', async () => {
    const accountId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const appId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
    const canceledId = '33333333-3333-4333-8333-333333333333';
    const idempotencyKey = '44444444-4444-4444-8444-444444444444';

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/api/platform-account/device/store')) {
        return Response.json({
          account: { id: accountId, name: '个人账户', kind: 'personal', canPurchase: true, canRecharge: true },
          user: { id: userId, name: 'Alice', email: 'alice@example.com' },
          appId,
          provider: { id: 'superwagie', name: 'SuperWagie' },
          currency: 'CNY',
          catalog: { versionId: '55555555-5555-4555-8555-555555555555', cards: fourPacks },
          wallet: { availableMinor: '0', arrearsMinor: '0', frozenReason: null },
          credits: { availableUnits: '200000000', heldUnits: '0' },
          memberships: [],
          orders: [],
          providers: ['wechat', 'alipay'],
          topups: [
            {
              id: canceledId,
              idempotencyKey,
              amountMinor: '10000',
              status: 'canceled',
              provider: 'wechat',
              createdAt: '2026-12-22T12:00:00.000Z',
              canceledAt: '2026-12-22T12:35:00.000Z',
              expiresAt: null,
              qrExpired: false,
            },
          ],
          errors: [],
        });
      }
      if (url.endsWith(`/api/platform-account/device/topups/${canceledId}`)) {
        return Response.json({
          id: canceledId,
          idempotencyKey,
          amountMinor: '10000',
          currency: 'CNY',
          status: 'canceled',
          provider: 'wechat',
          createdAt: '2026-12-22T12:00:00.000Z',
          canceledAt: '2026-12-22T12:35:00.000Z',
          expiresAt: null,
          qrExpired: false,
          checkoutSession: null,
        });
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    });

    const parsedStore = await readDeviceStore();
    expect(parsedStore.topups).toEqual([
      {
        id: canceledId,
        amountMinor: '10000',
        status: 'canceled',
        provider: 'wechat',
      },
    ]);

    const parsedReceipt = await readDeviceTopup(canceledId);
    expect(parsedReceipt).toEqual({
      id: canceledId,
      idempotencyKey,
      amountMinor: '10000',
      status: 'canceled',
      provider: 'wechat',
      checkoutSession: null,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
