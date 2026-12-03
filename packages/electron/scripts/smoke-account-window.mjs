// Run with the worktree's Electron binary. All HTTP traffic stays on loopback.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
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
  const verificationPath = '/device/verify/11111111-2222-4333-8444-555555555555';
  const anotherPath = '/device/verify/11111111-2222-4333-8444-666666666666';
  const context = '?' + new URLSearchParams({ return_to: verificationPath });
  const requests = [];
  let callbackTarget = verificationPath;
  const portal = createServer((request, response) => {
    requests.push([request.method, request.url]);
    if (request.url === '/auth/callback') {
      response.writeHead(303, { Location: callbackTarget }).end();
    } else if (request.url === '/portal.css') {
      response.writeHead(200, { 'Content-Type': 'text/css' }).end('body { color: rgb(1, 2, 3) }');
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'fixture=portal; Path=/' });
      response.end('<title>UniHub verification fixture</title><link rel="stylesheet" href="/portal.css"><form method="post"></form>');
    }
  });
  const origin = await listen(portal);
  const ownerHtml = '<iframe src="about:blank"></iframe>';
  protocol.handle('openchamber-ui', () => new Response(ownerHtml, { headers: { 'Content-Type': 'text/html' } }));
  const hmr = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }).end(ownerHtml); });
  const hmrOrigin = await listen(hmr);
  const owner = new BrowserWindow({ show: false });
  const notices = [];
  const dialog = { async showMessageBox(_popup, options) { notices.push(options.message); } };
  const windows = createAccountWindows({ BrowserWindow, session, dialog, configuredPortal: () => origin });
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
      await assert.rejects(windows.open(owner, 'first', target, 'en'), /Invalid account portal/);
    }
    assert.equal(lookup(), undefined);
    assert.equal(await windows.open(owner, 'first', origin + verificationPath, 'en'), true);
    const popup = lookup();
    const contents = popup.webContents;
    assert.equal(popup.getTitle(), 'SuperWagie account');
    const changedTitle = once(popup, 'page-title-updated');
    await contents.executeJavaScript('document.title = "UniHub registration fixture"');
    await changedTitle;
    assert.equal(popup.getTitle(), 'SuperWagie account');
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
    assert.equal(await contents.executeJavaScript('getComputedStyle(document.body).color'), 'rgb(1, 2, 3)');
    for (const entry of ['/login', '/register', '/forgot-password']) {
      await contents.loadURL(origin + entry + context);
      assert.equal(contents.getURL(), origin + entry + context);
    }
    for (const action of ['/login', '/register', '/auth/code/send', '/auth/code/resend', '/auth/code/verify', '/login/mfa', verificationPath]) {
      const loaded = once(contents, 'did-finish-load');
      await contents.executeJavaScript(`document.forms[0].action = ${JSON.stringify(action)}; document.forms[0].submit()`);
      await loaded;
      assert.ok(requests.some(([method, path]) => method === 'POST' && path === action));
    }
    await contents.loadURL(origin + '/auth/callback');
    assert.equal(contents.getURL(), origin + verificationPath);
    const firstClosed = once(popup, 'closed');
    popup.close();
    await firstClosed;
    for (const [destination, locale] of [['/?login=failed', 'en'], ['/', 'zh-CN'], ['/console', 'en'], [anotherPath, 'zh-CN'],
      ['/login?return_to=' + anotherPath, 'en'], ['/login', 'en'], [offOrigin + '/outside', 'zh-CN']]) {
      await windows.open(owner, 'retry', origin + verificationPath, locale);
      const attempt = lookup();
      callbackTarget = destination;
      const closed = once(attempt, 'closed');
      await attempt.webContents.executeJavaScript('location.assign("/auth/callback")');
      await closed;
      assert.equal(notices.pop(), locale === 'en'
        ? 'Return to SuperWagie and reopen the verification page to try again.' : '请回到犇马，重新打开验证页面再试一次。');
      assert.equal(requests.some(([method, path]) => method === 'GET' && path === destination), false);
      assert.equal(offOriginRequests, 0);
    }
    assert.equal(await windows.open(owner, 'second', origin + verificationPath, 'zh-CN'), true);
    const next = lookup();
    assert.equal(next.getTitle(), '犇马账户');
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
