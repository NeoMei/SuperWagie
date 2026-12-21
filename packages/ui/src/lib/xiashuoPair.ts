import { DEFAULT_XIASHUO_WEB_URL } from './xiashuoUrls';

// Same 31-char alphabet as the server's userCodeAlphabet (no I/O/0/1), 8 chars.
const PAIR_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

const normalizeTrustedOrigin = (raw: string): string | null => {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.origin;
    if (
      parsed.protocol === 'http:'
      && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * Recognizes the pairing authorization link printed by `agentsbb pair`
 * (`.../pair?code=XXXXXXXX`) for trusted ClawMessenger origins.
 */
export const parseXiashuoPairUrl = (
  raw: string,
  extraTrustedOrigins: readonly (string | null | undefined)[] = [],
): { code: string; origin: string; url: string } | null => {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const origin = normalizeTrustedOrigin(parsed.origin);
  if (!origin) return null;
  const trusted = new Set<string>([DEFAULT_XIASHUO_WEB_URL]);
  for (const candidate of extraTrustedOrigins) {
    const normalized = candidate ? normalizeTrustedOrigin(candidate) : null;
    if (normalized) trusted.add(normalized);
  }
  if (!trusted.has(origin)) return null;
  if (parsed.pathname.replace(/\/+$/, '') !== '/pair') return null;
  const code = (parsed.searchParams.get('code') ?? '').trim().toUpperCase();
  if (!PAIR_CODE_PATTERN.test(code)) return null;
  return { code, origin: parsed.origin, url: parsed.toString() };
};
