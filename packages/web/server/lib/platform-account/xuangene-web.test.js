import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDeviceAccountRuntime } from './device-runtime.js';
import { registerDeviceAccountRoutes } from './device-routes.js';
import {
  XUANGENE_WEB_DEFAULT_ORIGIN,
  isTrustedXuangeneWebOrigin,
  resolveTrustedXuangeneWebOrigin,
  resolveXuangeneCliOrigin,
  resolveXuangeneWebOrigin,
  sanitizeXuangeneReturnTo,
} from './xuangene-web-origin.js';

const owner = { type: 'client', token: 'fixture-device-owner' };
const handoffCode = 'h'.repeat(43);

const createRuntimeFixture = async ({ env = {}, authorityHandlers = {} } = {}) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'xuangene-web-test-'));
  let clock = Date.now();
  const expiresAt = new Date(clock + 900_000).toISOString();
  const forwardBearers = [];
  const authority = async (url, init) => {
    const custom = authorityHandlers[url.pathname];
    if (custom) return custom(url, init);
    if (url.pathname === '/api/device/start') {
      return Response.json({
        deviceCode: 'fixture-device-code',
        userCode: 'ABCD1234',
        interval: 1,
        expiresIn: 300,
        verificationUrl: 'http://127.0.0.1:8080/device/verify/12345678-1234-4567-89ab-123456789abc',
      });
    }
    if (url.pathname === '/api/device/token') {
      return Response.json({ accessToken: 'fixture-platform-access-token', expiresAt });
    }
    if (url.pathname === '/api/device/session') {
      return Response.json({
        user: { id: 'actor', name: 'User', email: '' },
        accountId: 'payer',
        expiresAt,
      });
    }
    if (url.pathname === '/api/auth/unihub/seamless/device-handoff') {
      const body = JSON.parse(init.body);
      forwardBearers.push({ origin: url.origin, path: url.pathname, accessToken: body.accessToken });
      return Response.json({ status: 'ready', handoffCode, expiresIn: 30 });
    }
    throw new Error(`Unexpected fixture request: ${url.pathname}`);
  };
  const runtime = createDeviceAccountRuntime({
    dataDir,
    env: {
      OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:8080',
      OPENCHAMBER_UNIHUB_APP_ID: '12345678-1234-4567-89ab-123456789abc',
      ...env,
    },
    now: () => clock,
    fetchImpl: authority,
  });
  await runtime.begin(owner, 'register');
  clock += 1500;
  await runtime.poll(owner);
  return { dataDir, runtime, forwardBearers, authority };
};

