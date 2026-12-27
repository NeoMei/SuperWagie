import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { openModelStore, modelChargeAssetSchema, PlatformStoreLockError } from './store.js';
import { createPluginSource } from './plugin.js';
import { eligibleChatBackups, managedChatOperation } from './product-managed-models.js';
import { productWalletHeaders } from '../platform-account/product-wallet.js';
import { mediaWorkspace, publishMediaArtifact, readMediaWorkspaceFile } from './media-files.js';
import { createPlatformIpcSession, platformRequestSignature, secureEqual } from './ipc.js';
import { decodeInlineImage, createNativeMediaTransport, NativeMediaError, readBoundedResponse } from './native-media.js';

const PLATFORM_PROVIDER = 'unihub';
const MAX_GATEWAY_METADATA_BYTES = 1024 * 1024;
const MAX_IPC_SESSIONS = 128;
const MAX_IPC_REQUEST_NONCES = 4096;
const PUBLIC_UNIHUB_MODEL_DEFAULTS = Object.freeze({
  gatewayUrl: 'https://llmrouter.quukk.com/platform/v1',
  models: Object.freeze([
    'glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'glm-5.1', 'glm-5', 'glm-5-turbo',
    'glm-4.7', 'glm-4.6', 'glm-4.5', 'glm-4.5-air', 'deepseek-flash', 'deepseek-v4-pro',
    'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'DeepSeek-V4-Pro-A',
    'DeepSeek-V4-Flash-A', 'Doubao-Seed-2.0-Pro-A', 'MiniMax-M3-A',
    'Qwen3.7-Max-A', 'kimi-k2.7-code', 'Kimi-K2.6-A', 'k3', 'GLM-5.2-A',
  ]),
});
const PUBLIC_UNIHUB_MEDIA_MODEL_DEFAULTS = Object.freeze([
  'qwen3-tts-flash', 'qwen3-tts-instruct-flash', 'qwen3-asr-flash',
  'qwen-image-2.0', 'qwen-image-2.0-pro', 'wanx2.1-imageedit', 'wan2.6-t2v',
]);
const productMediaOperations = { video: 'video', image_edit: 'image-edit', speech: 'speech', transcription: 'transcription', image_generation: 'image-generation' };
const matchesMediaAlias = (value, call) => (call.creditScope === 'product_v1' ? value?.idempotency_key ?? value?.id : value?.id) === call.id;
const terminal = new Set(['SETTLED', 'RELEASED', 'REJECTED']);
const MEDIA_METHODS = Object.freeze({ speech: 'dispatchSpeech', transcription: 'dispatchTranscription', image_generation: 'dispatchImageGeneration', image_edit: 'dispatchImageEdit', video: 'dispatchVideoSubmit' });
// These synchronous operations require the product broker's durable result
// readback. The legacy task grant cannot recover their paid output.
const SYNCHRONOUS_MEDIA = new Set(['speech', 'transcription', 'image_generation']);
// Only a validated async submission response makes a pending call independently
// recoverable. A dispatch with no response remains a blocking unknown outcome.
const blocksSession = (call) => !terminal.has(call.status) && !(call.status === 'ASYNC_PENDING' && ['video', 'image_edit'].includes(call.operation));
const handshakeSchema = z.object({
  type: z.literal('unihub-platform-handshake'),
  bootstrap: z.string(),
  nonce: z.string(),
  secret: z.string(),
}).strict();
const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).refine((value) => !['__proto__', 'constructor', 'prototype'].includes(value));
const modelSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9._:/-]{1,128}$/), name: z.string().min(1).max(120), context: z.number().int().positive().max(2_000_000), maxOutput: z.number().int().positive().max(100_000) }).strict();
const grantSchema = z.object({ token: z.string().min(1), actor_id: z.string(), account_id: z.string(), task_id: z.string(), origin_product_id: z.literal('superwagie'), models: z.array(z.string()), expires_at: z.string() });
const gatewayRefusalSchema = z.object({ error: z.object({ code: z.enum(['platform_billing_unavailable', 'platform_insufficient_funds', 'platform_model_credits_required', 'product_membership_expired', 'platform_model_access_unavailable', 'platform_session_expired', 'platform_gateway_call_incomplete', 'platform_request_invalid', 'request_too_large', 'platform_request_body_too_large', 'platform_model_route_unavailable', 'managed_model_not_allowed']), stage: z.string().optional() }) });
const preAdmissionCreditsRefused = (status, refusal) => status === 402 && refusal?.code === 'platform_model_credits_required' && refusal.stage === 'pre_admission';
const readGatewayRefusal = async (response, productCredit) => {
  if (![400, 401, 402, 403, 413, 502, 503].includes(response.status)) return null;
  try {
    const parsed = gatewayRefusalSchema.safeParse(JSON.parse((await readBoundedResponse(response, 4096)).toString('utf8')));
    if (!parsed.success) return null;
    const { code, stage } = parsed.data.error;
    if (productCredit && response.status === 503 && code === 'platform_model_route_unavailable' && stage === 'pre_admission') return 'route-unavailable';
    if (productCredit && response.status === 403 && code === 'managed_model_not_allowed' && stage === 'pre_admission') return 'managed-model-not-allowed';
    if (response.status === 403 && code === 'product_membership_expired') return stage === 'pre_admission' ? 'membership-expired-pre-admission' : 'membership-expired';
    if (productCredit && preAdmissionCreditsRefused(response.status, parsed.data.error)) return 'credits-required-pre-admission';
    if (response.status === 402 && ['platform_billing_unavailable', 'platform_insufficient_funds', 'platform_model_credits_required'].includes(code)) return 'funding';
    if (stage === 'pre_admission' && ['platform_model_access_unavailable', 'platform_session_expired', 'platform_gateway_call_incomplete', 'platform_request_invalid'].includes(code)) return 'proxy-pre-admission';
    if (response.status === 413 && parsed.data.error.code === 'platform_request_body_too_large' && parsed.data.error.stage === 'pre_admission') return 'pre-admission-body-limit';
    if (response.status === 413 && ['request_too_large', 'platform_request_body_too_large'].includes(parsed.data.error.code)) return 'request-too-large';
  } catch { /* Malformed or oversized errors do not establish a refusal reason. */ }
  return null;
};
const receiptSchema = z.object({
  call_id: identifier, idempotency_key: identifier.optional(), credit_scope: z.literal('product_v1').optional(), funding_product_id: z.string().optional(),
  asset: modelChargeAssetSchema.optional(),
  status: z.enum(['RESERVED', 'RESERVING', 'RESERVE_UNKNOWN', 'UNKNOWN', 'SETTLE_PENDING', 'RELEASE_PENDING', 'SETTLED', 'RELEASED', 'REJECTED']),
  charged: z.union([z.string().regex(/^\d+$/), z.literal('')]).optional(),
}).refine((value) => value.charged !== '' || value.status === 'REJECTED')
  .transform((value) => ({ ...value, charged: value.charged === '' ? undefined : value.charged }));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
export class PlatformModelError extends Error {
  constructor(code, status = 409) { super(code); this.code = code; this.status = status; }
}
const refuse = (code, status) => { throw new PlatformModelError(code, status); };
const ownerOf = (identity) => {
  if (!identity || !['session', 'client'].includes(identity.type) || typeof identity.token !== 'string' || !identity.token) refuse('platform_runtime_auth_required', 401);
  return hash(`${identity.type}:${identity.token}`);
};
const readConfig = (env, usePublicDefaults) => {
  if (env.OPENCHAMBER_UNIHUB_DISABLED === '1' || env.OPENCHAMBER_UNIHUB_MODE === 'off') return null;
  const publicDefaults = usePublicDefaults && env.OPENCHAMBER_UNIHUB_DISABLED !== '1' && env.OPENCHAMBER_UNIHUB_MODE !== 'off';
  const gatewayValue = env.OPENCHAMBER_UNIHUB_GATEWAY_URL || (publicDefaults ? PUBLIC_UNIHUB_MODEL_DEFAULTS.gatewayUrl : '');
  const modelsValue = env.OPENCHAMBER_UNIHUB_MODELS || (publicDefaults ? JSON.stringify(PUBLIC_UNIHUB_MODEL_DEFAULTS.models.map((id) => ({ id, name: id, context: 65_536, maxOutput: 4_096 }))) : '');
  if (!gatewayValue || !modelsValue) return null;
  let gateway;
  try { gateway = new URL(gatewayValue); } catch { refuse('platform_model_configuration_invalid', 503); }
  if (gateway.username || gateway.password || gateway.search || gateway.hash || gateway.pathname.replace(/\/$/, '') !== '/platform/v1' || (gateway.protocol !== 'https:' && !(gateway.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(gateway.hostname)))) refuse('platform_model_configuration_invalid', 503);
  let models;
  try { models = z.array(modelSchema).min(1).max(32).parse(JSON.parse(modelsValue)); } catch { refuse('platform_model_configuration_invalid', 503); }
  if (new Set(models.map((model) => model.id)).size !== models.length) refuse('platform_model_configuration_invalid', 503);
  const mediaModelsValue = env.OPENCHAMBER_UNIHUB_MEDIA_MODELS || (publicDefaults ? JSON.stringify(PUBLIC_UNIHUB_MEDIA_MODEL_DEFAULTS) : '');
  let mediaModels = [];
  if (mediaModelsValue) {
    try { mediaModels = z.array(z.string()).min(1).max(64).parse(JSON.parse(mediaModelsValue)); } catch { refuse('platform_model_configuration_invalid', 503); }
  }
  return { gateway: gateway.toString().replace(/\/$/, ''), models, mediaModels };
};
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const readBody = async (req, maxBytes = 1_048_576) => {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > maxBytes) refuse('platform_request_too_large', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { refuse('platform_request_invalid', 400); }
};

