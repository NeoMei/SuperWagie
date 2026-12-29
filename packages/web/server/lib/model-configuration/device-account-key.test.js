import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createModelConfigurationRuntime } from './runtime.js';
import { createModelBootstrapStore } from './bootstrap-store.js';
import { createDeviceAccountKeyActivation } from './device-account-key.js';
import { registerModelBootstrapRoutes } from './bootstrap-routes.js';
import express from 'express';
import request from 'supertest';

const tempDirs = [];
const makeTempDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-device-account-key-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

const createFixture = async ({
  accessTier = 'paid',
  usageMode = 'paid',
  hasActiveMembership = true,
  availableUnits = '240000000',
  fulfilledOrder = true,
  catalogModels,
  probeStatus = 200,
  chatProbeError = null,
  now = Date.now,
  catalogRefreshTtlMs = 5 * 60_000,
} = {}) => {
  const dataDir = await makeTempDir();
  const store = createModelBootstrapStore({ dataDir });
  const env = { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' };
  const fetchCalls = [];
  const fetchImpl = vi.fn(async (url, init) => {
    fetchCalls.push({ url: String(url), method: init?.method ?? 'GET', headers: init?.headers });
    const href = String(url);
    if (href.endsWith('/models')) {
      return new Response(JSON.stringify({
        object: 'list',
        data: catalogModels ?? [
          { id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] },
          { id: 'text-embedding-v4', object: 'model', operations: ['embedding'] },
          { id: 'gte-rerank-v2', object: 'model', operations: ['rerank'] },
          { id: 'seedream-4.0', object: 'model', operations: ['image_generation'] },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (probeStatus === 402) {
      return new Response(JSON.stringify({ error: 'insufficient_credits' }), { status: 402, headers: { 'content-type': 'application/json' } });
    }
    if (href.endsWith('/embeddings')) {
      return new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (href.endsWith('/rerank')) {
      return new Response(JSON.stringify({ results: [{ index: 0, relevance_score: 0.99 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (href.endsWith('/images/generations')) {
      return new Response(JSON.stringify({ data: [{ b64_json: 'AAAA' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
  });

  const modelRuntime = createModelConfigurationRuntime({
    dataDir,
    env,
    fetchImpl,
    platformServicesEnabled: () => true,
    readModelBootstrapCredential: (ref) => store.getSecret(ref),
    deleteModelBootstrapCredential: (ref) => store.deleteSecret(ref),
  });

  const accountId = 'acc-1111-2222-3333-444444444444';
  const userId = 'usr-1111-2222-3333-444444444444';
  const appId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
  const issuedKeys = [];
  const state = {
    accessTier,
    usageMode,
    hasActiveMembership,
    availableUnits,
    fulfilledOrder,
    authSession: 'session-hash-1',
  };

  const deviceAccount = {
    appId,
    actor: () => ({
      actingUserId: userId,
      billingAccountId: accountId,
      authSession: state.authSession,
      expiresAt: Date.now() + 60_000,
      accessTier: state.accessTier,
      usageMode: state.usageMode,
    }),
    refreshSession: async () => deviceAccount.actor(),
    instancePrincipal: () => ({ issuer: 'https://unihub.quukk.com', userId }),
    commerce: vi.fn(async (_identity, endpoint, method, body) => {
      if (endpoint === 'store' && method === 'GET') {
        return {
          status: 200,
          body: {
            account: { id: accountId, kind: 'personal', name: 'Personal' },
            credits: { availableUnits: state.availableUnits, heldUnits: '0' },
            memberships: state.hasActiveMembership ? [{ id: 'sub-1', current: true, status: 'active' }] : [],
            orders: state.fulfilledOrder ? [{ id: 'ord-1', grantStatus: 'fulfilled' }] : [],
          },
        };
      }
      if (endpoint === 'keys' && method === 'POST') {
        const idx = issuedKeys.length + 1;
        const plaintextKey = `uh_live_auto_device_secret_key_000${idx}A9z7`;
        const key = {
          id: `key-id-${idx}`,
          accountId,
          appId,
          name: body?.name ?? 'SuperWagie',
          createdAt: '2026-12-02T12:00:00.000Z',
        };
        issuedKeys.push({ key, plaintextKey });
        return { status: 201, body: { key, plaintextKey } };
      }
      return { status: 404, body: { error: 'not_found' } };
    }),
  };

  const configuredProviders = new Map();
  const selectedNative = { agent: null, auxiliary: null };
  const settings = { defaultModel: 'opencode/free-model', defaultVariant: '', smallModelUseDefault: true, smallModelOverride: '', smallModelVariant: '' };

  const provider = {
    configure: vi.fn(async (req) => {
      configuredProviders.set(req.providerId, req);
      return { providerId: req.providerId, modelId: req.modelId };
    }),
    verify: vi.fn(async (req) => {
      const saved = configuredProviders.get(req.providerId);
      if (!saved || saved.apiKey !== req.apiKey) {
        throw Object.assign(new Error('model_configuration_account_provider_conflict'), { code: 'model_configuration_account_provider_conflict', status: 409 });
      }
    }),
    readConfiguredModels: vi.fn(async () => ({
      models: [
        selectedNative.agent
          ? { id: 'native-agent', purpose: 'agent', providerId: selectedNative.agent.providerId, modelId: selectedNative.agent.modelId }
          : { id: 'native-agent', purpose: 'agent', providerId: 'opencode', modelId: 'free-model' },
        selectedNative.auxiliary
          ? { id: 'native-auxiliary', purpose: 'auxiliary', providerId: selectedNative.auxiliary.providerId, modelId: selectedNative.auxiliary.modelId }
          : { id: 'native-auxiliary', purpose: 'auxiliary', providerId: 'opencode', modelId: 'free-model' },
      ],
      settings: { ...settings },
      nativeSelections: { agent: null, auxiliary: null },
    })),
    selectConfiguredModel: vi.fn(async (req, target) => {
      selectedNative[target.purpose] = { providerId: req.providerId, modelId: target.modelId };
      if (target.purpose === 'agent') settings.defaultModel = `${req.providerId}/${target.modelId}`;
      else {
        settings.smallModelUseDefault = false;
        settings.smallModelOverride = `${req.providerId}/${target.modelId}`;
      }
      return { purpose: target.purpose, providerId: req.providerId, modelId: target.modelId };
    }),
    verifyConfiguredModel: vi.fn(async (req, target) => {
      const entry = selectedNative[target.purpose];
      if (!entry || entry.providerId !== req.providerId || entry.modelId !== target.modelId) {
        throw Object.assign(new Error('model_configuration_account_provider_conflict'), { code: 'model_configuration_account_provider_conflict', status: 409 });
      }
      return entry;
    }),
    probe: vi.fn(async () => {
      if (chatProbeError) throw chatProbeError;
      return { status: 'verified', testedAt: '2026-12-02T12:01:00.000Z' };
    }),
  };

  const activation = createDeviceAccountKeyActivation({
    dataDir,
    store,
    modelRuntime,
    deviceAccount,
    provider,
    fetchImpl,
    env,
    now,
    catalogRefreshTtlMs,
  });
  const identity = { type: 'session', token: 'browser-session-token' };

  return {
    dataDir, store, modelRuntime, deviceAccount, provider, activation, identity,
    accountId, issuedKeys, configuredProviders, selectedNative, fetchCalls, state,
  };
};

describe('createDeviceAccountKeyActivation', () => {
  it('auto-issues 1 durable key after paid access, hides plaintext, wires OpenCode & all modules/skills, and reuses it across restarts', async () => {
    const f = await createFixture();
    const first = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });

    expect(f.issuedKeys).toHaveLength(1);
    expect(first.mode).toBe('managed');
    expect(first.nativeCredits).toEqual({ ready: true });
    expect(first.activation?.stage).toBe('test');
    expect(first.activation?.providerId).toBe('superwagie');
    expect(first.activation?.connectionId).toBe('superwagie');
    expect(first.activation?.key?.last4).toBe('A9z7');
    expect(JSON.stringify(first)).not.toContain('uh_live_');

    // OpenCode native provider + agent & auxiliary models configured automatically.
    expect(f.configuredProviders.size).toBe(1);
    expect(f.configuredProviders.has('superwagie')).toBe(true);
    expect(f.selectedNative.agent?.providerId).toBe('superwagie');
    expect(f.selectedNative.agent?.modelId).toBe('deepseek-v4-flash');
    expect(f.selectedNative.auxiliary?.providerId).toBe('superwagie');
    expect(f.selectedNative.auxiliary?.modelId).toBe('deepseek-v4-flash');

    // All discovered model-configuration modules/skills wired automatically (0 credit cost).
    const embedding = await f.modelRuntime.resolveBinding('embedding');
    const rerank = await f.modelRuntime.resolveBinding('rerank');
    const image = await f.modelRuntime.resolveBinding('image-generation');
    expect(embedding?.connectionId).toBe('superwagie');
    expect(embedding?.providerId).toBe('superwagie');
    expect(embedding?.model).toBe('text-embedding-v4');
    expect(embedding?.apiKey).toBe(f.issuedKeys[0].plaintextKey);
    expect(rerank?.providerId).toBe('superwagie');
    expect(rerank?.model).toBe('gte-rerank-v2');
    expect(image?.providerId).toBe('superwagie');
    expect(image?.model).toBe('seedream-4.0');

    // Consumer owner capture works for knowledge-library & memory.
    const owner = await f.activation.captureConsumerOwner(embedding);
    await owner.assertCurrent();

    // Subsequent reads and restarts never issue a second key.
    await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    await f.activation.ensureConfigured({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    expect(f.issuedKeys).toHaveLength(1);
  });

  it('does not issue a key before first purchase/recharge and tells UI credits are required', async () => {
    const f = await createFixture({ hasActiveMembership: false, availableUnits: '0', fulfilledOrder: false });
    const result = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });

    expect(f.issuedKeys).toHaveLength(0);
    expect(result.mode).toBe('managed');
    expect(result.activation).toBeNull();
    expect(result.nativeCredits).toEqual({ ready: false, reason: 'credits_required' });
  });

  it('never issues a paid key for free enterprise members using included models', async () => {
    const f = await createFixture({ accessTier: 'free', usageMode: 'included' });
    const result = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });

    expect(f.issuedKeys).toHaveLength(0);
    expect(result.activation).toBeNull();
    expect(result.nativeCredits).toEqual({ ready: false, reason: 'included_access_only' });
  });

  it('runs live per-model connectivity tests on retest and reports verified results', async () => {
    const f = await createFixture();
    await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });

    const started = await f.activation.activate({
      accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits', action: 'retest',
    });
    expect(started.activation?.status).toBe('testing');
    expect(started.activation?.testRunId).toBeTruthy();

    let latest = started;
    for (let i = 0; i < 40; i++) {
      latest = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
      if (latest.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(latest.activation?.status).toBe('ready');
    expect(latest.activation?.test?.status).toBe('verified');
    const byPurpose = Object.fromEntries(latest.activation.tests.map((row) => [row.purpose, row]));
    expect(byPurpose.agent.status).toBe('verified');
    expect(byPurpose.auxiliary.status).toBe('verified');
    expect(byPurpose.embedding.status).toBe('verified');
    expect(byPurpose.rerank.status).toBe('verified');
    expect(byPurpose['image-generation'].status).toBe('verified');
  });

  it('maps HTTP 402 insufficient credits cleanly during retest and stops remaining probes', async () => {
    const f = await createFixture({
      probeStatus: 402,
      chatProbeError: Object.assign(new Error('model_configuration_provider_http_402'), { code: 'model_configuration_provider_http_402' }),
    });
    await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    await f.activation.activate({
      accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits', action: 'retest',
    });

    let latest;
    for (let i = 0; i < 40; i++) {
      latest = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
      if (latest.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(latest.activation?.status).toBe('failed');
    expect(latest.activation?.errorCode).toBe('platform_insufficient_funds');
    expect(latest.activation?.tests.some((row) => row.errorCode === 'platform_insufficient_funds')).toBe(true);
  });

  it('exposes GET/POST /api/model-configuration/bootstrap/account-key through registerModelBootstrapRoutes', async () => {
    const f = await createFixture();
    const app = express();
    registerModelBootstrapRoutes(app, {
      managedAccountKey: f.activation,
      resolveIdentity: () => f.identity,
      resolveOwner: () => f.identity,
      isRequestOriginAllowed: () => true,
    });

    const readRes = await request(app)
      .get(`/api/model-configuration/bootstrap/account-key?accountId=${f.accountId}&fundingMode=credits`)
      .expect(200);
    expect(readRes.body.mode).toBe('managed');
    expect(readRes.body.activation?.key?.last4).toBe('A9z7');

    const postRes = await request(app)
      .post('/api/model-configuration/bootstrap/account-key')
      .send({ accountId: f.accountId, fundingMode: 'credits', action: 'retest' })
      .expect(200);
    expect(postRes.body.activation?.status).toBe('testing');
  });

  it('restoreExisting never calls upstream /device/store and ensureConfigured reuses storeBody / paidConfirmed without extra store fetches', async () => {
    const f = await createFixture();
    // Before any key exists, restoreExisting is a pure local disk check with zero commerce calls.
    const none = await f.activation.restoreExisting({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    expect(none).toBeNull();
    expect(f.deviceAccount.commerce).not.toHaveBeenCalled();

    // Passing paidConfirmed (from checkout) issues the key without calling GET store.
    const ensured = await f.activation.ensureConfigured(
      { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' },
      { paidConfirmed: true },
    );
    expect(ensured?.key?.last4).toBe('A9z7');
    const storeCalls = f.deviceAccount.commerce.mock.calls.filter(([, endpoint]) => endpoint === 'store');
    expect(storeCalls).toHaveLength(0);

    // After restart, restoreExisting restores consumer ownership with zero upstream calls.
    f.deviceAccount.commerce.mockClear();
    const restarted = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: f.modelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: vi.fn(),
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
    });
    const restored = await restarted.restoreExisting({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    expect(restored?.key?.last4).toBe('A9z7');
    expect(f.deviceAccount.commerce).not.toHaveBeenCalled();
    const embedding = await f.modelRuntime.resolveBinding('embedding');
    const owner = await restarted.captureConsumerOwner(embedding);
    await owner.assertCurrent();
  });

  it('unifies pre-existing third-party purpose bindings onto superwagie and prunes stale non-platform connections', async () => {
    const f = await createFixture();
    // Simulate a legacy install with third-party Aliyun DashScope & PaddleOCR connections.
    const initial = await f.modelRuntime.getPublicConfiguration();
    const customSaved = await f.modelRuntime.saveConnection({
      revision: initial.revision,
      connection: {
        name: '阿里云百炼',
        providerId: 'aliyun',
        protocol: 'aliyun',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-user-aliyun-key',
      },
    });
    const customConn = customSaved.connections.find((c) => c.providerId === 'aliyun');
    await f.modelRuntime.saveBinding('embedding', {
      revision: customSaved.revision,
      binding: { connectionId: customConn.id, model: 'text-embedding-v4', parameters: { dimensions: 3 } },
    });

    await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    await f.activation.activate({
      accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits', action: 'retest',
    });

    let latest;
    for (let i = 0; i < 40; i++) {
      latest = await f.activation.read({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
      if (latest.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(latest.activation?.status).toBe('ready');
    const embeddingTest = latest.activation.tests.find((row) => row.purpose === 'embedding');
    expect(embeddingTest?.status).toBe('verified');
    expect(embeddingTest?.applicationError).toBeUndefined();
    expect(embeddingTest?.applied).toBe(true);

    // Every purpose binding is unified onto SuperWagie and third-party connections are pruned.
    const embeddingBinding = await f.modelRuntime.resolveBinding('embedding');
    const rerankBinding = await f.modelRuntime.resolveBinding('rerank');
    expect(embeddingBinding?.providerId).toBe('superwagie');
    expect(embeddingBinding?.connectionId).toBe('superwagie');
    expect(embeddingBinding?.apiKey).toBe(f.issuedKeys[0].plaintextKey);
    expect(rerankBinding?.providerId).toBe('superwagie');
    expect(await f.modelRuntime.hasNonPlatformEntries()).toBe(false);
    const publicConfig = await f.modelRuntime.getPublicConfiguration();
    expect(publicConfig.connections.map((c) => c.id)).toEqual(['superwagie']);
  });

  it('restoreExisting locally converges stale third-party bindings onto superwagie with zero upstream calls', async () => {
    const f = await createFixture();
    await f.activation.ensureConfigured(
      { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' },
      { paidConfirmed: true },
    );

    // Inject a stale third-party connection & binding directly into model-configuration.json
    // (simulating an upgraded install before unification).
    const configPath = path.join(f.dataDir, 'model-configuration.json');
    const raw = JSON.parse(await fs.readFile(configPath, 'utf8'));
    raw.connections.push({
      id: 'legacy-aliyun',
      name: '阿里云百炼',
      providerId: 'aliyun',
      protocol: 'aliyun',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'sk-stale-aliyun',
    });
    raw.bindings = raw.bindings.map((b) => (
      b.purpose === 'embedding'
        ? { ...b, connectionId: 'legacy-aliyun' }
        : b
    ));
    await fs.writeFile(configPath, JSON.stringify(raw, null, 2), 'utf8');

    // A strict UniHub runtime hides and refuses to resolve third-party connections even before restore.
    const strictModelRuntime = createModelConfigurationRuntime({
      dataDir: f.dataDir,
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
      platformServicesEnabled: () => true,
      requirePlatformConnections: () => true,
      readModelBootstrapCredential: (ref) => f.store.getSecret(ref),
      deleteModelBootstrapCredential: (ref) => f.store.deleteSecret(ref),
    });
    expect(await strictModelRuntime.resolveBinding('embedding')).toBeNull();
    expect(await strictModelRuntime.hasNonPlatformEntries()).toBe(true);

    // Restarted activation restores owner and converges bindings locally with zero upstream HTTP calls.
    f.deviceAccount.commerce.mockClear();
    const fetchSpy = vi.fn();
    const restarted = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: strictModelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: fetchSpy,
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
    });
    await restarted.restoreExisting({ accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' });
    expect(f.deviceAccount.commerce).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    const converged = await strictModelRuntime.resolveBinding('embedding');
    expect(converged?.providerId).toBe('superwagie');
    expect(converged?.connectionId).toBe('superwagie');
    expect(converged?.apiKey).toBe(f.issuedKeys[0].plaintextKey);
    expect(await strictModelRuntime.hasNonPlatformEntries()).toBe(false);
  });

  it('converges an existing PaddleOCR-VL-1.6 device-account binding to PaddleOCR-VL-1.8 when the catalog upgrades', async () => {
    const catalogModels = [
      { id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] },
      { id: 'text-embedding-v4', object: 'model', operations: ['embedding'] },
      { id: 'PaddleOCR-VL-1.6', object: 'model', operations: ['ocr_parse'] },
    ];
    const f = await createFixture({ catalogModels });

    await f.activation.ensureConfigured(
      { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' },
      { paidConfirmed: true },
    );
    expect((await f.modelRuntime.resolveBinding('ocr'))?.model).toBe('PaddleOCR-VL-1.6');

    catalogModels[2] = { id: 'PaddleOCR-VL-1.8', object: 'model', operations: ['ocr_parse'] };
    await f.activation.ensureConfigured(
      { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' },
    );
    expect((await f.modelRuntime.resolveBinding('ocr'))?.model).toBe('PaddleOCR-VL-1.8');
  });

  it('preserves catalog HTTP 502 and unreachable errors during configure without dropping the resume action', async () => {
    const f = await createFixture();
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });

    const failingFetch = vi.fn(async () => new Response(JSON.stringify({ detail: 'relay catalog HTTP 401', error: 'unihub_unreachable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    }));
    const failingActivation = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: f.modelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: failingFetch,
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
    });

    const configured = await failingActivation.ensureConfigured(input, { forceReconfigure: true });
    expect(configured).toMatchObject({
      stage: 'configure',
      status: 'failed',
      errorCode: 'model_configuration_provider_http_502',
    });

    const state = await failingActivation.read(input);
    expect(state.activation).toMatchObject({
      stage: 'configure',
      status: 'failed',
      errorCode: 'model_configuration_provider_http_502',
      actions: ['resume'],
    });

    failingFetch.mockRejectedValueOnce(new Error('network down'));
    const unreachable = await failingActivation.ensureConfigured(input, { forceReconfigure: true });
    expect(unreachable).toMatchObject({
      stage: 'configure',
      status: 'failed',
      errorCode: 'model_configuration_account_catalog_unavailable',
    });
  });

  it('recovers automatically from an enterprise app_seat_required issue failure once the seat is granted', async () => {
    const f = await createFixture();
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    let seatAssigned = false;
    const originalCommerce = f.deviceAccount.commerce.getMockImplementation();
    f.deviceAccount.commerce.mockImplementation(async (identity, endpoint, method, body) => {
      if (endpoint === 'keys' && method === 'POST' && !seatAssigned) {
        return { status: 403, body: { error: 'app_seat_required' } };
      }
      return originalCommerce(identity, endpoint, method, body);
    });

    // Premature checkout hook or unassigned enterprise member hits 403 app_seat_required.
    const initial = await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(initial).toMatchObject({
      stage: 'issue',
      status: 'failed',
      errorCode: 'app_seat_required',
      key: null,
    });
    expect(f.issuedKeys).toHaveLength(0);

    // While seat is still missing, read() keeps resume action enabled and surfaces app_seat_required.
    const blocked = await f.activation.read(input);
    expect(blocked.activation).toMatchObject({
      stage: 'issue',
      status: 'failed',
      errorCode: 'app_seat_required',
      key: null,
      actions: ['resume'],
    });

    // Once outbox fulfillment or team admin grants the seat, read() self-heals and wires all models.
    seatAssigned = true;
    const recovered = await f.activation.read(input);
    expect(f.issuedKeys).toHaveLength(1);
    expect(recovered.activation).toMatchObject({
      stage: 'test',
      key: { last4: 'A9z7' },
      providerId: 'superwagie',
      connectionId: 'superwagie',
      actions: ['retest'],
    });
    expect(f.selectedNative.agent?.providerId).toBe('superwagie');
  });

  it('recovers from an uncertain issue outcome on explicit resume by rotating an orphan SuperWagie key without duplicating', async () => {
    const f = await createFixture();
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    const originalCommerce = f.deviceAccount.commerce.getMockImplementation();
    let failFirstIssue = true;
    const orphanKey = {
      id: 'orphan-key-id-1',
      accountId: f.accountId,
      appId: f.deviceAccount.appId,
      name: 'SuperWagie',
      status: 'active',
      createdAt: '2026-12-02T12:00:00.000Z',
    };
    const rotatedKeys = [];

    f.deviceAccount.commerce.mockImplementation(async (identity, endpoint, method, body) => {
      if (endpoint === 'keys' && method === 'POST' && failFirstIssue) {
        failFirstIssue = false;
        return { status: 502, body: { error: 'platform_unavailable' } };
      }
      if (endpoint === 'keys' && method === 'GET') {
        return { status: 200, body: { keys: [orphanKey] } };
      }
      if (endpoint === `keys/${orphanKey.id}/rotate` && method === 'POST') {
        const key = { ...orphanKey, id: 'rotated-key-id-2', createdAt: '2026-12-02T12:02:00.000Z' };
        const plaintextKey = 'uh_live_rotated_device_secret_key_0002R8k4';
        rotatedKeys.push({ key, plaintextKey });
        return { status: 201, body: { key, plaintextKey, rotatedFromId: orphanKey.id } };
      }
      return originalCommerce(identity, endpoint, method, body);
    });

    const uncertain = await f.activation.read(input);
    expect(uncertain.activation).toMatchObject({
      stage: 'issue',
      status: 'unknown',
      errorCode: 'account_key_issue_unknown',
      key: null,
      actions: ['resume'],
    });

    // Passive read does not retry an uncertain POST automatically.
    const postKeyCallsBefore = f.deviceAccount.commerce.mock.calls.filter(
      ([, endpoint, method]) => endpoint === 'keys' && method === 'POST',
    ).length;
    await f.activation.read(input);
    const postKeyCallsAfter = f.deviceAccount.commerce.mock.calls.filter(
      ([, endpoint, method]) => endpoint === 'keys' && method === 'POST',
    ).length;
    expect(postKeyCallsAfter).toBe(postKeyCallsBefore);

    // Explicit resume rotates the orphan key instead of creating a duplicate key.
    const resumed = await f.activation.activate({ ...input, action: 'resume' });
    expect(rotatedKeys).toHaveLength(1);
    expect(f.issuedKeys).toHaveLength(0);
    expect(resumed.activation).toMatchObject({
      stage: 'test',
      key: { id: 'rotated-key-id-2', last4: 'R8k4' },
      actions: ['retest'],
    });
  });

  it('refreshes chat models without paid probes when the live catalog adds k3.2-flash, throttled by TTL', async () => {
    let clock = 1_000_000;
    const catalogModels = [
      { id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] },
      { id: 'text-embedding-v4', object: 'model', operations: ['embedding'] },
    ];
    const f = await createFixture({ catalogModels, now: () => clock, catalogRefreshTtlMs: 60_000 });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };

    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash']);
    const modelCallsAfterInit = f.fetchCalls.filter((c) => c.url.endsWith('/models')).length;
    expect(modelCallsAfterInit).toBe(1);

    // Upstream adds k3.2-flash, but TTL is still fresh -> zero upstream /models call.
    catalogModels.push({ id: 'k3.2-flash', object: 'model', operations: ['chat'] });
    clock += 10_000;
    await f.activation.refreshCatalog(input);
    expect(f.fetchCalls.filter((c) => c.url.endsWith('/models')).length).toBe(1);
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash']);

    // Once TTL expires, refreshCatalog updates OpenCode models with zero paid probes and preserves current selection.
    clock += 60_000;
    const refreshed = await f.activation.refreshCatalog(input);
    expect(f.fetchCalls.filter((c) => c.url.endsWith('/models')).length).toBe(2);
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash', 'k3.2-flash']);
    expect(refreshed?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash', 'k3.2-flash', 'text-embedding-v4']);
    expect(f.selectedNative.agent?.modelId).toBe('deepseek-v4-flash');
    expect(f.selectedNative.auxiliary?.modelId).toBe('deepseek-v4-flash');
    expect(f.provider.probe).not.toHaveBeenCalled();

    // If a currently selected superwagie model disappears, force refresh switches selection to a valid live model.
    catalogModels.splice(0, 1);
    const afterRemoval = await f.activation.refreshCatalog(input, { force: true });
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['k3.2-flash']);
    expect(afterRemoval?.modelId).toBe('k3.2-flash');
    expect(f.selectedNative.agent?.modelId).toBe('k3.2-flash');
    expect(f.selectedNative.auxiliary?.modelId).toBe('k3.2-flash');
  });

  it('keeps existing provider catalog intact when refreshCatalog fails or returns no chat models', async () => {
    let clock = 2_000_000;
    const f = await createFixture({ now: () => clock, catalogRefreshTtlMs: 60_000 });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    const originalModels = f.configuredProviders.get('superwagie')?.models.map((m) => m.id);

    // 502 from gateway preserves existing catalog.
    clock += 60_000;
    f.provider.configure.mockClear();
    const failing = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: f.modelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: async () => new Response('down', { status: 502 }),
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
      now: () => clock,
      catalogRefreshTtlMs: 60_000,
    });
    const afterError = await failing.refreshCatalog(input, { force: true });
    expect(afterError?.chatModels.map((m) => m.id)).toEqual(originalModels);
    expect(f.provider.configure).not.toHaveBeenCalled();

    // Empty chat catalog preserves existing catalog.
    const emptyChat = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: f.modelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: async () => new Response(JSON.stringify({ object: 'list', data: [{ id: 'text-embedding-v4', operations: ['embedding'] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
      now: () => clock,
      catalogRefreshTtlMs: 60_000,
    });
    const afterEmpty = await emptyChat.refreshCatalog(input, { force: true });
    expect(afterEmpty?.chatModels.map((m) => m.id)).toEqual(originalModels);
    expect(f.provider.configure).not.toHaveBeenCalled();
  });

  it('triggers throttled catalog refresh inside ensureConfigured once TTL expires', async () => {
    let clock = 3_000_000;
    const catalogModels = [
      { id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] },
    ];
    const f = await createFixture({ catalogModels, now: () => clock, catalogRefreshTtlMs: 60_000 });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash']);

    catalogModels.push({ id: 'k3.2-flash', object: 'model', operations: ['chat'] });
    clock += 61_000;
    await f.activation.ensureConfigured(input);
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['deepseek-v4-flash', 'k3.2-flash']);
    expect(f.provider.probe).not.toHaveBeenCalled();
  });

  it('retries removed-model selection repair on the next refresh after a transient OpenCode error', async () => {
    let clock = 4_000_000;
    const catalogModels = [
      { id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] },
      { id: 'k3.2-flash', object: 'model', operations: ['chat'] },
    ];
    const f = await createFixture({ catalogModels, now: () => clock, catalogRefreshTtlMs: 60_000 });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(f.selectedNative.agent?.modelId).toBe('deepseek-v4-flash');

    // Remove the selected model while OpenCode selection reads transiently fail.
    catalogModels.splice(0, 1);
    const originalRead = f.provider.readConfiguredModels.getMockImplementation();
    f.provider.readConfiguredModels.mockRejectedValueOnce(
      Object.assign(new Error('model_configuration_account_provider_unavailable'), { code: 'model_configuration_account_provider_unavailable' }),
    );
    await f.activation.refreshCatalog(input, { force: true });
    expect(f.configuredProviders.get('superwagie')?.models.map((m) => m.id)).toEqual(['k3.2-flash']);
    expect(f.selectedNative.agent?.modelId).toBe('deepseek-v4-flash');

    // Once OpenCode recovers, the next refresh retries selection repair even though chatModels already matches.
    f.provider.readConfiguredModels.mockImplementation(originalRead);
    clock += 61_000;
    await f.activation.refreshCatalog(input);
    expect(f.selectedNative.agent?.modelId).toBe('k3.2-flash');
    expect(f.selectedNative.auxiliary?.modelId).toBe('k3.2-flash');

    // Treat resolved unavailable native rows as incomplete repairs and retry on subsequent refreshes.
    catalogModels.push({ id: 'k3.3-flash', object: 'model', operations: ['chat'] });
    catalogModels.shift();
    f.provider.readConfiguredModels.mockResolvedValue({
      models: [
        { id: 'native-agent', purpose: 'agent', providerId: 'superwagie', modelId: 'k3.3-flash' },
        { id: 'native-auxiliary', purpose: 'auxiliary', providerId: null, modelId: null, status: 'skipped', errorCode: 'model_configuration_account_provider_unavailable' },
      ],
      settings: {},
      nativeSelections: { agent: null, auxiliary: null },
    });
    const incomplete = await f.activation.refreshCatalog(input, { force: true });
    expect(incomplete?.pendingSelectionRepair).toBe(true);
    expect(f.selectedNative.auxiliary?.modelId).toBe('k3.2-flash');

    f.provider.readConfiguredModels.mockImplementation(originalRead);
    clock += 61_000;
    const repaired = await f.activation.refreshCatalog(input);
    expect(repaired?.pendingSelectionRepair).toBeUndefined();
    expect(f.selectedNative.agent?.modelId).toBe('k3.3-flash');
    expect(f.selectedNative.auxiliary?.modelId).toBe('k3.3-flash');
  });

  it('auto-repairs failing default chat/auxiliary models during retest with shared probe cache and fallback', async () => {
    const catalogModels = [
      { id: 'deepseek-flash', object: 'model', operations: ['chat'] },
      { id: 'qwen3.8-max', object: 'model', operations: ['chat'] },
      { id: 'glm-5.3', object: 'model', operations: ['chat'] },
      { id: 'text-embedding-v4', object: 'model', operations: ['embedding'] },
    ];
    const f = await createFixture({ catalogModels });
    const probed = [];
    f.provider.probe.mockImplementation(async (req) => {
      probed.push(req.modelId);
      if (req.modelId === 'deepseek-flash') {
        throw Object.assign(new Error('model_configuration_account_probe_unknown'), { code: 'model_configuration_account_probe_unknown' });
      }
      return { status: 'verified', testedAt: '2026-12-24T10:00:00.000Z' };
    });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(f.selectedNative.agent?.modelId).toBe('deepseek-flash');
    expect(f.selectedNative.auxiliary?.modelId).toBe('deepseek-flash');

    await f.activation.activate({ ...input, action: 'retest' });
    let latest;
    for (let i = 0; i < 40; i++) {
      latest = await f.activation.read(input);
      if (latest.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // deepseek-flash is probed only once (cached between agent and auxiliary), then qwen3.8-max heals both.
    expect(probed).toEqual(['deepseek-flash', 'qwen3.8-max']);
    expect(latest.activation?.status).toBe('ready');
    expect(latest.activation?.modelId).toBe('qwen3.8-max');
    expect(f.selectedNative.agent?.modelId).toBe('qwen3.8-max');
    expect(f.selectedNative.auxiliary?.modelId).toBe('qwen3.8-max');
    const byPurpose = Object.fromEntries(latest.activation.tests.map((row) => [row.purpose, row]));
    expect(byPurpose.agent).toMatchObject({ status: 'verified', modelId: 'qwen3.8-max', repairedFrom: 'deepseek-flash', applied: true });
    expect(byPurpose.auxiliary).toMatchObject({ status: 'verified', modelId: 'qwen3.8-max', repairedFrom: 'deepseek-flash', applied: true });
  });

  it('exposes repair action when chat probes fail and actively excludes the broken model on explicit repair', async () => {
    const catalogModels = [
      { id: 'deepseek-flash', object: 'model', operations: ['chat'] },
      { id: 'qwen3.8-max', object: 'model', operations: ['chat'] },
    ];
    const f = await createFixture({ catalogModels });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });

    // First run: every chat model fails -> exposes ['repair', 'retest'].
    f.provider.probe.mockImplementation(async () => {
      throw Object.assign(new Error('model_configuration_account_probe_failed'), { code: 'model_configuration_account_probe_failed' });
    });
    await f.activation.activate({ ...input, action: 'retest' });
    let failed;
    for (let i = 0; i < 40; i++) {
      failed = await f.activation.read(input);
      if (failed.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(failed.activation?.status).toBe('failed');
    expect(failed.activation?.actions).toEqual(['repair', 'retest']);

    // Second run: deepseek-flash still broken, qwen3.8-max recovers; explicit repair starts straight from qwen3.8-max.
    f.provider.probe.mockImplementation(async (req) => {
      if (req.modelId === 'deepseek-flash') {
        throw Object.assign(new Error('model_configuration_account_probe_failed'), { code: 'model_configuration_account_probe_failed' });
      }
      return { status: 'verified', testedAt: '2026-12-24T10:05:00.000Z' };
    });
    await f.activation.activate({ ...input, action: 'repair' });
    let repaired;
    for (let i = 0; i < 40; i++) {
      repaired = await f.activation.read(input);
      if (repaired.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(repaired.activation?.status).toBe('ready');
    expect(repaired.activation?.modelId).toBe('qwen3.8-max');
    expect(f.selectedNative.agent?.modelId).toBe('qwen3.8-max');
    expect(f.selectedNative.auxiliary?.modelId).toBe('qwen3.8-max');
  });

  it('does not attempt model fallback when stopped by HTTP 402 insufficient credits', async () => {
    const catalogModels = [
      { id: 'deepseek-flash', object: 'model', operations: ['chat'] },
      { id: 'qwen3.8-max', object: 'model', operations: ['chat'] },
    ];
    const f = await createFixture({
      catalogModels,
      probeStatus: 402,
      chatProbeError: Object.assign(new Error('model_configuration_provider_http_402'), { code: 'model_configuration_provider_http_402' }),
    });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    await f.activation.activate({ ...input, action: 'retest' });
    let latest;
    for (let i = 0; i < 40; i++) {
      latest = await f.activation.read(input);
      if (latest.activation?.status !== 'testing') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(latest.activation?.errorCode).toBe('platform_insufficient_funds');
    expect(f.provider.probe).toHaveBeenCalledTimes(1);
    expect(f.provider.probe.mock.calls[0][0].modelId).toBe('deepseek-flash');
  });

  it('distinguishes configured and restored reasons in onConfigured callback', async () => {
    const f = await createFixture();
    const events = [];
    const activation = createDeviceAccountKeyActivation({
      dataDir: f.dataDir,
      store: f.store,
      modelRuntime: f.modelRuntime,
      deviceAccount: f.deviceAccount,
      provider: f.provider,
      fetchImpl: vi.fn(async (url) => {
        if (String(url).endsWith('/models')) {
          return new Response(JSON.stringify({
            object: 'list',
            data: [{ id: 'deepseek-v4-flash', object: 'model', operations: ['chat'] }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      }),
      env: { OPENCHAMBER_LLMROUTER_API_URL: 'https://llmrouter.quukk.com/v1' },
      onConfigured: async (event) => { events.push(event?.reason); },
    });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    await activation.ensureConfigured(input, { paidConfirmed: true });
    await activation.restoreExisting(input);
    expect(events).toEqual(['configured', 'restored']);
  });

  it('reports hasProvisionedKey accurately before and after key provisioning', async () => {
    const f = await createFixture({ hasActiveMembership: false, availableUnits: '0', fulfilledOrder: false });
    const input = { accountId: f.accountId, identity: f.identity, owner: f.identity, fundingMode: 'credits' };
    expect(await f.activation.hasProvisionedKey(input)).toBe(false);
    await f.activation.ensureConfigured(input, { paidConfirmed: true });
    expect(await f.activation.hasProvisionedKey(input)).toBe(true);
  });
});