describe('Xuangene web origin resolution', () => {
  let tempDirs = [];
  beforeEach(() => { tempDirs = []; });
  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const withConfig = async (config) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'xuangene-config-test-'));
    tempDirs.push(root);
    await writeFile(path.join(root, 'config.json'), JSON.stringify(config), 'utf8');
    return { XUANGENE_TASK_CONFIG_ROOT: root };
  };

  it('allows the fixed origins, loopback HTTP any port, and env additions only', () => {
    for (const origin of [
      'https://www.xuangene.com',
      'https://xuangene.quukk.com',
      'http://113.249.120.24:3001',
      'http://192.168.3.14:3000',
      'http://127.0.0.1:3000',
      'http://localhost:4312',
      'http://[::1]:5173',
    ]) {
      expect(isTrustedXuangeneWebOrigin(origin, {})).toBe(true);
    }
    for (const origin of [
      'https://www.xuangene.com.evil.test',
      'https://user@www.xuangene.com',
      'http://192.168.3.14:3001',
      'http://127.0.0.1.evil.test:3000',
      'http://evil.example.com',
    ]) {
      expect(isTrustedXuangeneWebOrigin(origin, {})).toBe(false);
    }
    expect(resolveTrustedXuangeneWebOrigin('https://www.xuangene.com/', {})).toBe('https://www.xuangene.com');
    expect(isTrustedXuangeneWebOrigin('https://dev.xuangene.test', {
      OPENCHAMBER_XUANGENE_WEB_ORIGINS: 'https://dev.xuangene.test',
    })).toBe(true);
    expect(resolveTrustedXuangeneWebOrigin('https://dev.xuangene.test', {
      OPENCHAMBER_XUANGENE_WEB_ORIGIN: 'https://dev.xuangene.test',
    })).toBe('https://dev.xuangene.test');
    expect(resolveTrustedXuangeneWebOrigin('https://not-trusted.test', {})).toBeNull();
  });

  it('prefers explicit env over the installed CLI config', async () => {
    const configEnv = await withConfig({ app_url: 'http://192.168.3.14:3000' });
    const origin = await resolveXuangeneWebOrigin({
      env: { ...configEnv, OPENCHAMBER_XUANGENE_WEB_ORIGIN: 'https://xuangene.quukk.com' },
      readFile: async () => { throw new Error('should not read config when env is set'); },
    });
    expect(origin).toBe('https://xuangene.quukk.com');
  });

  it('rejects a malformed explicit env origin', async () => {
    await expect(resolveXuangeneWebOrigin({
      env: { OPENCHAMBER_XUANGENE_WEB_ORIGIN: 'https://www.xuangene.com/path' },
      readFile: async () => '',
    })).rejects.toThrow('Invalid OPENCHAMBER_XUANGENE_WEB_ORIGIN');
  });

  it('reads app_url from the CLI config without touching its token', async () => {
    const configEnv = await withConfig({
      server_url: 'http://192.168.3.14:8080',
      app_url: 'http://192.168.3.14:3000',
      token: 'must-not-leak',
    });
    let probed = false;
    const origin = await resolveXuangeneWebOrigin({
      env: configEnv,
      readFile: async (file) => {
        expect(file.endsWith(path.join('.xuangene', 'config.json')) || file.includes('config.json')).toBe(true);
        return JSON.stringify({
          server_url: 'http://192.168.3.14:8080',
          app_url: 'http://192.168.3.14:3000',
          token: 'must-not-leak',
        });
      },
      fetchImpl: async () => { probed = true; throw new Error('unexpected'); },
    });
    expect(origin).toBe('http://192.168.3.14:3000');
    expect(probed).toBe(false);
    expect(configEnv.XUANGENE_TASK_CONFIG_ROOT).toBeTruthy();
  });

  it('uses server_url /api/config daemon_app_url and ignores the API port as a web origin', async () => {
    const seen = [];
    const origin = await resolveXuangeneWebOrigin({
      env: { OPENCHAMBER_XUANGENE_WEB_ORIGINS: 'https://app.xuangene.test' },
      readFile: async () => JSON.stringify({ server_url: 'http://192.168.3.14:8080' }),
      fetchImpl: async (url, init) => {
        seen.push({ url: String(url), redirect: init.redirect });
        return Response.json({ daemon_app_url: 'https://app.xuangene.test', daemon_server_url: 'http://192.168.3.14:8080' });
      },
    });
    expect(origin).toBe('https://app.xuangene.test');
    expect(seen).toEqual([{ url: 'http://192.168.3.14:8080/api/config', redirect: 'error' }]);
  });

  it('rejects an untrusted discovered daemon_app_url and never falls back to the API server port', async () => {
    const origin = await resolveXuangeneWebOrigin({
      env: {},
      readFile: async () => JSON.stringify({ server_url: 'http://192.168.3.14:8080' }),
      fetchImpl: async () => Response.json({ daemon_app_url: 'http://192.168.3.14:8080' }),
    });
    expect(origin).toBe(XUANGENE_WEB_DEFAULT_ORIGIN);
  });

  it('uses an https server_url same-origin candidate only after trust checks and probe failure', async () => {
    expect(await resolveXuangeneWebOrigin({
      env: {},
      readFile: async () => JSON.stringify({ server_url: 'https://xuangene.quukk.com' }),
      fetchImpl: async () => { throw new Error('offline'); },
    })).toBe('https://xuangene.quukk.com');
    expect(await resolveXuangeneWebOrigin({
      env: {},
      readFile: async () => JSON.stringify({ server_url: 'https://untrusted.example.test' }),
      fetchImpl: async () => { throw new Error('offline'); },
    })).toBe(XUANGENE_WEB_DEFAULT_ORIGIN);
  });

  it('falls back to the default when the config is missing or malformed', async () => {
    expect(await resolveXuangeneWebOrigin({ env: {}, readFile: async () => { throw new Error('ENOENT'); } }))
      .toBe(XUANGENE_WEB_DEFAULT_ORIGIN);
    expect(await resolveXuangeneWebOrigin({ env: {}, readFile: async () => '{not json' }))
      .toBe(XUANGENE_WEB_DEFAULT_ORIGIN);
  });

  it('prefers the CLI config server_url as the handoff target even when not a web allowlist origin', async () => {
    const origin = await resolveXuangeneCliOrigin({
      env: {},
      homedir: '/nonexistent-home',
      readFile: async () => JSON.stringify({
        server_url: 'http://192.168.3.14:8080/',
        app_url: 'http://192.168.3.14:3000',
        token: 'must-not-leak',
      }),
      fetchImpl: async () => { throw new Error('must not probe'); },
    });
    expect(origin).toBe('http://192.168.3.14:8080');
  });

  it('rejects a malformed CLI config server_url instead of handing off elsewhere', async () => {
    for (const server_url of [
      'https://user@xuangene.test',
      'http://192.168.3.14:8080/api',
      'http://192.168.3.14:8080/?x=1',
      'ftp://192.168.3.14:8080',
      42,
    ]) {
      await expect(resolveXuangeneCliOrigin({
        env: {},
        readFile: async () => JSON.stringify({ server_url }),
        fetchImpl: async () => { throw new Error('must not probe'); },
      })).rejects.toThrow('Invalid Xuangene CLI server_url');
    }
  });

  it('falls back to the trusted web origin when config has no server_url', async () => {
    expect(await resolveXuangeneCliOrigin({
      env: {},
      readFile: async () => { throw new Error('ENOENT'); },
      fetchImpl: async () => { throw new Error('must not probe'); },
    })).toBe(XUANGENE_WEB_DEFAULT_ORIGIN);
    expect(await resolveXuangeneCliOrigin({
      env: {},
      readFile: async () => JSON.stringify({ app_url: 'http://192.168.3.14:3000' }),
      fetchImpl: async () => { throw new Error('must not probe'); },
    })).toBe('http://192.168.3.14:3000');
  });

  it('sanitizes returnTo to the same root-relative target', () => {
    const origin = 'https://www.xuangene.com';
    expect(sanitizeXuangeneReturnTo(undefined, origin)).toBe('/login');
    expect(sanitizeXuangeneReturnTo('', origin)).toBe('/login');
    expect(sanitizeXuangeneReturnTo('/wf/run/1?tab=2#node', origin)).toBe('/wf/run/1?tab=2#node');
    for (const unsafe of [
      '//evil.test/wf/1',
      '/\\evil.test/wf/1',
      'https://evil.test/wf/1',
      '/api/kf/cli/install.sh',
      '/unihub',
      '/unihub?x=1',
      '/UNIHUB?x=1',
      '/wf/\u0000x',
    ]) {
      expect(sanitizeXuangeneReturnTo(unsafe, origin)).toBe('/login');
    }
  });
});

