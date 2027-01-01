import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDeviceAccountRuntime } from './device-runtime.js';
import { registerDeviceAccountRoutes } from './device-routes.js';
import { isDeviceAccountEnabled } from './service-mode.js';

const owner = { type: 'client', token: 'fixture-device-owner' };
const other = { type: 'client', token: 'fixture-device-other' };
const env = {
  OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:8080',
  OPENCHAMBER_UNIHUB_APP_ID: '12345678-1234-4567-89ab-123456789abc',
};
const loginInput = { username: 'alice', password: 'fixture-password' };
const registrationInput = {
  username: 'alice', password: 'Correct Horse 7!', email: 'alice@example.test',
  displayName: 'Alice', idempotencyKey: 'registration-request-1',
};
const accountRequired = (authorizationId) => ({
  status: 'account_required', authorizationId,
  user: { id: 'actor', name: 'User', email: '' },
  accounts: [
    { id: 'personal', name: 'Personal', kind: 'personal' },
    { id: 'enterprise', name: 'Enterprise', kind: 'enterprise' },
  ],
});

describe('UniHub device runtime', () => {
  let dataDir, clock, revoked, calls, nativeCalls, nativeHandler, oauthCalls, oauthHandler, deviceHandler, refreshCounter, issueRefreshedGrant, authority, runtime, grant, session, finishToken;
  const avatar = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'unihub-account-test-'));
    clock = Date.now();
    revoked = false;
    finishToken = null;
    calls = [];
    nativeCalls = [];
    oauthCalls = [];
    oauthHandler = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    deviceHandler = null;
    refreshCounter = 0;
    const expiresAt = new Date(clock + 900000).toISOString();
    grant = { accessToken: 'fixture-device-issued-token', expiresAt };
    session = { user: { id: 'actor', name: 'User', email: '' }, accountId: 'payer', expiresAt };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    authority = async (url, init) => {
      calls.push(url.pathname);
      if (url.pathname === '/api/device/session') expect(url.searchParams.get('appId')).toBe(env.OPENCHAMBER_UNIHUB_APP_ID);
      if (url.pathname.endsWith('/start')) return Response.json({
        deviceCode: 'fixture-device-code-never-in-renderer', userCode: 'ABCD1234', interval: 1, expiresIn: 300,
        verificationUrl: env.OPENCHAMBER_UNIHUB_API_URL + '/device/verify/12345678-1234-4567-89ab-123456789abc',
      });
      if (url.pathname === '/oauth/token' || url.pathname === '/oauth/revoke') {
        const body = JSON.parse(init.body);
        oauthCalls.push({ path: url.pathname, body, authorization: init.headers.Authorization });
        return oauthHandler(url, body, init);
      }
      if (url.pathname.endsWith('/token')) {
        if (finishToken) await finishToken;
        return Response.json(grant);
      }
      if (url.pathname.includes('/native/')) {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, search: url.search, body, authorization: init.headers.Authorization });
        return nativeHandler(url.pathname, body);
      }
      expect(init.headers.Authorization).toBe('Bearer ' + grant.accessToken);
      if (deviceHandler) {
        const overridden = await deviceHandler(url, init);
        if (overridden) return overridden;
      }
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
    issueRefreshedGrant = (refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString()) => {
      refreshCounter += 1;
      const expiresAt = new Date(clock + 3_600_000).toISOString();
      grant = {
        accessToken: `fixture-refreshed-access-${refreshCounter}`,
        expiresAt,
        refreshToken: `fixture-refreshed-token-${refreshCounter}`,
        refreshExpiresAt,
      };
      session = { ...session, expiresAt };
      return Response.json({
        access_token: grant.accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        expires_at: expiresAt,
        refresh_token: grant.refreshToken,
        refresh_expires_in: 2_591_999,
        refresh_expires_at: refreshExpiresAt,
        user_id: session.user.id,
        account_id: session.accountId,
        app_id: env.OPENCHAMBER_UNIHUB_APP_ID,
        scope: '',
      });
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
    expect(runtime.actor(owner)).toMatchObject({ billingAccountId: 'payer', accessTier: 'paid', usageMode: 'paid', accountKind: null });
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

  it('signs in a single-account user through native password JSON without exposing the grant', async () => {
    const result = await runtime.passwordLogin(owner, loginInput);

    expect(result).toEqual({
      status: 'signed-in', deviceAccount: true, user: session.user, expiresAt: session.expiresAt,
      accessTier: 'paid', usageMode: 'paid',
    });
    expect(result).not.toHaveProperty('accessToken');
    expect(nativeCalls).toEqual([{
      path: '/api/device/native/login', search: '', authorization: undefined,
      body: { appId: env.OPENCHAMBER_UNIHUB_APP_ID, ...loginInput },
    }]);
    const restored = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    expect((await restored.identitySession(owner)).status).toBe('signed-in');
    expect((await restored.identitySession(other)).status).toBe('signed-out');
    const directory = path.join(dataDir, 'credentials', 'unihub-device');
    for (const filename of await readdir(directory)) {
      expect((await readFile(path.join(directory, filename))).includes(Buffer.from(grant.accessToken))).toBe(false);
    }
  });

  it('normalizes upstream 404 user_not_found during pre-verification login into 401 invalid_credentials', async () => {
    nativeHandler = async () => Response.json({ error: 'user_not_found' }, { status: 404 });

    await expect(runtime.passwordLogin(owner, {
      identifierType: 'email',
      identifier: 'unregistered@example.test',
      password: 'WrongPassword9!',
    })).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 });

    await expect(runtime.sendVerificationCode(owner, {
      intent: 'login',
      identifierType: 'email',
      identifier: 'unregistered@example.test',
    })).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 });
  });

  it('accepts an email-shaped username for username password login', async () => {
    const result = await runtime.passwordLogin(owner, {
      identifierType: 'username',
      identifier: '11257339@qq.com',
      password: 'fixture-password',
    });

    expect(result.status).toBe('signed-in');
    expect(nativeCalls).toEqual([{
      path: '/api/device/native/login', search: '', authorization: undefined,
      body: {
        appId: env.OPENCHAMBER_UNIHUB_APP_ID,
        identifierType: 'username',
        identifier: '11257339@qq.com',
        password: 'fixture-password',
      },
    }]);
  });

  it('falls back to legacy username login when upstream rejects an inferred email identifier', async () => {
    nativeHandler = async (pathname, body) => {
      if (pathname.endsWith('/login') && body.identifierType === 'email') {
        return Response.json({ error: 'invalid_request' }, { status: 422 });
      }
      return Response.json({ status: 'issued', ...grant });
    };

    const result = await runtime.passwordLogin(owner, { username: '11257339@qq.com', password: 'fixture-password' });

    expect(result.status).toBe('signed-in');
    expect(nativeCalls.filter(call => call.path.endsWith('/login')).map(call => call.body)).toEqual([
      {
        appId: env.OPENCHAMBER_UNIHUB_APP_ID,
        identifierType: 'email',
        identifier: '11257339@qq.com',
        password: 'fixture-password',
      },
      {
        appId: env.OPENCHAMBER_UNIHUB_APP_ID,
        username: '11257339@qq.com',
        password: 'fixture-password',
      },
    ]);
  });

  it('stores refresh tokens encrypted, refreshes single-flight before expiry, and keeps the absolute refresh deadline', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    oauthHandler = async () => issueRefreshedGrant(refreshExpiresAt);

    const login = await runtime.passwordLogin(owner, loginInput);
    expect(login).not.toHaveProperty('accessToken');
    expect(login).not.toHaveProperty('refreshToken');
    expect(oauthCalls).toHaveLength(0);

    const directory = path.join(dataDir, 'credentials', 'unihub-device');
    for (const filename of await readdir(directory)) {
      const stored = await readFile(path.join(directory, filename));
      expect(stored.includes(Buffer.from('fixture-device-issued-token'))).toBe(false);
      expect(stored.includes(Buffer.from('fixture-refresh-0'))).toBe(false);
    }

    clock += 11 * 60_000;
    const [first, second] = await Promise.all([runtime.refreshSession(owner), runtime.refreshSession(owner)]);
    expect(oauthCalls).toHaveLength(1);
    expect(oauthCalls[0]).toEqual({
      path: '/oauth/token',
      body: {
        grant_type: 'refresh_token',
        client_id: env.OPENCHAMBER_UNIHUB_APP_ID,
        refresh_token: 'fixture-refresh-0',
      },
      authorization: undefined,
    });
    expect(first.expiresAt).toBe(Date.parse(session.expiresAt));
    expect(second.authSession).toBe(first.authSession);

    const restored = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    expect((await restored.identitySession(owner)).status).toBe('signed-in');
    expect(oauthCalls).toHaveLength(1);

    clock += 56 * 60_000;
    const renewed = await restored.refreshSession(owner);
    expect(oauthCalls).toHaveLength(2);
    expect(oauthCalls[1].body.refresh_token).toBe('fixture-refreshed-token-1');
    expect(grant.refreshExpiresAt).toBe(refreshExpiresAt);
    expect(renewed.actingUserId).toBe('actor');
  });

  it('refreshes once after a business 401 and retries the original request with the new access token', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);

    let storeCalls = 0;
    let rejectFirst = true;
    deviceHandler = async (url) => {
      if (!url.pathname.endsWith('/store')) return null;
      storeCalls += 1;
      if (rejectFirst) {
        rejectFirst = false;
        return Response.json({ error: 'unauthenticated' }, { status: 401 });
      }
      return null;
    };
    oauthHandler = async () => issueRefreshedGrant(refreshExpiresAt);

    const result = await runtime.commerce(owner, 'store', 'GET');

    expect(result.status).toBe(200);
    expect(storeCalls).toBe(2);
    expect(oauthCalls.filter(call => call.path === '/oauth/token')).toHaveLength(1);
    expect(grant.accessToken).toBe('fixture-refreshed-access-1');
  });

  it('refreshes and retries session verification after an upstream 401', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);

    let sessionCalls = 0;
    deviceHandler = async (url) => {
      if (!url.pathname.endsWith('/session')) return null;
      sessionCalls += 1;
      return sessionCalls === 1 ? Response.json({ error: 'login_required' }, { status: 401 }) : null;
    };
    oauthHandler = async () => issueRefreshedGrant(refreshExpiresAt);

    expect((await runtime.identitySession(owner)).status).toBe('signed-in');
    expect(sessionCalls).toBe(2);
    expect(oauthCalls.filter(call => call.path === '/oauth/token')).toHaveLength(1);
  });

  it('keeps the session during a rate-limited refresh and retries after Retry-After', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);
    clock += 901_000;
    oauthHandler = async () => Response.json(
      { error: 'rate_limited', retry_after: 45 },
      { status: 429, headers: { 'Retry-After': '45' } },
    );

    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfter: 45 });
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfter: 45 });
    expect(oauthCalls).toHaveLength(1);

    clock += 46_000;
    oauthHandler = async () => issueRefreshedGrant(refreshExpiresAt);
    expect((await runtime.refreshSession(owner)).actingUserId).toBe('actor');
    expect(oauthCalls).toHaveLength(2);
  });

  it('keeps refresh credentials across a transient refresh outage and retries later', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);
    clock += 901_000;
    oauthHandler = async () => { throw new TypeError('network offline'); };

    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'platform_unavailable', status: 502 });
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'platform_unavailable', status: 502 });
    expect(oauthCalls).toHaveLength(1);

    clock += 5_001;
    oauthHandler = async () => issueRefreshedGrant(refreshExpiresAt);
    expect((await runtime.refreshSession(owner)).actingUserId).toBe('actor');
    expect(oauthCalls).toHaveLength(2);
  });

  it('clears the local session when refresh reports invalid_grant or the refresh deadline expires', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);
    clock += 901_000;

    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'platform_session_expired', status: 401 });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
    expect(oauthCalls).toHaveLength(1);

    grant = {
      accessToken: 'fixture-short-refresh',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-short-refresh-token',
      refreshExpiresAt: new Date(clock + 1_000).toISOString(),
    };
    session = { ...session, expiresAt: grant.expiresAt };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);
    clock += 1_000_000;
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'platform_session_expired', status: 401 });
    expect(oauthCalls).toHaveLength(1);
  });

  it('revokes the refresh-token family on logout after clearing local state', async () => {
    const refreshExpiresAt = new Date(clock + 30 * 24 * 60 * 60_000).toISOString();
    grant = {
      accessToken: 'fixture-device-issued-token',
      expiresAt: new Date(clock + 900_000).toISOString(),
      refreshToken: 'fixture-refresh-0',
      refreshExpiresAt,
    };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    await runtime.passwordLogin(owner, loginInput);
    oauthHandler = async () => Response.json({});

    expect(await runtime.logout(owner)).toEqual({ status: 'signed-out', deviceAccount: true });
    expect(oauthCalls).toContainEqual({
      path: '/oauth/revoke',
      body: { client_id: env.OPENCHAMBER_UNIHUB_APP_ID, token: 'fixture-refresh-0' },
      authorization: undefined,
    });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
  });

  it('returns account selection without signing in and authorizes only the initiating identity', async () => {
    nativeHandler = async (pathname) => Response.json(pathname.endsWith('/login')
      ? accountRequired('authorization-account') : { status: 'issued', ...grant });

    const challenge = await runtime.passwordLogin(owner, loginInput);
    expect(challenge).toEqual(accountRequired('authorization-account'));
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
    expect(calls.filter(route => route.endsWith('/session'))).toHaveLength(0);
    await expect(runtime.authorize(other, {
      authorizationId: challenge.authorizationId, accountId: 'enterprise', shareProfile: true,
    })).rejects.toMatchObject({ code: 'platform_login_expired', status: 400 });

    expect(await runtime.authorize(owner, {
      authorizationId: challenge.authorizationId, accountId: 'enterprise', shareProfile: true,
    })).toMatchObject({ status: 'signed-in', deviceAccount: true });
    expect(nativeCalls[1]).toMatchObject({
      path: '/api/device/native/authorize', search: '', authorization: undefined,
      body: {
        appId: env.OPENCHAMBER_UNIHUB_APP_ID, authorizationId: 'authorization-account',
        accountId: 'enterprise', shareProfile: true,
      },
    });
  });

  it('continues MFA into account selection and then verifies the issued session', async () => {
    nativeHandler = async (pathname) => {
      if (pathname.endsWith('/login')) return Response.json({
        status: 'mfa_required', authorizationId: 'authorization-mfa', factors: ['Totp', 'BackupCode'],
      });
      if (pathname.endsWith('/mfa')) return Response.json(accountRequired('authorization-after-mfa'));
      return Response.json({ status: 'issued', ...grant });
    };

    expect(await runtime.passwordLogin(owner, loginInput)).toEqual({
      status: 'mfa_required', authorizationId: 'authorization-mfa', factors: ['Totp', 'BackupCode'],
    });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
    expect(await runtime.completeMfa(owner, {
      authorizationId: 'authorization-mfa', factor: 'Totp', code: '123456',
    })).toEqual(accountRequired('authorization-after-mfa'));
    await expect(runtime.completeMfa(owner, {
      authorizationId: 'authorization-mfa', factor: 'Totp', code: '123456',
    })).rejects.toMatchObject({ code: 'platform_login_expired' });
    expect(await runtime.authorize(owner, {
      authorizationId: 'authorization-after-mfa', accountId: 'personal', shareProfile: false,
    })).toMatchObject({ status: 'signed-in' });
    expect(nativeCalls[1].body).toEqual({
      appId: env.OPENCHAMBER_UNIHUB_APP_ID, authorizationId: 'authorization-mfa', factor: 'Totp', code: '123456',
    });
  });

  it('registers through native JSON and validates registration input and responses', async () => {
    nativeHandler = async () => Response.json({
      registrationId: 'registration-1', status: 'CREATED', loginRequired: true,
    });
    expect(await runtime.register(owner, registrationInput)).toEqual({
      registrationId: 'registration-1', status: 'CREATED', loginRequired: true,
    });
    expect(nativeCalls[0]).toMatchObject({
      path: '/api/device/native/register', search: '', authorization: undefined,
      body: { appId: env.OPENCHAMBER_UNIHUB_APP_ID, ...registrationInput },
    });
    expect(await runtime.register(owner, { ...registrationInput, password: undefined })).toEqual({
      registrationId: 'registration-1', status: 'CREATED', loginRequired: true,
    });
    expect(nativeCalls[1].body.password).toBeUndefined();
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
    await expect(runtime.register(owner, { ...registrationInput, password: 'short' }))
      .rejects.toMatchObject({ code: 'invalid_password', status: 400, passwordIssues: ['too_short'] });
    nativeHandler = async () => Response.json({ registrationId: 'broken', status: 'CREATED', loginRequired: 'yes' });
    await expect(runtime.register(owner, registrationInput))
      .rejects.toMatchObject({ code: 'platform_response_invalid', status: 502 });
  });

  it('forwards native password issues and rate-limit retry metadata', async () => {
    nativeHandler = async () => Response.json({ error: 'invalid_password', password_issues: ['too_short'] }, { status: 422 });
    await expect(runtime.register(owner, registrationInput))
      .rejects.toMatchObject({ code: 'invalid_password', status: 422, passwordIssues: ['too_short'] });
    nativeHandler = async () => Response.json({ error: 'rate_limited', retry_after: 45 }, { status: 429 });
    await expect(runtime.passwordLogin(owner, loginInput))
      .rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfter: 45 });
  });

  it('rejects malformed native login input and issued responses without creating a session', async () => {
    await expect(runtime.passwordLogin(owner, { ...loginInput, username: 'INVALID USER' }))
      .rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    expect(nativeCalls).toHaveLength(0);
    nativeHandler = async () => Response.json({ status: 'issued', accessToken: 'private-token', expiresAt: 'tomorrow' });
    await expect(runtime.passwordLogin(owner, loginInput))
      .rejects.toMatchObject({ code: 'platform_response_invalid', status: 502 });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
  });

  it('invalidates old native authorization IDs after replacement, expiry and logout', async () => {
    nativeHandler = async (pathname, body) => Response.json(pathname.endsWith('/login')
      ? accountRequired('authorization-' + body.username + '-' + nativeCalls.filter(call => call.path.endsWith('/login')).length)
      : { status: 'issued', ...grant });
    const first = await runtime.passwordLogin(owner, loginInput);
    const replacement = await runtime.passwordLogin(owner, loginInput);
    await expect(runtime.authorize(owner, {
      authorizationId: first.authorizationId, accountId: 'personal', shareProfile: false,
    })).rejects.toMatchObject({ code: 'platform_login_expired' });

    clock += 300001;
    await expect(runtime.authorize(owner, {
      authorizationId: replacement.authorizationId, accountId: 'personal', shareProfile: false,
    })).rejects.toMatchObject({ code: 'platform_login_expired' });
    const afterExpiry = await runtime.passwordLogin(owner, loginInput);
    await runtime.logout(owner);
    await expect(runtime.authorize(owner, {
      authorizationId: afterExpiry.authorizationId, accountId: 'personal', shareProfile: false,
    })).rejects.toMatchObject({ code: 'platform_login_expired' });
    expect(nativeCalls.filter(call => call.path.endsWith('/authorize'))).toHaveLength(0);
  });

  it('does not adopt an in-flight native grant after a replacement login', async () => {
    let release, started;
    const authorizationStarted = new Promise(resolve => { started = resolve; });
    const pendingAuthorization = new Promise(resolve => { release = resolve; });
    nativeHandler = async (pathname) => {
      if (pathname.endsWith('/login')) return Response.json(accountRequired('authorization-old'));
      started();
      return pendingAuthorization;
    };
    await runtime.passwordLogin(owner, loginInput);
    const oldLogin = runtime.authorize(owner, {
      authorizationId: 'authorization-old', accountId: 'personal', shareProfile: false,
    });
    await authorizationStarted;

    grant = { accessToken: 'fixture-replacement-token', expiresAt: grant.expiresAt };
    nativeHandler = async () => Response.json({ status: 'issued', ...grant });
    expect(await runtime.passwordLogin(owner, loginInput)).toMatchObject({ status: 'signed-in' });
    const replacementAuth = runtime.actor(owner).authSession;
    release(Response.json({ status: 'issued', accessToken: 'fixture-old-token', expiresAt: grant.expiresAt }));
    await expect(oldLogin).rejects.toMatchObject({ code: 'platform_login_expired', status: 400 });
    expect(runtime.actor(owner).authSession).toBe(replacementAuth);
    expect(calls.filter(route => route.endsWith('/session'))).toHaveLength(1);
    clock += 61000;
    revoked = true;
    await expect(runtime.refreshSession(owner)).rejects.toMatchObject({ code: 'platform_session_expired', status: 401 });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
  });

  it('keeps native login ownership through session verification', async () => {
    const originalAuthority = authority;
    let sessionStarted;
    let releaseSession;
    const started = new Promise(resolve => { sessionStarted = resolve; });
    const delayed = new Promise(resolve => { releaseSession = resolve; });
    authority = async (url, init) => {
      if (url.pathname.endsWith('/session')) {
        sessionStarted();
        await delayed;
        return Response.json(session);
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    const firstLogin = runtime.passwordLogin(owner, loginInput);
    await started;
    nativeHandler = async pathname => Response.json(pathname.endsWith('/login')
      ? accountRequired('authorization-replacement') : { status: 'issued', ...grant });
    expect(await runtime.passwordLogin(owner, loginInput)).toEqual(accountRequired('authorization-replacement'));
    releaseSession();
    await expect(firstLogin).rejects.toMatchObject({ code: 'platform_login_expired', status: 400 });
    expect((await runtime.identitySession(owner)).status).toBe('signed-out');
  });

  it('maps native auth routes and returns HTTP 202 for uncertain registration', async () => {
    nativeHandler = async (pathname) => {
      if (pathname.endsWith('/login')) return Response.json({
        status: 'mfa_required', authorizationId: 'route-mfa', factors: ['BackupCode'],
      });
      if (pathname.endsWith('/mfa')) return Response.json(accountRequired('route-account'));
      if (pathname.endsWith('/authorize')) return Response.json({ status: 'issued', ...grant });
      return Response.json({
        registrationId: 'registration-unknown', status: 'UNKNOWN', loginRequired: false, retryAfter: 2,
      }, { status: 202 });
    };
    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime, resolveIdentity: async () => owner, isRequestOriginAllowed: async () => true,
      resolvePlatformKeyProvisioned: async () => false,
    });

    await request(app).get('/api/platform-account/auth-methods').expect(200, {
      passwordLogin: true, registration: true, browserLogin: false,
    });
    await request(app).post('/api/platform-account/password-login').send(loginInput)
      .expect(200, { status: 'mfa_required', authorizationId: 'route-mfa', factors: ['BackupCode'] });
    await request(app).post('/api/platform-account/device/mfa').send({
      authorizationId: 'route-mfa', factor: 'BackupCode', code: 'backup-code',
    }).expect(200, accountRequired('route-account'));
    await request(app).post('/api/platform-account/device/authorize').send({
      authorizationId: 'route-account', accountId: 'personal', shareProfile: true,
    }).expect(200).expect(response => expect(response.body).toMatchObject({ status: 'signed-in', deviceAccount: true, platformKeyProvisioned: false }));
    await request(app).post('/api/platform-account/register').send(registrationInput).expect(202, {
      registrationId: 'registration-unknown', status: 'UNKNOWN', loginRequired: false, retryAfter: 2,
    });
  });

  it('discovers UniHub auth methods, logs in with email or mixed-case username, and completes email-code registration with password retry', async () => {
    const methodsPayload = {
      signIn: {
        methods: [
          { identifier: 'email', password: true, verificationCode: true },
          { identifier: 'username', password: true, verificationCode: false },
        ],
      },
      signUp: { enabled: true, identifiers: ['email'], password: true, verify: true },
      forgotPassword: { email: true, phone: false, url: env.OPENCHAMBER_UNIHUB_API_URL + '/forgot-password' },
      passwordPolicy: {
        minLength: 10, maxLength: 128, characterTypesMin: 2,
        rejectSequences: true, rejectPwned: true, rejectUserInfo: true, asciiPrintableOnly: true,
      },
    };
    const originalAuthority = authority;
    let verifyAttempt = 0;
    authority = async (url, init) => {
      if (url.pathname === '/api/device/native/methods') {
        expect(url.searchParams.get('appId')).toBe(env.OPENCHAMBER_UNIHUB_APP_ID);
        return Response.json(methodsPayload);
      }
      if (url.pathname === '/api/device/native/code/send') {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, search: url.search, body, authorization: init.headers.Authorization });
        return Response.json({
          status: 'verification_required',
          verificationId: 'verify-email-1',
          intent: body.intent,
          identifierType: body.identifierType,
          identifier: body.identifier,
          requirePassword: body.intent === 'register',
          resendAfter: 60,
        });
      }
      if (url.pathname === '/api/device/native/code/resend') {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, search: url.search, body, authorization: init.headers.Authorization });
        return Response.json({
          status: 'verification_required',
          verificationId: body.verificationId,
          intent: 'register',
          identifierType: 'email',
          identifier: 'alice@example.com',
          requirePassword: true,
          resendAfter: 60,
        });
      }
      if (url.pathname === '/api/device/native/code/verify') {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, search: url.search, body, authorization: init.headers.Authorization });
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          return Response.json({
            error: 'invalid_password',
            password_issues: ['pwned', 'sequential_character'],
            codeVerified: true,
          }, { status: 422 });
        }
        return Response.json({ status: 'issued', ...grant });
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });

    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime, resolveIdentity: async () => owner, isRequestOriginAllowed: async () => true,
    });

    // 1. Auth methods expose UniHub capabilities, recovery URL, and password policy
    const methodsRes = await request(app).get('/api/platform-account/auth-methods').expect(200);
    expect(methodsRes.body).toEqual({
      passwordLogin: true,
      registration: true,
      browserLogin: false,
      passwordRecoveryUrl: env.OPENCHAMBER_UNIHUB_API_URL + '/forgot-password',
      signInMethods: methodsPayload.signIn.methods,
      signUp: methodsPayload.signUp,
      passwordPolicy: methodsPayload.passwordPolicy,
    });

    // 2. Email password login succeeds and normalizes email to lowercase
    await request(app).post('/api/platform-account/password-login')
      .send({ identifierType: 'email', identifier: 'Alice@Example.com', password: 'StrongPassword9!' })
      .expect(200)
      .expect(res => expect(res.body).toMatchObject({ status: 'signed-in', deviceAccount: true }));
    expect(nativeCalls[0].body).toEqual({
      appId: env.OPENCHAMBER_UNIHUB_APP_ID,
      identifierType: 'email',
      identifier: 'alice@example.com',
      password: 'StrongPassword9!',
    });

    // 3. Mixed-case username login succeeds
    await request(app).post('/api/platform-account/password-login')
      .send({ identifierType: 'username', identifier: 'NeoMei', password: 'StrongPassword9!' })
      .expect(200);
    expect(nativeCalls[1].body).toEqual({
      appId: env.OPENCHAMBER_UNIHUB_APP_ID,
      identifierType: 'username',
      identifier: 'NeoMei',
      password: 'StrongPassword9!',
    });

    // 4. Email verification-code registration + resend + password retry after codeVerified
    await request(app).post('/api/platform-account/logout').expect(200);
    revoked = false;
    const sent = await request(app).post('/api/platform-account/device/code/send')
      .send({ intent: 'register', identifierType: 'email', identifier: 'Alice@Example.com' })
      .expect(200);
    expect(sent.body).toMatchObject({
      status: 'verification_required',
      verificationId: 'verify-email-1',
      identifier: 'alice@example.com',
      requirePassword: true,
    });

    await request(app).post('/api/platform-account/device/code/resend')
      .send({ verificationId: 'verify-email-1' })
      .expect(200);

    const weak = await request(app).post('/api/platform-account/device/code/verify')
      .send({ verificationId: 'verify-email-1', code: '123456', password: 'pwned-12345' })
      .expect(422);
    expect(weak.body).toEqual({
      error: 'invalid_password',
      password_issues: ['pwned', 'sequential_character'],
      codeVerified: true,
    });

    await request(app).post('/api/platform-account/device/code/verify')
      .send({ verificationId: 'verify-email-1', password: 'X9$mK7!vQ2' })
      .expect(200)
      .expect(res => expect(res.body).toMatchObject({ status: 'signed-in', deviceAccount: true }));
  });

  it('supports passwordless phone SMS code registration and login with phone profile field', async () => {
    const methodsPayload = {
      signIn: {
        methods: [
          { identifier: 'phone', password: false, verificationCode: true },
          { identifier: 'email', password: true, verificationCode: true },
        ],
      },
      signUp: { enabled: true, identifiers: ['phone', 'email'], password: false, verify: true },
      forgotPassword: { email: true, phone: true, url: env.OPENCHAMBER_UNIHUB_API_URL + '/forgot-password' },
      passwordPolicy: {
        minLength: 8, maxLength: 256, characterTypesMin: 1,
        rejectSequences: true, rejectPwned: true, rejectUserInfo: true, asciiPrintableOnly: true,
      },
    };
    const smsSession = {
      ...session,
      user: { id: 'actor-sms', name: '138****8000', email: '', phone: '8613800138000' },
    };
    const originalAuthority = authority;
    authority = async (url, init) => {
      if (url.pathname === '/api/device/native/methods') return Response.json(methodsPayload);
      if (url.pathname === '/api/device/session') return Response.json(smsSession);
      if (url.pathname === '/api/device/native/code/send') {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, body });
        return Response.json({
          status: 'verification_required',
          verificationId: 'verify-sms-1',
          intent: body.intent,
          identifierType: body.identifierType,
          identifier: '8613800138000',
          requirePassword: false,
          resendAfter: 60,
        });
      }
      if (url.pathname === '/api/device/native/code/verify') {
        const body = JSON.parse(init.body);
        nativeCalls.push({ path: url.pathname, body });
        return Response.json({ status: 'issued', ...grant });
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });

    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime, resolveIdentity: async () => owner, isRequestOriginAllowed: async () => true,
    });

    const methodsRes = await request(app).get('/api/platform-account/auth-methods').expect(200);
    expect(methodsRes.body.signInMethods[0]).toEqual({ identifier: 'phone', password: false, verificationCode: true });
    expect(methodsRes.body.signUp).toEqual({ enabled: true, identifiers: ['phone', 'email'], password: false, verify: true });

    const sent = await request(app).post('/api/platform-account/device/code/send')
      .send({ intent: 'register', identifierType: 'phone', identifier: '13800138000' })
      .expect(200);
    expect(sent.body).toMatchObject({
      status: 'verification_required',
      verificationId: 'verify-sms-1',
      identifierType: 'phone',
      identifier: '8613800138000',
      requirePassword: false,
    });

    const verified = await request(app).post('/api/platform-account/device/code/verify')
      .send({ verificationId: 'verify-sms-1', code: '654321' })
      .expect(200);
    expect(verified.body).toMatchObject({
      status: 'signed-in',
      deviceAccount: true,
      user: { id: 'actor-sms', name: '138****8000', email: '', phone: '8613800138000' },
    });
  });

  it('recovers cleanly when the persisted device session file is corrupted', async () => {
    await runtime.begin(owner, 'register');
    clock += 1500;
    const poll = await runtime.poll(owner);
    expect(poll.status).toBe('signed-in');

    const sessionDir = path.join(dataDir, 'credentials', 'unihub-device');
    const files = (await readdir(sessionDir)).filter((file) => file.endsWith('.enc'));
    expect(files.length).toBeGreaterThan(0);
    await writeFile(path.join(sessionDir, files[0]), 'corrupted-ciphertext');

    const freshRuntime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    expect(await freshRuntime.identitySession(owner)).toEqual({ status: 'signed-out', deviceAccount: true });
    expect(await freshRuntime.logout(owner)).toEqual({ status: 'signed-out', deviceAccount: true });
    expect((await readdir(sessionDir)).filter((file) => file.endsWith('.enc'))).toEqual([]);
  });

  it('forces a fresh session verification when refreshSession is called with force: true', async () => {
    let tier = 'free';
    const originalAuthority = authority;
    authority = async (url, init) => {
      if (url.pathname === '/api/device/session') {
        return Response.json({ ...session, accessTier: tier, usageMode: tier === 'paid' ? 'paid' : 'included' });
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    await runtime.begin(owner, 'register');
    clock += 1500;
    await runtime.poll(owner);

    expect((await runtime.refreshSession(owner)).accessTier).toBe('free');
    tier = 'paid';
    // Cached within 60s window without force
    expect((await runtime.refreshSession(owner)).accessTier).toBe('free');
    // Forced refresh immediately picks up paid tier
    expect((await runtime.refreshSession(owner, { force: true })).accessTier).toBe('paid');
  });

  it('mints an AgentWiki web handoff URL for trusted origins, falls back on 404, and rejects untrusted origins', async () => {
    let agentwikiMode = 'ready';
    const forwardedBearers = [];
    const originalAuthority = authority;
    authority = async (url, init) => {
      if (url.pathname === '/api/auth/unihub/seamless/device-handoff') {
        const parsed = JSON.parse(init.body);
        forwardedBearers.push({ origin: url.origin, accessToken: parsed.accessToken });
        if (agentwikiMode === '404') {
          return Response.json({ message: 'Not Found' }, { status: 404 });
        }
        if (agentwikiMode === 'legacy_password_required') {
          return Response.json({ status: 'legacy_password_required', maskedEmail: 'a***@example.com' });
        }
        return Response.json({ status: 'ready', handoffCode: 'h'.repeat(43), expiresIn: 90 });
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });

    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });

    // Signed-out returns direct dashboard URL without calling AgentWiki
    const signedOutRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(signedOutRes.body).toEqual({
      status: 'signed-out',
      centralUserId: null,
      url: 'https://agentwiki.quukk.com/dashboard',
    });
    expect(forwardedBearers).toHaveLength(0);

    // Sign in device user
    await runtime.begin(owner, 'register');
    clock += 1500;
    await runtime.poll(owner);

    // Reject untrusted third-party origin without leaking accessToken
    await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://evil.example.com' })
      .expect(400);
    expect(forwardedBearers).toHaveLength(0);

    // Trusted AgentWiki origin gets single-use handoff URL
    const handoffRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/spaces/sp_1' })
      .expect(200);
    expect(handoffRes.body).toEqual({
      status: 'handoff',
      centralUserId: 'actor',
      url: `https://agentwiki.quukk.com/unihub?seamless_handoff=${'h'.repeat(43)}&returnTo=%2Fspaces%2Fsp_1`,
    });
    expect(forwardedBearers).toEqual([{ origin: 'https://agentwiki.quukk.com', accessToken: grant.accessToken }]);

    // Pre-deploy legacy_password_required response without handoffCode surfaces reason
    agentwikiMode = 'legacy_password_required';
    const legacyRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(legacyRes.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      url: 'https://agentwiki.quukk.com/dashboard',
      reason: 'legacy_password_required',
    });

    // Pre-deploy 404 falls back cleanly to direct URL
    agentwikiMode = '404';
    const fallbackRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(fallbackRes.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      url: 'https://agentwiki.quukk.com/dashboard',
    });
  });

  it('mints a 虾说 web handoff URL through the AgentWiki-compatible device-handoff contract', async () => {
    const forwarded = [];
    const originalAuthority = authority;
    authority = async (url, init) => {
      if (url.pathname === '/api/auth/unihub/seamless/device-handoff') {
        forwarded.push({ origin: url.origin, body: JSON.parse(init.body) });
        return Response.json({ status: 'ready', handoffCode: 'x'.repeat(43), expiresIn: 90 });
      }
      return originalAuthority(url, init);
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });
    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });

    await runtime.begin(owner, 'register');
    clock += 1500;
    await runtime.poll(owner);

    const res = await request(app)
      .post('/api/platform-account/xiashuo/web-handoff')
      .send({ origin: 'https://agentsbb.quukk.com', returnTo: '/app' })
      .expect(200);
    expect(res.body).toEqual({
      status: 'handoff',
      centralUserId: 'actor',
      url: `https://agentsbb.quukk.com/#/app/unihub?seamless_handoff=${'x'.repeat(43)}&returnTo=%2Fapp`,
      origin: 'https://agentsbb.quukk.com',
    });
    expect(forwarded).toEqual([{ origin: 'https://agentsbb.quukk.com', body: { accessToken: grant.accessToken } }]);

    await request(app)
      .post('/api/platform-account/xiashuo/web-handoff')
      .send({ origin: 'https://evil.example.com' })
      .expect(400);
  });

  it('blocks sending a non-production UniHub token to default production AgentWiki and returns environment_mismatch', async () => {
    const forwardedBearers = [];
    const testOrigin = 'https://unihub-test.quukk.com';
    const testEnv = {
      ...env,
      OPENCHAMBER_UNIHUB_API_URL: testOrigin,
      OPENCHAMBER_AGENTWIKI_WEB_ORIGIN: undefined,
    };
    const mismatchRuntime = createDeviceAccountRuntime({
      dataDir: await mkdtemp(path.join(os.tmpdir(), 'agentwiki-env-mismatch-')),
      env: testEnv,
      now: () => clock,
      fetchImpl: async (url) => {
        if (url.pathname === '/api/auth/unihub/seamless/device-handoff') {
          forwardedBearers.push(url.origin);
          return Response.json({ status: 'ready', handoffCode: 'h'.repeat(43), expiresIn: 90 });
        }
        if (url.pathname === '/api/device/start') {
          return Response.json({
            deviceCode: 'fixture-device-code-never-in-renderer',
            userCode: 'ABCD1234',
            interval: 1,
            expiresIn: 300,
            verificationUrl: `${testOrigin}/device/verify/12345678-1234-4567-89ab-123456789abc`,
          });
        }
        if (url.pathname === '/api/device/token') {
          return Response.json(grant);
        }
        return Response.json(session);
      },
    });
    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime: mismatchRuntime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });
    await mismatchRuntime.begin(owner, 'register');
    clock += 1500;
    await mismatchRuntime.poll(owner);

    const res = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(res.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      url: 'https://agentwiki.quukk.com/dashboard',
      reason: 'environment_mismatch',
      diagnostic: {
        code: 'environment_mismatch',
        authorityOrigin: 'https://unihub-test.quukk.com',
        targetOrigin: 'https://agentwiki.quukk.com',
      },
    });
    expect(forwardedBearers).toHaveLength(0);

    const xiashuoRes = await request(app)
      .post('/api/platform-account/xiashuo/web-handoff')
      .send({ origin: 'https://agentsbb.quukk.com', returnTo: '/app' })
      .expect(200);
    expect(xiashuoRes.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      url: 'https://agentsbb.quukk.com/app',
      origin: 'https://agentsbb.quukk.com',
      reason: 'environment_mismatch',
      diagnostic: {
        code: 'environment_mismatch',
        authorityOrigin: 'https://unihub-test.quukk.com',
        targetOrigin: 'https://agentsbb.quukk.com',
      },
    });
    expect(forwardedBearers).toHaveLength(0);
  });

  it('refreshes and retries AgentWiki device-handoff once after a 401 and surfaces diagnostic on persistent failure', async () => {
    const handoffTokens = [];
    let handoffCalls = 0;
    let refreshCalls = 0;
    const rotatedToken = 'r'.repeat(43);
    const refreshEnv = {
      ...env,
      OPENCHAMBER_AGENTWIKI_WEB_ORIGIN: 'https://agentwiki.quukk.com',
    };
    const refreshRuntime = createDeviceAccountRuntime({
      dataDir: await mkdtemp(path.join(os.tmpdir(), 'agentwiki-handoff-refresh-')),
      env: refreshEnv,
      now: () => clock,
      fetchImpl: async (url, init) => {
        if (url.pathname === '/api/device/start') {
          return Response.json({
            deviceCode: 'fixture-device-code-never-in-renderer',
            userCode: 'ABCD1234',
            interval: 1,
            expiresIn: 300,
            verificationUrl: `${env.OPENCHAMBER_UNIHUB_API_URL}/device/verify/12345678-1234-4567-89ab-123456789abc`,
          });
        }
        if (url.pathname === '/api/device/token') {
          return Response.json({
            ...grant,
            accessToken: 'stale-token-before-rotate',
            expiresAt: new Date(clock + 3600_000).toISOString(),
            refreshToken: 'refresh-token-1',
            refreshExpiresAt: new Date(clock + 86400_000).toISOString(),
          });
        }
        if (url.pathname === '/oauth/token') {
          refreshCalls += 1;
          return Response.json({
            access_token: rotatedToken,
            expires_at: new Date(clock + 3600_000).toISOString(),
            refresh_token: 'refresh-token-2',
            refresh_expires_at: new Date(clock + 86400_000).toISOString(),
          });
        }
        if (url.pathname === '/api/auth/unihub/seamless/device-handoff') {
          handoffCalls += 1;
          const parsed = JSON.parse(init.body);
          handoffTokens.push(parsed.accessToken);
          if (handoffCalls === 1) {
            return Response.json(
              { code: 'UNAUTHENTICATED', requestId: 'req-401-a', message: 'expired' },
              { status: 401 },
            );
          }
          if (handoffCalls === 2) {
            return Response.json({ status: 'ready', handoffCode: 'h'.repeat(43), expiresIn: 90 });
          }
          return Response.json(
            { code: 'CONFLICT', requestId: 'req-409-b', message: 'binding conflict' },
            { status: 409 },
          );
        }
        return Response.json(session);
      },
    });
    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime: refreshRuntime,
      resolveIdentity: async () => owner,
      isRequestOriginAllowed: async () => true,
    });
    await refreshRuntime.begin(owner, 'register');
    clock += 1500;
    await refreshRuntime.poll(owner);

    const okRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(okRes.body.status).toBe('handoff');
    expect(refreshCalls).toBe(1);
    expect(handoffTokens).toEqual(['stale-token-before-rotate', rotatedToken]);

    const failRes = await request(app)
      .post('/api/platform-account/agentwiki/web-handoff')
      .send({ origin: 'https://agentwiki.quukk.com', returnTo: '/dashboard' })
      .expect(200);
    expect(failRes.body).toEqual({
      status: 'direct',
      centralUserId: 'actor',
      url: 'https://agentwiki.quukk.com/dashboard',
      diagnostic: {
        httpStatus: 409,
        code: 'CONFLICT',
        requestId: 'req-409-b',
      },
    });
  });

  it('forwards optional referralCode during native registration and propagates invalid_referral_code', async () => {
    const sentPayloads = [];
    const verifyPayloads = [];
    const registerPayloads = [];

    authority = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      if (url.pathname === '/api/device/native/code/send') {
        sentPayloads.push(body);
        if (body.referralCode === 'BADCODE1') {
          return Response.json({ error: 'invalid_referral_code' }, { status: 422 });
        }
        return Response.json({
          status: 'verification_required',
          verificationId: 'verify-ref-1',
          intent: 'register',
          identifierType: body.identifierType,
          identifier: '8613800138000',
          requirePassword: true,
          resendAfter: 60,
        });
      }
      if (url.pathname === '/api/device/native/code/verify') {
        verifyPayloads.push(body);
        return Response.json({
          status: 'issued',
          accessToken: 'ref-access-token',
          expiresAt: new Date(clock + 3600_000).toISOString(),
        });
      }
      if (url.pathname === '/api/device/native/register') {
        registerPayloads.push(body);
        return Response.json({
          registrationId: 'reg-ref-1',
          status: 'CREATED',
          loginRequired: true,
        }, { status: 201 });
      }
      if (url.pathname === '/api/device/session') {
        return Response.json(session);
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    };
    runtime = createDeviceAccountRuntime({ dataDir, env, now: () => clock, fetchImpl: authority });

    const app = express();
    registerDeviceAccountRoutes(app, {
      runtime, resolveIdentity: async () => owner, isRequestOriginAllowed: async () => true,
    });

    await request(app).post('/api/platform-account/device/code/send')
      .send({ intent: 'register', identifierType: 'phone', identifier: '13800138000', referralCode: 'BADCODE1' })
      .expect(422, { error: 'invalid_referral_code' });

    await request(app).post('/api/platform-account/device/code/send')
      .send({ intent: 'register', identifierType: 'phone', identifier: '13800138000', referralCode: 'UH7K9M2P' })
      .expect(200);
    expect(sentPayloads[1].referralCode).toBe('UH7K9M2P');

    await request(app).post('/api/platform-account/device/code/verify')
      .send({ verificationId: 'verify-ref-1', code: '123456', password: 'Password123!', referralCode: 'UH7K9M2P' })
      .expect(200);
    expect(verifyPayloads[0].referralCode).toBe('UH7K9M2P');

    await request(app).post('/api/platform-account/register')
      .send({
        username: 'alice_ref',
        password: 'Password123!',
        referralCode: 'UH7K9M2P',
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
      })
      .expect(200);
    expect(registerPayloads[0].referralCode).toBe('UH7K9M2P');
  });
});

