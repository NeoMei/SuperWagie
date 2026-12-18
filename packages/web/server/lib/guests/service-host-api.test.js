import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  OPENCHAMBER_HOST_CALLBACK_URL_ENV,
  createServiceHost,
} from '@openchamber/sdk';

import { hostCallbackUrl, stopHostCallbackListener } from './host-callback.js';
import { setGuestConfigurationNote, toPublicGuest } from './catalog.js';
import { guestGrantScope } from './grant-scope.js';
import { setCapabilityGrants, writeExtensionStore } from './persist.js';
import { guestAuthPersistPath, patchGuestAuth } from './auth-store.js';
import {
  beginGuestServiceHost,
  proxyGuestServiceRequest,
  stopAllGuestServices,
} from './service.js';
import { createServiceHostApi, registerServiceHostApi } from './service-host-api.js';

const row = (overrides = {}) => ({
  id: 'desk',
  name: 'Desk',
  enabled: true,
  service: { entry: 'service/main.js', runtime: 'host' },
  capabilityGrants: ['service'],
  ...overrides,
});

const harness = (guest = row(), overrides = {}) => {
  const emitToFrames = vi.fn();
  const setConfigurationNote = vi.fn();
  const guestIdOfToken = (token) => (token === 'live-token' ? 'desk' : null);
  const api = createServiceHostApi({
    listGuests: async () => [guest],
    readSettings: async () => ({ key: 'secret' }),
    readLocale: async () => 'zh-CN',
    emitToFrames,
    setConfigurationNote,
    guestIdOfToken,
    ...overrides,
  });
  const call = (method, input, bearer = 'live-token') => api.serve({ bearer, body: { method, input } });
  return { api, emitToFrames, setConfigurationNote, call };
};

const cleanupCallbacks = [];
const tempDirs = [];

afterEach(async () => {
  while (cleanupCallbacks.length > 0) cleanupCallbacks.pop()?.();
  await stopAllGuestServices();
  await stopHostCallbackListener();
  setGuestConfigurationNote('desk', null);
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('service host calls', () => {
  test('refuses a bearer no running service holds, before the body is read', () => {
    const { api } = harness();
    expect(api.refusal('stale')).toMatchObject({ status: 401, body: { error: { code: 'HANDLE_UNKNOWN' } } });
    expect(api.refusal('live-token')).toBeNull();
  });

  test('the language reaches a service that asked for nothing beyond running', async () => {
    const { call } = harness(row(), { readLocale: async () => 'zh-CN' });
    expect(await call('locale.read', {})).toEqual({ status: 200, body: { result: { locale: 'zh-CN' } } });
  });

  test('settings reach the service, and the card note reaches the card', async () => {
    const { call, setConfigurationNote } = harness();
    expect(await call('settings.read', {})).toEqual({ status: 200, body: { result: { settings: { key: 'secret' } } } });
    expect(await call('status.set', { needsConfiguration: 'Connect a workspace' })).toEqual({ status: 200, body: { result: { saved: true } } });
    expect(setConfigurationNote).toHaveBeenCalledWith('desk', 'Connect a workspace');
  });

  test('bounds how often a service changes its status', async () => {
    const { call, setConfigurationNote } = harness();
    for (let index = 0; index < 30; index += 1) {
      expect((await call('status.set', { needsConfiguration: `note ${index}` })).status).toBe(200);
    }
    expect((await call('status.set', { needsConfiguration: 'one more' })).status).toBe(429);
    expect(setConfigurationNote).toHaveBeenCalledTimes(30);
  });

  test('refuses every call of a paused extension, whatever the running process holds', async () => {
    const { call, emitToFrames } = harness(row({ enabled: false }));
    expect(await call('panels.emit', { topic: 'sync' })).toMatchObject({ status: 403, body: { error: { code: 'DISABLED' } } });
    expect(emitToFrames).not.toHaveBeenCalled();
  });

  test('refuses an extension whose approval no longer covers what it asks for', async () => {
    const { call, emitToFrames } = harness(row({ capabilityGrants: [] }));
    expect(await call('panels.emit', { topic: 'sync' })).toMatchObject({ status: 403, body: { error: { code: 'DISABLED' } } });
    expect(emitToFrames).not.toHaveBeenCalled();
  });

  test('a call that does not parse never runs', async () => {
    const { call, emitToFrames } = harness();
    expect(await call('panels.emit', { topic: '' })).toMatchObject({ status: 400 });
    expect(await call('locale.read', { extra: true })).toMatchObject({ status: 400 });
    expect(await call('unknown.call', {})).toMatchObject({ status: 400 });
    expect(emitToFrames).not.toHaveBeenCalled();
  });

  test('panel events past the rate are refused and do not reach the frames', async () => {
    let at = 0;
    const { call, emitToFrames } = harness(row(), { now: () => at });
    const answers = [];
    for (let index = 0; index < 32; index += 1) answers.push(await call('panels.emit', { topic: 't', data: index }));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(30);
    expect(answers.at(-1)).toMatchObject({ status: 429 });
    expect(emitToFrames).toHaveBeenCalledTimes(30);
    at = 1_000;
    expect(await call('panels.emit', { topic: 't' })).toMatchObject({ status: 200 });
  });

  test('a panel event over the size is refused', async () => {
    const { call, emitToFrames } = harness();
    expect(await call('panels.emit', { topic: 't', data: 'x'.repeat(70_000) })).toMatchObject({ status: 413 });
    expect(emitToFrames).not.toHaveBeenCalled();
  });

  test('bounds the characters a service sends its panels each second', async () => {
    const { call, emitToFrames } = harness();
    const answers = [];
    for (let index = 0; index < 5; index += 1) answers.push(await call('panels.emit', { topic: 't', data: 'x'.repeat(60_000) }));
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 429]);
    expect(emitToFrames).toHaveBeenCalledTimes(4);
  });

  test('end-to-end host callback serves createServiceHost over loopback and broadcasts events', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-service-host-'));
    tempDirs.push(dir);
    const dataDir = path.join(dir, 'data');
    const persistPath = path.join(dataDir, 'extensions.json');
    const packageRoot = path.join(dir, 'desk');
    await fs.mkdir(path.join(packageRoot, 'panel'), { recursive: true });
    await fs.mkdir(path.join(packageRoot, 'service'), { recursive: true });
    await fs.writeFile(path.join(packageRoot, 'panel/index.html'), '<script src="main.js"></script>');
    await fs.writeFile(path.join(packageRoot, 'panel/main.js'), '');
    await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
      name: 'desk',
      version: '1.0.0',
      type: 'module',
      openchamber: {
        apiVersion: 1,
        contributes: {
          panel: { id: 'desk', name: 'Desk', icon: 'puzzle', entry: 'panel/index.html' },
          service: { runtime: 'host', entry: 'service/main.js' },
        },
      },
    }));
    await fs.writeFile(path.join(packageRoot, 'service/main.js'), `
import http from 'node:http';
const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
http.createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401).end(); return; }
  if (req.url === '/health') { res.writeHead(200).end('ok'); return; }
  if (req.url === '/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ token, callbackUrl: process.env.OPENCHAMBER_HOST_CALLBACK_URL }));
    return;
  }
  res.writeHead(404).end();
}).listen(port, '127.0.0.1');
`);
    await writeExtensionStore(persistPath, {
      paths: [packageRoot],
      sources: {},
      capabilityGrants: {},
    });
    await setCapabilityGrants(
      'desk',
      persistPath,
      ['service'],
      guestGrantScope({ service: { runtime: 'host', entry: 'service/main.js' } }),
    );
    await patchGuestAuth('desk', { settings: { workspace: 'acme' } }, guestAuthPersistPath(dataDir));

    const events = [];
    beginGuestServiceHost({ readSettings: async () => ({ locale: 'zh-CN' }) });
    cleanupCallbacks.push(registerServiceHostApi({ dataDir, broadcast: (event) => events.push(event) }));

    const info = JSON.parse((await proxyGuestServiceRequest({
      guestId: 'desk',
      packageRoot,
      service: { entry: 'service/main.js' },
      granted: ['service'],
      persistPath,
      method: 'GET',
      path: '/token',
    })).body);

    expect(info.callbackUrl).toBe(await hostCallbackUrl());
    const client = createServiceHost({
      env: {
        [OPENCHAMBER_HOST_CALLBACK_URL_ENV]: info.callbackUrl,
        OPENCHAMBER_SERVICE_TOKEN: info.token,
      },
    });
    expect(await client.readLocale?.()).toBe('zh-CN');
    expect(await client.readSettings()).toEqual({ workspace: 'acme' });
    expect(await client.emit('refresh', { seq: 1 })).toEqual({ delivered: true });
    expect(await client.needsConfiguration('Configure token')).toEqual({ saved: true });
    expect(events).toEqual([
      { type: 'openchamber:guest-service-event', properties: { guestId: 'desk', topic: 'refresh', data: { seq: 1 } } },
      { type: 'openchamber:guests-changed', properties: {} },
    ]);
    expect(toPublicGuest({ id: 'desk', name: 'Desk', icon: 'puzzle', source: 'local', capabilityGrants: ['service'] }).needsConfiguration).toBe('Configure token');
  });
});

