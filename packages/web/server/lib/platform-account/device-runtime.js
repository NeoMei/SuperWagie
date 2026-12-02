import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PlatformAccountError } from './runtime.js';
import { createDeviceSessionStore } from './device-session-store.js';
import { createDeviceProfileRuntime } from './profile.js';

const user = z.object({ id: z.string().min(1), name: z.string(), email: z.string() });
const upstreamSession = z.object({
  user, accountId: z.string().min(1), expiresAt: z.iso.datetime({ offset: true }),
  accessTier: z.enum(['free', 'paid']).default('paid'),
  usageMode: z.enum(['included', 'paid']).default('paid'),
});
const credential = z.object({ accessToken: z.string().min(1), expiresAt: z.iso.datetime({ offset: true }) });
const deviceStart = z.object({
  verificationUrl: z.url(), deviceCode: z.string().min(16), userCode: z.string().min(4).max(32),
  interval: z.number().int().positive().max(60), expiresIn: z.number().int().positive().max(3600),
});
const identitySchema = z.object({ type: z.enum(['client', 'session']), token: z.string().min(1) });
const denied = (code, status) => new PlatformAccountError(code, status);
const signedOut = { status: 'signed-out', deviceAccount: true };
const freshness = 60_000;

export function createDeviceAccountRuntime({ dataDir, env = process.env, fetchImpl = fetch, now = Date.now }) {
  const origin = new URL(env.OPENCHAMBER_UNIHUB_API_URL || 'https://unihub.quukk.com');
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
    !(origin.protocol === 'https:' || (origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
    throw new Error('Invalid UniHub device authority');
  }
  const appId = z.uuid().parse(env.OPENCHAMBER_UNIHUB_APP_ID || '909e1319-20f9-492c-a659-5d3d24bdcf9a');
  const store = createDeviceSessionStore(dataDir);
  const sessions = new Map();
  const attempts = new Map();

  const keyFor = (identity) => {
    const parsed = identitySchema.safeParse(identity);
    if (!parsed.success) throw denied('platform_runtime_auth_required', 401);
    return createHash('sha256').update(JSON.stringify([origin.origin, appId, parsed.data.type, parsed.data.token])).digest('hex');
  };
  const forget = (key) => {
    sessions.delete(key);
    store.remove(key);
  };
  const sessionFor = (key) => {
    let session = sessions.get(key);
    if (!session) {
      const saved = store.read(key);
      if (!saved) return null;
      session = { grant: credential.parse(saved) };
      sessions.set(key, session);
    }
    if (Date.parse(session.grant.expiresAt) <= now()) {
      forget(key);
      return null;
    }
    return session;
  };

  async function request(endpoint, method, body, token, readImage) {
    const headers = { Accept: readImage ? 'image/png,image/jpeg' : 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      const res = await fetchImpl(new URL('/api/device/' + endpoint, origin), {
        method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (readImage && res.ok) return { status: res.status, body: await readImage(res) };
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    } catch (error) {
      if (error instanceof PlatformAccountError) throw error;
      throw denied('platform_unavailable', 502);
    }
  }
  const result = (reply) => {
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    const code = z.string().regex(/^[a-z_]{1,64}$/).safeParse(reply.body?.error);
    throw denied(code.success ? code.data : 'platform_unavailable', reply.status);
  };
  const checkCurrent = (key, session) => {
    if (sessions.get(key) !== session) throw denied('platform_session_changed', 409);
  };

  function verify(key, session) {
    if (session.verifying) return session.verifying;
    session.verifying = (async () => {
      const reply = await request('session', 'GET', undefined, session.grant.accessToken);
      checkCurrent(key, session);
      if (reply.status === 401 || reply.status === 403) {
        forget(key);
        throw denied('platform_session_expired', 401);
      }
      const verified = upstreamSession.parse(result(reply));
      if (Date.parse(verified.expiresAt) <= now() || (session.verified && verified.user.id !== session.verified.user.id)) {
        forget(key);
        throw denied('platform_session_expired', 401);
      }
      session.verified = verified;
      session.checked = now();
      return {
        status: 'signed-in', deviceAccount: true, user: verified.user, expiresAt: verified.expiresAt,
        accessTier: verified.accessTier, usageMode: verified.usageMode,
      };
    })().finally(() => { delete session.verifying; });
    return session.verifying;
  }

  async function identitySession(identity) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session) return signedOut;
    try { return await verify(key, session); }
    catch (error) { if (error.code === 'platform_session_expired') return { status: 'expired', deviceAccount: true }; throw error; }
  }

  async function begin(identity, intent) {
    const key = keyFor(identity);
    if (intent !== 'login' && intent !== 'register') throw denied('invalid_request', 400);
    for (const [id, entry] of attempts) if (entry.deadline <= now()) attempts.delete(id);
    if (attempts.size >= 100 && !attempts.has(key)) throw denied('platform_login_busy', 429);
    const attempt = { deadline: now() + 15000 };
    attempts.set(key, attempt);
    try {
      const start = deviceStart.parse(result(await request('start', 'POST', { appId, intent })));
      if (attempts.get(key) !== attempt) throw denied('platform_login_expired', 409);
      const target = new URL(start.verificationUrl);
      const verificationPrefix = '/device/verify/';
      if (target.origin !== origin.origin || target.protocol !== origin.protocol || target.username || target.password ||
        target.search || target.hash || !target.pathname.startsWith(verificationPrefix) ||
        !z.uuid().safeParse(target.pathname.slice(verificationPrefix.length)).success) {
        throw denied('platform_response_invalid', 502);
      }
      Object.assign(attempt, { deviceCode: start.deviceCode, interval: start.interval, nextPoll: now() + start.interval * 1000, deadline: now() + start.expiresIn * 1000 });
      return { authorizationUrl: target.href, userCode: start.userCode, interval: start.interval, expiresIn: start.expiresIn };
    } catch (error) {
      if (attempts.get(key) === attempt) attempts.delete(key);
      throw error;
    }
  }

  async function poll(identity) {
    const key = keyFor(identity);
    const attempt = attempts.get(key);
    if (!attempt?.deviceCode || attempt.deadline <= now()) throw denied('platform_login_expired', 400);
    if (attempt.polling) return attempt.polling;
    if (attempt.nextPoll > now()) return { status: 'pending' };
    attempt.polling = (async () => {
      attempt.nextPoll = now() + attempt.interval * 1000;
      const reply = await request('token', 'POST', { appId, deviceCode: attempt.deviceCode });
      if (attempts.get(key) !== attempt) throw denied('platform_login_expired', 409);
      if (reply.body?.error === 'slow_down') {
        attempt.interval += 5;
        attempt.nextPoll = now() + attempt.interval * 1000;
        return { status: 'pending' };
      }
      if (reply.body?.error === 'authorization_pending') return { status: 'pending' };
      if (reply.status < 500) attempts.delete(key);
      const grant = credential.parse(result(reply));
      const session = { grant };
      store.write(key, grant);
      sessions.set(key, session);
      return verify(key, session);
    })().finally(() => { delete attempt.polling; });
    return attempt.polling;
  }

  function actor(identity) {
    const key = keyFor(identity);
    const session = sessions.get(key);
    if (!session?.verified || Date.parse(session.verified.expiresAt) <= now() || session.checked + 2 * freshness <= now()) {
      throw denied('platform_session_expired', 401);
    }
    if (session.checked + freshness <= now() && !session.verifying && (!session.retryAt || session.retryAt <= now())) {
      session.retryAt = now() + 5000;
      void verify(key, session).catch(() => {});
    }
    return {
      actingUserId: session.verified.user.id, billingAccountId: session.verified.accountId,
      authSession: createHash('sha256').update(session.grant.accessToken).digest('hex'), expiresAt: Date.parse(session.verified.expiresAt),
      accessTier: session.verified.accessTier, usageMode: session.verified.usageMode,
    };
  }
  async function refreshSession(identity) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session) throw denied('platform_session_expired', 401);
    if (!session.verified || session.checked + freshness <= now()) await verify(key, session);
    return actor(identity);
  }

  async function sessionRequest(key, session, endpoint, method, body, readImage) {
    const reply = await request(endpoint, method, body, session.grant.accessToken, readImage);
    checkCurrent(key, session);
    if (reply.status === 401) {
      forget(key);
      throw denied('platform_session_expired', 401);
    }
    return reply;
  }

  async function commerce(identity, endpoint, method, body) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session) throw denied('platform_session_expired', 401);
    return sessionRequest(key, session, endpoint, method, body);
  }

  const profile = createDeviceProfileRuntime(async (identity, endpoint, method, body, readImage, parseInput) => {
    try {
      const key = keyFor(identity);
      const session = sessionFor(key);
      if (!session) throw denied('platform_session_expired', 401);
      if (!session.verified) await verify(key, session);
      checkCurrent(key, session);
      let input;
      try { input = parseInput?.(); }
      catch { throw denied('invalid_request'); }
      const reply = await sessionRequest(key, session, endpoint, method, input, readImage);
      return { userId: session.verified.user.id, body: result(reply) };
    } catch (error) {
      if (error instanceof PlatformAccountError) throw error;
      throw denied('platform_unavailable', 502);
    }
  });

  async function logout(identity) {
    const key = keyFor(identity);
    attempts.delete(key);
    const session = sessionFor(key);
    if (session) {
      // The local client must be able to sign out even while UniHub is offline.
      // This bearer stays on this server. Upstream bounds its remaining lifetime.
      forget(key);
      await request('logout', 'POST', {}, session.grant.accessToken).catch(() => {});
    }
    return signedOut;
  }
  return { begin, poll, identitySession, refreshSession, actor, commerce, profile, logout,
    instancePrincipal: (identity) => ({ issuer: origin.origin, userId: actor(identity).actingUserId }),
  };
}
