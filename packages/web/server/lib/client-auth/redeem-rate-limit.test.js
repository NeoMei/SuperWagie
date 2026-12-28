import { describe, expect, it, vi } from 'vitest';

import {
  createRedeemRateLimiter,
  MAX_RATE_LIMIT_SUBJECT_LENGTH,
  pairingRedeemRateLimitKey,
  REDEEM_RATE_LIMIT_MAX_ATTEMPTS,
} from './redeem-rate-limit.js';

describe('redeem rate limiter key budget', () => {
  it('keeps counting one key until its window expires', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const limiter = createRedeemRateLimiter();
      for (let attempt = 0; attempt < REDEEM_RATE_LIMIT_MAX_ATTEMPTS; attempt += 1) {
        expect(limiter.check('203.0.113.7:pairing').allowed).toBe(true);
      }
      expect(limiter.check('203.0.113.7:pairing')).toMatchObject({ allowed: false });

      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(limiter.check('203.0.113.7:pairing')).toMatchObject({ allowed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('evicts the oldest tracked key instead of growing without bound', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const limiter = createRedeemRateLimiter();
      for (let attempt = 0; attempt < REDEEM_RATE_LIMIT_MAX_ATTEMPTS; attempt += 1) {
        limiter.check('victim:pairing');
      }
      expect(limiter.check('victim:pairing').allowed).toBe(false);

      for (let index = 0; index <= 4096; index += 1) {
        expect(limiter.check(`203.0.113.7:flood-${index}`).allowed).toBe(true);
      }

      expect(limiter.check('victim:pairing')).toMatchObject({ allowed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops expired entries before it evicts a live one', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const limiter = createRedeemRateLimiter();
      for (let attempt = 0; attempt < REDEEM_RATE_LIMIT_MAX_ATTEMPTS; attempt += 1) {
        limiter.check('198.51.100.4:live');
      }

      // The clock steps back, so the later keys that fill the map expire a minute earlier.
      vi.setSystemTime(940_000);
      for (let index = 0; index < 4095; index += 1) {
        limiter.check(`203.0.113.7:old-${index}`);
      }

      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(limiter.check('203.0.113.7:new').allowed).toBe(true);
      expect(limiter.check('198.51.100.4:live').allowed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires a later key on time while an earlier key is still live after the clock steps back', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const limiter = createRedeemRateLimiter();
      limiter.check('198.51.100.4:first');

      vi.setSystemTime(940_000);
      for (let attempt = 0; attempt < REDEEM_RATE_LIMIT_MAX_ATTEMPTS; attempt += 1) {
        limiter.check('203.0.113.7:later');
      }
      expect(limiter.check('203.0.113.7:later').allowed).toBe(false);

      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(limiter.check('203.0.113.7:later').allowed).toBe(true);
      expect(limiter.check('198.51.100.4:first').remaining).toBe(REDEEM_RATE_LIMIT_MAX_ATTEMPTS - 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts oversized pairing ids from one address in a single bucket', () => {
    const limiter = createRedeemRateLimiter();
    const address = '203.0.113.7';
    for (let index = 0; index < REDEEM_RATE_LIMIT_MAX_ATTEMPTS; index += 1) {
      const key = pairingRedeemRateLimitKey(address, `${index}-${'x'.repeat(MAX_RATE_LIMIT_SUBJECT_LENGTH)}`);
      expect(limiter.check(key).allowed).toBe(true);
    }

    const oversizedKey = pairingRedeemRateLimitKey(address, `10-${'x'.repeat(MAX_RATE_LIMIT_SUBJECT_LENGTH)}`);
    expect(limiter.check(oversizedKey)).toMatchObject({ allowed: false });

    const normalKey = pairingRedeemRateLimitKey(address, `pair_${'a'.repeat(24)}`);
    expect(limiter.check(normalKey)).toMatchObject({ allowed: true });
    limiter.clear(normalKey);
  });
});
