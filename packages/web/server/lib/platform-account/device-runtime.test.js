import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDeviceAccountRuntime } from './device-runtime.js';
import { isDeviceAccountEnabled } from './service-mode.js';

const owner = { type: 'client', token: 'fixture-device-owner' };
const other = { type: 'client', token: 'fixture-device-other' };
const env = { OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:8080' };

describe('UniHub device runtime', () => {
  let dataDir, clock, revoked, calls, authority, runtime, grant, session, finishToken;
  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'unihub-account-test-'));
    clock = Date.now();
    revoked = false;
    finishToken = null;
    calls = [];
    const expiresAt = new Date(clock + 900000).toISOString();
    grant = { accessToken: 'fixture-device-issued-token', expiresAt };
    session = { user: { id: 'actor', name: 'User', email: '' }, accountId: 'payer', expiresAt };
    authority = async (url, init) => {
      calls.push(url.pathname);
      if (url.pathname.endsWith('/start')) return Response.json({
        deviceCode: 'fixture-device-code-never-in-renderer', userCode: 'ABCD1234', interval: 1, expiresIn: 300,
        verificationUrl: env.OPENCHAMBER_UNIHUB_API_URL + '/device/verify/12345678-1234-4567-89ab-123456789abc',
      });
      if (url.pathname.endsWith('/token')) {
        if (finishToken) await finishToken;
        return Response.json(grant);
      }
      expect(init.headers.Authorization).toBe('Bearer ' + grant.accessToken);
      if (revoked) return Response.json({ error: 'login_required' }, { status: 401 });
      if (url.pathname.endsWith('/logout')) { revoked = true; return new Response(null, { status: 204 }); }
      return Response.json(session);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
  });
  afterEach(() => rm(dataDir, { recursive: true, force: true }));

  it('defaults desktop to device login and retains explicit host modes', () => {
    expect(isDeviceAccountEnabled({ OPENCHAMBER_RUNTIME: 'desktop' })).toBe(true);
    expect(isDeviceAccountEnabled({ OPENCHAMBER_ELECTRON_DEV: '1' })).toBe(true);
    expect(isDeviceAccountEnabled({ OPENCHAMBER_RUNTIME: 'desktop', OPENCHAMBER_UNIHUB_MODE: 'on' })).toBe(false);
    expect(isDeviceAccountEnabled({ OPENCHAMBER_RUNTIME: 'desktop', OPENCHAMBER_UNIHUB_DISABLED: '1' })).toBe(false);
    expect(isDeviceAccountEnabled({ OPENCHAMBER_UNIHUB_MODE: 'device' })).toBe(true);
    expect(isDeviceAccountEnabled({})).toBe(false);
  });
  it('binds login and encrypted restart recovery to the initiating runtime identity', async () => {
    expect(await runtime.identitySession(owner)).toMatchObject({ status: 'signed-out' });
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ status: 401 });
    const start = await runtime.begin(owner, 'register');
    expect(start).not.toHaveProperty('deviceCode');
    expect(await runtime.poll(owner)).toEqual({ status: 'pending' });
    clock += 1500;
    const [first, second] = await Promise.all([runtime.poll(owner), runtime.poll(owner)]);
    expect(first).toEqual(second);
    expect(first).toEqual({
      status: 'signed-in', deviceAccount: true, user: session.user, expiresAt: session.expiresAt,
      accessTier: 'paid', usageMode: 'paid',
    });
    expect(calls.filter(route => route.endsWith('/token'))).toHaveLength(1);
    expect(runtime.actor(owner)).toMatchObject({ billingAccountId: 'payer', accessTier: 'paid', usageMode: 'paid' });
    const directory = path.join(dataDir, 'credentials', 'unihub-device');
    for (const filename of await readdir(directory)) {
      expect((await readFile(path.join(directory, filename))).includes(Buffer.from(grant.accessToken))).toBe(false);
    }
    const restored = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    expect((await restored.identitySession(other)).status).toBe('signed-out');
    expect((await restored.identitySession(owner)).status).toBe('signed-in');
    expect((await restored.logout(owner)).status).toBe('signed-out');
    await expect(restored.refreshSession(owner)).rejects.toMatchObject({ status: 401 });
    clock += 61000;
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ status: 401 });
    expect(() => runtime.actor(owner)).toThrow();
  });
  it('never adopts an in-flight token after sign-out or a replacement attempt', async () => {
    await runtime.begin(owner, 'login');
    clock += 2000;
    let release;
    finishToken = new Promise(resolve => { release = resolve; });
    const pending = runtime.poll(owner);
    await runtime.logout(owner);
    release();
    await expect(pending).rejects.toMatchObject({ code: 'platform_login_expired' });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
  });

  it('exposes free enterprise included access to identity and model admission', async () => {
    session = { ...session, accessTier: 'free', usageMode: 'included' };
    await runtime.begin(owner, 'login');
    clock += 2000;

    expect(await runtime.poll(owner)).toMatchObject({ accessTier: 'free', usageMode: 'included' });
    expect(await runtime.identitySession(owner)).toMatchObject({ accessTier: 'free', usageMode: 'included' });
    expect(runtime.actor(owner)).toMatchObject({ accessTier: 'free', usageMode: 'included' });
  });
});
