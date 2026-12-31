import { z } from 'zod';

export const DEFAULT_XIASHUO_WEB_URL = 'https://agentsbb.quukk.com';

/**
 * Marks a 虾说 URL as running inside the 犇马 desktop webview. agentsbb-web
 * reads this flag into sessionStorage and enables its 「引用到对话」 buttons.
 */
export const withXiashuoBenmaEmbed = (rawUrl: string): string => {
  try {
    const url = new URL(rawUrl);
    url.searchParams.set('benma', '1');
    return url.toString();
  } catch {
    return rawUrl;
  }
};

const assertionClaimsSchema = z.object({
  sub: z.string().min(1),
});

export const resolveXiashuoOrigin = (rawUrl: string | null | undefined, fallback = DEFAULT_XIASHUO_WEB_URL): string => {
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall back to the configured default origin.
    }
  }
  return new URL(fallback).origin;
};

const decodeBase64Url = (input: string): string | null => {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
    const binary = globalThis.atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
};

/** Extracts the UniHub user subject (`sub`) from a launcher-minted `/api/auth/benma/assert?assertion=...` URL. */
export const extractXiashuoAssertionSubject = (rawUrl: string | null | undefined): string | null => {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    const token = url.searchParams.get('assertion') ?? '';
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const jsonText = decodeBase64Url(token.slice(0, dot));
    if (!jsonText) return null;
    const parsed = assertionClaimsSchema.safeParse(JSON.parse(jsonText));
    return parsed.success ? parsed.data.sub : null;
  } catch {
    return null;
  }
};

/** True when the webview is showing the signed-in 虾说 workbench (`/app`). */
export const isXiashuoAppUrl = (rawUrl: string, webBase = DEFAULT_XIASHUO_WEB_URL): boolean => {
  try {
    const url = new URL(rawUrl);
    const base = new URL(webBase);
    return url.origin === base.origin && (url.pathname.replace(/\/+$/, '') || '/') === '/app';
  } catch {
    return false;
  }
};

/**
 * True when the webview landed on a signed-out 虾说 page: the marketing home
 * (`/`) after the in-app logout redirect, or a login route. The transient
 * `/?login_ticket=...` landing used by LoginTicketBootstrap is not signed-out.
 */
export const isXiashuoSignedOutUrl = (rawUrl: string, webBase = DEFAULT_XIASHUO_WEB_URL): boolean => {
  try {
    const url = new URL(rawUrl);
    const base = new URL(webBase);
    if (url.origin !== base.origin) return false;
    if (url.searchParams.get('login_ticket')) return false;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    return path === '/' || path === '/login';
  } catch {
    return false;
  }
};

/**
 * True when a URL carries a one-shot login credential (assertion / ticket) or
 * starts the OAuth handshake. Such a URL must be minted again for every load;
 * reusing it after a remount or reload replays the assertion and lands on the
 * login failure page.
 */
export const isXiashuoOneShotLoginUrl = (rawUrl: string | null | undefined): boolean => {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.searchParams.has('assertion') || url.searchParams.has('login_ticket')) return true;
    const path = url.pathname.replace(/\/+$/, '');
    return path === '/api/auth/benma/assert' || path === '/api/auth/unihub/start';
  } catch {
    return false;
  }
};

/** True when the embedded webview landed on the external UniHub sign-in page. */
export const isXiashuoUnihubLoginUrl = (rawUrl: string | null | undefined): boolean => {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.hostname !== 'unihub.quukk.com') return false;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    return path === '/login' || path.startsWith('/login/');
  } catch {
    return false;
  }
};