/** Only managed primary Chat SSE reaches the gateway. Unknown attempts remain durable. */
export const createPlatformModelRuntime = async ({ dataDir, instanceDir, env = process.env, usePublicDefaults = env === process.env, getAccountRuntime, readExecution, readManagedModels, isProductModelConfigured = () => false, isManaged = () => true, enterprise = isEnterpriseMode, fetchImpl = fetch, trustedBoundary = false }, strictJournalOpen = false) => {
  const config = readConfig(env, usePublicDefaults);
  let policy = readManagedModels ? undefined : null;
  let policyExpiresAt = 0;
  let pendingPolicy;
  let registeredChatModels = new Set();
  const refreshManagedModels = async () => {
    if (!readManagedModels || !isManaged() || enterprise()) return null;
    if (Date.now() < policyExpiresAt) return policy?.managed_models ?? null;
    pendingPolicy ??= (async () => {
      try {
        const next = await Promise.resolve().then(readManagedModels);
        if (policy?.managed_models && next === null) refuse('platform_managed_model_policy_unavailable', 503);
        policy = next;
        policyExpiresAt = Date.now() + 30_000;
        return policy?.managed_models ?? null;
      } catch { refuse('platform_managed_model_policy_unavailable', 503); }
      finally { pendingPolicy = undefined; }
    })();
    return pendingPolicy;
  };
  const chatModel = (id) => {
    const existing = config?.models.find((model) => model.id === id);
    const name = ['deepseek-flash', 'deepseek-v4-flash'].includes(id) ? 'DeepSeek 4.1 Flash' : existing?.name ?? id;
    return { id, name, context: existing?.context ?? 65_536, maxOutput: existing?.maxOutput ?? 4_096 };
  };
  const visibleChatModels = () => {
    if (policy === undefined) return [];
    const chat = policy?.managed_models?.chat;
    if (!chat) return config?.models ?? [];
    return chat.length ? [chatModel(chat[0])] : [];
  };
  const mediaAllowed = (model, operation, managed = policy?.managed_models) =>
    managed?.[productMediaOperations[operation]]?.includes(model) ?? config?.mediaModels.includes(model);
  if (config && readManagedModels) await refreshManagedModels().catch(() => {});
  const identities = new Map();
  const permits = new Map();
  const grants = new Map();
  const inflight = new Map();
  const requests = new Set();
  let childScope = null;
  let childScopeInvalidated = false;
  const token = crypto.randomBytes(32).toString('base64url');
  let store = null; let storeError = null;
  if (config) {
    try { store = await openModelStore(dataDir); }
    catch (error) {
      if (strictJournalOpen) {
        if (error?.code === 'platform_store_busy') throw new PlatformStoreLockError('platform_store_busy');
        if (error?.code === 'platform_store_unavailable') throw new PlatformStoreLockError('platform_store_lock_unavailable');
        throw error;
      }
      storeError = error?.code === 'platform_store_busy' || error?.message === 'platform_store_busy'
        ? 'platform_store_busy' : 'platform_store_unavailable';
      console.warn(`[platform-model] Platform model journal unavailable (${storeError}); ordinary providers remain available.`);
    }
  }
  let server; let base; let closed = false; let closePromise; let suspended = false; let suspendPromise;
  const ipcSessions = new Map();
  const ipcNonces = new Set();
  const ipcBootstrap = crypto.randomBytes(32).toString('base64url');
  let ipcChild = null;
  let ipcGeneration = 0;
  let ipcRevoked = false;
  let pluginDirectory = null;
  const revokeChildAuthorization = () => {
    ipcGeneration++;
    ipcRevoked = true;
    ipcSessions.clear();
    ipcNonces.clear();
    permits.clear();
    for (const stream of inflight.values()) { stream.abort.abort(); stream.response.destroy(); }
  };
  const removeIpcSession = (session) => {
    if (ipcSessions.delete(session.sessionID)) ipcNonces.delete(session.sessionNonce);
  };
  const handleManagedOpenCodeMessage = async (message, child) => {
    const parsed = handshakeSchema.safeParse(message);
    if (!parsed.success || !trustedBoundary || closed || suspended || !isManaged() || enterprise()
      || !child?.connected || child.exitCode !== null || child.signalCode !== null
      || parsed.data.bootstrap !== ipcBootstrap || (ipcChild && ipcChild !== child)) return false;
    const handshake = parsed.data;
    let secret;
    try { secret = Buffer.from(handshake.secret, 'base64url'); } catch { return false; }
    if (secret.length !== 32 || handshake.nonce.length < 16 || handshake.nonce.length > 128) return false;
    if (ipcNonces.has(handshake.nonce)) return false;
    if (ipcSessions.size >= MAX_IPC_SESSIONS) {
      try { child.send({ type: 'unihub-platform-handshake-ack', nonce: handshake.nonce, error: 'platform_ipc_session_limit' }, () => {}); } catch { /* The child may disconnect while sending the refusal. */ }
      return false;
    }
    if (!ipcChild) {
      ipcChild = child;
      ipcRevoked = false;
      child.once('disconnect', () => { if (ipcChild === child) revokeChildAuthorization(); });
      child.once('exit', () => { if (ipcChild === child) { revokeChildAuthorization(); ipcChild = null; } });
    }
    const session = createPlatformIpcSession(secret, handshake.nonce);
    ipcSessions.set(session.sessionID, session);
    ipcNonces.add(session.sessionNonce);
    // Keep the entrypoint on disk for the lifetime of the managed child. OpenCode
    // may acknowledge the IPC handshake before its plugin loader finishes the
    // stat/import sequence; deleting it here races that load and makes the child
    // fall back to the inert managed provider URL. The entrypoint contains only
    // the child-bound bootstrap, never the generated IPC secret, and is removed
    // with the instance data directory on shutdown.
    try {
      child.send({ type: 'unihub-platform-handshake-ack', nonce: handshake.nonce, sessionID: session.sessionID }, (error) => {
        if (error) removeIpcSession(session);
      });
    } catch { removeIpcSession(session); return false; }
    return true;
  };
  const check = () => {
    if (enterprise()) refuse('enterprise_mode', 403);
    if (!config) refuse('platform_models_unconfigured', 503);
    if (storeError) refuse(storeError, 503);
    if (!isManaged() || closed) refuse('platform_runtime_unsupported', 409);
  };
  const checkDispatch = () => {
    check();
    if (suspended) refuse('platform_dispatch_suspended', 503);
  };
  const actor = (identity) => {
    try { return getAccountRuntime().actor(identity); } catch { refuse('platform_session_expired', 401); }
  };
  // The process-wide child token is restricted to one authenticated runtime
  // identity, UniHub actor and payer. Switching any of them requires replacing
  // this runtime and its OpenCode child, which rotates the token.
  const candidateScope = (identity) => {
    const owner = ownerOf(identity);
    let current;
    try { current = actor(identity); } catch (error) { if (childScope?.owner === owner) childScopeInvalidated = true; throw error; }
    if (!current.actingUserId || !current.billingAccountId || !z.string().min(1).safeParse(current.authSession).success) refuse('platform_account_required', 403);
    return {
      owner, actorID: current.actingUserId, accountID: current.billingAccountId, authSession: current.authSession,
      accessTier: current.accessTier ?? 'paid', usageMode: current.usageMode ?? 'paid',
    };
  };
  const assertPaidAdmission = (scope) => {
    if (scope.accessTier === 'free' || scope.usageMode === 'included') refuse('platform_model_access_unavailable', 403);
  };
  const scopeFor = (identity, claim = false) => {
    const scope = candidateScope(identity);
    if (!childScope && claim) childScope = scope;
    if (childScope?.owner === scope.owner && (childScope.actorID !== scope.actorID || childScope.accountID !== scope.accountID || childScope.authSession !== scope.authSession)) childScopeInvalidated = true;
    if (childScopeInvalidated || !childScope || childScope.owner !== scope.owner || childScope.actorID !== scope.actorID || childScope.accountID !== scope.accountID || childScope.authSession !== scope.authSession) refuse('platform_model_scope_restart_required', 403);
    return scope;
  };
  const taskFor = (identity, sessionID) => {
    check(); const task = store.read().tasks[sessionID];
    if (!task) refuse('platform_task_unbound', 403);
    const scope = candidateScope(identity);
    if (childScope) scopeFor(identity);
    if (task.owner !== scope.owner || task.actorID !== scope.actorID || task.accountID !== scope.accountID) refuse('platform_model_scope_restart_required', 403);
    scopeFor(identity, true);
    return task;
  };
  const productMode = (identity) => getAccountRuntime().usesProductCreditWallet?.(identity) ?? false;
  const legacyHeaders = (grant, taskID) => ({ Authorization: `Bearer ${grant.token}`, 'X-UniHub-Task-ID': taskID });
  const proxyProductModel = (task, model, identity, request) => {
    const account = getAccountRuntime();
    if (!account.proxyProductModel) refuse('platform_model_access_unavailable', 503);
    scopeFor(identity);
    return account.proxyProductModel(identity, { accountId: task.accountID, model, ...request });
  };
  const credential = async (task, identity) => {
    const current = scopeFor(identity);
    if (current.actorID !== task.actorID || current.owner !== task.owner || current.accountID !== task.accountID) refuse('platform_model_scope_restart_required', 403);
    const cached = grants.get(task.id);
    if (cached && Date.parse(cached.expires_at) > Date.now() + 15_000) return cached;
    let value;
    try { value = grantSchema.parse(await getAccountRuntime().request(identity, `/v1/accounts/${encodeURIComponent(task.accountID)}/model-credentials`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin_product_id: 'superwagie', models: [task.model], task_id: task.id }) })); }
    catch { refuse('platform_model_access_unavailable', 403); }
    if (closed) refuse('platform_runtime_unsupported', 409);
    scopeFor(identity);
    if (value.actor_id !== task.actorID || value.account_id !== task.accountID || value.task_id !== task.id || !value.models.includes(task.model) || !(Date.parse(value.expires_at) > Date.now())) refuse('platform_model_access_invalid', 403);
    grants.set(task.id, value); return value;
  };
  // Media operations run under an admitted task with a different model than the
  // bound chat model (design: calls may use different models under one task).
  // Grants cache per task+model; minting still requires the original owner.
  const mediaCredential = async (task, identity, model) => {
    const current = scopeFor(identity);
    if (current.actorID !== task.actorID || current.owner !== task.owner || current.accountID !== task.accountID) refuse('platform_model_scope_restart_required', 403);
    const key = task.id + ':' + model;
    const cached = grants.get(key);
    if (cached && Date.parse(cached.expires_at) > Date.now() + 15_000) return cached;
    let value;
    try { value = grantSchema.parse(await getAccountRuntime().request(identity, '/v1/accounts/' + encodeURIComponent(task.accountID) + '/model-credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin_product_id: 'superwagie', models: [model], task_id: task.id }) })); }
    catch { refuse('platform_model_access_unavailable', 403); }
    if (closed) refuse('platform_runtime_unsupported', 409);
    scopeFor(identity);
    if (value.actor_id !== task.actorID || value.account_id !== task.accountID || value.task_id !== task.id || !value.models.includes(model) || !(Date.parse(value.expires_at) > Date.now())) refuse('platform_model_access_invalid', 403);
    grants.set(key, value); return value;
  };
  const readProductMediaResult = async (task, call, identity) => {
    const settled = await receipt(task, call, identity);
    if (settled.status !== 'SETTLED') refuse('platform_reconciliation_required');
    const upstream = await proxyProductModel(task, call.model, identity, { operation: 'media-result', callId: call.id, signal: AbortSignal.timeout(120_000) });
    const expectedHash = upstream.headers.get('x-content-sha256');
    const type = upstream.headers.get('content-type');
    if (!upstream.ok || !/^[a-f0-9]{64}$/.test(expectedHash ?? '') || upstream.headers.get('x-unihub-call-id') !== settled.call_id ||
        upstream.headers.get('x-unihub-idempotency-key') !== call.id || !type) {
      await upstream.body?.cancel().catch(() => {}); refuse('platform_reconciliation_required');
    }
    let bytes;
    try { bytes = await readBoundedResponse(upstream, 64 * 1024 * 1024); }
    catch { refuse('platform_reconciliation_required'); }
    scopeFor(identity);
    if (!bytes.length || hash(bytes) !== expectedHash) refuse('platform_reconciliation_required');
    return new Response(bytes, { headers: { 'content-type': type } });
  };
  const mediaCall = async ({ identity, sessionID, callID, model, operation, inputs, dispatch, validate, productOnly = false }) => {
    checkDispatch();
    const task = taskFor(identity, sessionID);
    const idempotencyKey = identifier.parse(callID);
    const digest = hash(JSON.stringify({ model, operation, inputs }));
    const previous = store.read().calls[idempotencyKey];
    if (previous?.creditScope === 'product_v1' && SYNCHRONOUS_MEDIA.has(operation)) {
      if (previous.sessionID !== sessionID || previous.taskID !== task.id || previous.model !== model || previous.operation !== operation || previous.digest !== digest) refuse('platform_call_digest_conflict');
      if (previous.status === 'PREPARED' || ['REJECTED', 'RELEASED'].includes(previous.status)) refuse('platform_reconciliation_required');
      if (validate) await validate();
      return dispatch({ taskID: task.id, idempotencyKey, requestOperation: () => readProductMediaResult(task, previous, identity) });
    }
    const productCredit = await productMode(identity);
    assertPaidAdmission(candidateScope(identity));
    if (!productCredit && (productOnly || SYNCHRONOUS_MEDIA.has(operation))) refuse('platform_media_recovery_unavailable', 503);
    if (!productCredit) await mediaCredential(task, identity, model);
    checkDispatch();
    for (const call of Object.values(store.read().calls).filter((call) => call.sessionID === sessionID && call.status === 'DELIVERED')) await receipt(task, call, identity);
    await store.mutate((state) => {
      checkDispatch();
      if (state.calls[idempotencyKey]) refuse('platform_call_already_exists');
      // A validated asynchronous submission has its own provider task and can
      // be polled independently. Unknown or synchronous calls still block the
      // task until their receipt is known.
      if (Object.values(state.calls).some((call) => call.sessionID === sessionID && blocksSession(call))) refuse('platform_reconciliation_required');
      state.calls[idempotencyKey] = { id: idempotencyKey, sessionID, taskID: task.id, model, operation, digest, status: 'PREPARED', output: false, ...(productCredit && { creditScope: 'product_v1' }) };
    });
    let result; let upstreamStarted = false;
    try {
      const grant = productCredit ? undefined : await mediaCredential(task, identity, model);
      checkDispatch();
      await store.mutate((state) => { const call = state.calls[idempotencyKey]; if (!call || call.digest !== digest) refuse('platform_call_digest_conflict'); call.status = 'DISPATCHED'; });
      checkDispatch();
      scopeFor(identity);
      if (validate) await validate();
      checkDispatch();
      scopeFor(identity);
      upstreamStarted = true;
      result = await dispatch({
        grant, taskID: task.id, idempotencyKey,
        requestOperation: productCredit ? ({ body, signal }) => proxyProductModel(task, model, identity, { operation: productMediaOperations[operation], callId: idempotencyKey, body, signal }) : undefined,
      });
    } catch (error) {
      let productRefusal;
      if (productCredit && error instanceof NativeMediaError && z.string().safeParse(error.upstream).success) {
        try { productRefusal = gatewayRefusalSchema.safeParse(JSON.parse(error.upstream)).data?.error; } catch { /* Preserve unknown results. */ }
      }
      const preAdmission = productRefusal?.stage === 'pre_admission';
      await store.mutate((state) => {
        const call = state.calls[idempotencyKey];
        if (!call) return;
        if (error instanceof Error && error.local === true) delete state.calls[idempotencyKey];
        else if ((!upstreamStarted || preAdmission) && !terminal.has(call.status)) call.status = 'REJECTED';
        else if (call.status === 'PREPARED') call.status = 'DISPATCHED';
      });
      if (preAdmission && productRefusal.code === 'product_membership_expired') refuse(productRefusal.code, 403);
      if (preAdmissionCreditsRefused(error?.status, productRefusal)) refuse(productRefusal.code, 402);
      if (productRefusal?.code === 'platform_model_credits_required') {
        const confirmed = await receipt(task, store.read().calls[idempotencyKey], identity).catch(() => null);
        if (confirmed?.status === 'REJECTED') refuse(productRefusal.code, 402);
      }
      throw error;
    }
    await store.mutate((state) => { const call = state.calls[idempotencyKey]; if (call) call.status = (operation === 'video' && z.string().trim().min(1).safeParse(result?.taskId).success) || (operation === 'image_edit' && result?.callID === idempotencyKey && result.status === 'pending') ? 'ASYNC_PENDING' : 'DELIVERED'; });
    scopeFor(identity);
    return result;
  };
  let mediaTransport = null;
  const mediaSessions = new Map();
  const mediaDispatch = ({ identity, sessionID, callID, model, operation, inputs, validate, productOnly }) => {
    checkDispatch();
    if (SYNCHRONOUS_MEDIA.has(operation) && !isProductModelConfigured()) refuse('platform_media_recovery_unavailable', 503);
    const original = store.read().calls[callID];
    const method = Object.hasOwn(MEDIA_METHODS, operation) ? MEDIA_METHODS[operation] : null;
    if (!method) refuse('platform_media_operation_unknown', 400);
    const recovering = original?.creditScope === 'product_v1' && original.model === model && SYNCHRONOUS_MEDIA.has(operation);
    const run = (managedModels) => {
      checkDispatch();
      if (!recovering && !mediaAllowed(model, operation, managedModels)) refuse('platform_media_model_not_allowed', 403);
      mediaTransport ??= createNativeMediaTransport({
        gateway: config.gateway,
        fetchImpl,
        grantFor: async () => refuse('platform_media_grant_injected', 500),
        operationAllowlist: {},
      });
      return mediaCall({ identity, sessionID, callID, model, operation, inputs, validate, productOnly, dispatch: ({ grant, taskID, idempotencyKey, requestOperation }) => {
        const transport = requestOperation ? createNativeMediaTransport({
          gateway: config.gateway, fetchImpl, grantFor: async () => refuse('platform_media_grant_injected', 500), requestOperation,
        }) : mediaTransport;
        return transport[method]({ ...inputs, model, grant, taskID, idempotencyKey });
      } });
    };
    return readManagedModels && !recovering ? refreshManagedModels().then(run) : run(null);
  };
  const defaultMediaModel = () => (config && config.mediaModels && config.mediaModels.length ? config.mediaModels[0] : null);
  // Local admission preflight only: gateway capability, account entitlement,
  // tariff and provider availability are checked later by the paid call.
  const isMediaOperationConfigured = (model, operation) => Boolean(!closed && !suspended && config && isManaged() && !enterprise() && (!SYNCHRONOUS_MEDIA.has(operation) || isProductModelConfigured()) && policy !== undefined && Object.hasOwn(MEDIA_METHODS, operation) && mediaAllowed(model, operation));
  // The shared child token cannot authenticate a dedicated UI media task.
  // Skills must be tied to a live agent prompt; UI requests use the separately
  // authenticated mediaDispatch path.
  const selectSkillMedia = async (requested) => {
    const sessionID = await mediaVideoSession(requested);
    const permit = permits.get(sessionID);
    const validate = async () => {
      if (permits.get(sessionID) !== permit || await mediaVideoSession(requested) !== sessionID) refuse('platform_prompt_authorization_required', 403);
    };
    return { sessionID, validate };
  };
  const mediaSpeech = async (body) => {
    if (!isProductModelConfigured()) refuse('platform_media_recovery_unavailable', 503);
    const input = z.object({ sessionID: identifier.optional(), callID: identifier.optional(), model: identifier, text: z.string().min(1).max(256 * 1024), voice: z.string().min(1).max(120) }).strict().parse(body);
    const { sessionID, validate } = await selectSkillMedia(input.sessionID);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    return await mediaDispatch({ identity, sessionID, callID: input.callID ?? 'media_' + crypto.randomUUID(), model: input.model, operation: 'speech', validate, inputs: { text: input.text, voice: input.voice } });
  };
  const mediaImage = async (body) => {
    if (!isProductModelConfigured()) refuse('platform_media_recovery_unavailable', 503);
    const input = z.object({ sessionID: identifier.optional(), callID: identifier.optional(), model: identifier, prompt: z.string().trim().min(1).max(64 * 1024), n: z.number().int().min(1).max(4).optional(), size: z.string().regex(/^\d+\*\d+$/).optional() }).strict().parse(body);
    const { sessionID, validate } = await selectSkillMedia(input.sessionID);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    const result = await mediaDispatch({ identity, sessionID, callID: input.callID ?? 'media_' + crypto.randomUUID(), model: input.model, operation: 'image_generation', validate, inputs: { prompt: input.prompt, n: input.n, size: input.size } });
    if (!Array.isArray(result.images) || result.images.length < 1 || result.images.some((image) => !image?.data || !image?.mimeType)) refuse('platform_media_invalid_output', 502);
    return { images: result.images };
  };
  const mediaImageEdit = async (body) => {
    const input = z.object({ sessionID: identifier.optional(), callID: identifier, model: identifier,
      prompt: z.string().trim().min(1).max(64 * 1024),
      images: z.array(z.string().regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/)).length(1),
      mask: z.string().regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/), n: z.literal(1).optional(),
    }).strict().parse(body);
    const { sessionID, validate } = await selectSkillMedia(input.sessionID);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    await mediaDispatch({ identity, sessionID, callID: input.callID, model: input.model, operation: 'image_edit', validate, inputs: { prompt: input.prompt, images: input.images, mask: input.mask, n: 1 } });
    return { callID: input.callID, sessionID, status: 'pending' };
  };
  const mediaOutput = async (task, call, identity, operation, path, timeout) => {
    const signal = AbortSignal.timeout(timeout);
    if (call.creditScope === 'product_v1') return proxyProductModel(task, call.model, identity, { callId: call.id, operation, signal });
    const grant = await mediaCredential(task, identity, call.model);
    return fetchImpl(`${config.gateway}${path}`, { headers: legacyHeaders(grant, task.id), redirect: 'error', signal });
  };
  const mediaImageEditStatus = async (body) => {
    const input = z.object({ sessionID: identifier.optional(), callID: identifier }).strict().parse(body);
    const sessionID = await mediaVideoSession(input.sessionID, true);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    const task = taskFor(identity, sessionID); const call = store.read().calls[input.callID];
    if (!call || call.sessionID !== sessionID || call.operation !== 'image_edit') refuse('platform_image_edit_call_not_found', 404);
    if (call.status === 'PREPARED' || call.status === 'REJECTED') refuse('platform_image_edit_not_dispatched', 409);
    let response;
    try { response = await mediaOutput(task, call, identity, 'image-edit-status', `/images/edits/${encodeURIComponent(call.id)}`, 120_000); }
    catch { refuse('platform_image_edit_unavailable', 502); }
    if (![200, 202].includes(response.status) || !response.body) refuse('platform_image_edit_unavailable', 502);
    const declared = response.headers.get('content-length');
    if (declared && (!/^\d+$/.test(declared) || Number(declared) > 24 * 1024 * 1024)) refuse('platform_image_edit_invalid', 502);
    const reader = response.body.getReader(), chunks = []; let total = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > 24 * 1024 * 1024) refuse('platform_image_edit_invalid', 502); chunks.push(Buffer.from(part.value)); } }
    catch (error) { if (error instanceof PlatformModelError) throw error; refuse('platform_image_edit_unavailable', 502); }
    finally { await reader.cancel().catch(() => {}); }
    let value; try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { refuse('platform_image_edit_invalid', 502); }
    scopeFor(identity);
    if (response.status === 202 && matchesMediaAlias(value, call) && value?.status === 'pending') return { callID: call.id, status: 'pending' };
    if (response.status === 200 && matchesMediaAlias(value, call) && value?.status === 'failed') return { callID: call.id, status: 'failed', settlement: (await receipt(task, call, identity)).status };
    if (response.status !== 200 || !Array.isArray(value?.data) || value.data.length !== 1) refuse('platform_image_edit_invalid', 502);
    let image; try { image = decodeInlineImage(value.data[0]?.b64_json); } catch { refuse('platform_image_edit_invalid', 502); }
    const settlement = (await receipt(task, call, identity)).status;
    if (settlement !== 'SETTLED') refuse('platform_image_edit_settlement_pending', 409);
    scopeFor(identity);
    return { callID: call.id, status: 'succeeded', settlement, images: [image] };
  };
  const mediaVideoSession = async (requested, allowHistorical = false) => {
    if (requested && allowHistorical) return requested;
    const live = [];
    for (const [sessionID, permit] of permits) {
      if (requested && requested !== sessionID) continue;
      const execution = await readExecution(sessionID).catch(() => null);
      const task = store.read().tasks[sessionID];
      if (identities.has(sessionID) && permits.get(sessionID) === permit && task && execution?.promptID === permit.promptID && (execution.idle ?? null) === permit.idle && !execution.parentID && execution.model?.providerID === PLATFORM_PROVIDER && execution.model?.id === task.model) live.push({ sessionID, permit });
    }
    if (requested && !live.length) refuse('platform_prompt_authorization_required', 403);
    if (live.length !== 1) refuse(live.length ? 'platform_media_session_ambiguous' : 'platform_media_session_missing', 409);
    const { sessionID, permit } = live[0];
    if (permits.get(sessionID) !== permit) refuse('platform_prompt_authorization_required', 403);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    taskFor(identity, sessionID);
    return sessionID;
  };
  const mediaVideo = async (body) => {
    const input = z.object({ sessionID: identifier.optional(), callID: identifier, model: identifier, prompt: z.string().trim().min(1).max(64 * 1024), seconds: z.number().int().min(1).max(10), size: z.enum(['1280*720', '1920*1080']) }).strict().parse(body);
    const { sessionID, validate } = await selectSkillMedia(input.sessionID);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    await mediaDispatch({ identity, sessionID, callID: input.callID, model: input.model, operation: 'video', validate, inputs: { prompt: input.prompt, seconds: input.seconds, size: input.size } });
    return { callID: input.callID, sessionID };
  };
  const receipt = async (task, call, identity) => {
    let response;
    try {
      const signal = AbortSignal.timeout(10_000);
      if (call.creditScope === 'product_v1') response = await proxyProductModel(task, call.model, identity, { callId: call.id, operation: 'receipt', signal });
      else {
        const grant = call.model === task.model ? await credential(task, identity) : await mediaCredential(task, identity, call.model);
        response = await fetchImpl(`${config.gateway}/calls/${encodeURIComponent(call.id)}`, { headers: legacyHeaders(grant, task.id), redirect: 'error', signal });
      }
    }
    catch { refuse('platform_reconciliation_required'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      refuse('platform_reconciliation_required');
    }
    let value;
    try { value = receiptSchema.parse(JSON.parse((await readBoundedResponse(response, MAX_GATEWAY_METADATA_BYTES)).toString('utf8'))); } catch { refuse('platform_reconciliation_required'); }
    if (call.creditScope === 'product_v1') {
      if ((value.idempotency_key ?? value.call_id) !== call.id || value.credit_scope !== 'product_v1' || value.funding_product_id !== 'superwagie' || value.asset !== 'CREDIT/6') refuse('platform_reconciliation_required');
    } else if (value.call_id !== call.id || value.credit_scope === 'product_v1') refuse('platform_reconciliation_required');
    scopeFor(identity);
    if (terminal.has(value.status)) await store.mutate((state) => {
      scopeFor(identity);
      const saved = state.calls[call.id];
      if (terminal.has(saved.status) && saved.status !== value.status) refuse('platform_reconciliation_required');
      saved.status = value.status;
      if (saved.asset && value.asset && saved.asset !== value.asset) refuse('platform_reconciliation_required');
      if (saved.charged !== undefined && value.charged !== undefined && saved.charged !== value.charged) refuse('platform_reconciliation_required');
      if (value.asset !== undefined) saved.asset = value.asset;
      if (value.charged !== undefined) saved.charged = value.charged;
    });
    scopeFor(identity);
    return value;
  };
  const mediaVideoStatus = async (body) => {
    const input = z.object({ sessionID: identifier.optional(), callID: identifier }).strict().parse(body);
    const sessionID = await mediaVideoSession(input.sessionID, true);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    const task = taskFor(identity, sessionID);
    const call = store.read().calls[input.callID];
    if (!call || call.sessionID !== sessionID || call.operation !== 'video') refuse('platform_video_call_not_found', 404);
    if (call.status === 'PREPARED' || call.status === 'REJECTED') refuse('platform_video_not_dispatched', 409);
    let response;
    try { response = await mediaOutput(task, call, identity, 'video-status', `/videos/${encodeURIComponent(call.id)}`, 10_000); }
    catch { refuse('platform_video_status_unavailable', 502); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      refuse('platform_video_status_unavailable', 502);
    }
    let value;
    try { value = z.object({ id: identifier, idempotency_key: identifier.optional(), task_id: z.string().min(1).max(200), status: z.enum(['NOT_START', 'SUBMITTED', 'QUEUED', 'IN_PROGRESS', 'SUCCESS', 'FAILURE', 'UNKNOWN']), progress: z.string().max(40).optional() }).parse(JSON.parse((await readBoundedResponse(response, MAX_GATEWAY_METADATA_BYTES)).toString('utf8'))); }
    catch { refuse('platform_video_status_invalid', 502); }
    if (!matchesMediaAlias(value, call)) refuse('platform_video_status_invalid', 502);
    const settlement = ['SUCCESS', 'FAILURE'].includes(value.status) ? (await receipt(task, call, identity)).status : undefined;
    scopeFor(identity);
    return { sessionID, task, call, identity, status: value.status, progress: value.progress, settlement };
  };
  const mediaVideoResult = async (body) => {
    const video = await mediaVideoStatus(body);
    if (video.status !== 'SUCCESS' || video.settlement !== 'SETTLED') refuse('platform_video_result_pending', 409);
    let response;
    try { response = await mediaOutput(video.task, video.call, video.identity, 'video-result', `/videos/${encodeURIComponent(video.call.id)}/result`, 120_000); }
    catch { refuse('platform_video_result_unavailable', 502); }
    const expectedHash = response.headers.get('x-content-sha256');
    const contentType = response.headers.get('content-type')?.split(';')[0].trim();
    const declared = response.headers.get('content-length');
    if (!response.ok || contentType !== 'video/mp4' || !/^[a-f0-9]{64}$/.test(expectedHash ?? '') || (declared && (!/^\d+$/.test(declared) || Number(declared) > 64 * 1024 * 1024)) || !response.body) refuse('platform_video_result_invalid', 502);
    const reader = response.body.getReader(); const chunks = []; let total = 0;
    try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        total += part.value.byteLength;
        if (total > 64 * 1024 * 1024) refuse('platform_video_result_invalid', 502);
        chunks.push(Buffer.from(part.value));
      }
    } catch (error) {
      if (error instanceof PlatformModelError) throw error;
      refuse('platform_video_result_unavailable', 502);
    } finally { await reader.cancel().catch(() => {}); }
    const buffer = Buffer.concat(chunks);
    if (buffer.length < 12 || buffer.subarray(4, 8).toString('ascii') !== 'ftyp' || hash(buffer) !== expectedHash || (declared && Number(declared) !== buffer.length)) refuse('platform_video_result_invalid', 502);
    scopeFor(video.identity);
    return { buffer, sha256: expectedHash };
  };
  const toolMediaInput = { sessionID: identifier, callID: identifier };
  const toolMediaPrompt = z.string().trim().min(1).max(64 * 1024);
  const toolMediaSchema = z.discriminatedUnion('operation', [
    z.object({ ...toolMediaInput, operation: z.literal('image_generation'), model: z.enum(['qwen-image-2.0', 'qwen-image-2.0-pro']), prompt: toolMediaPrompt, size: z.string().regex(/^\d+\*\d+$/).optional() }).strict(),
    z.object({ ...toolMediaInput, operation: z.literal('speech'), model: z.enum(['qwen3-tts-flash', 'qwen3-tts-instruct-flash']), text: z.string().trim().min(1).max(2400), voice: z.string().min(1).max(120).default('Cherry') }).strict(),
    z.object({ ...toolMediaInput, operation: z.literal('image_edit'), model: z.literal('wanx2.1-imageedit'), prompt: toolMediaPrompt,
      imagePath: z.string().min(1).max(4096), maskPath: z.string().min(1).max(4096) }).strict(),
    z.object({ ...toolMediaInput, operation: z.literal('video'), model: z.literal('wan2.6-t2v'), prompt: toolMediaPrompt,
      seconds: z.number().int().min(1).max(10), size: z.enum(['1280*720', '1920*1080']) }).strict(),
    z.object({ ...toolMediaInput, operation: z.literal('recover') }).strict(),
  ]);
  const toolMedia = async (body) => {
    if (!trustedBoundary || !isProductModelConfigured()) refuse('platform_media_recovery_unavailable', 503);
    const input = toolMediaSchema.parse(body);
    const { sessionID, callID, operation } = input;
    const { validate } = await selectSkillMedia(sessionID);
    const identity = identities.get(sessionID);
    const task = taskFor(identity, sessionID);
    const parentDirectory = (await readExecution(sessionID))?.directory;
    const workspace = await mediaWorkspace(parentDirectory).catch(() => refuse('platform_media_workspace_unavailable', 403));
    const assertWorkspace = async () => {
      await validate();
      const execution = await readExecution(sessionID);
      if (execution?.directory !== parentDirectory || await mediaWorkspace(parentDirectory) !== workspace) refuse('platform_media_workspace_unavailable', 403);
      scopeFor(identity);
    };
    const status = (value) => ({ callID, status: value });
    const artifact = async (bytes, contentType) => {
      try {
        await assertWorkspace();
        return { ...status('succeeded'), artifact: await publishMediaArtifact(workspace, callID, sessionID, bytes, contentType) };
      } catch { refuse('platform_media_artifact_unavailable', 409); }
    };
    const imageArtifact = (image) => artifact(Buffer.from(image.data, 'base64'), image.mimeType);
    if (operation === 'recover') {
      const call = store.read().calls[callID];
      if (!call || call.sessionID !== sessionID || call.creditScope !== 'product_v1') refuse('platform_media_call_not_found', 404);
      if (call.operation === 'video') {
        const video = await mediaVideoStatus({ sessionID, callID });
        if (video.status !== 'SUCCESS' || video.settlement !== 'SETTLED') return status(video.status === 'FAILURE' ? 'failed' : 'pending');
        return artifact((await mediaVideoResult({ sessionID, callID })).buffer, 'video/mp4');
      }
      if (call.operation === 'image_edit') {
        const edit = await mediaImageEditStatus({ sessionID, callID });
        return edit.status === 'succeeded' ? imageArtifact(edit.images[0]) : status(edit.status);
      }
      if (!['speech', 'image_generation'].includes(call.operation)) refuse('platform_media_call_not_found', 404);
      const response = await readProductMediaResult(task, call, identity);
      if (call.operation === 'speech') return artifact(Buffer.from(await response.arrayBuffer()), response.headers.get('content-type')?.split(';')[0]);
      const payload = await response.json();
      if (!Array.isArray(payload?.data) || payload.data.length !== 1) refuse('platform_media_invalid_output', 502);
      return imageArtifact(decodeInlineImage(payload.data[0]?.b64_json));
    }
    // The tool never chooses the legacy wallet or inherits the shell bearer.
    let inputs;
    if (operation === 'image_edit') {
      const imageData = async (filename) => {
        try {
          const bytes = await readMediaWorkspaceFile(workspace, filename, 4 * 1024 * 1024);
          const image = decodeInlineImage(bytes.toString('base64'));
          return `data:${image.mimeType};base64,${image.data}`;
        } catch { refuse('platform_media_input_file_invalid', 400); }
      };
      const [image, mask] = await Promise.all([imageData(input.imagePath), imageData(input.maskPath)]);
      inputs = { prompt: input.prompt, images: [image], mask, n: 1 };
    } else if (operation === 'image_generation') inputs = { prompt: input.prompt, n: 1, size: input.size };
    else if (operation === 'speech') inputs = { text: input.text, voice: input.voice };
    else inputs = { prompt: input.prompt, seconds: input.seconds, size: input.size };
    let result;
    try {
      result = await mediaDispatch({ identity, sessionID, callID, model: input.model, operation, inputs, validate: assertWorkspace, productOnly: true });
    } catch (error) {
      if (error instanceof NativeMediaError) {
        if (error.local) refuse('platform_media_request_invalid', 400);
        refuse('platform_reconciliation_required', 409);
      }
      throw error;
    }
    if (operation === 'speech') return artifact(result.buffer, result.contentType);
    if (operation === 'image_generation') return imageArtifact(result.images[0]);
    return status('pending');
  };
  const reconcile = async (identity, sessionID) => {
    const task = taskFor(identity, sessionID);
    for (const call of Object.values(store.read().calls).filter((call) => call.sessionID === sessionID && (blocksSession(call) || (suspended && call.status === 'ASYNC_PENDING')))) {
      // PREPARED has never reached gateway IO, so a user reconciliation can abandon it.
      if (call.status === 'PREPARED') {
        const abandoned = await store.mutate((state) => {
          scopeFor(identity);
          // Dispatch may have committed while this reconciliation waited for the writer.
          if (state.calls[call.id].status !== 'PREPARED') return false;
          state.calls[call.id].status = 'REJECTED';
          return true;
        });
        if (abandoned) continue;
      }
      await receipt(task, call, identity);
    }
    return status(identity, sessionID);
  };
  const status = (identity, sessionID) => {
    const task = taskFor(identity, sessionID);
    const calls = Object.values(store.read().calls).filter((call) => call.sessionID === sessionID);
    return { sessionID, taskID: task.id, actorID: task.actorID, accountID: task.accountID, model: task.model, blocked: calls.some(blocksSession), calls: calls.map(({ id, status, charged, asset }) => {
      const call = { callID: id, status: status === 'ASYNC_PENDING' ? 'DELIVERED' : status };
      if (charged !== undefined) call.charged = charged;
      if (asset !== undefined) call.asset = asset;
      return call;
    }) };
  };
  // Discover only durable, independently admitted media tasks. The ID is
  // recomputed from the authenticated owner and model; a prefix alone is not
  // evidence that a session belongs to this media task namespace.
  const mediaHistory = (identity, { after = '', limit = 20 } = {}) => {
    check();
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (after && !/^media_[a-f0-9]{32}$/.test(after))) refuse('platform_history_invalid', 400);
    const scope = candidateScope(identity);
    const state = store.read();
    const sessionsWithCalls = new Set(Object.values(state.calls).filter((call) => state.tasks[call.sessionID]?.id === call.taskID).map((call) => call.sessionID));
    const matching = Object.entries(state.tasks).filter(([key, task]) => {
      if (key !== task.sessionID) return false;
      if (task.owner !== scope.owner || task.actorID !== scope.actorID || task.accountID !== scope.accountID || !sessionsWithCalls.has(task.sessionID)) return false;
      const expected = 'media_' + crypto.createHash('sha256').update(scope.owner + ':' + task.model).digest('hex').slice(0, 32);
      return task.sessionID === expected && task.sessionID > after;
    }).map(([, task]) => task).sort((a, b) => a.sessionID < b.sessionID ? -1 : a.sessionID > b.sessionID ? 1 : 0);
    const page = matching.slice(0, limit);
    return { tasks: page.map(({ sessionID, model }) => ({ sessionID, model })), nextCursor: matching.length > limit ? page[page.length - 1].sessionID : null };
  };
  // Media tasks bind a durable owner/actor/account/model without an OpenCode
  // prompt permit; restart requires the original identity to re-authenticate.
  const admitMediaTask = async (identity, { model } = {}) => {
    if (model?.providerID !== PLATFORM_PROVIDER) return false;
    checkDispatch();
    const scope = candidateScope(identity);
    if (childScope) scopeFor(identity);
    const owner = scope.owner;
    // One durable media task per owner+model: deterministic, restart-safe, no extra state.
    const sessionID = 'media_' + crypto.createHash('sha256').update(owner + ':' + model.id).digest('hex').slice(0, 32);
    const existing = store.read().tasks[sessionID];
    if (existing) {
      if (existing.owner !== owner || existing.actorID !== scope.actorID || existing.accountID !== scope.accountID) refuse('platform_model_scope_restart_required', 403);
      if (existing.model !== model.id) refuse('platform_task_model_locked');
      scopeFor(identity, true);
      identities.set(sessionID, identity);
      mediaSessions.set(sessionID, { owner, model: model.id });
      return { sessionID, taskID: existing.id, actorID: existing.actorID, accountID: existing.accountID, model: existing.model };
    }
    assertPaidAdmission(scope);
    const managedModels = await refreshManagedModels();
    if (!Object.keys(MEDIA_METHODS).some((operation) => mediaAllowed(model.id, operation, managedModels))) refuse('platform_media_model_not_allowed', 403);
    checkDispatch();
    scopeFor(identity, true);
    const task = await store.mutate((state) => {
      checkDispatch();
      scopeFor(identity);
      const concurrent = state.tasks[sessionID];
      if (concurrent) {
        if (concurrent.owner !== owner || concurrent.actorID !== scope.actorID || concurrent.accountID !== scope.accountID) refuse('platform_model_scope_restart_required', 403);
        if (concurrent.model !== model.id) refuse('platform_task_model_locked');
        return concurrent;
      }
      const created = { id: 'uh_task_' + crypto.randomUUID(), sessionID, actorID: scope.actorID, accountID: scope.accountID, owner, model: model.id };
      state.tasks[sessionID] = created;
      return created;
    });
    checkDispatch();
    identities.set(sessionID, identity);
    mediaSessions.set(sessionID, { owner, model: model.id });
    return { sessionID, taskID: task.id, actorID: task.actorID, accountID: task.accountID, model: task.model };
  };
  const admit = async (identity, session, promptID) => {
    const model = session.model;
    if (model?.providerID !== PLATFORM_PROVIDER) return false;
    checkDispatch(); identifier.parse(session.id);
    const generation = ipcGeneration;
    const assertGeneration = () => {
      if (trustedBoundary && (ipcRevoked || generation !== ipcGeneration)) refuse('platform_prompt_authorization_required', 403);
    };
    assertGeneration();
    if (!/^msg_[A-Za-z0-9_-]{1,180}$/.test(promptID || '')) refuse('platform_prompt_id_required', 400);
    if (session.parentID) refuse('platform_child_unsupported', 403);
    const managedModels = await refreshManagedModels();
    const scope = candidateScope(identity);
    assertPaidAdmission(scope);
    if (childScope) scopeFor(identity);
    const owner = scope.owner;
    const existing = store.read().tasks[session.id];
    if (existing && (existing.owner !== owner || existing.actorID !== scope.actorID || existing.accountID !== scope.accountID)) refuse('platform_model_scope_restart_required', 403);
    const chat = managedModels?.chat;
    const changingPrimary = existing && existing.model !== model.id;
    if (changingPrimary && model.id !== chat?.[0]) refuse('platform_task_model_locked');
    const permittedModel = chat
      ? chat.length > 0 && (existing || model.id === chat[0] || registeredChatModels.has(model.id))
      : config.models.some((item) => item.id === model.id);
    if (!permittedModel) refuse('platform_model_not_allowed', 403);
    scopeFor(identity, true);
    // A newly requested prompt retires the previous stream before reconciliation.
    // Abort its reader, then wait for its journal transition before admitting
    // the next prompt; uncertain calls remain blocked until their receipt is known.
    permits.delete(session.id);
    const previousStream = inflight.get(session.id);
    if (previousStream) {
      previousStream.abort.abort();
      previousStream.response.destroy();
      await previousStream.finished.promise;
    }
    assertGeneration();
    scopeFor(identity);
    const task = existing || { id: `uh_task_${crypto.randomUUID()}`, sessionID: session.id, actorID: scope.actorID, accountID: scope.accountID, owner, model: model.id };
    const productCredit = await productMode(identity);
    if (!productCredit) {
      if (changingPrimary) refuse('platform_task_model_locked');
      if (chat && !chat.includes(task.model)) refuse('platform_model_not_allowed', 403);
      await credential(task, identity);
    }
    assertGeneration();
    checkDispatch();
    if (!existing) await store.mutate((state) => {
      checkDispatch();
      assertGeneration();
      scopeFor(identity);
      if (state.tasks[session.id]) refuse('platform_task_conflict');
      state.tasks[session.id] = task;
    });
    assertGeneration();
    identities.set(session.id, identity);
    if (existing) {
      await reconcile(identity, session.id);
      if (status(identity, session.id).blocked) refuse('platform_reconciliation_required');
      if (changingPrimary) await store.mutate((state) => {
        checkDispatch();
        assertGeneration();
        scopeFor(identity);
        const savedTask = state.tasks[session.id];
        if (savedTask.model !== existing.model || permits.has(session.id)) refuse('platform_task_conflict');
        if (Object.values(state.calls).some((call) => call.sessionID === session.id && blocksSession(call))) refuse('platform_reconciliation_required');
        savedTask.model = model.id;
      });
    }
    checkDispatch();
    assertGeneration();
    permits.set(session.id, { id: crypto.randomUUID(), promptID, idle: session.time?.idle ?? null, productCredit, managedModels });
    return true;
  };
  const validatePromptPermit = async (sessionID, permit, task) => {
    if (!permit || permits.get(sessionID) !== permit) refuse('platform_prompt_authorization_required', 403);
    const execution = await readExecution(sessionID).catch(() => null);
    if (permits.get(sessionID) !== permit || execution?.promptID !== permit.promptID || (execution?.idle ?? null) !== permit.idle || execution?.parentID || execution?.model?.providerID !== PLATFORM_PROVIDER || execution?.model?.id !== task.model) refuse('platform_prompt_authorization_required', 403);
  };
  const prepare = async (body) => {
    checkDispatch();
    const input = z.object({ sessionID: identifier, callID: identifier, model: z.string(), kind: z.literal('primary') }).strict().parse(body);
    const task = store.read().tasks[input.sessionID];
    if (!task) refuse('platform_task_unbound', 403);
    const identity = identities.get(input.sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    taskFor(identity, input.sessionID);
    assertPaidAdmission(candidateScope(identity));
    const permit = permits.get(input.sessionID);
    await validatePromptPermit(input.sessionID, permit, task);
    if (inflight.has(input.sessionID)) refuse('platform_call_in_progress');
    if (input.model !== task.model) refuse('platform_task_model_locked');
    if (!permit.productCredit) await credential(task, identity);
    checkDispatch();
    // A clean response can finish before the gateway's settlement outbox. Query its receipt first.
    for (const call of Object.values(store.read().calls).filter((call) => call.sessionID === input.sessionID && call.status === 'DELIVERED')) await receipt(task, call, identity);
    await store.mutate((state) => {
      checkDispatch();
      if (permits.get(input.sessionID) !== permit) refuse('platform_prompt_authorization_required', 403);
      scopeFor(identity);
      if (state.calls[input.callID]) refuse('platform_call_already_exists');
      if (Object.values(state.calls).some((call) => call.sessionID === input.sessionID && blocksSession(call))) refuse('platform_reconciliation_required');
      state.calls[input.callID] = { id: input.callID, sessionID: input.sessionID, taskID: task.id, model: task.model, permitID: permit.id, digest: '', status: 'PREPARED', output: false, ...(permit.productCredit && { creditScope: 'product_v1' }) };
    });
    try { await validatePromptPermit(input.sessionID, permit, task); }
    catch (error) {
      await store.mutate((state) => { const call = state.calls[input.callID]; if (call?.status === 'PREPARED') call.status = 'REJECTED'; });
      throw error;
    }
    checkDispatch();
    return { callID: input.callID, taskID: task.id, baseURL: `${base}/v1` };
  };
  const completion = async (req, res, body) => {
    checkDispatch();
    const sessionID = identifier.parse(req.headers['x-unihub-session-id']);
    let callID = identifier.parse(req.headers['idempotency-key']);
    const identity = identities.get(sessionID);
    if (!identity) refuse('platform_prompt_authorization_required', 401);
    const task = taskFor(identity, sessionID);
    assertPaidAdmission(candidateScope(identity));
    const permit = permits.get(sessionID);
    const assertPermit = () => { if (!permit || permits.get(sessionID) !== permit) refuse('platform_prompt_authorization_required', 403); };
    assertPermit();
    if (body?.model !== task.model || body?.stream !== true || !Array.isArray(body?.messages)) refuse('platform_protocol_unsupported', 400);
    const operation = managedChatOperation(body);
    const candidates = (permit.productCredit && permit.managedModels?.[operation]) || [task.model];
    if (!candidates.length) refuse('platform_model_not_allowed', 403);
    const model = chatModel(candidates[0]);
    const maximum = body.max_completion_tokens ?? body.max_tokens ?? chatModel(task.model).maxOutput;
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > model.maxOutput) refuse('platform_output_limit_invalid', 400);
    const request = { ...body, model: model.id, max_tokens: maximum, stream_options: { include_usage: true } };
    delete request.max_completion_tokens;
    let payload = JSON.stringify(request);
    let digest = hash(payload);
    const abort = new AbortController();
    res.once('close', () => { if (!res.writableEnded) abort.abort(); });
    const headers = permit.productCredit ? null : legacyHeaders(await credential(task, identity), task.id);
    if (closed || res.destroyed || req.aborted) refuse('platform_runtime_unsupported', 409);
    await validatePromptPermit(sessionID, permit, task);
    checkDispatch();
    await store.mutate((state) => {
      checkDispatch();
      scopeFor(identity);
      const call = state.calls[callID];
      if (!call || call.sessionID !== sessionID || call.taskID !== task.id) refuse('platform_call_unprepared', 403);
      assertPermit();
      if (call.permitID !== permit.id) refuse('platform_prompt_authorization_required', 403);
      if (call.digest && call.digest !== digest) refuse('platform_call_digest_conflict');
      if (call.status !== 'PREPARED') refuse('platform_call_already_submitted');
      call.model = model.id; call.digest = digest; call.status = 'DISPATCHED';
    });
    const stream = { abort, response: res, finished: Promise.withResolvers() };
    inflight.set(sessionID, stream);
    const markUnknown = () => store.mutate((state) => { if (!terminal.has(state.calls[callID].status)) state.calls[callID].status = 'UNKNOWN'; });
    let upstreamStarted = false;
    try {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(180_000)]);
      let remaining = candidates.slice(1);
      let catalogChecked = false;
      let upstream;
      for (;;) {
        await validatePromptPermit(sessionID, permit, task);
        checkDispatch();
        assertPaidAdmission(scopeFor(identity));
        assertPermit();
        if (res.destroyed || req.aborted || signal.aborted) refuse('platform_runtime_unsupported', 409);
        upstreamStarted = true;
        upstream = permit.productCredit
          ? await proxyProductModel(task, request.model, identity, { callId: callID, body: payload, signal })
          : await fetchImpl(`${config.gateway}/chat/completions`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': callID }, body: payload, redirect: 'error', signal });
        if (upstream.ok && upstream.headers.get('content-type')?.includes('text/event-stream') && upstream.body) break;
        const refusal = await readGatewayRefusal(upstream, permit.productCredit);
        if (!upstream.bodyUsed) await upstream.body?.cancel();
        if (refusal === 'route-unavailable') {
          await store.mutate((state) => {
            const saved = state.calls[callID];
            if (saved.status !== 'DISPATCHED' || saved.output || saved.digest !== digest) refuse('platform_reconciliation_required');
            saved.status = 'REJECTED';
            saved.rejection = { code: 'platform_model_route_unavailable', stage: 'pre_admission' };
          });
          if (remaining.length && !catalogChecked && !signal.aborted) {
            catalogChecked = true;
            const catalog = await getAccountRuntime().request(identity, `/v1/accounts/${encodeURIComponent(task.accountID)}/model-discovery`, productWalletHeaders({
              method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
              body: JSON.stringify({ model_scope: 'llmrouter_available', funding_mode: 'credits' }),
            })).catch(() => null);
            remaining = eligibleChatBackups(remaining, catalog, request, operation);
          }
          const next = remaining.shift();
          if (!next || signal.aborted) refuse('platform_model_route_unavailable', 503);
          await validatePromptPermit(sessionID, permit, task);
          checkDispatch();
          const nextId = crypto.randomUUID();
          request.model = next;
          const nextPayload = JSON.stringify(request);
          const nextDigest = hash(nextPayload);
          await store.mutate((state) => {
            assertPermit();
            scopeFor(identity);
            if (state.calls[callID].status !== 'REJECTED' || state.calls[nextId]) refuse('platform_reconciliation_required');
            state.calls[nextId] = { id: nextId, sessionID, taskID: task.id, model: next, permitID: permit.id,
              digest: nextDigest, status: 'DISPATCHED', output: false, creditScope: 'product_v1' };
          });
          callID = nextId;
          payload = nextPayload;
          digest = nextDigest;
          upstreamStarted = false;
          continue;
        }
        if (permit.productCredit && ['membership-expired-pre-admission', 'credits-required-pre-admission', 'managed-model-not-allowed', 'proxy-pre-admission'].includes(refusal)) {
          await store.mutate((state) => {
            const saved = state.calls[callID];
            if (saved.status !== 'DISPATCHED' || saved.output || saved.digest !== digest) refuse('platform_reconciliation_required');
            saved.status = 'REJECTED';
          });
          if (refusal === 'membership-expired-pre-admission') refuse('product_membership_expired', 403);
          if (refusal === 'credits-required-pre-admission') refuse('platform_model_credits_required', 402);
          if (refusal === 'managed-model-not-allowed') refuse('platform_model_not_allowed', 403);
          refuse('platform_model_access_unavailable', 503);
        }
        if (refusal === 'pre-admission-body-limit') {
          await store.mutate((state) => {
            const saved = state.calls[callID];
            if (saved.status !== 'DISPATCHED' || saved.output || saved.digest !== digest) refuse('platform_reconciliation_required');
            saved.status = 'REJECTED';
            saved.requestBytes = Buffer.byteLength(payload);
            saved.rejection = { code: 'platform_request_body_too_large', stage: 'pre_admission' };
          });
          refuse('platform_gateway_request_too_large', 413);
        }
        await markUnknown();
        if (refusal === 'request-too-large') await store.mutate((state) => { state.calls[callID].requestBytes = Buffer.byteLength(payload); });
        const confirmed = await receipt(task, store.read().calls[callID], identity).catch(() => null);
        if (refusal === 'request-too-large') refuse('platform_gateway_request_too_large', 413);
        if (permit.productCredit && refusal === 'membership-expired' && confirmed?.status === 'REJECTED') refuse('product_membership_expired', 403);
        if (refusal === 'funding' && confirmed?.status === 'REJECTED') refuse(confirmed.asset === 'CREDIT/6' ? 'platform_model_credits_required' : 'platform_model_funding_required', 402);
        refuse('platform_gateway_call_incomplete', 502);
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-UniHub-Call-ID': callID });
      const reader = upstream.body.getReader(); const decoder = new TextDecoder();
      let buffer = ''; let done = false; let output = false;
      for (;;) {
        const item = await reader.read();
        scopeFor(identity);
        assertPermit();
        if (item.done) break;
        buffer += decoder.decode(item.value, { stream: true });
        if (buffer.length > 1_048_576) throw new Error('platform_stream_invalid');
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') { done = true; continue; }
          if (!data) continue;
          const event = JSON.parse(data);
          if (!output && event.choices?.some((choice) => choice.delta?.content || choice.delta?.reasoning_content || choice.delta?.tool_calls?.length)) {
            output = true;
            await store.mutate((state) => { state.calls[callID].output = true; });
          }
        }
        checkDispatch();
        scopeFor(identity);
        assertPermit();
        if (!res.write(item.value)) await once(res, 'drain', { signal: abort.signal });
      }
      if (!done || buffer.trim()) throw new Error('platform_stream_incomplete');
      await store.mutate((state) => { state.calls[callID].status = 'DELIVERED'; });
      await receipt(task, store.read().calls[callID], identity).catch(() => {});
      res.end();
    } catch (error) {
      if (upstreamStarted) {
        await markUnknown();
        if (res.headersSent) void receipt(task, store.read().calls[callID], identity).catch(() => {});
      }
      else await store.mutate((state) => { if (!terminal.has(state.calls[callID].status)) state.calls[callID].status = 'REJECTED'; });
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof PlatformModelError) throw error;
      refuse('platform_reconciliation_required', 502);
    } finally { if (inflight.get(sessionID) === stream) inflight.delete(sessionID); stream.finished.resolve(); }
  };
  const listen = async () => {
    if (server || !config) return;
    const handleRequest = async (req, res) => {
      try {
        if (req.method !== 'POST') refuse('platform_protocol_unsupported', 404);
        const body = await readBody(req, req.url === '/media/image-edit' ? 12 * 1024 * 1024 : 1_048_576);
        if (!trustedBoundary) {
          const provided = Buffer.from(req.headers.authorization || ''); const expected = Buffer.from(`Bearer ${token}`);
          if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) refuse('platform_internal_unauthorized', 401);
        }
        const sessionID = String(req.headers['x-unihub-ipc-session'] || '');
        const requestNonce = String(req.headers['x-unihub-ipc-nonce'] || '');
        const signature = String(req.headers['x-unihub-ipc-signature'] || '');
        if (trustedBoundary) {
          const session = ipcSessions.get(sessionID);
          if (!session || !/^[A-Za-z0-9_-]{16,128}$/.test(requestNonce) || session.usedNonces.has(requestNonce)) refuse('platform_internal_unauthorized', 401);
          const expected = platformRequestSignature({ secret: session.secret, sessionNonce: session.sessionNonce, requestNonce, method: req.method, pathname: new URL(req.url, 'http://127.0.0.1').pathname, body: JSON.stringify(body) });
          if (!secureEqual(signature, expected)) refuse('platform_internal_unauthorized', 401);
          if (session.usedNonces.size >= MAX_IPC_REQUEST_NONCES) refuse('platform_ipc_request_limit', 429);
          session.usedNonces.add(requestNonce);
        }
        if (req.url === '/media/tool') return json(res, 200, await toolMedia(body));
        if (req.url === '/prepare') return json(res, 200, await prepare(body));
        if (req.url === '/media/speech') {
          const result = await mediaSpeech(body);
          res.writeHead(200, { 'content-type': result.contentType, 'cache-control': 'no-store' });
          res.end(result.buffer);
          return;
        }
        if (req.url === '/media/image') {
          const result = await mediaImage(body);
          return json(res, 200, result);
        }
        if (req.url === '/media/image-edit') {
          const result = await mediaImageEdit(body);
          return json(res, 200, result);
        }
        if (req.url === '/media/image-edit/status') return json(res, 200, await mediaImageEditStatus(body));
        if (req.url === '/media/session') {
          const input = z.object({ sessionID: identifier.optional() }).strict().parse(body);
          return json(res, 200, { sessionID: await mediaVideoSession(input.sessionID) });
        }
        if (req.url === '/media/video') {
          const result = await mediaVideo(body);
          return json(res, 200, result);
        }
        if (req.url === '/media/video/status') {
          const result = await mediaVideoStatus(body);
          const response = { callID: result.call.id, status: result.status };
          if (result.progress !== undefined) response.progress = result.progress;
          if (result.settlement !== undefined) response.settlement = result.settlement;
          return json(res, 200, response);
        }
        if (req.url === '/media/video/result') {
          const result = await mediaVideoResult(body);
          res.writeHead(200, { 'content-type': 'video/mp4', 'x-content-sha256': result.sha256, 'cache-control': 'no-store' });
          res.end(result.buffer);
          return;
        }
        if (req.url === '/v1/chat/completions') return await completion(req, res, body);
        refuse('platform_protocol_unsupported', 404);
      } catch (error) {
        if (res.headersSent) { res.destroy(); return; }
        json(res, error instanceof PlatformModelError ? error.status : 400, { error: { code: error instanceof PlatformModelError ? error.code : 'platform_request_invalid' } });
      }
    };
    server = http.createServer((req, res) => {
      const pending = handleRequest(req, res);
      requests.add(pending);
      void pending.then(() => requests.delete(pending), () => requests.delete(pending));
    });
    server.requestTimeout = 185_000; server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  };
  const materializePlugin = async () => {
    checkDispatch(); await listen();
    checkDispatch();
    const directory = path.join(instanceDir, 'unihub-model-plugin');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const manifestJson = JSON.stringify({ name: 'superwagie-unihub-model', version: '0.0.0', type: 'module', exports: { '.': './index.js' } });
    const nextSource = createPluginSource(ipcBootstrap, trustedBoundary && isProductModelConfigured());
    pluginDirectory = directory;
    for (const [name, content] of [['package.json', manifestJson], ['index.js', nextSource]]) {
      const targetPath = path.join(directory, name);
      const current = await fs.readFile(targetPath, 'utf8').catch(() => null);
      if (current !== content) {
        await fs.writeFile(targetPath, content, { mode: 0o600 });
      }
    }
    return directory;
  };
  const suspendNewCalls = () => {
    suspendPromise ??= (async () => {
      suspended = true;
      revokeChildAuthorization();
      if (server) await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
      base = undefined;
      await Promise.allSettled([...requests]);
    })();
    return suspendPromise;
  };
  return { admit, reconcile, status, mediaHistory, materializePlugin, suspendNewCalls, handleManagedOpenCodeMessage,
    authorizeSession: (identity, sessionID) => { if (!store?.read().tasks[sessionID]) return false; taskFor(identity, sessionID); return true; },
    mediaCredential,
    mediaCall,
    mediaDispatch,
    defaultMediaModel,
    isMediaOperationConfigured,
    admitMediaTask,
    historyAvailable: () => Boolean(store && config && !closed && isManaged() && !enterprise()),
    modelCheckConfig: async () => {
      const managedModels = await refreshManagedModels();
      return config ? { ...config, managedModels } : {};
    },
    enabled: () => Boolean(!suspended && config && store && !closed && isManaged() && !enterprise()),
    createChildEnv: () => {
      if (suspended || !config || !store || closed || !base) return {};
      const env = { OPENCHAMBER_UNIHUB_PROXY_URL: base };
      if (!trustedBoundary) env.OPENCHAMBER_UNIHUB_PROXY_TOKEN = token;
      if (trustedBoundary && isProductModelConfigured()) env.OPENCHAMBER_PRODUCT_MANAGED_MEDIA = '1';
      return env;
    },
    providerConfig: () => {
      const models = visibleChatModels();
      if (suspended || !config || !store || closed || !models.length) return {};
      registeredChatModels = new Set(models.map(({ id }) => id));
      const input = policy?.managed_models?.vision?.length ? ['text', 'image'] : ['text'];
      return { unihub: {
        name: 'quukk', package: 'aisdk:@ai-sdk/openai-compatible',
        settings: { baseURL: 'http://127.0.0.1:1/unihub-managed-only', apiKey: 'requires-managed-session', transport: 'http' },
        models: Object.fromEntries(models.map((model) => [model.id, {
          name: model.name, modelID: model.id, limit: { context: model.context, output: model.maxOutput },
          capabilities: { tools: true, input, output: ['text'] },
        }])),
      } };
    },
    close: () => {
      closePromise ??= (async () => {
        closed = true;
        revokeChildAuthorization();
        if (server) await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
        await Promise.allSettled([...requests]);
        identities.clear(); permits.clear(); grants.clear();
        await store?.close();
      })();
      return closePromise;
    },
  };
};

// Product entrypoints always close the inherited-child transport until there
// is a trusted boundary between model hooks and ordinary shell commands.
export const createProductPlatformModelRuntime = async (options, strictJournalOpen = false) => {
  const runtime = await createPlatformModelRuntime({ ...options, trustedBoundary: options?.trustedBoundary === true }, strictJournalOpen);
  if (options?.trustedBoundary !== true) await runtime.suspendNewCalls();
  return runtime;
};
