import { describe, expect, test } from 'bun:test';
import {
  deviceCreditPackEyebrow,
  deviceCreditPackPriceMinor,
  deviceCreditPackSummary,
  deviceDiscountPercent,
  partitionDeviceCatalog,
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
