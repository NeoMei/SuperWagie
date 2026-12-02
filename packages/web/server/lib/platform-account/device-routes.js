import express from 'express';
import { z } from 'zod';
import { PlatformAccountError } from './runtime.js';
import { registerPlatformProfileRoutes } from './profile-routes.js';

export function registerDeviceAccountRoutes(app, { runtime, resolveIdentity, isRequestOriginAllowed }) {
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
        if (error.code === 'rate_limited' && error.retryAfter !== undefined) body.retry_after = error.retryAfter;
        return res.status(error.status).json(body);
      }
      return res.status(502).json({ error: 'platform_unavailable' });
    }
  };
  const body = express.json({ limit: '8kb' });
  app.get(prefix + '/session', route(async (identity, _req, res) => res.json(await runtime.identitySession(identity))));
  app.get(prefix + '/auth-methods', route((_identity, _req, res) => res.json({
    passwordLogin: true, registration: true, browserLogin: false,
  })));
  app.post(prefix + '/password-login', body, route(async (identity, req, res) => res.json(await runtime.passwordLogin(identity, req.body))));
  app.post(prefix + '/device/authorize', body, route(async (identity, req, res) => res.json(await runtime.authorize(identity, req.body))));
  app.post(prefix + '/device/mfa', body, route(async (identity, req, res) => res.json(await runtime.completeMfa(identity, req.body))));
  app.post(prefix + '/register', body, route(async (identity, req, res) => {
    const result = await runtime.register(identity, req.body);
    res.status(result.status === 'UNKNOWN' ? 202 : 200).json(result);
  }));
  app.post(prefix + '/login', body, route(async (identity, req, res) => res.json(await runtime.begin(identity, req.body?.intent))));
  app.post(prefix + '/device/poll', route(async (identity, _req, res) => res.json(await runtime.poll(identity))));
  app.post(prefix + '/logout', route(async (identity, _req, res) => res.json(await runtime.logout(identity))));
  const forward = (endpoint) => route(async (identity, req, res) => {
    const result = await runtime.commerce(identity, endpoint, req.method, req.body);
    res.status(result.status).json(result.body);
  });
  app.get(prefix + '/device/store', forward('store'));
  app.post(prefix + '/device/checkout', body, forward('checkout'));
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
