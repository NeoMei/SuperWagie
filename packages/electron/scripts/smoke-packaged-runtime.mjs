#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { CdpClient, evaluateValue, findPageTarget, reservePort, wait } from '../../../scripts/perf/cdp.mjs';
import { startPlatformAccountFixture } from '../../../scripts/perf/platform-account-fixture.mjs';
import { desktopOpenCodeProbeEnvironment } from '../../web/server/lib/opencode/desktop-private-runtime.js';
import { readPinnedOpenCodeCliVersion } from './opencode-cli-version.mjs';

const options = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  assert(['--app', '--receipt', '--root'].includes(key) && process.argv[index + 1], 'Use --app <packaged app> --receipt <json> [--root <new directory>]');
  options.set(key, process.argv[index + 1]);
}
assert(options.has('--app') && options.has('--receipt'), '--app and --receipt are required');
assert(['darwin', 'win32'].includes(process.platform), 'This check covers macOS and Windows');
const app = path.resolve(options.get('--app'));
assert(existsSync(app), 'Packaged application does not exist');
const executable = process.platform === 'darwin'
  ? path.join(app, 'Contents/MacOS', readdirSync(path.join(app, 'Contents/MacOS'))[0]) : app;
const resources = process.platform === 'darwin' ? path.join(app, 'Contents/Resources') : path.join(path.dirname(app), 'resources');
const engine = path.join(resources, 'opencode-cli', process.platform === 'win32' ? 'opencode.exe' : 'opencode');
assert(existsSync(engine), 'Packaged OpenCode CLI does not exist');
const root = options.has('--root') ? path.resolve(options.get('--root')) : mkdtempSync(path.join(os.tmpdir(), 'superwagie-packaged-'));
if (options.has('--root')) mkdirSync(root, { mode: 0o700 });
const data = path.join(root, 'data'), home = path.join(root, 'home'), project = path.join(root, 'project');
for (const directory of [data, home, project, path.join(root, 'electron')]) mkdirSync(directory, { mode: 0o700 });
const receiptFile = path.resolve(options.get('--receipt'));
mkdirSync(path.dirname(receiptFile), { recursive: true });
const receipt = { platform: process.platform, architecture: process.arch, expectedEngineVersion: readPinnedOpenCodeCliVersion(), passed: false, paidModelRequests: 0,
  limits: ['Existing history is seeded with this package engine before cold launch', 'Cross-version recovery, installer GUI, automatic recovery and real billing require separate evidence'] };