describe('service notifications.send', () => {
  const notifying = (overrides = {}) => row({
    capabilities: ['notify'],
    capabilityGrants: ['service', 'notify'],
    notifyEnabled: true,
    ...overrides,
  });

  test('requires the notify grant and delegates with a live bearer recheck', async () => {
    const send = vi.fn(async (_guestId, _input, options) => {
      if (!(await options?.verifyActive?.())) return { ok: false, status: 401, code: 'HANDLE_UNKNOWN', message: 'This service is no longer running.' };
      return { ok: true, result: { delivered: true } };
    });
    const withoutGrant = harness(notifying({ capabilities: [], capabilityGrants: ['service'] }), { notify: { send } });
    expect(await withoutGrant.call('notifications.send', { title: 'Reset soon' }))
      .toMatchObject({ status: 403, body: { error: { code: 'NOT_GRANTED' } } });
    expect(send).not.toHaveBeenCalled();

    let alive = true;
    const withGrant = harness(notifying(), {
      notify: { send },
      guestIdOfToken: (token) => (alive && token === 'live-token' ? 'desk' : null),
    });
    expect(await withGrant.call('notifications.send', { title: 'Reset in 24h', body: '12% left', tag: 'codex-reset' }))
      .toEqual({ status: 200, body: { result: { delivered: true } } });

    send.mockImplementationOnce(async (_guestId, _input, options) => {
      alive = false;
      if (!(await options?.verifyActive?.())) return { ok: false, status: 401, code: 'HANDLE_UNKNOWN', message: 'This service is no longer running.' };
      return { ok: true, result: { delivered: true } };
    });
    expect(await withGrant.call('notifications.send', { title: 'Late notice' }))
      .toMatchObject({ status: 401, body: { error: { code: 'HANDLE_UNKNOWN' } } });
  });
});
