import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as runtimeConfig from './packaged-runtime-config.mjs';
const { RUNTIME_CONFIG_SCRIPT, RUNTIME_CONFIG_SCRIPT_PATHNAME, createRuntimeConfigGate, injectRuntimeConfig, isRuntimeConfigFrame, windowCredentials } = runtimeConfig;

const HTML = '<html><head><script type="module" src="/assets/main.js"></script></head><body><div id="initial-loading"></div><script>late()</script></body></html>';

describe('packaged runtime config injection', () => {
  it('asks for the values before every other head script', () => {
    assert.equal(typeof RUNTIME_CONFIG_SCRIPT, 'string');
    const html = injectRuntimeConfig(HTML, { pending: false });
    assert.ok(html.startsWith(`<html><head><script>${RUNTIME_CONFIG_SCRIPT}</script><script type="module"`));
    assert.ok(!html.includes(RUNTIME_CONFIG_SCRIPT_PATHNAME));
  });

  it('ends a pending document with the blocking script, after its loading screen and own scripts', () => {
    const html = injectRuntimeConfig(HTML, { pending: true });
    const tag = `<script src="${RUNTIME_CONFIG_SCRIPT_PATHNAME}"></script>`;
    assert.ok(html.endsWith(`<script>late()</script>${tag}</body></html>`));
    assert.ok(html.indexOf('initial-loading') < html.indexOf(tag));
    // A classic script without async/defer, so parsing (and therefore module execution) waits for it.
    assert.ok(!/async|defer|type=/.test(tag));
  });

  it('appends the blocking script to a document without a body end tag', () => {
    const html = injectRuntimeConfig('<p>x</p>', { pending: true });
    assert.equal(html, `<p>x</p><script src="${RUNTIME_CONFIG_SCRIPT_PATHNAME}"></script>`);
  });
});

describe('runtime config response confidentiality', () => {
  it('keeps runtime values out of served HTML and JavaScript', () => {
    const values = ['http://127.0.0.1:41111', 'https://remote.example/private', 'fixture-client-secret'];
    // Legacy callers must not be able to put connection values back in the response.
    const scriptBody = `window.values=${JSON.stringify(values)};`;
    for (const pending of [false, true]) {
      const html = injectRuntimeConfig(HTML, { pending, scriptBody });
      for (const value of values) assert.ok(!html.includes(value));
    }
    assert.equal(typeof RUNTIME_CONFIG_SCRIPT, 'string');
    for (const value of values) assert.ok(!RUNTIME_CONFIG_SCRIPT.includes(value));
  });
});

