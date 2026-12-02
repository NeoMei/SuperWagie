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
  const avatar = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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
      if (url.pathname.endsWith('/profile/avatar') && init.method === 'GET') {
        expect(init.headers.Accept).toBe('image/png,image/jpeg');
        return new Response(avatar, { headers: { 'Content-Type': 'image/png' } });
      }
      if (url.pathname.endsWith('/profile/avatar') && init.method === 'PUT') {
        const body = JSON.parse(init.body);
        expect(body).toEqual({ contentType: 'image/png', dataBase64: avatar.toString('base64') });
        return Response.json({ ...session.user, username: 'user', displayName: session.user.name, avatarAvailable: true, version: '2' });
      }
      if (url.pathname.endsWith('/profile')) {
        if (init.method === 'PATCH') {
          expect(JSON.parse(init.body)).toEqual({ displayName: 'Shared name' });
          session.user.name = 'Shared name';
        }
        return Response.json({ ...session.user, username: 'user', displayName: session.user.name, avatarAvailable: false, version: '2' });
      }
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
  it('reads and edits the shared profile and avatar for only the signed-in runtime', async () => {
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: (...args) => authority(...args) });
    await expect(runtime.profile.read(owner)).rejects.toMatchObject({ status: 401 });
    await runtime.begin(owner, 'login');
    clock += 1500;
    await runtime.poll(owner);
    expect(await runtime.profile.read(owner)).toMatchObject({ id: 'actor', username: 'user', displayName: 'User', avatarAvailable: false });
    expect(await runtime.profile.update(owner, { displayName: 'Shared name' })).toMatchObject({ displayName: 'Shared name', email: '' });
    await expect(runtime.profile.update(owner, { displayName: 'name', email: 'someone@example.test' })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await runtime.profile.updateAvatar(owner, { contentType: 'image/png', dataBase64: avatar.toString('base64') })).toMatchObject({ avatarAvailable: true });
    expect(await runtime.profile.avatar(owner)).toEqual({ contentType: 'image/png', bytes: avatar });
    expect((await runtime.identitySession(owner)).user.name).toBe('Shared name');
    await expect(runtime.profile.read(other)).rejects.toMatchObject({ status: 401 });
    await runtime.logout(owner);
    await expect(runtime.profile.read(owner)).rejects.toMatchObject({ status: 401 });
    await expect(runtime.profile.read({ type: 'client', token: 'broken' })).rejects.toMatchObject({ status: 401 });
    await expect(runtime.profile.update(other, { displayName: 'Rejected' })).rejects.toMatchObject({ status: 401 });
  });
  it('bounds avatar downloads and rejects non-image responses', async () => {
    await runtime.begin(owner, 'login');
    clock += 1500;
    await runtime.poll(owner);
    const previous = authority;
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: (...args) => authority(...args) });
    authority = async (url, init) => url.pathname.endsWith('/profile/avatar')
      ? new Response('<svg></svg>', { headers: { 'Content-Type': 'image/svg+xml' } })
      : previous(url, init);
    await expect(runtime.profile.avatar(owner)).rejects.toMatchObject({ code: 'platform_response_invalid', status: 502 });
    authority = async (url, init) => url.pathname.endsWith('/profile/avatar')
      ? new Response(new Uint8Array(512 * 1024 + 1), { headers: { 'Content-Type': 'image/png' } })
      : previous(url, init);
    await expect(runtime.profile.avatar(owner)).rejects.toMatchObject({ code: 'platform_response_invalid', status: 502 });
    authority = async (url, init) => url.pathname.endsWith('/profile/avatar')
      ? new Response(null, { status: 204 }) : previous(url, init);
    await expect(runtime.profile.avatar(owner)).rejects.toMatchObject({ code: 'platform_response_invalid', status: 502 });
  });
  it('does not accept a profile mutation after the device is signed out mid-request', async () => {
    await runtime.begin(owner, 'login');
    clock += 1500;
    await runtime.poll(owner);
    let release, started;
    const writeStarted = new Promise(resolve => { started = resolve; });
    const previous = authority;
    const pendingResponse = new Promise(resolve => { release = resolve; });
    authority = async (url, init) => url.pathname.endsWith('/profile') && init.method === 'PATCH'
      ? (started(), await pendingResponse) : previous(url, init);
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: (...args) => authority(...args) });
    const write = runtime.profile.update(owner, { displayName: 'Race' });
    await writeStarted;
    await runtime.logout(owner);
    release(Response.json({ id: 'actor', username: 'user', displayName: 'Race', email: '', avatarAvailable: false, version: '2' }));
    await expect(write).rejects.toMatchObject({ code: 'platform_session_changed', status: 409 });
  });
  it('forwards API keys and usage only over the authenticated device grant', async () => {
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: (...args) => authority(...args) });
    await runtime.begin(owner, 'login');
    clock += 1500;
    await runtime.poll(owner);
    const key = { id: 'key', accountId: 'payer', appId: 'fixture-app', name: 'Dev', keyPrefix: 'uh_live_prefix', status: 'active', createdAt: new Date(clock).toISOString() };
    const previous = authority;
    authority = async (url, init) => {
      if (url.pathname.endsWith('/keys') && init.method === 'GET') return Response.json({ keys: [key] });
      if (url.pathname.endsWith('/keys') && init.method === 'POST') return Response.json({ key, plaintextKey: 'once-only' });
      if (url.pathname.endsWith('/keys/rotate-id/rotate')) return Response.json({ key, plaintextKey: 'rotated-once' });
      if (url.pathname.endsWith('/keys/delete-id') && init.method === 'DELETE') return new Response(null, { status: 204 });
      if (url.pathname.endsWith('/activity')) return Response.json({ summary: { calls: 1, settled: 1 }, entries: [{ requestId: 'request' }] });
      return previous(url, init);
    };
    expect((await runtime.commerce(owner, 'keys', 'GET')).body.keys[0]).toEqual(key);
    expect((await runtime.commerce(owner, 'keys', 'POST', { name: 'Dev' })).body.plaintextKey).toBe('once-only');
    expect((await runtime.commerce(owner, 'keys/rotate-id/rotate', 'POST', {})).body.plaintextKey).toBe('rotated-once');
    expect((await runtime.commerce(owner, 'keys/delete-id', 'DELETE', {})).status).toBe(204);
    expect((await runtime.commerce(owner, 'activity', 'GET')).body.entries[0].requestId).toBe('request');
    await runtime.logout(owner);
    await expect(runtime.commerce(owner, 'keys', 'GET')).rejects.toMatchObject({ status: 401 });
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
