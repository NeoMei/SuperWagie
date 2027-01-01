import { createHash } from 'node:crypto';
import { createDeviceMonitor } from './device-monitor.js';
import { z } from 'zod';
import { PlatformAccountError } from './runtime.js';
import { createDeviceSessionStore } from './device-session-store.js';
import { createDeviceProfileRuntime } from './profile.js';
import {
  resolveTrustedXuangeneWebOrigin,
  resolveXuangeneCliOrigin,
  resolveXuangeneWebOrigin,
  sanitizeXuangeneReturnTo,
} from './xuangene-web-origin.js';

const user = z.object({ id: z.string().min(1), name: z.string(), email: z.string(), phone: z.string().optional() });
const upstreamSession = z.object({
  user, accountId: z.string().min(1), expiresAt: z.iso.datetime({ offset: true }),
  accountKind: z.enum(['personal', 'enterprise']).nullable().optional(),
  accessTier: z.enum(['free', 'paid']).default('paid'),
  usageMode: z.enum(['included', 'paid']).default('paid'),
});
const credential = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
  refreshToken: z.string().min(1).optional(),
  refreshExpiresAt: z.iso.datetime({ offset: true }).optional(),
});
const oauthRefreshResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().int().positive().optional(),
  expires_at: z.iso.datetime({ offset: true }).optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_expires_in: z.number().int().positive().optional(),
  refresh_expires_at: z.iso.datetime({ offset: true }).optional(),
  user_id: z.string().min(1).optional(),
  account_id: z.string().min(1).optional(),
  app_id: z.string().min(1).optional(),
  scope: z.string().optional(),
});
const authorizationId = z.string().min(1).max(128);
const nativeAccountRequired = z.object({
  status: z.literal('account_required'), authorizationId, user,
  accounts: z.array(z.object({
    id: z.string().min(1), name: z.string().min(1), kind: z.enum(['personal', 'enterprise']),
  })).min(2).max(200),
});
const nativeMfaRequired = z.object({
  status: z.literal('mfa_required'), authorizationId,
  factors: z.array(z.enum(['Totp', 'BackupCode'])).min(1).max(2),
});
const nativeIssued = credential.extend({ status: z.literal('issued') });
const nativeLoginResult = z.discriminatedUnion('status', [nativeIssued, nativeAccountRequired, nativeMfaRequired]);
const nativeMfaResult = z.discriminatedUnion('status', [nativeIssued, nativeAccountRequired]);
const nativeRegistrationResult = z.object({
  registrationId: z.string().min(1), status: z.enum(['CREATED', 'UNKNOWN']), loginRequired: z.boolean(),
  retryAfter: z.number().int().nonnegative().max(86_400).optional(),
});
const nativePasswordIssues = z.array(z.enum([
  'too_short', 'too_long', 'too_many_bytes', 'control_character',
  'special_character_required', 'repeated_character', 'letter_case_and_digit_required',
  'sequential_character', 'pwned', 'contains_user_info', 'restricted_word',
])).max(16);
const nativePasswordPolicy = z.object({
  minLength: z.number().int().min(1).max(256).default(8),
  maxLength: z.number().int().min(1).max(1024).default(256),
  characterTypesMin: z.number().int().min(1).max(4).default(1),
  rejectSequences: z.boolean().default(true),
  rejectPwned: z.boolean().default(true),
  rejectUserInfo: z.boolean().default(true),
  asciiPrintableOnly: z.boolean().default(true),
});
const nativeSignInMethod = z.object({
  identifier: z.enum(['email', 'username', 'phone']),
  password: z.boolean(),
  verificationCode: z.boolean(),
});
const nativeMethodsResult = z.object({
  signIn: z.object({ methods: z.array(nativeSignInMethod).min(1).max(6) }),
  signUp: z.object({
    enabled: z.boolean(),
    identifiers: z.array(z.enum(['email', 'username', 'phone'])).max(6),
    password: z.boolean(),
    verify: z.boolean(),
  }),
  forgotPassword: z.object({
    email: z.boolean(),
    phone: z.boolean(),
    url: z.string().url().nullable().optional(),
  }).optional(),
  passwordPolicy: nativePasswordPolicy,
});
const nativeVerificationChallenge = z.object({
  status: z.literal('verification_required'),
  verificationId: authorizationId,
  intent: z.enum(['register', 'login']),
  identifierType: z.enum(['email', 'phone']),
  identifier: z.string().min(1).max(254),
  requirePassword: z.boolean(),
  resendAfter: z.number().int().positive().max(86_400),
});
const nativeRetryAfter = z.number().int().positive().max(86_400);
const registrationUsername = z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/);
const loginUsername = z.string().trim().regex(/^[A-Za-z0-9_.@+-]{1,128}$/);
const loginEmail = z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
const loginPhone = z.string().trim().regex(/^[+\d][\d\s\-()]{6,31}$/);
const passwordLoginInput = z.object({
  identifierType: z.enum(['email', 'username', 'phone']).optional(),
  identifier: z.string().min(1).max(254).optional(),
  username: z.string().min(1).max(254).optional(),
  password: z.string().min(1).max(512),
}).strict().superRefine((data, ctx) => {
  const hasIdentifier = data.identifier !== undefined;
  const hasUsername = data.username !== undefined;
  if (hasIdentifier === hasUsername) {
    ctx.addIssue({ code: 'custom', message: 'identifier_required' });
    return;
  }
  const raw = (hasIdentifier ? data.identifier : data.username).trim();
  const type = data.identifierType ?? (raw.includes('@') ? 'email' : loginPhone.safeParse(raw).success ? 'phone' : 'username');
  const valid = type === 'email'
    ? loginEmail.safeParse(raw).success
    : type === 'phone'
      ? loginPhone.safeParse(raw).success
      : loginUsername.safeParse(raw).success;
  if (!valid) ctx.addIssue({ code: 'custom', message: 'invalid_identifier' });
});
const codeSendInput = z.object({
  intent: z.enum(['register', 'login']),
  identifierType: z.enum(['email', 'phone']),
  identifier: z.string().min(1).max(254),
  referralCode: z.string().trim().max(32).optional(),
}).strict().superRefine((data, ctx) => {
  const raw = data.identifier.trim();
  const valid = data.identifierType === 'email'
    ? loginEmail.safeParse(raw).success
    : loginPhone.safeParse(raw).success;
  if (!valid) ctx.addIssue({ code: 'custom', message: 'invalid_identifier' });
});
const codeResendInput = z.object({
  verificationId: authorizationId,
}).strict();
const codeVerifyInput = z.object({
  verificationId: authorizationId,
  code: z.string().trim().max(64).optional(),
  password: z.string().max(512).optional(),
  referralCode: z.string().trim().max(32).optional(),
}).strict();
const authorizeInput = z.object({
  authorizationId, accountId: z.string().min(1).max(128), shareProfile: z.boolean(),
}).strict();
const mfaInput = z.object({
  authorizationId, factor: z.enum(['Totp', 'BackupCode']), code: z.string().trim().min(1).max(128),
}).strict();
const registrationInput = z.object({
  username: registrationUsername, password: z.string().max(512).optional(), email: z.string().max(254).optional(),
  displayName: z.string().max(160).refine(value => [...value].length <= 80).optional(),
  referralCode: z.string().trim().max(32).optional(),
  idempotencyKey: z.string().min(1).max(128).refine(value => value.trim() === value),
}).strict();
const agentwikiHandoffInput = z.object({
  origin: z.string().trim().max(256).optional(),
  returnTo: z.string().trim().max(512).optional(),
}).strict();
const xiashuoHandoffInput = z.object({
  origin: z.string().trim().max(256).optional(),
  returnTo: z.string().trim().max(512).optional(),
}).strict();
const xuangeneHandoffInput = z.object({
  origin: z.string().trim().max(256).optional(),
  returnTo: z.string().trim().max(512).optional(),
}).strict();
const optionalTrimmedString = z.string().trim().min(1);
const agentwikiHandoffReady = z.object({
  status: z.literal('ready'),
  handoffCode: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
});
const agentwikiLegacyPasswordRequired = z.object({
  status: z.literal('legacy_password_required'),
});
const DEFAULT_UNIHUB_ORIGIN = 'https://unihub.quukk.com';
const DEFAULT_AGENTWIKI_WEB_ORIGIN = 'https://agentwiki.quukk.com';
const DEFAULT_XIASHUO_WEB_ORIGIN = 'https://agentsbb.quukk.com';
const isLoopbackHost = (hostname) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
const sanitizeAgentWikiReturnTo = (raw) => {
  const parsed = optionalTrimmedString.safeParse(raw);
  if (!parsed.success) return '/dashboard';
  const trimmed = parsed.data;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/api/') || trimmed.startsWith('/unihub')) {
    return '/dashboard';
  }
  return trimmed;
};
const resolveTrustedAgentWikiOrigin = (requestedOrigin, configuredOrigin) => {
  const allowed = new Set([DEFAULT_AGENTWIKI_WEB_ORIGIN]);
  const configured = optionalTrimmedString.safeParse(configuredOrigin);
  let configuredCleanOrigin = null;
  if (configured.success) {
    const parsedConfigured = new URL(configured.data);
    if (parsedConfigured.username || parsedConfigured.password || parsedConfigured.search || parsedConfigured.hash
      || !['https:', 'http:'].includes(parsedConfigured.protocol)) {
      throw new Error('Invalid OPENCHAMBER_AGENTWIKI_WEB_ORIGIN');
    }
    configuredCleanOrigin = parsedConfigured.origin;
    allowed.add(configuredCleanOrigin);
  }
  const requested = optionalTrimmedString.safeParse(requestedOrigin);
  const candidate = requested.success
    ? requested.data
    : (configuredCleanOrigin ?? DEFAULT_AGENTWIKI_WEB_ORIGIN);
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw denied('invalid_agentwiki_origin', 400);
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw denied('invalid_agentwiki_origin', 400);
  }
  const isLoopbackHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (!allowed.has(parsed.origin) && !isLoopbackHttp) {
    throw denied('invalid_agentwiki_origin', 400);
  }
  return parsed.origin;
};
const sanitizeXiashuoReturnTo = (raw) => {
  const parsed = optionalTrimmedString.safeParse(raw);
  if (!parsed.success) return '/app';
  const trimmed = parsed.data;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/api/') || trimmed.startsWith('/unihub') || trimmed.startsWith('/app/unihub')) {
    return '/app';
  }
  return trimmed;
};
const resolveTrustedXiashuoOrigin = (requestedOrigin, configuredOrigin) => {
  const allowed = new Set([DEFAULT_XIASHUO_WEB_ORIGIN]);
  const configured = optionalTrimmedString.safeParse(configuredOrigin);
  let configuredCleanOrigin = null;
  if (configured.success) {
    const parsedConfigured = new URL(configured.data);
    if (parsedConfigured.username || parsedConfigured.password || parsedConfigured.search || parsedConfigured.hash
      || !['https:', 'http:'].includes(parsedConfigured.protocol)) {
      throw new Error('Invalid OPENCHAMBER_XIASHUO_WEB_ORIGIN');
    }
    configuredCleanOrigin = parsedConfigured.origin;
    allowed.add(configuredCleanOrigin);
  }
  const requested = optionalTrimmedString.safeParse(requestedOrigin);
  const candidate = requested.success
    ? requested.data
    : (configuredCleanOrigin ?? DEFAULT_XIASHUO_WEB_ORIGIN);
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw denied('invalid_xiashuo_origin', 400);
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw denied('invalid_xiashuo_origin', 400);
  }
  const isLoopbackHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (!allowed.has(parsed.origin) && !isLoopbackHttp) {
    throw denied('invalid_xiashuo_origin', 400);
  }
  return parsed.origin;
};
const deviceStart = z.object({
  verificationUrl: z.url(), deviceCode: z.string().min(16), userCode: z.string().min(4).max(32),
  interval: z.number().int().positive().max(60), expiresIn: z.number().int().positive().max(3600),
});
const identitySchema = z.object({ type: z.enum(['client', 'session']), token: z.string().min(1) });
const denied = (code, status) => new PlatformAccountError(code, status);
const parseInput = (schema, value) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw denied('invalid_request', 400);
  return parsed.data;
};
const parseResponse = (schema, value) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw denied('platform_response_invalid', 502);
  return parsed.data;
};
const signedOut = { status: 'signed-out', deviceAccount: true };
const freshness = 60_000;
const REFRESH_LEEWAY_MS = 5 * 60_000;
const TRANSIENT_REFRESH_RETRY_MS = 5_000;
const nativeAuthorizationLifetime = 5 * 60_000;
const retryAfterFrom = (body, header) => {
  const bodyValue = nativeRetryAfter.safeParse(body?.retry_after);
  if (bodyValue.success) return bodyValue.data;
  const headerValue = nativeRetryAfter.safeParse(Number(header));
  return headerValue.success ? headerValue.data : undefined;
};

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
  const forgetIfCurrent = (key, session) => {
    if (sessions.get(key) === session) forget(key);
  };
  const authSessionFor = (grant) => createHash('sha256').update(grant.accessToken).digest('hex');
  const accessValid = (grant) => Date.parse(grant.expiresAt) > now();
  const refreshUsable = (grant) => Boolean(
    grant.refreshToken && (!grant.refreshExpiresAt || Date.parse(grant.refreshExpiresAt) > now()),
  );
  const refreshDue = (grant) => refreshUsable(grant) && Date.parse(grant.expiresAt) - now() <= REFRESH_LEEWAY_MS;
  const sessionFor = (key) => {
    let session = sessions.get(key);
    if (!session) {
      let saved;
      try {
        saved = store.read(key);
      } catch {
        forget(key);
        return null;
      }
      if (!saved) return null;
      const parsed = credential.safeParse(saved);
      if (!parsed.success) {
        forget(key);
        return null;
      }
      session = { grant: parsed.data, authSession: authSessionFor(parsed.data) };
      sessions.set(key, session);
    }
    if (!accessValid(session.grant) && !refreshUsable(session.grant)) {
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
  async function oauthRequest(path, body) {
    try {
      const res = await fetchImpl(new URL(path, origin), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      let parsed = null;
      try { parsed = await res.json(); } catch { parsed = null; }
      return {
        status: res.status,
        body: parsed,
        retryAfter: retryAfterFrom(parsed, res.headers.get('Retry-After')),
      };
    } catch {
      throw denied('platform_unavailable', 502);
    }
  }
  const result = (reply) => {
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    const code = z.string().regex(/^[a-z_]{1,64}$/).safeParse(reply.body?.error);
    if (!code.success) throw denied('platform_unavailable', reply.status);
    const passwordIssues = code.data === 'invalid_password' ? nativePasswordIssues.safeParse(reply.body?.password_issues) : null;
    const retryAfter = code.data === 'rate_limited' ? nativeRetryAfter.safeParse(reply.body?.retry_after) : null;
    const error = new PlatformAccountError(code.data, reply.status, undefined,
      passwordIssues?.success ? passwordIssues.data : undefined, retryAfter?.success ? retryAfter.data : undefined);
    if (code.data === 'invalid_password' && reply.body?.codeVerified === true) error.codeVerified = true;
    throw error;
  };
  const checkCurrent = (key, session) => {
    if (sessions.get(key) !== session) throw denied('platform_session_changed', 409);
  };

  function refreshGrant(key, session, { rejectedAccessToken } = {}) {
    if (rejectedAccessToken && session.grant.accessToken !== rejectedAccessToken) return Promise.resolve(session);
    if (session.refreshing) return session.refreshing;
    const task = (async () => {
      checkCurrent(key, session);
      const current = session.grant;
      const accessUsable = accessValid(current);
      if (!refreshUsable(current)) {
        if (rejectedAccessToken || !accessUsable) {
          forgetIfCurrent(key, session);
          throw denied('platform_session_expired', 401);
        }
        return session;
      }
      if (!rejectedAccessToken && accessUsable && Date.parse(current.expiresAt) - now() > REFRESH_LEEWAY_MS) {
        return session;
      }
      if (session.refreshRetryAt && session.refreshRetryAt > now()) {
        if (!rejectedAccessToken && accessUsable) return session;
        throw session.refreshError ?? denied('platform_unavailable', 502);
      }
      let reply;
      try {
        reply = await oauthRequest('/oauth/token', {
          grant_type: 'refresh_token',
          client_id: appId,
          refresh_token: current.refreshToken,
        });
      } catch (error) {
        session.refreshRetryAt = now() + TRANSIENT_REFRESH_RETRY_MS;
        session.refreshError = error;
        throw error;
      }
      checkCurrent(key, session);
      const failureCode = z.string().regex(/^[a-z_]{1,64}$/).safeParse(reply.body?.error);
      if (reply.status === 401 || (reply.status === 400 && failureCode.success
        && ['invalid_grant', 'unauthorized_client'].includes(failureCode.data))) {
        forgetIfCurrent(key, session);
        throw denied('platform_session_expired', 401);
      }
      if (reply.status === 429) {
        const error = new PlatformAccountError('rate_limited', 429, undefined, undefined, reply.retryAfter);
        session.refreshRetryAt = now() + (reply.retryAfter ?? 15) * 1000;
        session.refreshError = error;
        throw error;
      }
      if (reply.status === 403) {
        const error = denied('platform_account_forbidden', 403);
        session.refreshRetryAt = now() + 15_000;
        session.refreshError = error;
        throw error;
      }
      if (reply.status < 200 || reply.status >= 300) {
        const error = reply.status >= 500
          ? denied('platform_unavailable', 502)
          : new PlatformAccountError(
              failureCode.success ? failureCode.data : 'platform_unavailable',
              reply.status,
              undefined,
              undefined,
              reply.retryAfter,
            );
        session.refreshRetryAt = now() + TRANSIENT_REFRESH_RETRY_MS;
        session.refreshError = error;
        throw error;
      }
      const parsed = parseResponse(oauthRefreshResponse, reply.body);
      if ((parsed.app_id && parsed.app_id !== appId)
        || (parsed.user_id && session.verified && parsed.user_id !== session.verified.user.id)) {
        forgetIfCurrent(key, session);
        throw denied('platform_response_invalid', 502);
      }
      const nextExpiresAt = parsed.expires_at
        ?? new Date(now() + (parsed.expires_in ?? 3600) * 1000).toISOString();
      const nextRefreshExpiresAt = parsed.refresh_expires_at ?? current.refreshExpiresAt;
      const nextGrant = {
        accessToken: parsed.access_token,
        expiresAt: nextExpiresAt,
        refreshToken: parsed.refresh_token ?? current.refreshToken,
      };
      if (nextRefreshExpiresAt) nextGrant.refreshExpiresAt = nextRefreshExpiresAt;
      if (Date.parse(nextGrant.expiresAt) <= now()
        || (nextGrant.refreshExpiresAt && Date.parse(nextGrant.refreshExpiresAt) <= now())) {
        forgetIfCurrent(key, session);
        throw denied('platform_session_expired', 401);
      }
      store.write(key, nextGrant);
      checkCurrent(key, session);
      if (session.verified) {
        session.verified = {
          ...session.verified,
          accountId: parsed.account_id ?? session.verified.accountId,
          expiresAt: nextGrant.expiresAt,
        };
      }
      session.grant = nextGrant;
      delete session.refreshRetryAt;
      delete session.refreshError;
      return session;
    })();
    session.refreshing = task;
    void task.finally(() => { if (session.refreshing === task) delete session.refreshing; }).catch(() => {});
    return task;
  }

  async function ensureFreshGrant(key, session) {
    if (!accessValid(session.grant) && !refreshUsable(session.grant)) {
      forgetIfCurrent(key, session);
      throw denied('platform_session_expired', 401);
    }
    if (!refreshDue(session.grant)) return;
    try {
      await refreshGrant(key, session);
    } catch (error) {
      if (accessValid(session.grant) && error instanceof PlatformAccountError
        && ['platform_unavailable', 'rate_limited', 'platform_account_forbidden'].includes(error.code)) return;
      throw error;
    }
  }

  function verify(key, session) {
    if (session.verifying) return session.verifying;
    session.verifying = (async () => {
      await ensureFreshGrant(key, session);
      let reply = await request('session?appId=' + appId, 'GET', undefined, session.grant.accessToken);
      checkCurrent(key, session);
      if (reply.status === 401) {
        await refreshGrant(key, session, { rejectedAccessToken: session.grant.accessToken });
        checkCurrent(key, session);
        reply = await request('session?appId=' + appId, 'GET', undefined, session.grant.accessToken);
        checkCurrent(key, session);
      }
      if (reply.status === 401 || reply.status === 403) {
        forgetIfCurrent(key, session);
        throw denied('platform_session_expired', 401);
      }
      const verified = upstreamSession.parse(result(reply));
      if (Date.parse(verified.expiresAt) <= now() || (session.verified && verified.user.id !== session.verified.user.id)) {
        forgetIfCurrent(key, session);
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

  const pruneAttempts = () => {
    for (const [id, entry] of attempts) if (entry.deadline <= now()) attempts.delete(id);
  };
  const checkNativeAttempt = (key, attempt, expectedAuthorizationId) => {
    if (!attempt) throw denied('platform_login_expired', 400);
    if (attempts.get(key) === attempt && attempt.deadline <= now()) attempts.delete(key);
    if (attempts.get(key) !== attempt || attempt.kind !== 'native'
      || attempt.authorizationId !== expectedAuthorizationId || attempt.deadline <= now()) {
      throw denied('platform_login_expired', 400);
    }
  };
  const startNativeAttempt = (key) => {
    pruneAttempts();
    if (attempts.size >= 100 && !attempts.has(key)) throw denied('platform_login_busy', 429);
    const attempt = { kind: 'native', authorizationId: null, deadline: now() + nativeAuthorizationLifetime };
    attempts.set(key, attempt);
    return attempt;
  };
  const persistGrant = (key, grant, attempt, expectedAuthorizationId) => {
    const session = { grant, authSession: authSessionFor(grant) };
    store.write(key, grant);
    sessions.set(key, session);
    return (async () => {
      try {
        const result = await verify(key, session);
        if (attempt) checkNativeAttempt(key, attempt, expectedAuthorizationId);
        if (attempt && attempts.get(key) === attempt) attempts.delete(key);
        return result;
      } catch (error) {
        if (attempt && sessions.get(key) === session && attempts.get(key) !== attempt) forget(key);
        throw error;
      }
    })();
  };
  const nativeExchange = async (key, attempt, expectedAuthorizationId, endpoint, body, schema) => {
    checkNativeAttempt(key, attempt, expectedAuthorizationId);
    const reply = await request(endpoint, 'POST', { appId, ...body });
    checkNativeAttempt(key, attempt, expectedAuthorizationId);
    const response = parseResponse(schema, result(reply));
    if (response.status === 'issued') {
      const issuedGrant = {
        accessToken: response.accessToken,
        expiresAt: response.expiresAt,
      };
      if (response.refreshToken) issuedGrant.refreshToken = response.refreshToken;
      if (response.refreshExpiresAt) issuedGrant.refreshExpiresAt = response.refreshExpiresAt;
      return persistGrant(key, issuedGrant, attempt, expectedAuthorizationId);
    }
    attempt.authorizationId = response.authorizationId;
    return response;
  };

  async function begin(identity, intent) {
    const key = keyFor(identity);
    if (intent !== 'login' && intent !== 'register') throw denied('invalid_request', 400);
    pruneAttempts();
    if (attempts.size >= 100 && !attempts.has(key)) throw denied('platform_login_busy', 429);
    const attempt = { kind: 'browser', deadline: now() + 15000 };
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
      return persistGrant(key, grant);
    })().finally(() => { delete attempt.polling; });
    return attempt.polling;
  }

  let cachedMethods = null;
  const fallbackAuthMethods = { passwordLogin: true, registration: true, browserLogin: false };

  async function authMethods(identity) {
    keyFor(identity);
    if (cachedMethods && cachedMethods.expiresAt > now()) return cachedMethods.value;
    try {
      const reply = await request('native/methods?appId=' + encodeURIComponent(appId), 'GET');
      if (reply.status >= 200 && reply.status < 300) {
        const parsed = nativeMethodsResult.safeParse(reply.body);
        if (parsed.success) {
          const data = parsed.data;
          let passwordRecoveryUrl = null;
          if (data.forgotPassword?.url) {
            try {
              const recovery = new URL(data.forgotPassword.url);
              if (recovery.origin === origin.origin && recovery.protocol === origin.protocol && !recovery.username && !recovery.password) {
                passwordRecoveryUrl = recovery.href;
              }
            } catch {
              passwordRecoveryUrl = null;
            }
          }
          const value = {
            passwordLogin: data.signIn.methods.some((method) => method.password || method.verificationCode),
            registration: data.signUp.enabled && data.signUp.identifiers.length > 0,
            browserLogin: false,
            ...(passwordRecoveryUrl ? { passwordRecoveryUrl } : {}),
            signInMethods: data.signIn.methods,
            signUp: data.signUp,
            passwordPolicy: data.passwordPolicy,
          };
          cachedMethods = { value, expiresAt: now() + 30_000 };
          return value;
        }
      }
    } catch {
      // Older UniHub deployments do not expose /api/device/native/methods yet.
    }
    return fallbackAuthMethods;
  }

  async function passwordLogin(identity, input) {
    const key = keyFor(identity);
    const parsed = parseInput(passwordLoginInput, input);
    const raw = (parsed.identifier ?? parsed.username).trim();
    const inferredType = parsed.identifierType ?? (raw.includes('@') ? 'email' : loginPhone.safeParse(raw).success ? 'phone' : 'username');
    const upstreamBody = (parsed.identifier !== undefined || parsed.identifierType !== undefined || inferredType !== 'username')
      ? { identifierType: inferredType, identifier: inferredType === 'email' ? raw.toLowerCase() : raw, password: parsed.password }
      : { username: raw, password: parsed.password };
    const attempt = startNativeAttempt(key);
    try {
      return await nativeExchange(key, attempt, null, 'native/login', upstreamBody, nativeLoginResult);
    } catch (error) {
      let failure = error;
      if (failure instanceof PlatformAccountError && failure.code === 'invalid_request' && upstreamBody.identifier !== undefined) {
        try {
          return await nativeExchange(key, attempt, null, 'native/login', { username: raw, password: parsed.password }, nativeLoginResult);
        } catch (fallbackError) {
          failure = fallbackError;
        }
      }
      if (attempts.get(key) === attempt) attempts.delete(key);
      if (failure instanceof PlatformAccountError && failure.code === 'user_not_found') {
        throw denied('invalid_credentials', 401);
      }
      throw failure;
    }
  }

  async function sendVerificationCode(identity, input) {
    const key = keyFor(identity);
    const body = parseInput(codeSendInput, input);
    const attempt = startNativeAttempt(key);
    attempt.deadline = now() + 10 * 60_000;
    try {
      checkNativeAttempt(key, attempt, null);
      const reply = await request('native/code/send', 'POST', {
        appId,
        intent: body.intent,
        identifierType: body.identifierType,
        identifier: body.identifierType === 'email' ? body.identifier.trim().toLowerCase() : body.identifier.trim(),
        ...(body.intent === 'register' && body.referralCode ? { referralCode: body.referralCode } : {}),
      });
      checkNativeAttempt(key, attempt, null);
      const challenge = parseResponse(nativeVerificationChallenge, result(reply));
      attempt.authorizationId = challenge.verificationId;
      return challenge;
    } catch (error) {
      if (attempts.get(key) === attempt) attempts.delete(key);
      if (body.intent === 'login' && error instanceof PlatformAccountError && error.code === 'user_not_found') {
        throw denied('invalid_credentials', 401);
      }
      throw error;
    }
  }

  async function resendVerificationCode(identity, input) {
    const key = keyFor(identity);
    const body = parseInput(codeResendInput, input);
    const attempt = attempts.get(key);
    checkNativeAttempt(key, attempt, body.verificationId);
    const reply = await request('native/code/resend', 'POST', { appId, verificationId: body.verificationId });
    checkNativeAttempt(key, attempt, body.verificationId);
    const challenge = parseResponse(nativeVerificationChallenge, result(reply));
    attempt.authorizationId = challenge.verificationId;
    return challenge;
  }

  async function verifyVerificationCode(identity, input) {
    const key = keyFor(identity);
    const body = parseInput(codeVerifyInput, input);
    const payload = { verificationId: body.verificationId };
    if (body.code !== undefined && body.code.length > 0) payload.code = body.code;
    if (body.password !== undefined && body.password.length > 0) payload.password = body.password;
    if (body.referralCode !== undefined && body.referralCode.length > 0) payload.referralCode = body.referralCode;
    return nativeExchange(key, attempts.get(key), body.verificationId, 'native/code/verify', payload, nativeLoginResult);
  }

  async function authorize(identity, input) {
    const key = keyFor(identity);
    const body = parseInput(authorizeInput, input);
    return nativeExchange(key, attempts.get(key), body.authorizationId, 'native/authorize', body, nativeIssued);
  }

  async function completeMfa(identity, input) {
    const key = keyFor(identity);
    const body = parseInput(mfaInput, input);
    return nativeExchange(key, attempts.get(key), body.authorizationId, 'native/mfa', body, nativeMfaResult);
  }

  async function register(identity, input) {
    keyFor(identity);
    const body = parseInput(registrationInput, input);
    const passwordIssues = [];
    if (body.password !== undefined) {
      const length = [...body.password].length;
      if (length < 8) passwordIssues.push('too_short');
      if (length > 128) passwordIssues.push('too_long');
      if (Buffer.byteLength(body.password, 'utf8') > 72) passwordIssues.push('too_many_bytes');
      if (/\p{Cc}/u.test(body.password)) passwordIssues.push('control_character');
    }
    if (passwordIssues.length) throw new PlatformAccountError('invalid_password', 400, undefined, passwordIssues);
    const reply = await request('native/register', 'POST', { appId, ...body });
    return parseResponse(nativeRegistrationResult, result(reply));
  }

  function actor(identity) {
    const key = keyFor(identity);
    const session = sessions.get(key);
    if (!session?.verified) {
      throw denied('platform_session_expired', 401);
    }
    const verifiedExpiresAt = Date.parse(session.verified.expiresAt);
    const refreshExpiresAt = session.grant.refreshToken
      ? (session.grant.refreshExpiresAt ? Date.parse(session.grant.refreshExpiresAt) : Number.MAX_SAFE_INTEGER)
      : NaN;
    const refreshStillValid = Number.isFinite(refreshExpiresAt) && refreshExpiresAt > now();
    const effectiveExpiresAt = verifiedExpiresAt > now() ? verifiedExpiresAt : (refreshStillValid ? refreshExpiresAt : 0);
    if (effectiveExpiresAt <= now()) {
      forgetIfCurrent(key, session);
      throw denied('platform_session_expired', 401);
    }
    if ((session.checked + freshness <= now() || refreshDue(session.grant))
      && !session.verifying && !session.refreshing
      && (!session.retryAt || session.retryAt <= now())
      && (!session.refreshRetryAt || session.refreshRetryAt <= now())) {
      session.retryAt = now() + 5000;
      void verify(key, session).catch(() => {});
    }
    return {
      actingUserId: session.verified.user.id, billingAccountId: session.verified.accountId,
      authSession: session.authSession ?? authSessionFor(session.grant), expiresAt: effectiveExpiresAt,
      accessTier: session.verified.accessTier, usageMode: session.verified.usageMode,
      accountKind: session.verified.accountKind ?? null,
    };
  }
  async function refreshSession(identity, { force = false } = {}) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session) throw denied('platform_session_expired', 401);
    if (force) {
      delete session.refreshRetryAt;
      delete session.refreshError;
      await verify(key, session);
    }
    else {
      await ensureFreshGrant(key, session);
      if (!session.verified || session.checked + freshness <= now()) await verify(key, session);
    }
    return actor(identity);
  }

  async function sessionRequest(key, session, endpoint, method, body, readImage) {
    await ensureFreshGrant(key, session);
    checkCurrent(key, session);
    let usedToken = session.grant.accessToken;
    let reply = await request(endpoint, method, body, usedToken, readImage);
    checkCurrent(key, session);
    if (reply.status === 401) {
      await refreshGrant(key, session, { rejectedAccessToken: usedToken });
      checkCurrent(key, session);
      usedToken = session.grant.accessToken;
      reply = await request(endpoint, method, body, usedToken, readImage);
      checkCurrent(key, session);
      if (reply.status === 401) {
        forgetIfCurrent(key, session);
        throw denied('platform_session_expired', 401);
      }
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

  const sendMonitor = createDeviceMonitor({ origin, appId, fetchImpl, now, env });
  function monitor(identity, input, signal) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session?.verified) throw denied('monitoring_unavailable', 403);
    return sendMonitor(session, input, () => sessions.get(key) === session
      && Date.parse(session.verified.expiresAt) > now(), signal);
  }

  async function logout(identity) {
    const key = keyFor(identity);
    attempts.delete(key);
    const session = sessionFor(key);
    if (session) {
      const grant = session.grant;
      // The local client must be able to sign out even while UniHub is offline.
      // This bearer stays on this server. Upstream bounds its remaining lifetime.
      forget(key);
      await Promise.all([
        request('logout', 'POST', {}, grant.accessToken).catch(() => {}),
        grant.refreshToken
          ? oauthRequest('/oauth/revoke', { client_id: appId, token: grant.refreshToken }).catch(() => {})
          : Promise.resolve(),
      ]);
    }
    return signedOut;
  }

  const isCrossEnvironmentDefaultTarget = (targetOrigin, defaultOrigin, configuredOrigin) => (
    targetOrigin === defaultOrigin
    && !optionalTrimmedString.safeParse(configuredOrigin).success
    && origin.origin !== DEFAULT_UNIHUB_ORIGIN
    && !isLoopbackHost(origin.hostname)
  );
  const extractSafeHandoffDiagnostic = (response, payload) => {
    const rawCode = typeof payload?.code === 'string'
      ? payload.code
      : (typeof payload?.error === 'string' ? payload.error : undefined);
    const code = rawCode && /^[A-Za-z0-9_.:-]{1,64}$/.test(rawCode) ? rawCode : undefined;
    const rawRequestId = response?.headers?.get?.('x-request-id')
      ?? (typeof payload?.requestId === 'string' ? payload.requestId : undefined);
    const requestId = typeof rawRequestId === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(rawRequestId)
      ? rawRequestId
      : undefined;
    const diagnostic = {};
    if (typeof response?.status === 'number') diagnostic.httpStatus = response.status;
    if (code) diagnostic.code = code;
    if (requestId) diagnostic.requestId = requestId;
    return diagnostic;
  };
  const handoffEndpoint = (targetOrigin) => new URL('/api/auth/unihub/seamless/device-handoff', targetOrigin);
  async function seamlessHandoffOutcome(session, targetOrigin) {
    let response;
    try {
      response = await fetchImpl(handoffEndpoint(targetOrigin), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accessToken: session.grant.accessToken }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      const code = isTimeout ? 'timeout' : 'network_error';
      console.warn('[platform-account] seamless handoff request failed', {
        targetOrigin,
        code,
        errorName: typeof error?.name === 'string' ? error.name : 'Error',
      });
      return { kind: 'unavailable', diagnostic: { code } };
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const diagnostic = extractSafeHandoffDiagnostic(response, payload);
      console.warn('[platform-account] seamless handoff rejected', {
        targetOrigin,
        ...diagnostic,
      });
      return {
        kind: 'unavailable',
        ...(response.status === 404 ? {} : { diagnostic }),
      };
    }
    const parsedReady = agentwikiHandoffReady.safeParse(payload);
    if (parsedReady.success) {
      return { kind: 'ready', handoffCode: parsedReady.data.handoffCode };
    }
    if (agentwikiLegacyPasswordRequired.safeParse(payload).success) {
      return { kind: 'legacy_password_required' };
    }
    const diagnostic = { code: 'invalid_response' };
    console.warn('[platform-account] seamless handoff returned invalid payload', {
      targetOrigin,
      ...diagnostic,
    });
    return { kind: 'unavailable', diagnostic };
  }

  async function seamlessWebHandoff(identity, targetOrigin, safeReturnTo, { checkDefaultTargetEnvironment = null, handoffPath = '/unihub' } = {}) {
    const key = keyFor(identity);
    const directUrl = `${targetOrigin}${safeReturnTo}`;

    const session = sessionFor(key);
    if (!session) {
      return { status: 'signed-out', centralUserId: null, url: directUrl };
    }
    try {
      await ensureFreshGrant(key, session);
      if (!session.verified || session.checked + freshness <= now() || !accessValid(session.grant)) {
        await verify(key, session);
      }
      checkCurrent(key, session);
    } catch (error) {
      if (error instanceof PlatformAccountError && (error.code === 'platform_session_expired' || error.code === 'platform_session_changed')) {
        return { status: 'signed-out', centralUserId: null, url: directUrl };
      }
      throw error;
    }

    const centralUserId = session.verified.user.id;
    if (
      checkDefaultTargetEnvironment
      && isCrossEnvironmentDefaultTarget(
        targetOrigin,
        checkDefaultTargetEnvironment.defaultOrigin,
        checkDefaultTargetEnvironment.configuredOrigin,
      )
    ) {
      const diagnostic = {
        code: 'environment_mismatch',
        authorityOrigin: origin.origin,
        targetOrigin,
      };
      console.warn('[platform-account] skipped seamless handoff due to UniHub environment mismatch', diagnostic);
      return {
        status: 'direct',
        centralUserId,
        url: directUrl,
        reason: 'environment_mismatch',
        diagnostic,
      };
    }

    const usedToken = session.grant.accessToken;
    let outcome = await seamlessHandoffOutcome(session, targetOrigin);
    if (outcome.kind === 'unavailable' && outcome.diagnostic?.httpStatus === 401 && refreshUsable(session.grant)) {
      try {
        await refreshGrant(key, session, { rejectedAccessToken: usedToken });
        checkCurrent(key, session);
        outcome = await seamlessHandoffOutcome(session, targetOrigin);
      } catch (error) {
        if (error instanceof PlatformAccountError && (error.code === 'platform_session_expired' || error.code === 'platform_session_changed')) {
          return { status: 'signed-out', centralUserId: null, url: directUrl };
        }
      }
    }
    if (outcome.kind === 'ready') {
      return {
        status: 'handoff',
        centralUserId,
        url: `${targetOrigin}${handoffPath}?seamless_handoff=${encodeURIComponent(outcome.handoffCode)}&returnTo=${encodeURIComponent(safeReturnTo)}`,
      };
    }

    if (outcome.kind === 'legacy_password_required') {
      return {
        status: 'direct',
        centralUserId,
        url: directUrl,
        reason: 'legacy_password_required',
      };
    }

    return {
      status: 'direct',
      centralUserId,
      url: directUrl,
      ...(outcome.diagnostic ? { diagnostic: outcome.diagnostic } : {}),
    };
  }

  async function agentwikiWebHandoff(identity, input = {}) {
    const body = parseInput(agentwikiHandoffInput, input ?? {});
    const targetOrigin = resolveTrustedAgentWikiOrigin(body.origin, env.OPENCHAMBER_AGENTWIKI_WEB_ORIGIN);
    const safeReturnTo = sanitizeAgentWikiReturnTo(body.returnTo);
    return seamlessWebHandoff(identity, targetOrigin, safeReturnTo, {
      checkDefaultTargetEnvironment: {
        defaultOrigin: DEFAULT_AGENTWIKI_WEB_ORIGIN,
        configuredOrigin: env.OPENCHAMBER_AGENTWIKI_WEB_ORIGIN,
      },
    });
  }

  async function xiashuoWebHandoff(identity, input = {}) {
    const body = parseInput(xiashuoHandoffInput, input ?? {});
    const targetOrigin = resolveTrustedXiashuoOrigin(body.origin, env.OPENCHAMBER_XIASHUO_WEB_ORIGIN);
    const safeReturnTo = sanitizeXiashuoReturnTo(body.returnTo);
    const handoff = await seamlessWebHandoff(identity, targetOrigin, safeReturnTo, {
      checkDefaultTargetEnvironment: {
        defaultOrigin: DEFAULT_XIASHUO_WEB_ORIGIN,
        configuredOrigin: env.OPENCHAMBER_XIASHUO_WEB_ORIGIN,
      },
      handoffPath: '/#/app/unihub',
    });
    return { ...handoff, origin: targetOrigin };
  }

  async function verifiedPlatformSession(identity) {
    const key = keyFor(identity);
    const session = sessionFor(key);
    if (!session) return null;
    try {
      if (!session.verified || session.checked + freshness <= now() || !accessValid(session.grant)) await verify(key, session);
      checkCurrent(key, session);
    } catch (error) {
      if (error instanceof PlatformAccountError && (error.code === 'platform_session_expired' || error.code === 'platform_session_changed')) {
        return null;
      }
      throw error;
    }
    return { key, session };
  }

  async function xuangeneCliIdentity(identity) {
    const verified = await verifiedPlatformSession(identity);
    if (!verified) return { status: 'signed-out' };
    const serverUrl = await resolveXuangeneCliOrigin({ env, fetchImpl });
    return { status: 'signed-in', centralUserId: verified.session.verified.user.id, serverUrl };
  }

  async function xuangeneCliHandoff(identity) {
    let verified;
    try {
      verified = await verifiedPlatformSession(identity);
    } catch {
      return { status: 'unavailable' };
    }
    if (!verified) return { status: 'signed-out' };
    let origin;
    try {
      origin = await resolveXuangeneCliOrigin({ env, fetchImpl });
    } catch {
      return { status: 'unavailable' };
    }
    const outcome = await seamlessHandoffOutcome(verified.session, origin).catch(() => ({ kind: 'unavailable' }));
    if (outcome.kind !== 'ready') return { status: 'unavailable' };
    return { status: 'handoff', centralUserId: verified.session.verified.user.id, origin, handoffCode: outcome.handoffCode };
  }

  async function xuangeneWebOrigin() {
    return resolveXuangeneWebOrigin({ env, fetchImpl });
  }

  async function xuangeneWebHandoff(identity, input = {}) {
    const body = parseInput(xuangeneHandoffInput, input ?? {});
    let targetOrigin;
    if (body.origin !== undefined) {
      targetOrigin = resolveTrustedXuangeneWebOrigin(body.origin, env);
      if (!targetOrigin) throw denied('invalid_xuangene_origin', 400);
    } else {
      targetOrigin = await resolveXuangeneWebOrigin({ env, fetchImpl });
    }
    const safeReturnTo = sanitizeXuangeneReturnTo(body.returnTo, targetOrigin);
    const handoff = await seamlessWebHandoff(identity, targetOrigin, safeReturnTo);
    return { ...handoff, origin: targetOrigin };
  }

  return { appId, authMethods, begin, poll, passwordLogin, sendVerificationCode, resendVerificationCode, verifyVerificationCode, authorize, completeMfa, register, identitySession, refreshSession, actor, commerce, profile, logout, agentwikiWebHandoff, xiashuoWebHandoff, xuangeneWebOrigin, xuangeneWebHandoff,
    xuangeneCliIdentity, xuangeneCliHandoff,
    monitor,
    instancePrincipal: (identity) => ({ issuer: origin.origin, userId: actor(identity).actingUserId }),
  };
}
