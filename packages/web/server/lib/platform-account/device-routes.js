import express from 'express';
import { z } from 'zod';
import { PlatformAccountError } from './runtime.js';
import { registerPlatformProfileRoutes } from './profile-routes.js';

export function registerDeviceAccountRoutes(app, {
  runtime,
  resolveIdentity,
  isRequestOriginAllowed,
  onSessionRead,
  onStoreRead,
  onCheckoutSucceeded,
  resolvePlatformKeyProvisioned,
}) {
  registerPlatformProfileRoutes(app, { runtime: runtime.profile, resolveIdentity, isRequestOriginAllowed });
  const prefix = '/api/platform-account';
  const route = (handler) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const writing = req.method !== 'GET' && req.method !== 'HEAD';
      if (writing && !await isRequestOriginAllowed(req)) throw new PlatformAccountError('platform_origin_forbidden', 403);
      const identity = await resolveIdentity(req, writing ? null : res);
      if (!identity) throw new PlatformAccountError('platform_runtime_auth_required', 401);
      await handler(identity, req, res);
    } catch (error) {
      if (error instanceof PlatformAccountError) {
        const body = { error: error.code };
        if (error.code === 'invalid_password' && error.passwordIssues?.length) body.password_issues = error.passwordIssues;
        if (error.code === 'invalid_password' && error.codeVerified) body.codeVerified = true;
        if (error.code === 'rate_limited' && error.retryAfter !== undefined) body.retry_after = error.retryAfter;
        return res.status(error.status).json(body);
      }
      return res.status(502).json({ error: 'platform_unavailable' });
    }
  };
  const body = express.json({ limit: '8kb' });
  app.post(prefix + '/monitor', body, route(async (identity, req, res) => {
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const accepted = await runtime.monitor(identity, req.body, abort.signal);
    res.status(accepted ? 204 : 503).end();
  }));
  const withKeyStatus = async (identity, session) => {
    if (session?.status !== 'signed-in' || !resolvePlatformKeyProvisioned) return session;
    const provisioned = await Promise.resolve(resolvePlatformKeyProvisioned(identity, session)).catch(() => null);
    return provisioned === true || provisioned === false ? { ...session, platformKeyProvisioned: provisioned } : session;
  };
  app.get(prefix + '/session', route(async (identity, _req, res) => {
    const session = await runtime.identitySession(identity);
    if (session?.status === 'signed-in' && onSessionRead) {
      void Promise.resolve(onSessionRead(identity, session)).catch(() => {});
    }
    res.json(await withKeyStatus(identity, session));
  }));
  app.get(prefix + '/auth-methods', route(async (identity, _req, res) => res.json(await runtime.authMethods(identity))));
  app.post(prefix + '/password-login', body, route(async (identity, req, res) => {
    res.json(await withKeyStatus(identity, await runtime.passwordLogin(identity, req.body)));
  }));
  app.post(prefix + '/device/code/send', body, route(async (identity, req, res) => res.json(await runtime.sendVerificationCode(identity, req.body))));
  app.post(prefix + '/device/code/resend', body, route(async (identity, req, res) => res.json(await runtime.resendVerificationCode(identity, req.body))));
  app.post(prefix + '/device/code/verify', body, route(async (identity, req, res) => {
    res.json(await withKeyStatus(identity, await runtime.verifyVerificationCode(identity, req.body)));
  }));
  app.post(prefix + '/device/authorize', body, route(async (identity, req, res) => {
    res.json(await withKeyStatus(identity, await runtime.authorize(identity, req.body)));
  }));
  app.post(prefix + '/device/mfa', body, route(async (identity, req, res) => {
    res.json(await withKeyStatus(identity, await runtime.completeMfa(identity, req.body)));
  }));
  app.post(prefix + '/register', body, route(async (identity, req, res) => {
    const result = await runtime.register(identity, req.body);
    res.status(result.status === 'UNKNOWN' ? 202 : 200).json(result);
  }));
  app.post(prefix + '/login', body, route(async (identity, req, res) => res.json(await runtime.begin(identity, req.body?.intent))));
  app.post(prefix + '/device/poll', route(async (identity, _req, res) => {
    res.json(await withKeyStatus(identity, await runtime.poll(identity)));
  }));
  app.post(prefix + '/logout', route(async (identity, _req, res) => res.json(await runtime.logout(identity))));
  app.post(prefix + '/agentwiki/web-handoff', body, route(async (identity, req, res) => res.json(await runtime.agentwikiWebHandoff(identity, req.body))));
  app.post(prefix + '/xiashuo/web-handoff', body, route(async (identity, req, res) => res.json(await runtime.xiashuoWebHandoff(identity, req.body))));
  app.get(prefix + '/xuangene/web-origin', route(async (_identity, _req, res) => res.json({ origin: await runtime.xuangeneWebOrigin() })));
  app.post(prefix + '/xuangene/web-handoff', body, route(async (identity, req, res) => res.json(await runtime.xuangeneWebHandoff(identity, req.body))));
  const forward = (endpoint, afterSuccess, { awaitAfterSuccess = false } = {}) => route(async (identity, req, res) => {
    const result = await runtime.commerce(identity, endpoint, req.method, req.body);
    if (result.status >= 200 && result.status < 300 && afterSuccess) {
      const hook = Promise.resolve(afterSuccess(identity, result.body, req.body)).catch(() => {});
      if (awaitAfterSuccess) await hook;
    }
    res.status(result.status).json(result.body);
  });
  app.get(prefix + '/device/store', forward('store', onStoreRead));
  app.post(prefix + '/device/checkout', body, forward('checkout', (identity, responseBody, requestBody) => {
    if (requestBody?.operation === 'quote') return;
    return onCheckoutSucceeded?.(identity, responseBody);
  }, { awaitAfterSuccess: true }));
  app.post(prefix + '/device/topups', body, forward('topups'));
  app.get(prefix + '/device/keys', forward('keys'));
  app.post(prefix + '/device/keys', body, forward('keys'));
  app.post(prefix + '/device/keys/:id/rotate', body, route(async (identity, req, res) => {
    if (!z.uuid().safeParse(req.params.id).success) throw new PlatformAccountError('invalid_key_request', 400);
    const result = await runtime.commerce(identity, 'keys/' + req.params.id + '/rotate', 'POST', req.body);
    res.status(result.status).json(result.body);
  }));
  app.delete(prefix + '/device/keys/:id', route(async (identity, req, res) => {
    if (!z.uuid().safeParse(req.params.id).success) throw new PlatformAccountError('invalid_key_request', 400);
    const result = await runtime.commerce(identity, 'keys/' + req.params.id, 'DELETE', req.body);
    res.status(result.status).json(result.body);
  }));
  app.get(prefix + '/device/activity', forward('activity'));
  app.get(prefix + '/device/topups/:id', route(async (identity, req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw new PlatformAccountError('invalid_payment_order', 400);
    const result = await runtime.commerce(identity, 'topups/' + id.data, 'GET');
    res.status(result.status).json(result.body);
  }));
}
