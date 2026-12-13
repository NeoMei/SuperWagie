// Run after bun run extensions:build. Exercise the actual iframe bundles in Chrome.
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CdpClient, createPageTarget, launchChrome, reservePort, resolveChrome } from './perf/cdp.mjs';

async function checkFrame(name) {
  const frame = document.createElement('iframe');
  frame.width = '360';
  frame.height = '340';
  document.body.append(frame);
  const requests = [];
  const send = (message) => frame.contentWindow.postMessage({ channel: 'openchamber.sdk', v: 1, ...message }, location.origin);
  const receive = (event) => {
    if (event.source !== frame.contentWindow) return;
    if (event.data.type === 'request') requests.push(event.data.id);
    if (event.data.type !== 'hello') return;
    const keys = 'background elevated foreground muted subtle border hover selection focus primary mutedSurface elevatedForeground active selectionForeground primaryForeground primaryText successText warningText errorText infoText success warning error info font mono radius';
    const tokens = Object.fromEntries(keys.split(' ').map((key) => [key, 'inherit']));
    send({ type: 'ready', payload: {
      theme: { mode: 'dark', tokens }, locale: 'en', surface: 'panel', directory: null,
      session: { id: 'test', title: 'Test', busy: false }, item: null,
      connection: { connected: false, account: '' }, settings: {},
    } });
  };
  const until = async (condition, label) => {
    const deadline = Date.now() + 3000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(name + ' timed out waiting for ' + label);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
  const respond = (id, body) => send({ type: 'result', id, ok: true, payload: { status: 200, body: JSON.stringify(body) } });
  const find = (selector) => frame.contentDocument.querySelector(selector);
  window.addEventListener('message', receive);
  frame.src = '/' + name;
  await until(() => requests.length === 1, 'initial request');
  respond(requests.shift(), {});
  await until(() => find('[role=alert]'), 'retry action');
  find('[data-act=refresh]').click();
  await until(() => requests.length === 1, 'retry request');
  const snapshot = { platform: 'darwin', binary: { found: true }, daemon: { running: true, pid: 123 }, mcp: { registered: true, enabled: true } };
  respond(requests.shift(), snapshot);
  await until(() => find('[data-act=toggle-mcp]'), 'controls');
  const doctor = find('[data-act=doctor]');
  doctor.focus();
  find('.panel').scrollTop = 10000;
  const top = find('.panel').scrollTop;
  const poll = async () => {
    frame.contentWindow.poll();
    await until(() => requests.length === 1, 'poll');
    return requests.shift();
  };
  respond(await poll(), snapshot);
  await until(() => frame.contentWindow.replies === 3, 'unchanged response');
  if (doctor !== find('[data-act=doctor]')) throw new Error('Unchanged state replaced controls');
  respond(await poll(), { ...snapshot, daemon: { running: true, pid: 456 } });
  await until(() => find('.panel').textContent.includes('456'), 'changed status');
  if (!top || top !== find('.panel').scrollTop || frame.contentDocument.activeElement !== find('[data-act=doctor]')) {
    throw new Error(name + ' lost scroll or focus');
  }
  const stale = await poll();
  find('[data-act=toggle-mcp]').click();
  await until(() => requests.length === 1, 'toggle');
  respond(requests.shift(), { ...snapshot, mcp: { registered: true, enabled: false } });
  await until(() => !find('[data-act=toggle-mcp]').disabled, 'toggle result');
  respond(stale, snapshot);
  await until(() => frame.contentWindow.replies === 6, 'late poll');
  if (find('[data-act=toggle-mcp]').checked) throw new Error('Late poll overwrote toggle');
  if (name === 'browserskill') {
    const browser = { label: '', browser_name: 'chrome', browser_version: '158.0.0.0', extension_version: '0.6.0' };
    const connected = { ...snapshot, readiness: 'ready', browsers: [browser] };
    respond(await poll(), connected);
    await until(() => find('summary'), 'collapsed install links');
    const text = () => find('.panel').innerText;
    if (!text().includes('Chrome') || !text().includes('Extension v0.6.0') || text().includes('Chrome Web Store')) {
      throw new Error('Connected browser still looks uninstalled');
    }
    find('summary').click();
    find('[data-act=doctor]').click();
    await until(() => requests.length === 1, 'doctor');
    respond(requests.shift(), { ok: true, checks: [
      { name: 'extension connected', status: 'ok', ok: true },
      { name: 'agent skill matches bundled CLI', status: 'na', ok: true, detail: 'no agent skill installed' },
    ] });
    await until(() => requests.length === 1, 'post-diagnostic status');
    respond(requests.shift(), connected);
    await until(() => text().includes('1 passed · 1 N/A'), 'diagnostic counts');
    if (!find('details').open || text().includes('All checks passed')) throw new Error('Lost disclosure or counted skipped check');
    respond(await poll(), { ...connected, browsers: [{ ...browser, unresponsive: true }] });
    await until(() => text().includes('Not responding'), 'unresponsive profile');
    if (text().includes('Browser connected') || text().includes('1 passed')) throw new Error('Stale success after lost connection');
    respond(await poll(), { ...snapshot, readiness: 'extension_needed', browsers: [] });
    await until(() => !find('details') && text().includes('Chrome Web Store'), 'install actions after disconnect');
  }
  window.removeEventListener('message', receive);
  frame.remove();
  return top;
}

const pages = new Map([['/', '<!doctype html><body></body>']]);
for (const name of ['cua', 'browserskill']) {
  const dir = join('packages/web/server/built-in-extensions', name, 'panel');
  pages.set('/' + name, '<div id="root" style="height:100vh"></div><script>window.replies=0; addEventListener("message", e => {if(e.data.type==="result") replies++}); window.setInterval=fn=>{window.poll=fn;return 1}</script><script src="/' + name + '.js"></script>');
  pages.set('/' + name + '.js', await readFile(join(dir, 'main.js')));
}
const server = createServer((req, res) => {
  res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
  res.end(pages.get(req.url));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = await reservePort();
const profileDir = await mkdtemp(join(tmpdir(), 'control-panels-'));
const chrome = launchChrome({ chrome: resolveChrome(), profileDir, port, headless: true });
try {
  const target = await createPageTarget(port);
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  const loaded = client.once('Page.loadEventFired');
  await client.send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port });
  await loaded;
  for (const name of ['cua', 'browserskill']) {
    const { result, exceptionDetails } = await client.send('Runtime.evaluate', {
      expression: '(' + checkFrame.toString() + ')(' + JSON.stringify(name) + ')', awaitPromise: true, returnByValue: true,
    });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
    console.log(name, 'passed. Preserved scroll offset', result.value);
  }
  client.close();
} finally {
  server.close();
  if (chrome.exitCode === null && !chrome.signalCode) {
    chrome.kill();
    await once(chrome, 'exit');
  }
  await rm(profileDir, { recursive: true, force: true, maxRetries: 3 });
}
