import { describe, expect, test } from 'bun:test';

import { parseXiashuoPairUrl } from './xiashuoPair';

describe('parseXiashuoPairUrl', () => {
  test('recognizes a pairing code link on the default trusted origin and normalizes the code', () => {
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=abcd2345')).toEqual({
      code: 'ABCD2345',
      origin: 'https://agentsbb.quukk.com',
      url: 'https://agentsbb.quukk.com/pair?code=abcd2345',
    });
  });

  test('rejects untrusted origins unless explicitly configured', () => {
    expect(parseXiashuoPairUrl('https://attacker.example/pair/?code=WXYZ2345')).toBeNull();
    expect(
      parseXiashuoPairUrl('https://shuo.example.com/pair/?code=WXYZ2345', ['https://shuo.example.com/app'])?.code,
    ).toBe('WXYZ2345');
  });

  test('rejects non-pair links and invalid codes', () => {
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/')).toBeNull();
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=short')).toBeNull();
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=ABCD2340')).toBeNull();
    expect(parseXiashuoPairUrl('mailto:pair@example.com')).toBeNull();
  });
});
