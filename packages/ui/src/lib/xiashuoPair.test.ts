import { describe, expect, test } from 'bun:test';

import { parseXiashuoPairUrl } from './xiashuoPair';

describe('parseXiashuoPairUrl', () => {
  test('recognizes a pairing code link and normalizes the code', () => {
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=abcd2345')).toEqual({
      code: 'ABCD2345',
      origin: 'https://agentsbb.quukk.com',
      url: 'https://agentsbb.quukk.com/pair?code=abcd2345',
    });
  });

  test('accepts self-hosted origins with the same /pair path', () => {
    expect(parseXiashuoPairUrl('https://shuo.example.com/pair/?code=WXYZ2345')?.code).toBe('WXYZ2345');
  });

  test('rejects non-pair links and invalid codes', () => {
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/')).toBeNull();
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=short')).toBeNull();
    expect(parseXiashuoPairUrl('https://agentsbb.quukk.com/pair?code=ABCD2340')).toBeNull();
    expect(parseXiashuoPairUrl('mailto:pair@example.com')).toBeNull();
  });
});
