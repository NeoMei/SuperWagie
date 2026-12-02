// Run with the worktree's Electron binary. All HTTP traffic stays on loopback.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, protocol, session } from 'electron';
import { isAppShortcutFrame } from '../menu-shortcuts.mjs';
import { createAccountWindows } from '../account-window.mjs';

const profile = mkdtempSync(path.join(os.tmpdir(), 'superwagie-account-window-'));
app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{ scheme: 'openchamber-ui', privileges: { standard: true, secure: true } }]);
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { console.error('Account window fixture timed out'); app.exit(1); }, 20_000);

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function check() {
  await app.whenReady();
  let offOriginRequests = 0;
  const other = createServer((_request, response) => { offOriginRequests++; response.end(); });
  const offOrigin = await listen(other);
  const portal = createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: offOrigin + '/outside' }).end();
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'fixture=portal; Path=/' });
      response.end('<title>Fixture</title><body>Confirm device</body>');
    }
  });
  const origin = await listen(portal);
  const verificationPath = '/device/verify/11111111-2222-4333-8444-555555555555';
  const ownerHtml = '<iframe src="about:blank"></iframe>';
  protocol.handle('openchamber-ui', () => new Response(ownerHtml, { headers: { 'Content-Type': 'text/html' } }));
  const hmr = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }).end(ownerHtml); });
  const hmrOrigin = await listen(hmr);
  const owner = new BrowserWindow({ show: false });
  const windows = createAccountWindows({ BrowserWindow, session, configuredPortal: () => origin });
  const lookup = () => BrowserWindow.getAllWindows().find(windows.owns);
  try {
    for (const page of [hmrOrigin, 'openchamber-ui://app/index.html']) {
      await owner.loadURL(page);
      const top = owner.webContents.mainFrame;
      const isAllowed = (frame) => isAppShortcutFrame({ sender: owner.webContents, senderFrame: frame }, owner, hmrOrigin);
      assert.equal(isAllowed(top), true);
      assert.equal(top.frames.length, 1);
      assert.equal(isAllowed(top.frames[0]), false);
    }
    for (const target of [offOrigin + verificationPath, origin + '/login', origin + '/device/verify/no', 'file:///tmp/account', origin.replace('//', '//user@') + verificationPath]) {
      await assert.rejects(windows.open(owner, 'first', target), /Invalid account portal/);
    }
    assert.equal(lookup(), undefined);
    assert.equal(await windows.open(owner, 'first', origin + verificationPath), true);
    const popup = lookup();
    const contents = popup.webContents;
    assert.equal(isAppShortcutFrame({ sender: contents, senderFrame: contents.mainFrame }, popup, hmrOrigin), false);
    assert.notEqual(contents.session, session.defaultSession);
    assert.equal(contents.session.isPersistent(), false);
    assert.equal(await contents.executeJavaScript('typeof window.require + "/" + typeof window.__OPENCHAMBER_DESKTOP__'), 'undefined/undefined');
    assert.equal(contents.session.getPreloadScripts().length, 0);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      assert.equal(app.getAppMetrics().find((metric) => metric.pid === contents.getOSProcessId())?.sandboxed, true);
    }
    assert.equal((await session.defaultSession.cookies.get({ url: origin })).length, 0);
    assert.equal((await contents.session.cookies.get({ url: origin })).length, 1);
    assert.equal(await contents.executeJavaScript('window.open(location.href) === null'), true);
    await contents.executeJavaScript('location.assign("/redirect")');
    await delay(180);
    assert.equal(contents.getURL(), origin + verificationPath);
    assert.equal(offOriginRequests, 0);
    const closed = once(popup, 'closed');
    popup.close();
    await closed;
    assert.equal(await windows.open(owner, 'second', origin + verificationPath), true);
    const next = lookup();
    windows.close(owner, 'first');
    assert.equal(next.isDestroyed(), false);
    const nextClosed = once(next, 'closed');
    owner.destroy();
    await nextClosed;
    assert.equal(lookup(), undefined);
  } finally {
    if (!owner.isDestroyed()) owner.destroy();
    hmr.closeAllConnections();
    hmr.close();
    portal.closeAllConnections();
    other.closeAllConnections();
    portal.close();
    other.close();
  }
}

void check().then(() => {
  console.log('PASS: Electron account window isolation, origin checks, redirect blocking and owner cleanup');
  return 0;
}, (error) => {
  console.error(error);
  return 1;
}).then((result) => {
  clearTimeout(timeout);
  rmSync(profile, { force: true, recursive: true });
  app.exit(result);
});
