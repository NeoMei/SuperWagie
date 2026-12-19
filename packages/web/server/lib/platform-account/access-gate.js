import { z } from 'zod';
import { hasPlatformOwnerPolicy } from './service-mode.js';
import { isMobileOfficialAuthRequest } from '../guests/mobile-official-auth.js';

const API_PREFIX = '/api';
const requiredCallback = z.function();
const ownerIssuer = z.string().min(1).refine((value) => value === value.trim());
const ownerUser = z.string().min(1).max(255).refine((value) => value === value.trim());
const activeActor = z.object({ actingUserId: z.string().min(1), expiresAt: z.number().finite() }).passthrough();

const pathOf = (req) => {
  const raw = req?.originalUrl || req?.url || '';
  try {
    return new URL(raw, 'http://localhost').pathname;
  } catch {
    return z.string().safeParse(req?.path).success ? req.path : '';
  }
};

const methodOf = (req) => String(req?.method || 'GET').toUpperCase();

// These routes establish the two identities that can later reach the API:
// OpenChamber runtime auth and the UniHub platform session. They carry no model,
// filesystem, project or conversation data.
const isBootstrapRequest = (req) => {
  const method = methodOf(req);
  const path = pathOf(req).toLowerCase();
  if (method === 'OPTIONS' || isMobileOfficialAuthRequest(req)) return true;
  if (method === 'GET' && ['/api/platform-account', '/api/platform-account/session', '/api/platform-account/auth-methods', '/api/platform-account/start', '/api/platform-account/callback', '/api/platform-account/xuangene/web-origin'].includes(path)) return true;
  if (method === 'POST' && ['/api/platform-account/register', '/api/platform-account/password-login', '/api/platform-account/device/authorize', '/api/platform-account/device/mfa', '/api/platform-account/device/code/send', '/api/platform-account/device/code/resend', '/api/platform-account/device/code/verify', '/api/platform-account/device/poll', '/api/platform-account/login', '/api/platform-account/logout', '/api/platform-account/xuangene/web-handoff'].includes(path)) return true;
  if (method === 'PUT' && path === '/api/platform-account/account') return true;

  // Runtime pairing/client-token flows must remain reachable before the UniHub
  // user session exists. Their own handlers still enforce pairing credentials.
  if (method === 'POST' && ['/api/client-auth/clients', '/api/client-auth/pairing/redeem'].includes(path)) return true;
  if (method === 'GET' && ['/api/client-auth/connection/candidates', '/api/client-auth/pairing/transports'].includes(path)) return true;
  // The first-party Xuangene panel must reach its own fixed host handlers
  // before platform login; the route itself allows only those two paths.
  if (method === 'POST' && path === '/api/guests/openchamber-builtin-xuangene/request') return true;

  // Discovery and the public shell need to learn the endpoint before login.
  if (method === 'GET' && (path === '/api/version' || path === '/api/system/info')) return true;
  return false;
};

// These routes carry a capability minted by the owning route. They must remain
// reachable after the UI session expires so sandboxed previews and extension
// frames can finish loading; the route handlers validate the grant themselves.
const isGrantOnlyRequest = (req) => {
  if (methodOf(req) !== 'GET') return false;
  const path = pathOf(req);
  return (
    /^\/api\/fs\/preview\/[^/]+\/.+$/i.test(path)
    || /^\/api\/guest-files\/[^/]+\/.+$/i.test(path)
    || /^\/api\/guests\/[a-z][a-z0-9-]*\/oauth\/callback$/i.test(path)
  );
};

const statusFor = (error) => {
  if (['platform_instance_owner_forbidden', 'platform_origin_forbidden', 'platform_host_forbidden'].includes(error?.code)) return 403;
  if (error?.code === 'platform_runtime_auth_required' || error?.code === 'platform_session_expired') return 401;
  if (error?.code === 'platform_session_changed') return 409;
  if (error?.code === 'platform_runtime_unsupported') return 409;
  if (error?.code === 'platform_unconfigured' || error?.code === 'platform_configuration_invalid') return 503;
  return 503;
};

