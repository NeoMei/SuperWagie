import { z } from 'zod';

export const DEFAULT_XIASHUO_WEB_URL = 'https://agentsbb.quukk.com';

/**
 * Marks a 虾说 URL as running inside the 犇马 desktop webview. agentsbb-web
 * reads this flag into sessionStorage and enables its 「引用到对话」 buttons.
 */
export const withXiashuoBenmaEmbed = (rawUrl: string): string => {
  try {
    const url = new URL(rawUrl);
    const legacyPath = normalizeRoutePath(url.pathname);
    // 虾说 Web 使用 HashRouter；旧路径形态的 handoff 入口会先触发一次整页重定向，
    // 打断正在兑换的一次性 handoffCode。直接改写成 hash 路由再交给 webview。
    if (!url.hash.startsWith('#/') && (legacyPath === '/app/unihub' || legacyPath === '/unihub')) {
      const route = `${legacyPath}${url.search}`;
      url.pathname = '/';
      url.search = '';
      url.hash = `#${route}`;
    }
    if (url.hash.startsWith('#/')) {
      const rawRoute = url.hash.slice(1);
      const queryIndex = rawRoute.indexOf('?');
      const routePath = queryIndex >= 0 ? rawRoute.slice(0, queryIndex) : rawRoute;
      const params = new URLSearchParams(queryIndex >= 0 ? rawRoute.slice(queryIndex + 1) : '');
      params.set('benma', '1');
      url.hash = `#${routePath}?${params.toString()}`;
    } else {
      url.searchParams.set('benma', '1');
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
};

const normalizeRoutePath = (value: string): string => {
  const trimmed = value.replace(/\/+$/, '');
  return trimmed || '/';
};

type XiashuoLocation = {
  url: URL;
  routePath: string;
  routeParams: URLSearchParams;
};

const parseXiashuoLocation = (rawUrl: string): XiashuoLocation | null => {
  try {
    const url = new URL(rawUrl);
    const hash = url.hash || '';
    if (hash.startsWith('#/')) {
      const rawRoute = hash.slice(1);
      const queryIndex = rawRoute.indexOf('?');
      const rawPath = queryIndex >= 0 ? rawRoute.slice(0, queryIndex) : rawRoute;
      return {
        url,
        routePath: normalizeRoutePath(rawPath),
        routeParams: new URLSearchParams(queryIndex >= 0 ? rawRoute.slice(queryIndex + 1) : ''),
      };
    }
    return {
      url,
      routePath: normalizeRoutePath(url.pathname),
      routeParams: url.searchParams,
    };
  } catch {
    return null;
  }
};

const readXiashuoParam = (location: XiashuoLocation, name: string): string | null => {
  const routeValue = location.routeParams.get(name);
  if (routeValue !== null) return routeValue;
  return location.url.searchParams.get(name);
};

const hasXiashuoParam = (location: XiashuoLocation, name: string): boolean => (
  location.routeParams.has(name) || location.url.searchParams.has(name)
);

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
    const location = parseXiashuoLocation(rawUrl);
    if (!location) return null;
    const token = readXiashuoParam(location, 'assertion') ?? '';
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
  const location = parseXiashuoLocation(rawUrl);
  if (!location) return false;
  try {
    const base = new URL(webBase);
    return location.url.origin === base.origin && location.routePath === '/app';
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
  const location = parseXiashuoLocation(rawUrl);
  if (!location) return false;
  try {
    const base = new URL(webBase);
    if (location.url.origin !== base.origin) return false;
    if (readXiashuoParam(location, 'login_ticket')) return false;
    if (readXiashuoParam(location, 'seamless_handoff')) return false;
    return location.routePath === '/' || location.routePath === '/login';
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
  const location = parseXiashuoLocation(rawUrl);
  if (!location) return false;
  if (hasXiashuoParam(location, 'assertion')
    || hasXiashuoParam(location, 'login_ticket')
    || hasXiashuoParam(location, 'seamless_handoff')) return true;
  return location.routePath === '/api/auth/benma/assert' || location.routePath === '/api/auth/unihub/start';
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