const checkpoint = (stage) => { receipt.stage = stage; writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 }); console.log(`Packaged runtime: ${stage}`); };
const until = async (operation, timeout = 120_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { try { const result = await operation(); if (result) return result; } catch { /* Poll only inside the bounded readiness phase. */ } await wait(200); }
  throw new Error('Packaged runtime readiness timed out');
};
const stopped = (child) => !child || child.exitCode !== null || child.signalCode !== null;
const stop = async (child, grace = 5000) => {
  if (stopped(child)) return;
  child.kill('SIGTERM');
  await until(() => stopped(child), grace).catch(() => child.kill('SIGKILL'));
  await until(() => stopped(child), 5000);
};
let seedChild, appChild, cdp, fixture;
try {
  checkpoint('private history seed');
  process.env.OPENCHAMBER_DATA_DIR = data;
  const seedEnv = desktopOpenCodeProbeEnvironment(process.env);
  const password = randomBytes(32).toString('base64url');
  seedEnv.OPENCODE_PASSWORD = password;
  seedEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify({ update: 'disable', share: 'disabled', snapshots: false });
  const seedPort = await reservePort();
  seedChild = spawn(engine, ['serve', '--hostname', '127.0.0.1', '--port', String(seedPort)], { cwd: project, env: seedEnv, windowsHide: true, stdio: 'ignore' });
  const seedSdk = OpenCode.make({ baseUrl: `http://127.0.0.1:${seedPort}`, headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` } });
  const seedInfo = await until(() => seedSdk.server.info());
  assert.equal(seedInfo.version, receipt.expectedEngineVersion);
  const title = 'Packaged cold start history fixture', note = 'Local synthetic history retained without a model request';
  const session = await seedSdk.session.create({ title, location: { directory: project } });
  const seedCommand = process.platform === 'win32' ? `Write-Output '${note}'` : `printf '%s' '${note}'`;
  await seedSdk.session.shell({ sessionID: session.id, command: seedCommand });
  await until(async () => JSON.stringify((await seedSdk.message.list({ sessionID: session.id })).data).includes(note));
  await stop(seedChild); seedChild = null;
  receipt.historySeedEngineVersion = seedInfo.version; receipt.historySeedKind = 'shell-command';
  fixture = await startPlatformAccountFixture();
  const port = await reservePort(), debugPort = await reservePort();
  // Seed with the standalone CLI, then let Windows select the bundled server as a new install would.
  const engineSettings = process.platform === 'win32' ? {} : { opencodeBinary: engine };
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ ...engineSettings, desktopLocalPort: port, embeddedKnowledgePort: await reservePort(), desktopLanAccessEnabled: false, desktopCloseAction: 'quit', lastDirectory: project }));
  const environment = { ...desktopOpenCodeProbeEnvironment(process.env), ...fixture.env, HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache'),
    OPENCHAMBER_DESKTOP_USER_DATA_DIR: path.join(root, 'electron'), OPENCHAMBER_RELAY_HOST: 'off' };
  delete environment.OPENCHAMBER_UNIHUB_MODE;
  if (process.platform === 'darwin') { environment.SHELL = '/bin/zsh'; environment.ZDOTDIR = home; }
  checkpoint('packaged cold launch');
  appChild = spawn(executable, [`--remote-debugging-port=${debugPort}`, '--disable-features=MacAppCodeSignClone'], { cwd: project, env: environment, windowsHide: true, stdio: 'ignore' });
  const target = await until(async () => { assert(!stopped(appChild)); const page = await findPageTarget(debugPort); return page.url.startsWith('openchamber-ui://app/') && !page.url.includes('__splash') && page; });
  cdp = new CdpClient(target.webSocketDebuggerUrl); await cdp.connect();
  const navigationStarted = Date.now();
  receipt.navigationEvents = [];
  const navigationEvent = (kind, origin) => {
    if (receipt.navigationEvents.length < 40) receipt.navigationEvents.push({ kind, elapsedMillis: Date.now() - navigationStarted, origin: origin ?? null });
  };
  cdp.on('Runtime.executionContextsCleared', () => navigationEvent('contexts-cleared'));
  cdp.on('Runtime.executionContextDestroyed', () => navigationEvent('context-destroyed'));
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame?.parentId) return;
    let origin = 'other';
    try { const url = new URL(frame.url); origin = ['openchamber-ui:', 'http:', 'https:'].includes(url.protocol) ? `${url.protocol}//${url.host}` : url.protocol; } catch { /* Keep URLs and private paths out of receipts. */ }
    navigationEvent('top-frame-navigated', origin);
  });
  const cdpFailureKind = (text) => /execution context.*destroyed/i.test(text) ? 'execution-context-destroyed'
    : /cannot find context|context.*not found/i.test(text) ? 'execution-context-not-found'
      : /runtime authentication unavailable/i.test(text) ? 'runtime-auth-unavailable'
        : /failed to fetch|fetch failed/i.test(text) ? 'fetch-failed' : 'other-cdp-error';
  const observedRendererEvaluation = async (expression) => {
    try {
      const evaluated = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (evaluated.exceptionDetails) receipt.rendererEvaluationFailure = cdpFailureKind(`${evaluated.exceptionDetails.text ?? ''} ${evaluated.exceptionDetails.exception?.description ?? ''}`);
      return evaluated.result?.value;
    } catch (error) {
      receipt.rendererEvaluationFailure = cdpFailureKind(String(error?.message ?? error));
      throw error;
    }
  };
  let rendererFailure = false;
  cdp.on('Runtime.exceptionThrown', () => { rendererFailure = true; });
  cdp.on('Runtime.consoleAPICalled', event => { if (event.args.some(argument => argument.value === 'Error caught by boundary:')) rendererFailure = true; });
  await Promise.all([cdp.send('Runtime.enable', {}, { timeoutMs: 10_000 }), cdp.send('Page.enable', {}, { timeoutMs: 10_000 })]);
  const ui = await until(() => evaluateValue(cdp, `(() => ({packaged:location.origin==='openchamber-ui://app',mounted:[...(document.querySelector('#root')?.children??[])].some(element=>Object.keys(element).some(key=>key.startsWith('__reactFiber'))),textLength:document.body?.innerText.length??0,bridge:!!window.__OPENCHAMBER_DESKTOP__,vite:[...document.scripts].some(script=>script.src.includes('/@vite/client'))}))()`)
    .then(value => value?.mounted && value.textLength > 10 && value));
  assert.equal(ui.packaged, true); assert.equal(ui.bridge, true); assert.equal(ui.vite, false);
  receipt.packagedRenderer = ui;
  // Runtime credentials stay inside the application page. Only these test API results cross CDP.
  const rendererFetch = async (pathname, init = {}) => {
    const result = await observedRendererEvaluation(`(async()=>{const c=window.__OPENCHAMBER_READ_RUNTIME_CONFIG__?.()??{};const base=window.__OPENCHAMBER_API_BASE_URL__||c.apiBaseUrl||window.__OPENCHAMBER_LOCAL_ORIGIN__||c.localOrigin;const token=window.__OPENCHAMBER_CLIENT_TOKEN__||c.clientToken;if(!base||!token)throw new Error('Runtime authentication unavailable');const options=${JSON.stringify(init)};const response=await fetch(new URL(${JSON.stringify(pathname)},base),{...options,headers:{...options.headers,'Content-Type':'application/json',Authorization:'Bearer '+token}});const text=await response.text();let json=false;try{JSON.parse(text);json=true}catch{}return{status:response.status,text,contentType:response.headers.get('content-type')?.split(';')[0]??null,json}})()`);
    receipt.lastRendererApi = { stage: receipt.stage, status: result && Number.isInteger(result.status) ? result.status : null,
      contentType: ['application/json', 'text/html', 'text/plain'].includes(result?.contentType) ? result.contentType : 'other',
      bodyIsJson: result?.json === true };
    assert(result && Number.isInteger(result.status), 'Renderer API call failed');
    return new Response(result.status === 204 ? null : result.text, { status: result.status, headers: { 'Content-Type': 'application/json' } });
  };
  checkpoint('packaged identity mode');
  const identity = await rendererFetch('/api/platform-account/session');
  assert.equal(identity.status, 200);
  const { status, deviceAccount } = await identity.json();
  receipt.platformIdentityMode = status;
  if (status === 'disabled') {
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/info`, { headers: { Authorization: 'Bearer invalid-device-fixture' } })).status, 401);
    assert.equal((await rendererFetch('/api/platform-account/commerce')).status, 410);
    assert.deepEqual(fixture.counts(), { authorizations: 0, tokens: 0, authenticatedReads: 0, rejected: 0 });
  } else if (deviceAccount) {
    assert.equal(status, 'signed-out');
    assert.equal((await rendererFetch('/api/info')).status, 401);
    const start = await rendererFetch('/api/platform-account/login', { method: 'POST', body: JSON.stringify({ intent: 'login' }) });
    assert.equal(start.status, 200);
    fixture.approveDevice((await start.json()).userCode);
    await until(async () => {
      const poll = await rendererFetch('/api/platform-account/device/poll', { method: 'POST' });
      return poll.ok && (await poll.json()).status === 'signed-in';
    });
  } else {
    assert.equal(status, 'signed-out');
    assert.equal((await rendererFetch('/api/info')).status, 401);
    const login = await rendererFetch('/api/platform-account/password-login', { method: 'POST', body: JSON.stringify({ username: fixture.username, password: fixture.password }) });
    assert.equal(login.status, 200); assert.equal((await login.json()).status, 'signed-in');
    const selection = await rendererFetch('/api/platform-account/account', { method: 'PUT', body: JSON.stringify({ accountId: fixture.accountId }) });
    assert.equal(selection.status, 200);
  }
  // Page.reload can return while the old document or a second login redirect is still visible.
  checkpoint('authenticated workspace reload');
  const previousDocument = await until(() => evaluateValue(cdp, 'performance.timeOrigin'));
  await cdp.send('Page.reload', {}, { timeoutMs: 10_000 });
  receipt.authenticatedAppMounted = await until(() => evaluateValue(cdp, `Boolean(
    performance.timeOrigin !== ${previousDocument}
    && document.readyState === 'complete'
    && document.querySelector('#root [data-workspace-chat="true"]')
    && !document.querySelector('#initial-loading, #platform-account-gate-title, input[type="password"]')
  )`));
  const sdk = OpenCode.make({ baseUrl: 'http://packaged-runtime.invalid', fetch: async (input, init) => {
    const request = new Request(input, init), url = new URL(request.url);
    const options = { method: request.method };
    if (request.body) options.body = await request.text();
    if (request.headers.has('x-opencode-directory')) options.headers = { 'x-opencode-directory': request.headers.get('x-opencode-directory') };
    return rendererFetch(url.pathname + url.search, options);
  } });
  checkpoint('authenticated engine info readback');
  const info = await sdk.server.info();
  receipt.engineVersionMatches = info.version === receipt.expectedEngineVersion;
  checkpoint('authenticated engine info result');
  assert.equal(info.version, receipt.expectedEngineVersion);
  receipt.engineVersion = info.version;
  checkpoint('authenticated existing session readback');
  const restored = await sdk.session.get({ sessionID: session.id });
  receipt.restoredSession = { titleMatches: restored.title === title, directoryMatches: path.resolve(restored.location.directory) === project };
  checkpoint('authenticated existing session result');
  assert.equal(restored.title, title); assert.equal(path.resolve(restored.location.directory), project);
  checkpoint('authenticated history messages readback');
  const messages = await sdk.message.list({ sessionID: session.id });
  receipt.syntheticHistory = { messagesIsArray: Array.isArray(messages.data), messageCount: Array.isArray(messages.data) ? messages.data.length : null, markerPresent: JSON.stringify(messages.data).includes(note) };
  checkpoint('authenticated history messages result');
  assert(receipt.syntheticHistory.markerPresent);
  receipt.existingSessionAndSyntheticHistoryRead = true; receipt.signedOutBusinessApiRefused = true;
  if (process.platform === 'win32') {
    checkpoint('Windows multiline PowerShell');
    const command = [
      'using namespace System.IO',
      "param($name = '犇马✓')",
      "$ErrorActionPreference = 'Stop'",
      "Write-Output ('console-codepage=' + [Console]::OutputEncoding.CodePage)",
      "Write-Output ('pipeline-default=' + [Path]::GetFileName($name))",
      "[Console]::WriteLine('console-default=犇马✓')",
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
      "[Console]::WriteLine('utf8-output-begin')",
      "$items = @('first-line', '犇马✓')",
      '$items | ForEach-Object { [Console]::WriteLine($_) }',
      'exit 0',
    ].join('\r\n');
    const created = await sdk.shell.create({ command, cwd: project, location: { directory: project }, metadata: { sessionID: session.id } });
    try {
      const shell = await until(async () => { const value = (await sdk.shell.get({ id: created.data.id, location: { directory: project } })).data; return value.status !== 'running' && value; }, 30_000);
      const outputPage = (await sdk.shell.output({ id: shell.id, location: { directory: project }, cursor: 0 })).data;
      const output = outputPage.output;
      // This process runs only the fixed synthetic command above; retain bounded
      // diagnostics so a native shell mismatch is distinguishable from startup.
      receipt.multilinePowerShell = { status: shell.status, exit: shell.exit,
        shell: shell.shell, output: JSON.stringify(outputPage).slice(0, 2048) };
      checkpoint('Windows multiline PowerShell result');
      assert(/powershell|pwsh/i.test(shell.shell)); assert.equal(shell.status, 'exited'); assert.equal(shell.exit, 0);
      assert.equal(shell.command, command, 'Shell history must retain the original command');
      const [defaults, explicit] = output.split('utf8-output-begin\r\n');
      const codePage = Number(defaults.match(/^console-codepage=(\d+)/)?.[1]);
      assert.equal(defaults, 'console-codepage=65001\r\npipeline-default=犇马✓\r\nconsole-default=犇马✓\r\n',
        'PowerShell must emit UTF-8 before the script selects an encoding');
      assert.equal(explicit, 'first-line\r\n犇马✓\r\n', 'Explicit UTF-8 multiline output must round-trip exactly');
      receipt.multilinePowerShell = { status: shell.status, exit: shell.exit,
        defaultConsoleCodePage: codePage, defaultPipelineUnicode: defaults.includes('pipeline-default=犇马✓'),
        defaultConsoleUnicode: defaults.includes('console-default=犇马✓'),
        explicitUtf8Console: true, unicodeOutput: true };
    } finally { await sdk.shell.remove({ id: created.data.id, location: { directory: project } }); }
  }
  if (receipt.platformIdentityMode === 'disabled') {
    receipt.platformFixtureCalls = fixture.counts();
    assert.deepEqual(receipt.platformFixtureCalls, { authorizations: 0, tokens: 0, authenticatedReads: 0, rejected: 0 });
  }
  checkpoint('native quit');
  assert.equal(rendererFailure, false, 'Packaged renderer raised an exception or root error boundary');
  receipt.rendererFatalErrorObserved = false;
  await evaluateValue(cdp, "void window.__OPENCHAMBER_DESKTOP__.quitApp()").catch(() => {});
  await until(() => stopped(appChild), 40_000);
  assert.equal(appChild.exitCode, 0);
  await until(() => new Promise(resolve => { const socket = connect({ host: '127.0.0.1', port }); socket.once('connect', () => { socket.destroy(); resolve(false); }); socket.once('error', () => resolve(true)); socket.setTimeout(1000, () => { socket.destroy(); resolve(false); }); }), 5000);
  receipt.nativeQuit = true; receipt.backendPortClosed = true; receipt.passed = true;
} catch (error) {
  receipt.failedStage = receipt.stage;
  receipt.failure = 'The recorded stage failed';
  receipt.failureName = ['AssertionError', 'Error', 'TypeError', 'SyntaxError', 'TimeoutError', 'AbortError', 'ClientError', 'UnauthorizedError', 'InvalidRequestError', 'SessionNotFoundError', 'LocationNotFoundError'].includes(error?.name) ? error.name : 'OtherError';
  if (receipt.failureName === 'ClientError') {
    receipt.clientErrorReason = ['Transport', 'UnexpectedStatus', 'UnsupportedContentType', 'MalformedResponse'].includes(error.reason) ? error.reason : 'other';
    if (Number.isInteger(error.cause?.status)) receipt.clientErrorStatus = error.cause.status;
  }
  if (['ERR_ASSERTION', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(error?.code)) receipt.failureCode = error.code;
  process.exitCode = 1;
} finally {
  cdp?.close();
  await stop(seedChild).catch(() => { receipt.cleanupFailed = true; process.exitCode = 1; });
  await stop(appChild).catch(() => { receipt.cleanupFailed = true; process.exitCode = 1; });
  await fixture?.stop().catch(() => { receipt.cleanupFailed = true; process.exitCode = 1; });
  if (receipt.cleanupFailed) receipt.passed = false;
  checkpoint(receipt.passed ? 'passed' : 'failed');
}