const codeFor = (error) => {
  const parsed = z.string().startsWith('platform_').safeParse(error?.code);
  if (parsed.success) return parsed.data;
  return 'platform_access_unavailable';
};

/**
 * Enforces standalone runtime or managed account authorization before API
 * routes. The injected resolver owns cookies, bearer tokens and session storage.
 */
export const createPlatformAccessGate = ({
  resolveIdentity, getAccountRuntime, authorizeServiceRequest = () => false,
  isRequestOriginAllowed = () => false, isStandaloneRequestHostAllowed = () => false,
  runtimeOnly = false, protectRequestHost = runtimeOnly, env = process.env,
}) => {
  if (!requiredCallback.safeParse(resolveIdentity).success || !requiredCallback.safeParse(getAccountRuntime).success) {
    throw new TypeError('platform access gate requires identity and account runtime resolvers');
  }

  // An operator may explicitly bind this instance to a verified UniHub user.
  // A remote login can never create or change that binding.
  const requireInstanceOwner = (runtime, identity, actor) => {
    const issuer = env.OPENCHAMBER_UNIHUB_INSTANCE_OWNER_ISSUER;
    const userId = env.OPENCHAMBER_UNIHUB_INSTANCE_OWNER_USER_ID;
    if (issuer === undefined && userId === undefined) return null;
    if (!ownerIssuer.safeParse(issuer).success || !ownerUser.safeParse(userId).success || !requiredCallback.safeParse(runtime.instancePrincipal).success) {
      const error = new Error('instance owner policy invalid');
      error.code = 'platform_instance_owner_configuration_invalid';
      throw error;
    }
    const principal = runtime.instancePrincipal(identity);
    if (!principal || principal.issuer !== issuer || principal.userId !== userId || principal.userId !== actor.actingUserId) {
      const error = new Error('instance belongs to another user');
      error.code = 'platform_instance_owner_forbidden';
      throw error;
    }
    return JSON.stringify([issuer, userId]);
  };

  const authorize = async (req, res, { allowUrlToken = false } = {}) => {
    const standalone = runtimeOnly && !hasPlatformOwnerPolicy(env);
    const reading = ['GET', 'HEAD'].includes(methodOf(req));
    if (protectRequestHost) {
      const origin = req.headers?.origin;
      const fetchSite = req.headers?.['sec-fetch-site'];
      const untrustedOrigin = origin !== undefined && !await isRequestOriginAllowed(req);
      const untrustedOriginlessWrite = !reading && origin === undefined && fetchSite !== undefined && fetchSite !== 'same-origin';
      if (untrustedOrigin || untrustedOriginlessWrite) {
        const error = new Error('request origin is not trusted');
        error.code = 'platform_origin_forbidden';
        throw error;
      }
    }
    // The passwordless resolver can issue a cookie when given a response.
    // A write must arrive with a credential that already grants access.
    const identity = await resolveIdentity(req, protectRequestHost && !reading ? null : res, { allowUrlToken });
    if (standalone) {
      if (identity) return { identity, actor: null, ownerPolicy: null };
      const error = new Error('runtime authentication required');
      error.code = 'platform_runtime_auth_required';
      throw error;
    }
    const runtime = getAccountRuntime();
    if (!runtime || !requiredCallback.safeParse(runtime.actor).success) {
      const error = new Error('platform account runtime unavailable');
      error.code = 'platform_unconfigured';
      throw error;
    }
    const actor = requiredCallback.safeParse(runtime.refreshSession).success
      ? await runtime.refreshSession(identity)
      : runtime.actor(identity);
    if (!activeActor.safeParse(actor).success || actor.expiresAt <= Date.now()) {
      const error = new Error('platform account session required');
      error.code = 'platform_session_expired';
      throw error;
    }
    const ownerPolicy = requireInstanceOwner(runtime, identity, actor);
    return { identity, actor, ownerPolicy };
  };

  const requireStandaloneRequestHost = async (req) => {
    if (await isStandaloneRequestHostAllowed(req)) return;
    const error = new Error('request host is not trusted');
    error.code = 'platform_host_forbidden';
    throw error;
  };

  // Existing streams must stop after logout, expiry or configuration removal.
  // A single process timer checks only live connections; no UniHub network IO.
  const live = new Set();
  let timer = null;
  const validateLive = () => {
    for (const entry of live) {
      try {
        const runtime = getAccountRuntime();
        const actor = runtime?.actor(entry.identity);
        if (!actor || actor.actingUserId !== entry.actor.actingUserId || actor.billingAccountId !== entry.actor.billingAccountId || actor.authSession !== entry.actor.authSession || !Number.isFinite(actor.expiresAt) || actor.expiresAt <= Date.now()) throw new Error('platform session changed');
        if (requireInstanceOwner(runtime, entry.identity, actor) !== entry.ownerPolicy) throw new Error('instance owner policy changed');
      } catch {
        entry.close();
        live.delete(entry);
      }
    }
    if (live.size === 0 && timer) { clearInterval(timer); timer = null; }
  };
  const track = (authorization, connection) => {
    const entry = { ...authorization, close: () => connection.destroy() };
    live.add(entry);
    const untrack = () => {
      live.delete(entry);
      if (live.size === 0 && timer) { clearInterval(timer); timer = null; }
    };
    connection.once('close', untrack);
    connection.once('finish', untrack);
    if (!timer) { timer = setInterval(validateLive, 1000); timer.unref?.(); }
    return untrack;
  };

  const middleware = async (req, res, next) => {
    const path = pathOf(req);
    // Express routes are case insensitive by default. Match the entire API
    // namespace under the same rule so /API cannot skip the user boundary.
    const apiPath = path.toLowerCase();
    try {
      if (protectRequestHost) await requireStandaloneRequestHost(req);
      if ((apiPath !== API_PREFIX && !apiPath.startsWith(`${API_PREFIX}/`)) || isBootstrapRequest(req) || isGrantOnlyRequest(req)) return next();
      if (methodOf(req) === 'POST' && ['/api/openchamber/agent-tool', '/api/openchamber/agent-shell-environment', '/api/openchamber/limit-failover', '/api/openchamber/limit-failover/settle', '/api/notifications/emit', '/api/git/repository-credential'].includes(path) && await authorizeServiceRequest(req)) return next();
      const authorization = await authorize(req, res, { allowUrlToken: true });
      // Readable media and EventSource requests use the existing scoped URL
      // tokens. The injected resolver checks their original path/method scope.
      if (authorization.actor) track(authorization, res);
      return next();
    } catch (error) {
      return res.status(statusFor(error)).json({ error: codeFor(error), code: codeFor(error) });
    }
  };

  const upgradeRejectionMessage = runtimeOnly ? 'Runtime authentication required' : 'UniHub account login required';

  const authorizeUpgrade = async (req, { allowUrlToken = true } = {}) => {
    try {
      if (protectRequestHost) await requireStandaloneRequestHost(req);
      await authorize(req, null, { allowUrlToken });
      return null;
    } catch (error) {
      return { status: statusFor(error), code: codeFor(error), message: upgradeRejectionMessage };
    }
  };

  const guardUpgrade = async (req, socket, reject, onAuthorized) => {
    try {
      if (protectRequestHost) await requireStandaloneRequestHost(req);
      const authorization = await authorize(req, null, { allowUrlToken: true });
      onAuthorized?.(authorization);
      if (authorization.actor) track(authorization, socket);
      return true;
    } catch (error) {
      reject(socket, statusFor(error), upgradeRejectionMessage);
      return false;
    }
  };
  const dispose = () => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const entry of live) entry.close();
    live.clear();
  };

  return { middleware, authorize, authorizeUpgrade, guardUpgrade, validateLive, dispose, isBootstrapRequest };
};

export { isBootstrapRequest };
