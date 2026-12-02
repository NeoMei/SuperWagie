import { randomUUID } from 'node:crypto';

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

export function createAccountWindows({ BrowserWindow, session, configuredPortal }) {
  const attempts = new WeakMap();
  const windows = new WeakSet();

  function close(parent, id) {
    const current = attempts.get(parent);
    if (current?.id === id && !current.window.isDestroyed()) current.window.destroy();
  }

  async function open(parent, id, target) {
    const origin = portalOrigin(configuredPortal());
    if (!allowsUrl(origin, target) || !verificationPath.test(new URL(target).pathname)) throw new Error('Invalid account portal');
    const previous = attempts.get(parent);
    if (previous?.id === id) {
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
    isolated.webRequest.onBeforeRequest((request, reply) => reply({ cancel: !allowsUrl(origin, request.url) }));
    const popup = new BrowserWindow({
      parent, width: 600, height: 760, show: false, autoHideMenuBar: true,
      webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false, devTools: false, navigateOnDragDrop: false,
      },
    });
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
    const guard = (event) => { if (!allowsUrl(origin, event.url)) event.preventDefault(); };
    popup.webContents.on('will-frame-navigate', guard);
    popup.webContents.on('will-redirect', guard);
    popup.webContents.on('will-attach-webview', (event) => event.preventDefault());
    try {
      await popup.loadURL(target);
      if (!popup.isDestroyed()) popup.show();
      return true;
    } catch {
      // Closing the page leaves the code active. The user can reopen it until expiry.
      if (popup.isDestroyed()) return true;
      popup.destroy();
      throw new Error('Could not open the account portal');
    }
  }
  return { open, close, owns: (window) => windows.has(window) };
}
