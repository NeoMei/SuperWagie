import { describe, expect, test } from 'bun:test';
import { matchesVerificationIdentifier } from './platformAccount';

describe('matchesVerificationIdentifier', () => {
  test('matches normalized CN and international phone challenges against raw user input', () => {
    expect(matchesVerificationIdentifier('phone', '8613166095858', '13166095858')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '8613166095858', '131 6609-5858')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '8613166095858', '+86 13166095858')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '8613166095858', '8613166095858')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '14155550100', '(415) 555-0100')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '14155550100', '+1 415 555 0100')).toBe(true);
    expect(matchesVerificationIdentifier('phone', '8613166095858', '13917970234')).toBe(false);
    expect(matchesVerificationIdentifier('phone', '8613166095858', '')).toBe(false);
  });

  test('matches email identifiers case-insensitively', () => {
    expect(matchesVerificationIdentifier('email', 'alice@example.com', '  Alice@Example.com ')).toBe(true);
    expect(matchesVerificationIdentifier('email', 'alice@example.com', 'bob@example.com')).toBe(false);
  });
});
