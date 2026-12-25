import express from 'express';
import { z } from 'zod';

import { fundingModeSchema } from './native-credit-contract.js';
import { ModelConfigurationError } from './runtime.js';

const route = (handler) => async (request, response) => {
  try { response.json(await handler(request, response)); }
  catch (error) {
    if (error instanceof ModelConfigurationError) response.status(error.status).json({ error: error.code, code: error.code });
    else if (Number.isInteger(error?.status) && error?.code) response.status(error.status).json({ error: error.code, code: error.code });
    else response.status(500).json({ error: 'model_configuration_bootstrap_failed' });
  }
};
const body = (schema, value) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ModelConfigurationError('model_configuration_invalid_input', 400);
  return parsed.data;
};

/** Installed behind UI auth, before the generic OpenCode proxy. */
export const registerModelBootstrapRoutes = (app, { accountKey, bootstrapRuntime, managedAccountKey, resolveIdentity, resolveOwner, isRequestOriginAllowed = () => false, onAccountKeyUpdated = () => {} } = {}) => {
  const parseBody = express.json({ limit: '64kb' });
  app.use('/api/model-configuration/bootstrap/account-key', (request, response, next) => parseBody(request, response, (error) => {
    if (error) return response.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'model_configuration_invalid_input', code: 'model_configuration_invalid_input' });
    return next();
  }));
  const unsupported = () => { throw new ModelConfigurationError('model_configuration_bootstrap_unsupported', 501); };
  const identity = (request, response) => resolveIdentity ? resolveIdentity(request, response) : undefined;
  const ownerIdentity = (request, response) => resolveOwner ? resolveOwner(request, response, { allowClientAuth: true, allowUrlToken: false }) : identity(request, response);
  const requiredOwner = async (request, response) => {
    const value = await ownerIdentity(request, response);
    if (!value) throw new ModelConfigurationError('model_configuration_bootstrap_auth_required', 401);
    return value;
  };
  const requiredIdentity = async (request, response) => {
    const value = await identity(request, response);
    if (!value) throw new ModelConfigurationError('platform_account_required', 409);
    return value;
  };
  const accountKeyService = managedAccountKey ?? accountKey ?? bootstrapRuntime?.accountKey;
  const accountKeyInput = z.object({ accountId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/), fundingMode: fundingModeSchema.optional() }).strict();
  app.get('/api/model-configuration/bootstrap/account-key', route(async (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.set('Referrer-Policy', 'no-referrer');
    if (!accountKeyService) return unsupported();
    return accountKeyService.read({ ...body(accountKeyInput, request.query), identity: await requiredIdentity(request, response), owner: await requiredOwner(request, response) });
  }));
  app.post('/api/model-configuration/bootstrap/account-key', route(async (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.set('Referrer-Policy', 'no-referrer');
    if (!accountKeyService) return unsupported();
    if (managedAccountKey && !await isRequestOriginAllowed(request)) throw new ModelConfigurationError('platform_origin_forbidden', 403);
    const result = await accountKeyService.activate({ ...body(accountKeyInput.extend({ action: z.enum(['activate', 'resume', 'retest', 'repair']) }), request.body), identity: await requiredIdentity(request, response), owner: await requiredOwner(request, response) });
    onAccountKeyUpdated();
    return result;
  }));
};