describe('Xuangene web handoff route', () => {
  let fixtures = [];
  beforeEach(() => { fixtures = []; });
  afterEach(async () => {
    await Promise.all(fixtures.map((fixture) => rm(fixture.dataDir, { recursive: true, force: true })));
  });

  const createApp = async (options = {}) => {
    const fixture = await createRuntimeFixture(options);
    fixtures.push(fixture);
    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime: fixture.runtime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });
    return { ...fixture, app };
  };

  it('reports the resolved origin from the config endpoint', async () => {
    const configRoot = await mkdtemp(path.join(os.tmpdir(), 'xuangene-route-config-'));
    fixtures.push({ dataDir: configRoot });
    await writeFile(path.join(configRoot, 'config.json'), JSON.stringify({ app_url: 'http://192.168.3.14:3000' }), 'utf8');
    const { app } = await createApp({ env: { XUANGENE_TASK_CONFIG_ROOT: configRoot } });
    const response = await request(app).get('/api/platform-account/xuangene/web-origin').expect(200);
    expect(response.body).toEqual({ origin: 'http://192.168.3.14:3000' });
  });

  it('forwards the access token only to a trusted origin and returns a handoff URL', async () => {
    const { app, forwardBearers } = await createApp({ env: { OPENCHAMBER_XUANGENE_WEB_ORIGIN: XUANGENE_WEB_DEFAULT_ORIGIN } });
    const response = await request(app)
      .post('/api/platform-account/xuangene/web-handoff')
      .send({ origin: 'http://192.168.3.14:3000', returnTo: '/wf/run/1?tab=2' })
      .expect(200);
    expect(response.body).toEqual({
      status: 'handoff',
      centralUserId: 'actor',
      origin: 'http://192.168.3.14:3000',
      url: `http://192.168.3.14:3000/unihub?seamless_handoff=${handoffCode}&returnTo=${encodeURIComponent('/wf/run/1?tab=2')}`,
    });
    expect(forwardBearers).toEqual([{
      origin: 'http://192.168.3.14:3000',
      path: '/api/auth/unihub/seamless/device-handoff',
      accessToken: 'fixture-platform-access-token',
    }]);
  });

  it('auto-resolves the origin when the request omits it and sanitizes unsafe returnTo', async () => {
    const configRoot = await mkdtemp(path.join(os.tmpdir(), 'xuangene-route-config-'));
    fixtures.push({ dataDir: configRoot });
    await writeFile(path.join(configRoot, 'config.json'), JSON.stringify({
      server_url: 'http://192.168.3.14:8080',
      app_url: 'http://192.168.3.14:3000',
    }), 'utf8');
    const { app, forwardBearers } = await createApp({ env: { XUANGENE_TASK_CONFIG_ROOT: configRoot } });
    const response = await request(app)
      .post('/api/platform-account/xuangene/web-handoff')
      .send({ returnTo: '//evil.test/steal' })
      .expect(200);
    expect(response.body).toEqual({
      status: 'handoff',
      centralUserId: 'actor',
      origin: 'http://192.168.3.14:3000',
      url: `http://192.168.3.14:3000/unihub?seamless_handoff=${handoffCode}&returnTo=%2Flogin`,
    });
    expect(forwardBearers[0].origin).toBe('http://192.168.3.14:3000');
  });

  it('rejects untrusted requested origins without forwarding the token', async () => {
    const { app, forwardBearers } = await createApp({ env: { OPENCHAMBER_XUANGENE_WEB_ORIGIN: XUANGENE_WEB_DEFAULT_ORIGIN } });
    for (const origin of [
      'https://www.xuangene.com.evil.test',
      'http://192.168.3.14:8080',
      'http://192.168.3.14:3001',
      'https://evil.test',
    ]) {
      await request(app)
        .post('/api/platform-account/xuangene/web-handoff')
        .send({ origin })
        .expect(400, { error: 'invalid_xuangene_origin' });
    }
    expect(forwardBearers).toHaveLength(0);
  });

  it('falls back to the direct login URL when the platform handoff endpoint fails', async () => {
    const { app, forwardBearers } = await createApp({
      env: { OPENCHAMBER_XUANGENE_WEB_ORIGIN: XUANGENE_WEB_DEFAULT_ORIGIN },
      authorityHandlers: {
        '/api/auth/unihub/seamless/device-handoff': async () => Response.json({ message: 'Not Found' }, { status: 404 }),
      },
    });
    const response = await request(app)
      .post('/api/platform-account/xuangene/web-handoff')
      .send({ origin: 'https://www.xuangene.com', returnTo: '/wf/1' })
      .expect(200);
    expect(response.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      origin: 'https://www.xuangene.com',
      url: 'https://www.xuangene.com/wf/1',
    });
    expect(forwardBearers).toHaveLength(0);
  });

  it('returns a signed-out direct URL without calling the platform when no session exists', async () => {
    const { app, forwardBearers } = await createApp({ env: { OPENCHAMBER_XUANGENE_WEB_ORIGIN: XUANGENE_WEB_DEFAULT_ORIGIN } });
    const otherRuntime = createDeviceAccountRuntime({
      dataDir: await mkdtemp(path.join(os.tmpdir(), 'xuangene-signed-out-')),
      env: {
        OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:8080',
        OPENCHAMBER_UNIHUB_APP_ID: '12345678-1234-4567-89ab-123456789abc',
        OPENCHAMBER_XUANGENE_WEB_ORIGIN: XUANGENE_WEB_DEFAULT_ORIGIN,
      },
      fetchImpl: async () => { throw new Error('should not fetch'); },
    });
    const signedOutApp = express();
    registerDeviceAccountRoutes(signedOutApp, {
      runtime: otherRuntime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });
    const response = await request(signedOutApp)
      .post('/api/platform-account/xuangene/web-handoff')
      .send({ origin: 'https://www.xuangene.com' })
      .expect(200);
    expect(response.body).toEqual({
      status: 'signed-out',
      centralUserId: null,
      origin: 'https://www.xuangene.com',
      url: 'https://www.xuangene.com/login',
    });
    expect(forwardBearers).toHaveLength(0);
    // Keep the primary app fixture referenced so its cleanup hook owns the temp dir.
    expect(app).toBeTruthy();
  });

  it('returns the CLI identity with the same resolved server URL and issues a code without a handoff URL', async () => {
    const configRoot = await mkdtemp(path.join(os.tmpdir(), 'xuangene-cli-config-'));
    fixtures.push({ dataDir: configRoot });
    await writeFile(path.join(configRoot, 'config.json'), JSON.stringify({
      server_url: 'http://192.168.3.14:8080/',
      token: 'must-not-leak',
    }), 'utf8');
    const { runtime, forwardBearers } = await createRuntimeFixture({ env: { XUANGENE_TASK_CONFIG_ROOT: configRoot } });

    expect(await runtime.xuangeneCliIdentity(owner)).toEqual({
      status: 'signed-in',
      centralUserId: 'actor',
      serverUrl: 'http://192.168.3.14:8080',
    });
    expect(forwardBearers).toHaveLength(0);
    expect(await runtime.xuangeneCliHandoff(owner)).toEqual({
      status: 'handoff',
      centralUserId: 'actor',
      origin: 'http://192.168.3.14:8080',
      handoffCode,
    });
    expect(forwardBearers).toEqual([{
      origin: 'http://192.168.3.14:8080',
      path: '/api/auth/unihub/seamless/device-handoff',
      accessToken: 'fixture-platform-access-token',
    }]);
  });

  it('reports signed-out for the CLI handoff without a platform session and refuses an invalid server_url', async () => {
    const signedOutDir = await mkdtemp(path.join(os.tmpdir(), 'xuangene-cli-signed-out-'));
    fixtures.push({ dataDir: signedOutDir });
    const signedOut = createDeviceAccountRuntime({
      dataDir: signedOutDir,
      env: { OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:8080', OPENCHAMBER_UNIHUB_APP_ID: '12345678-1234-4567-89ab-123456789abc' },
      fetchImpl: async () => { throw new Error('should not fetch'); },
    });
    expect(await signedOut.xuangeneCliIdentity(owner)).toEqual({ status: 'signed-out' });
    expect(await signedOut.xuangeneCliHandoff(owner)).toEqual({ status: 'signed-out' });

    const badConfig = await mkdtemp(path.join(os.tmpdir(), 'xuangene-cli-bad-config-'));
    fixtures.push({ dataDir: badConfig });
    await writeFile(path.join(badConfig, 'config.json'), JSON.stringify({ server_url: 'http://192.168.3.14:8080/api' }), 'utf8');
    const { runtime, forwardBearers } = await createRuntimeFixture({ env: { XUANGENE_TASK_CONFIG_ROOT: badConfig } });
    await expect(runtime.xuangeneCliIdentity(owner)).rejects.toThrow('Invalid Xuangene CLI server_url');
    expect(await runtime.xuangeneCliHandoff(owner)).toEqual({ status: 'unavailable' });
    expect(forwardBearers).toHaveLength(0);
  });

  it('returns unavailable when the handoff endpoint fails', async () => {
    const configRoot = await mkdtemp(path.join(os.tmpdir(), 'xuangene-cli-unavailable-'));
    fixtures.push({ dataDir: configRoot });
    await writeFile(path.join(configRoot, 'config.json'), JSON.stringify({ server_url: 'http://192.168.3.14:8080' }), 'utf8');
    const { runtime, forwardBearers } = await createRuntimeFixture({
      env: { XUANGENE_TASK_CONFIG_ROOT: configRoot },
      authorityHandlers: {
        '/api/auth/unihub/seamless/device-handoff': async () => Response.json({ message: 'nope' }, { status: 503 }),
      },
    });
    expect(await runtime.xuangeneCliHandoff(owner)).toEqual({ status: 'unavailable' });
    expect(forwardBearers).toHaveLength(0);
  });
});
