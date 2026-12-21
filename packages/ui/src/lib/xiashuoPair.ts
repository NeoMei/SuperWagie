export type XiashuoPairLink = {
  code: string;
  origin: string;
  url: string;
};

// Same 31-char alphabet as the server's userCodeAlphabet (no I/O/0/1), 8 chars.
const PAIR_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

/**
 * Recognizes the pairing authorization link printed by `agentsbb pair`
 * (`.../pair?code=XXXXXXXX`). Returns the normalized code and URL, or null.
 */
export const parseXiashuoPairUrl = (raw: string): XiashuoPairLink | null => {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.pathname.replace(/\/+$/, '') !== '/pair') return null;
  const code = (parsed.searchParams.get('code') ?? '').trim().toUpperCase();
  if (!PAIR_CODE_PATTERN.test(code)) return null;
  return { code, origin: parsed.origin, url: parsed.toString() };
};