describe('runtime config script', () => {
  const VALUES = { localOrigin: 'http://127.0.0.1:1', apiBaseUrl: 'http://127.0.0.1:2', clientToken: 'value' };
  const run = (globals) => {
    const window = { ...globals };
    assert.equal(typeof RUNTIME_CONFIG_SCRIPT, 'string', 'the served script must be static');
    vm.runInNewContext(RUNTIME_CONFIG_SCRIPT, { window });
    return window;
  };

  it('keeps a tokenless window isolated from the main runtime', () => {
    for (const clientToken of [null, '', undefined]) {
      const config = { apiBaseUrl: 'https://other.example', clientToken };
      const window = run({ __OPENCHAMBER_READ_RUNTIME_CONFIG__: () => ({ ...config, ...windowCredentials(config, VALUES) }) });
      assert.equal(window.__OPENCHAMBER_CLIENT_TOKEN__, undefined);
      assert.equal(window.__OPENCHAMBER_RUNTIME_HEADERS__, undefined);
    }
    assert.equal(windowCredentials({ clientToken: null }, VALUES).clientToken, '');
    assert.equal(windowCredentials({ clientToken: '' }, VALUES).clientToken, '');
    assert.equal(windowCredentials({ clientToken: undefined }, VALUES).clientToken, VALUES.clientToken);
    assert.equal(windowCredentials({}, VALUES).clientToken, VALUES.clientToken);
    assert.equal(windowCredentials({ apiBaseUrl: 'https://other.example', clientToken: 'other' }, VALUES).clientToken, 'other');
  });

  it('sets what the bridge returns', () => {
    const window = run({ __OPENCHAMBER_READ_RUNTIME_CONFIG__: () => VALUES });
    assert.equal(window.__OPENCHAMBER_LOCAL_ORIGIN__, VALUES.localOrigin);
    assert.equal(window.__OPENCHAMBER_API_BASE_URL__, VALUES.apiBaseUrl);
    assert.equal(window.__OPENCHAMBER_CLIENT_TOKEN__, VALUES.clientToken);
  });

  it('keeps the values the preload exposed for this window', () => {
    const window = run({
      __OPENCHAMBER_READ_RUNTIME_CONFIG__: () => VALUES,
      __OPENCHAMBER_LOCAL_ORIGIN__: 'http://other-local',
      __OPENCHAMBER_API_BASE_URL__: 'http://other-host',
      __OPENCHAMBER_CLIENT_TOKEN__: 'other-value',
    });
    assert.equal(window.__OPENCHAMBER_LOCAL_ORIGIN__, 'http://other-local');
    assert.equal(window.__OPENCHAMBER_API_BASE_URL__, 'http://other-host');
    assert.equal(window.__OPENCHAMBER_CLIENT_TOKEN__, 'other-value');
  });

  it('leaves the token unset when there is none', () => {
    const window = run({ __OPENCHAMBER_READ_RUNTIME_CONFIG__: () => ({ ...VALUES, clientToken: '' }) });
    assert.equal(window.__OPENCHAMBER_CLIENT_TOKEN__, undefined);
  });

  it('sets nothing in a frame without the bridge, or when main refuses', () => {
    assert.deepEqual(run({}), {});
    assert.equal(run({ __OPENCHAMBER_READ_RUNTIME_CONFIG__: () => null }).__OPENCHAMBER_API_BASE_URL__, undefined);
  });
});

describe('runtime config frame check', () => {
  it('accepts only the top frame of the packaged application', () => {
    assert.equal(isRuntimeConfigFrame({ parent: null, origin: 'openchamber-ui://app' }), true);
    assert.equal(isRuntimeConfigFrame({ parent: {}, origin: 'openchamber-ui://app' }), false);
    assert.equal(isRuntimeConfigFrame({ parent: {}, origin: 'null' }), false);
    assert.equal(isRuntimeConfigFrame({ parent: null, origin: 'http://127.0.0.1:3000' }), false);
    assert.equal(isRuntimeConfigFrame({ parent: null, origin: 'null' }), false);
    assert.equal(isRuntimeConfigFrame(null), false);
    assert.equal(isRuntimeConfigFrame(undefined), false);
    assert.equal(isRuntimeConfigFrame({ parent: null, origin: 'openchamber-ui://app.evil' }), false);
  });

  it('refuses a frame that is already gone', () => {
    const gone = { get parent() { throw new Error('Render frame was disposed'); } };
    assert.equal(isRuntimeConfigFrame(gone), false);
  });
});

describe('runtime config gate', () => {
  it('is open until held', async () => {
    const gate = createRuntimeConfigGate();
    assert.equal(gate.isHeld(), false);
    await gate.whenReleased();
  });

  it('holds waiters until released, then opens for later requests', async () => {
    const gate = createRuntimeConfigGate();
    gate.hold();
    gate.hold();
    assert.equal(gate.isHeld(), true);
    let released = false;
    const waiter = gate.whenReleased().then(() => { released = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(released, false);
    gate.release();
    await waiter;
    assert.equal(released, true);
    assert.equal(gate.isHeld(), false);
    await gate.whenReleased();
  });

  it('tolerates a release without a hold', () => {
    const gate = createRuntimeConfigGate();
    gate.release();
    assert.equal(gate.isHeld(), false);
  });
});