describe('UniHub OAuth 2.1 refresh token rotation', () => {
  it('rotates refreshToken single-flight before/after accessToken expiry, retries 401 commerce, preserves token on 503, clears on invalid_grant, and revokes on logout', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'unihub-refresh-test-'));
    try {
      let clock = Date.now();
      let currentAccess = 'access-1';
      let currentRefresh = 'refresh-1';
      const refreshExpiresAt = new Date(clock + 30 * 24 * 3600_000).toISOString();
      let oauthTokenCalls = 0;
      let oauthRevokeCalls = [];
      let refreshMode = 'ok';
      let storeCalls = 0;

      const rt = createDeviceAccountRuntime({
        dataDir: dir,
        env,
        now: () => clock,
        fetchImpl: async (url, init) => {
          const parsed = new URL(String(url));
          if (parsed.pathname === '/api/device/native/login') {
            return Response.json({
              status: 'issued',
              accessToken: currentAccess,
              expiresAt: new Date(clock + 3600_000).toISOString(),
              refreshToken: currentRefresh,
              refreshExpiresAt,
            });
          }
          if (parsed.pathname === '/api/device/session') {
            if (init.headers.Authorization !== `Bearer ${currentAccess}`) {
              return Response.json({ error: 'invalid_token' }, { status: 401 });
            }
            return Response.json({
              user: { id: 'actor', name: 'User', email: 'u@example.test' },
              accountId: 'payer',
              expiresAt: new Date(clock + 3600_000).toISOString(),
            });
          }
          if (parsed.pathname === '/api/device/store') {
            storeCalls += 1;
            if (init.headers.Authorization !== `Bearer ${currentAccess}`) {
              return Response.json({ error: 'invalid_token' }, { status: 401 });
            }
            return Response.json({ ok: true });
          }
          if (parsed.pathname === '/oauth/token') {
            oauthTokenCalls += 1;
            const body = JSON.parse(init.body);
            expect(body.grant_type).toBe('refresh_token');
            expect(body.client_id).toBe(env.OPENCHAMBER_UNIHUB_APP_ID);
            expect(body.refresh_token).toBe(currentRefresh);
            await new Promise((r) => setTimeout(r, 15));
            if (refreshMode === '503') {
              return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
            }
            if (refreshMode === 'invalid_grant') {
              return Response.json({ error: 'invalid_grant', reason: 'token_reuse_detected' }, { status: 400 });
            }
            currentAccess = `access-${oauthTokenCalls + 1}`;
            currentRefresh = `refresh-${oauthTokenCalls + 1}`;
            return Response.json({
              access_token: currentAccess,
              expires_at: new Date(clock + 3600_000).toISOString(),
              refresh_token: currentRefresh,
              refresh_expires_at: refreshExpiresAt,
            });
          }
          if (parsed.pathname === '/oauth/revoke') {
            oauthRevokeCalls.push(JSON.parse(init.body));
            return Response.json({});
          }
          if (parsed.pathname === '/api/device/logout') {
            return new Response(null, { status: 204 });
          }
          throw new Error(`Unexpected URL: ${parsed.pathname}`);
        },
      });

      const signedIn = await rt.passwordLogin(owner, loginInput);
      expect(signedIn.status).toBe('signed-in');

      // Advance past the 1h access expiry AND 2-min freshness window:
      // actor() must stay alive while refreshToken is valid, and concurrent verify() shares ONE rotation.
      clock += 2 * 3600_000;
      expect(rt.actor(owner).actingUserId).toBe('actor');
      await new Promise((r) => setTimeout(r, 40));
      expect(oauthTokenCalls).toBe(1);

      // Concurrent 401 commerce requests coalesce into ONE refresh call and both retry cleanly.
      const prevAccess = currentAccess;
      currentAccess = 'invalidated-by-server';
      const [s1, s2] = await Promise.all([
        rt.commerce(owner, 'store', 'GET'),
        rt.commerce(owner, 'store', 'GET'),
      ]);
      expect(s1.status).toBe(200);
      expect(s2.status).toBe(200);
      expect(oauthTokenCalls).toBe(2);
      expect(currentAccess).not.toBe(prevAccess);
      expect(storeCalls).toBeGreaterThanOrEqual(3);

      // Transient 503 preserves refreshToken (does NOT log user out).
      clock += 2 * 3600_000;
      refreshMode = '503';
      await expect(rt.refreshSession(owner, { force: true })).rejects.toMatchObject({ code: 'platform_unavailable' });
      refreshMode = 'ok';
      const recovered = await rt.refreshSession(owner, { force: true });
      expect(recovered.actingUserId).toBe('actor');
      expect(oauthTokenCalls).toBe(4);

      // logout() revokes refreshToken via /oauth/revoke.
      const tokenToRevoke = currentRefresh;
      await rt.logout(owner);
      expect(oauthRevokeCalls).toEqual([{ client_id: env.OPENCHAMBER_UNIHUB_APP_ID, token: tokenToRevoke }]);

      // invalid_grant clears the session completely.
      currentAccess = 'access-new';
      currentRefresh = 'refresh-new';
      await rt.passwordLogin(owner, loginInput);
      clock += 2 * 3600_000;
      refreshMode = 'invalid_grant';
      await expect(rt.refreshSession(owner, { force: true })).rejects.toMatchObject({ code: 'platform_session_expired' });
      expect(await rt.identitySession(owner)).toEqual({ status: 'signed-out', deviceAccount: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
