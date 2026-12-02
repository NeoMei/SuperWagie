import { randomUUID } from 'node:crypto';
import { menuLabel } from './menu-locales.mjs';

const verificationPath = /^\/device\/verify\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const publicPortal = 'https://unihub.quukk.com';

function portalOrigin(configured) {
  try {
    const url = new URL(configured || publicPortal);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) return null;
    return url.origin;
  } catch { return null; }
}

function allowsUrl(origin, target) {
  try {
    const url = new URL(target);
    return Boolean(origin && ['https:', 'http:'].includes(url.protocol)
      && url.origin === origin && !url.username && !url.password);
  } catch { return false; }
}

const identityPages = new Set(['/login', '/register', '/forgot-password']);
const formActions = new Set(['/login', '/register', '/login/mfa', '/auth/code/send', '/auth/code/resend', '/auth/code/verify']);

function allowsPage(url, challenge, method) {
  if (url.pathname === challenge) return method === 'GET' || method === 'POST';
  // Forms carry the device context in the sealed session and submit to bare paths.
  if (method === 'POST') return !url.search && formActions.has(url.pathname);
  if (method !== 'GET') return false;
  if (url.pathname === '/auth/callback') return true;
  return identityPages.has(url.pathname) && url.searchParams.getAll('return_to').length === 1
    && url.searchParams.get('return_to') === challenge
    && [...url.searchParams.keys()].every(key => ['return_to', 'method', 'mode', 'reset'].includes(key));
}

export function createAccountWindows({ BrowserWindow, session, dialog, configuredPortal }) {
  const attempts = new WeakMap();
  const windows = new WeakSet();

  function close(parent, id) {
    const current = attempts.get(parent);
    if (current?.id === id && !current.window.isDestroyed()) current.window.destroy();
  }

  async function open(parent, id, target, locale) {
    const origin = portalOrigin(configuredPortal());
    if (!allowsUrl(origin, target) || !verificationPath.test(new URL(target).pathname)) throw new Error('Invalid account portal');
    const challenge = new URL(target).pathname;
    const title = menuLabel(locale, 'account.windowTitle');
    const previous = attempts.get(parent);
    if (previous?.id === id) {
      previous.window.setTitle(title);
      previous.window.show();
      previous.window.focus();
      return true;
    }
    if (previous) close(parent, previous.id);

    const isolated = session.fromPartition('superwagie-account-' + randomUUID(), { cache: false });
    isolated.setDevicePermissionHandler(() => false);
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    isolated.on('will-download', (event) => event.preventDefault());
    const popup = new BrowserWindow({
      parent, title, width: 600, height: 760, show: false, autoHideMenuBar: true,
      webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false, devTools: false, navigateOnDragDrop: false,
      },
    });
    popup.on('page-title-updated', event => event.preventDefault());
    windows.add(popup);
    attempts.set(parent, { id, window: popup });
    const retire = () => close(parent, id);
    const parentNavigating = (event) => {
      if (event.isMainFrame && !event.isSameDocument) retire();
    };
    parent.once('closed', retire);
    parent.webContents.on('did-start-navigation', parentNavigating);
    popup.once('closed', () => {
      if (attempts.get(parent)?.window === popup) attempts.delete(parent);
      parent.removeListener('closed', retire);
      if (!parent.isDestroyed()) parent.webContents.removeListener('did-start-navigation', parentNavigating);
      void isolated.clearStorageData().catch(() => {});
    });
    if (process.platform !== 'darwin') popup.removeMenu();
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    let blocked = false;
    const showRetry = () => {
      if (blocked || popup.isDestroyed()) return;
      blocked = true;
      // Let Chromium finish cancelling the navigation before presenting the native sheet.
      setImmediate(async () => {
        if (popup.isDestroyed()) return;
        popup.show();
        try {
          await dialog.showMessageBox(popup, { type: 'info', title, message: menuLabel(locale, 'account.retryVerification') });
        } finally {
          if (!popup.isDestroyed()) popup.destroy();
        }
      });
    };
    isolated.webRequest.onBeforeRequest((request, reply) => {
      const mainFrame = request.resourceType === 'mainFrame';
      const allowed = !blocked && allowsUrl(origin, request.url)
        && (!mainFrame || allowsPage(new URL(request.url), challenge, request.method));
      if (mainFrame && !allowed) showRetry();
      reply({ cancel: !allowed });
    });
    const guard = (event) => {
      if (blocked || !allowsUrl(origin, event.url)) {
        event.preventDefault();
        if (event.isMainFrame) showRetry();
      }
    };
    popup.webContents.on('will-frame-navigate', guard);
    popup.webContents.on('will-redirect', guard);
    popup.webContents.on('will-attach-webview', (event) => event.preventDefault());
    try {
      await popup.loadURL(target);
      if (!popup.isDestroyed()) popup.show();
      return true;
    } catch {
      // Closing the page leaves the code active. The user can reopen it until expiry.
      if (blocked || popup.isDestroyed()) return true;
      popup.destroy();
      throw new Error('Could not open the account portal');
    }
  }
  return { open, close, owns: (window) => windows.has(window) };
}
