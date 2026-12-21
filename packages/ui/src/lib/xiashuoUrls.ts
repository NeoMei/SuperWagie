const WEB_URL = 'https://agentsbb.quukk.com';

/** True when the webview is showing the signed-in 虾说 workbench (`/app`). */
export const isXiashuoAppUrl = (rawUrl: string, webBase = WEB_URL): boolean => {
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
export const isXiashuoSignedOutUrl = (rawUrl: string, webBase = WEB_URL): boolean => {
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
