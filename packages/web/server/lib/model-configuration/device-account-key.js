import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { isEnterpriseMode } from '../enterprise-mode.js';
import { ModelConfigurationError } from './runtime.js';
import { llmRouterInferenceApiUrl } from './bootstrap-endpoints.js';
import { createAccountKeyStore } from './account-key-store.js';
import { readAccountKeyCatalog } from './account-key-catalog.js';
import { accountChatModel, isAccountChatModel } from './account-key-models.js';
import { selectAccountKeyModels, planAccountKeyTests, pickPreferredChatCandidate, orderedChatFallbackCandidates, orderedPurposeFallbackCandidates } from './account-key-test-plan.js';
import { fundingModeSchema } from './native-credit-contract.js';

const id = z.string().min(1).max(200);
const accountIdSchema = id.regex(/^[A-Za-z0-9_-]+$/);
const date = z.string().datetime({ offset: true });
const createdKeySchema = z.object({
  key: z.object({
    id,
    accountId: id,
    appId: id,
    createdAt: date,
  }),
  plaintextKey: z.string().min(16).max(8192),
});
const active = new Set();
const unsavedTests = new Map();
const fail = (code, status = 409) => { throw new ModelConfigurationError(code, status); };
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const parse = (schema, value, code, status = 400) => {
  const result = schema.safeParse(value);
  if (!result.success) fail(code, status);
  return result.data;
};
const runtimeErrorCodes = ['model_configuration_account_runtime_required', 'model_configuration_account_runtime_unavailable'];
const stopErrorCodes = new Set([
  'platform_insufficient_funds', 'platform_model_credits_required', 'product_membership_expired',
  'account_key_session_changed', 'enterprise_mode', 'account_key_configuration_changed',
  'account_key_configuration_conflict', ...runtimeErrorCodes,
]);
const PRODUCT_PROVIDER_ID = 'superwagie';
const PRODUCT_PROVIDER_NAME = 'SuperWagie';
const DEFAULT_CATALOG_REFRESH_TTL_MS = 5 * 60_000;
const MAX_CHAT_FALLBACK_CANDIDATES = 3;
const MAX_PURPOSE_FALLBACK_CANDIDATES = 2;
const isFreeOrManagedProvider = (providerId) => !providerId
  || providerId === PRODUCT_PROVIDER_ID
  || providerId === 'opencode'
  || providerId === 'unihub'
  || providerId === 'llmrouter'
  || providerId.startsWith('superwagie-account-');

const canReplaceNativeModel = (row) => !row?.providerId
  || row.errorCode === 'model_configuration_account_model_unconfigured'
  || isFreeOrManagedProvider(row.providerId);

const normalizeInstanceId = (env) => {
  const raw = String(env.OPENCHAMBER_UNIHUB_INSTANCE_ID || 'default').trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,63}$/.test(raw) ? raw : 'default';
};

const errorCode = (error, stage) => {
  if (runtimeErrorCodes.includes(error?.code)) return error.code;
  if (error?.code === 'model_configuration_provider_http_402' || error?.code === 'platform_insufficient_funds') return 'platform_insufficient_funds';
  if (error?.code === 'model_configuration_account_probe_unknown') return 'account_key_test_unknown';
  if (error?.code === 'enterprise_mode') return 'enterprise_mode';
  if (['platform_session_changed', 'platform_account_changed', 'platform_account_required', 'platform_session_expired'].includes(error?.code)) return 'account_key_session_changed';
  if (error?.code === 'model_configuration_revision_conflict') return 'account_key_configuration_changed';
  if (['account_key_configuration_conflict', 'model_configuration_account_provider_conflict', 'model_configuration_account_key_conflict', 'model_configuration_credential_changed'].includes(error?.code)) return 'account_key_configuration_conflict';
  if (/^model_configuration_provider_http_(?:400|401|403|404|409|413|415|422|429|500|502|503|504)$/.test(error?.code ?? '')
    || ['model_configuration_account_catalog_unavailable', 'model_configuration_embedding_dimensions_mismatch', 'model_configuration_embedding_rebuild_required', 'model_configuration_unsupported_protocol', 'model_configuration_knowledge_not_ready', 'model_configuration_ocr_unavailable', 'model_configuration_probe_unavailable', 'account_key_catalog_invalid', 'account_key_chat_model_unavailable', 'app_seat_required', 'free_member_token_not_allowed'].includes(error?.code)) {
    return error.code;
  }
  return stage === 'test' ? 'account_key_test_failed' : 'account_key_configuration_failed';
};

const hasPaidStoreAccess = (storeBody) => {
  if (!storeBody || typeof storeBody !== 'object') return false;
  const hasActiveMembership = Array.isArray(storeBody.memberships)
    && storeBody.memberships.some((item) => item?.current === true);
  const availableUnits = storeBody.credits?.availableUnits;
  const hasCredits = typeof availableUnits === 'string' && /^\d+$/.test(availableUnits) && BigInt(availableUnits) > 0n;
  const hasFulfilledOrder = Array.isArray(storeBody.orders)
    && storeBody.orders.some((order) => order?.grantStatus === 'fulfilled');
  return hasActiveMembership || hasCredits || hasFulfilledOrder;
};

/**
 * Device-account "pay-and-use" key lifecycle:
 * - Automatically issues 1 durable key after first purchase/recharge (never exposing plaintext to UI).
 * - Automatically configures OpenCode chat/auxiliary models and all model-configuration modules/skills.
 * - Exposes a live model connectivity self-test panel via `/api/model-configuration/bootstrap/account-key`.
 */
export const createDeviceAccountKeyActivation = ({
  dataDir,
  store,
  modelRuntime,
  deviceAccount,
  provider,
  readLegacyModels = async () => [],
  readKeyCatalog = readAccountKeyCatalog,
  fetchImpl = fetch,
  receiptStore,
  env = process.env,
  enterpriseOptions,
  now = Date.now,
  catalogRefreshTtlMs = DEFAULT_CATALOG_REFRESH_TTL_MS,
  onConfigured,
}) => {
  const journal = receiptStore ?? createAccountKeyStore({ dataDir });
  const consumerOwners = new Map();
  const credentialOwners = new Map();
  const inFlightEnsure = new Map();
  const inFlightCatalogRefresh = new Map();
  const catalogCheckedAt = new Map();
  const timestamp = () => new Date(now()).toISOString();
  const enterprise = () => isEnterpriseMode(enterpriseOptions);
  const requireEntry = () => { if (enterprise()) fail('enterprise_mode', 403); };
  const isCatalogFresh = (ctx, force = false) => {
    if (force) return false;
    const lastChecked = catalogCheckedAt.get(ctx.receiptId);
    return lastChecked !== undefined && (now() - lastChecked) < catalogRefreshTtlMs;
  };

  const rememberConsumerOwner = (ctx, record) => {
    if (!record?.key || !record.keyFingerprint) return;
    consumerOwners.set(record.connectionId, ctx);
    credentialOwners.set(record.keyFingerprint, ctx);
  };

  const context = ({ accountId, identity, owner, fundingMode: requestedFundingMode }) => {
    const fundingMode = parse(fundingModeSchema, requestedFundingMode ?? 'credits', 'model_configuration_invalid_input');
    if (fundingMode !== 'credits') fail('model_configuration_invalid_input', 400);
    parse(accountIdSchema, accountId, 'model_configuration_invalid_input');
    if (!owner?.token || !identity) fail('platform_account_required', 401);
    const actor = deviceAccount.actor(identity);
    const principal = deviceAccount.instancePrincipal(identity);
    if (actor.billingAccountId !== accountId) fail('platform_account_forbidden', 403);
    if (!principal.issuer || principal.userId !== actor.actingUserId || !actor.authSession) fail('platform_account_forbidden', 403);
    const serviceId = deviceAccount.appId || 'superwagie';
    const ownership = { issuer: principal.issuer, serviceId, actorId: actor.actingUserId, accountId };
    const lockId = hash(ownership);
    const storageId = hash({ ...ownership, fundingMode });
    const activeId = `${dataDir}:${lockId}`;
    const assertSession = () => {
      const current = deviceAccount.actor(identity);
      if (current.authSession !== actor.authSession
        || current.actingUserId !== actor.actingUserId
        || current.billingAccountId !== accountId
        || deviceAccount.instancePrincipal(identity).issuer !== ownership.issuer) {
        fail('platform_session_changed');
      }
    };
    const assertCurrent = () => { requireEntry(); assertSession(); };
    return {
      identity, actor, ownership, storageId, lockId, fundingMode, activeId,
      receiptId: `${dataDir}:${storageId}`,
      consumerId: hash([storageId, actor.authSession]),
      assertCurrent, assertSession,
    };
  };

  const assertOwner = (ctx, record) => {
    if (record && (record.fundingMode ?? 'prepaid_cash') !== ctx.fundingMode) fail('account_key_configuration_conflict');
    if (record && Object.entries(ctx.ownership).some(([name, value]) => record[name] !== value)) fail('platform_account_forbidden', 403);
  };

  const connectionFor = (record) => {
    const providerId = record.connectionId === PRODUCT_PROVIDER_ID ? PRODUCT_PROVIDER_ID : 'llmrouter';
    return {
      id: record.connectionId,
      name: PRODUCT_PROVIDER_NAME,
      providerId,
      protocol: 'openai-compatible',
      baseUrl: record.baseUrl,
      credentialSource: { type: 'model-bootstrap', providerId, ref: record.secretRef },
    };
  };

  const providerRequest = (ctx, record, apiKey) => {
    const request = {
      providerId: record.providerId,
      modelId: record.modelId,
      apiKey,
      baseUrl: record.baseUrl,
      models: record.chatModels ?? record.models,
      assertCurrent: ctx.assertCurrent,
    };
    if (record.previousChatModels) request.previousModels = record.previousChatModels;
    return request;
  };

  const persist = async (ctx, record) => {
    const saved = await journal.write(ctx.storageId, { ...record, updatedAt: timestamp() });
    unsavedTests.delete(ctx.receiptId);
    return saved;
  };

  const readEligibility = async (ctx, existingRecord = null) => {
    if (ctx.actor.accessTier === 'free' || ctx.actor.usageMode === 'included') {
      return { ready: false, hasPaidAccess: false, includedOnly: true, reason: 'included_access_only' };
    }
    if (existingRecord?.key) {
      return { ready: Boolean(provider), hasPaidAccess: true, includedOnly: false, reason: provider ? undefined : 'runtime_unavailable' };
    }
    try {
      const reply = await deviceAccount.commerce(ctx.identity, 'store', 'GET');
      ctx.assertSession();
      if (reply.status >= 200 && reply.status < 300) {
        const paid = hasPaidStoreAccess(reply.body);
        return {
          ready: paid && Boolean(provider),
          hasPaidAccess: paid,
          includedOnly: false,
          reason: !paid ? 'credits_required' : !provider ? 'runtime_unavailable' : undefined,
        };
      }
      return { ready: false, hasPaidAccess: false, includedOnly: false, reason: 'store_unavailable' };
    } catch (error) {
      if (error?.code === 'platform_session_changed' || error?.code === 'platform_session_expired') throw error;
      return { ready: false, hasPaidAccess: false, includedOnly: false, reason: 'store_unavailable' };
    }
  };

  const observe = async (ctx, record) => {
    assertOwner(ctx, record);
    if (!record || record.stage !== 'test' || !record.key || !record.modelId) return record;
    if (active.has(ctx.activeId)) return record;
    try {
      ctx.assertSession();
      if (record.baseUrl !== llmRouterInferenceApiUrl(env)) fail('account_key_configuration_conflict');
      const apiKey = await store.getSecret(record.secretRef);
      if (!apiKey || store.fingerprint(apiKey) !== record.keyFingerprint) fail('account_key_configuration_conflict');
      await modelRuntime.verifyAccountKeyConnection({ connection: connectionFor(record), apiKey, assertCurrent: ctx.assertSession });
      if (!provider?.verify) fail('account_key_configuration_failed');
      await provider.verify({ ...providerRequest(ctx, record, apiKey), assertCurrent: ctx.assertSession });
      ctx.assertSession();
      return record;
    } catch (error) {
      ctx.assertSession();
      return { ...record, status: 'failed', stage: 'configure', errorCode: errorCode(error, 'configure') };
    }
  };

  const project = (ctx, record, eligibility) => {
    assertOwner(ctx, record);
    const nativeCredits = eligibility?.reason
      ? { ready: eligibility.ready, reason: eligibility.reason }
      : { ready: eligibility?.ready ?? Boolean(provider) };
    if (!record) {
      return {
        accountId: ctx.ownership.accountId,
        enterpriseMode: enterprise(),
        mode: 'managed',
        fundingMode: ctx.fundingMode,
        nativeCredits,
        activation: null,
      };
    }
    let { status, stage, test, tests, errorCode: code } = record;
    if (!active.has(ctx.activeId)) {
      if (status === 'issuing') { status = 'unknown'; code = 'account_key_issue_unknown'; }
      if (status === 'testing') {
        status = 'unknown';
        code = 'account_key_test_unknown';
        test = { status: 'unknown', testedAt: null, errorCode: code };
        tests = tests.map((row) => ['queued', 'testing'].includes(row.status)
          ? { ...row, status: 'unknown', testedAt: null, errorCode: code }
          : row);
      }
      if (status === 'configuring') { status = 'interrupted'; code = 'account_key_configuration_interrupted'; }
    }
    const hasIssue = tests.some((row) => row.status === 'failed' || row.status === 'unknown' || row.applicationError)
      || ((status === 'failed' || status === 'unknown') && Boolean(record.testRunId));
    const actions = active.has(ctx.activeId) || enterprise()
      ? []
      : (!record.key || stage === 'issue' || stage === 'configure')
        ? ['resume']
        : stage === 'test'
          ? (hasIssue ? ['repair', 'retest'] : ['retest'])
          : [];
    return {
      accountId: ctx.ownership.accountId,
      enterpriseMode: enterprise(),
      mode: 'managed',
      fundingMode: ctx.fundingMode,
      nativeCredits,
      activation: {
        operationId: record.operationId,
        fundingMode: record.fundingMode ?? 'credits',
        pricingSource: record.pricingSource,
        status,
        stage,
        key: record.key,
        modelId: record.modelId,
        connectionId: record.connectionId,
        providerId: record.providerId,
        test,
        testRunId: record.testRunId,
        tests,
        errorCode: code,
        actions,
      },
    };
  };

  const issueDeviceKey = async (ctx, existingRecord = null) => {
    const recoveringUnknown = existingRecord?.stage === 'issue' && existingRecord.status === 'unknown';
    const operationId = randomUUID();
    const baseUrl = llmRouterInferenceApiUrl(env);
    let record = await persist(ctx, {
      version: 1,
      ...ctx.ownership,
      fundingMode: ctx.fundingMode,
      operationId,
      instanceId: normalizeInstanceId(env),
      status: 'issuing',
      stage: 'issue',
      errorCode: null,
      key: null,
      secretRef: null,
      keyFingerprint: null,
      baseUrl,
      providerId: PRODUCT_PROVIDER_ID,
      connectionId: PRODUCT_PROVIDER_ID,
      modelId: null,
      modelScope: 'llmrouter_available',
      pricingSource: 'llmrouter_native_credit',
      credentialVersion: 1,
      models: [],
      purposeModels: [],
      test: null,
      testRunId: null,
      tests: [],
      createdAt: existingRecord?.createdAt ?? timestamp(),
    });
    try {
      ctx.assertCurrent();
      let reply;
      if (recoveringUnknown) {
        const listed = await deviceAccount.commerce(ctx.identity, 'keys', 'GET');
        ctx.assertCurrent();
        if (listed.status < 200 || listed.status >= 300 || !Array.isArray(listed.body?.keys)) {
          fail('account_key_issue_unknown', 502);
        }
        const orphan = listed.body.keys.find(
          (item) => item?.status === 'active' && item?.name === 'SuperWagie' && item?.accountId === record.accountId && typeof item?.id === 'string',
        );
        if (orphan) {
          reply = await deviceAccount.commerce(ctx.identity, `keys/${encodeURIComponent(orphan.id)}/rotate`, 'POST', {});
        }
      }
      if (!reply) {
        reply = await deviceAccount.commerce(ctx.identity, 'keys', 'POST', { name: 'SuperWagie' });
      }
      ctx.assertCurrent();
      if (reply.status < 200 || reply.status >= 300) {
        const upstreamCode = typeof reply.body?.error === 'string' ? reply.body.error : 'account_key_issue_unknown';
        if (['free_member_token_not_allowed', 'app_seat_required', 'account_forbidden'].includes(upstreamCode)) {
          return persist(ctx, { ...record, status: 'failed', stage: 'issue', errorCode: upstreamCode });
        }
        fail('account_key_issue_unknown', 502);
      }
      const created = parse(createdKeySchema, reply.body, 'account_key_issue_unknown', 502);
      if (created.key.accountId !== record.accountId) fail('account_key_issue_unknown', 502);
      const secret = await store.putSecret(created.plaintextKey);
      record = await persist(ctx, {
        ...record,
        status: 'configuring',
        stage: 'configure',
        errorCode: null,
        secretRef: secret.ref,
        keyFingerprint: secret.fingerprint,
        key: { id: created.key.id, last4: secret.last4, createdAt: created.key.createdAt, expiresAt: null },
      });
      return record;
    } catch {
      return persist(ctx, { ...record, status: 'unknown', stage: 'issue', errorCode: 'account_key_issue_unknown' });
    }
  };

  const discoverAndConfigure = async (ctx, record, { preserveTests = false, excludedChatIds = null, preferDefaultChat = false } = {}) => {
    ctx.assertCurrent();
    if (!provider) fail('model_configuration_account_runtime_unavailable', 503);
    if (record.baseUrl !== llmRouterInferenceApiUrl(env)) fail('account_key_configuration_conflict');
    const apiKey = await store.getSecret(record.secretRef);
    if (!apiKey || store.fingerprint(apiKey) !== record.keyFingerprint) fail('account_key_configuration_conflict');

    const configuration = await modelRuntime.getPublicConfiguration();
    const legacy = await readLegacyModels();
    ctx.assertCurrent();
    const nativeState = provider.readConfiguredModels
      ? await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent })
      : { models: [], settings: {}, nativeSelections: { agent: null, auxiliary: null } };
    ctx.assertCurrent();

    const catalog = await readKeyCatalog({
      apiKey,
      baseUrl: record.baseUrl,
      instanceId: record.instanceId,
      assertCurrent: ctx.assertCurrent,
      fetchImpl,
      env,
      enterpriseOptions,
    });
    ctx.assertCurrent();
    if (new Set(catalog.map((model) => model.id)).size !== catalog.length) fail('account_key_catalog_invalid', 502);

    const selection = selectAccountKeyModels(
      catalog,
      configuration,
      legacy,
      nativeState.models,
      excludedChatIds?.size ? { excludedChatIds } : undefined,
    );
    if (!selection) fail('account_key_chat_model_unavailable', 409);

    const migratedProvider = record.providerId !== PRODUCT_PROVIDER_ID || record.connectionId !== PRODUCT_PROVIDER_ID;
    const previousChatModels = !migratedProvider && record.chatModels && record.chatModels.length > 0 ? record.chatModels : undefined;
    record = await persist(ctx, {
      ...record,
      ...selection,
      providerId: PRODUCT_PROVIDER_ID,
      connectionId: PRODUCT_PROVIDER_ID,
      ...(previousChatModels ? { previousChatModels } : {}),
      status: 'configuring',
      stage: 'configure',
      errorCode: null,
    });

    // 1. Save connection into modelConfigurationRuntime, prune stale third-party connections,
    // and bind all eligible purposes to the unified UniHub key (0 credit cost).
    let latestConfig = await modelRuntime.getPublicConfiguration();
    ctx.assertCurrent();
    latestConfig = await modelRuntime.saveAccountKeyConnection({
      revision: latestConfig.revision,
      connection: connectionFor(record),
      apiKey,
      bindings: [],
      mode: 'fill-missing',
      pruneNonPlatform: true,
      assertCurrent: ctx.assertCurrent,
    });
    ctx.assertCurrent();

    const appliedPurposes = new Set();
    for (const selected of record.purposeModels) {
      if (!selected.modelId || selected.errorCode) continue;
      try {
        latestConfig = await modelRuntime.saveAccountKeyConnection({
          revision: latestConfig.revision,
          connection: connectionFor(record),
          apiKey,
          bindings: [{ purpose: selected.purpose, model: selected.modelId, parameters: selected.parameters }],
          mode: 'replace-selected',
          pruneNonPlatform: true,
          assertCurrent: ctx.assertCurrent,
        });
        appliedPurposes.add(selected.purpose);
      } catch (error) {
        if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode'].includes(error?.code)) throw error;
        // Preserve other module bindings if one purpose (e.g. embedding rebuild required) cannot be replaced automatically.
      }
    }

    // 2. Configure OpenCode custom provider and select default agent/auxiliary models when unbound or on free/legacy provider.
    await provider.configure({ ...providerRequest(ctx, record, apiKey), name: 'SuperWagie' });
    ctx.assertCurrent();

    const nativeApplied = new Set();
    let currentNative = provider.readConfiguredModels
      ? await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent })
      : nativeState;
    for (const purpose of ['agent', 'auxiliary']) {
      const currentRow = currentNative.models.find((row) => row.purpose === purpose);
      const isExcluded = Boolean(preferDefaultChat && excludedChatIds?.has(currentRow?.modelId));
      const targetModelId = !isExcluded && record.chatModels.some((model) => model.id === currentRow?.modelId)
        ? currentRow.modelId
        : record.modelId;
      if (canReplaceNativeModel(currentRow) && provider.selectConfiguredModel) {
        try {
          await provider.selectConfiguredModel(
            providerRequest(ctx, record, apiKey),
            {
              purpose,
              modelId: targetModelId,
              expectedSettings: currentNative.settings,
              expectedNativeSelections: currentNative.nativeSelections,
            },
          );
          nativeApplied.add(purpose);
          if (provider.readConfiguredModels) {
            currentNative = await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent });
          }
        } catch (error) {
          if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode', ...runtimeErrorCodes].includes(error?.code)) throw error;
        }
      } else if (currentRow?.providerId === record.providerId) {
        nativeApplied.add(purpose);
      }
    }

    const postNative = currentNative;
    const nativeCandidate = (row) => {
      const unreadable = row?.errorCode && row.errorCode !== 'model_configuration_account_model_unconfigured';
      const isExcluded = Boolean(preferDefaultChat && excludedChatIds?.has(row?.modelId));
      const modelId = unreadable ? row.modelId
        : !isExcluded && record.chatModels.some((model) => model.id === row?.modelId) ? row.modelId : record.modelId;
      return { modelId, providerId: record.providerId, errorCode: unreadable ? row.errorCode : null };
    };
    const nativeRows = [
      { id: 'account-chat', purpose: 'agent', account: true, ...nativeCandidate(postNative.models.find((row) => row.purpose === 'agent')) },
      ...postNative.models.filter((row) => row.purpose !== 'agent').map((row) => ({ id: row.id, purpose: row.purpose, ...nativeCandidate(row) })),
    ];
    const plan = planAccountKeyTests(record, latestConfig, legacy, nativeRows, catalog);
    const { previousChatModels: _prev, pendingSelectionRepair: _pending, ...cleanRecord } = record;
    const initialTests = plan.map((row) => ({
      id: row.id,
      purpose: row.purpose,
      modelId: row.modelId,
      status: row.status ?? 'queued',
      errorCode: row.errorCode ?? null,
      testedAt: null,
      applied: row.native ? nativeApplied.has(row.purpose) : appliedPurposes.has(row.purpose),
    }));

    record = await persist(ctx, {
      ...cleanRecord,
      stage: 'test',
      status: preserveTests && record.testRunId ? record.status : 'unknown',
      errorCode: null,
      test: preserveTests && record.testRunId ? record.test : null,
      testRunId: preserveTests && record.testRunId ? record.testRunId : null,
      tests: preserveTests && record.testRunId && record.tests.length ? record.tests : initialTests,
    });
    rememberConsumerOwner(ctx, record);
    catalogCheckedAt.set(ctx.receiptId, now());
    await onConfigured?.({ reason: 'configured' }).catch(() => {});
    return { record, apiKey, plan, configuration: latestConfig, nativeState: postNative, catalog };
  };

  /**
   * Zero-credit, throttled model-catalog refresh for an already active account
   * key. Updates OpenCode's `superwagie` model list when the gateway adds,
   * renames, or removes chat models without re-running paid probes or
   * overwriting valid user selections.
   */
  const syncCatalogLocked = async (ctx, record, { force = false } = {}) => {
    if (!provider || enterprise() || !record?.key || record.stage !== 'test' || !record.modelId) return record;
    if (record.providerId !== PRODUCT_PROVIDER_ID || record.connectionId !== PRODUCT_PROVIDER_ID) return record;
    if (record.baseUrl !== llmRouterInferenceApiUrl(env)) return record;
    if (isCatalogFresh(ctx, force)) return record;

    const apiKey = await store.getSecret(record.secretRef);
    if (!apiKey || store.fingerprint(apiKey) !== record.keyFingerprint) return record;

    let catalog;
    try {
      catalog = await readKeyCatalog({
        apiKey,
        baseUrl: record.baseUrl,
        instanceId: record.instanceId,
        assertCurrent: ctx.assertCurrent,
        fetchImpl,
        env,
        enterpriseOptions,
      });
    } catch (error) {
      if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode'].includes(error?.code)) throw error;
      catalogCheckedAt.set(ctx.receiptId, now());
      return record;
    }
    ctx.assertCurrent();
    catalogCheckedAt.set(ctx.receiptId, now());

    if (!Array.isArray(catalog) || new Set(catalog.map((model) => model.id)).size !== catalog.length) return record;
    const nextChatModels = catalog.filter(isAccountChatModel).map(accountChatModel);
    if (nextChatModels.length === 0) return record;
    const chatIds = new Set(nextChatModels.map((model) => model.id));
    const nextModelId = chatIds.has(record.modelId)
      ? record.modelId
      : (pickPreferredChatCandidate(catalog)?.id ?? nextChatModels[0].id);
    const repairSelections = async (targetRecord) => {
      if (!provider.readConfiguredModels || !provider.selectConfiguredModel) return true;
      try {
        let currentNative = await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent });
        for (const purpose of ['agent', 'auxiliary']) {
          const currentRow = currentNative.models.find((row) => row.purpose === purpose);
          if (currentRow?.errorCode && currentRow.errorCode !== 'model_configuration_account_model_unconfigured') {
            return false;
          }
          if (currentRow?.providerId === targetRecord.providerId && currentRow.modelId && !chatIds.has(currentRow.modelId)) {
            await provider.selectConfiguredModel(
              providerRequest(ctx, targetRecord, apiKey),
              {
                purpose,
                modelId: nextModelId,
                expectedSettings: currentNative.settings,
                expectedNativeSelections: currentNative.nativeSelections,
              },
            );
            currentNative = await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent });
          }
        }
        return true;
      } catch (error) {
        if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode'].includes(error?.code)) throw error;
        return false;
      }
    };

    if (isDeepStrictEqual(record.chatModels, nextChatModels)) {
      if (!record.pendingSelectionRepair) return record;
      const repaired = await repairSelections(record);
      if (!repaired) return record;
      const { pendingSelectionRepair: _cleared, ...repairedRecord } = record;
      const saved = await persist(ctx, repairedRecord);
      rememberConsumerOwner(ctx, saved);
      await onConfigured?.({ reason: 'repaired' }).catch(() => {});
      return saved;
    }

    const catalogById = new Map(catalog.map((model) => [model.id, model]));
    const nextModelsMap = new Map(nextChatModels.map(({ id: modelId, name }) => [modelId, { id: modelId, name }]));
    for (const entry of Array.isArray(record.purposeModels) ? record.purposeModels : []) {
      if (entry?.modelId && !entry.errorCode && catalogById.has(entry.modelId) && !nextModelsMap.has(entry.modelId)) {
        const meta = catalogById.get(entry.modelId);
        nextModelsMap.set(entry.modelId, { id: meta.id, name: meta.name });
      }
    }

    const previousChatModels = Array.isArray(record.chatModels) && record.chatModels.length > 0
      ? record.chatModels
      : undefined;
    const candidate = {
      ...record,
      modelId: nextModelId,
      chatModels: nextChatModels,
      models: [...nextModelsMap.values()],
    };
    if (previousChatModels) candidate.previousChatModels = previousChatModels;

    try {
      await provider.configure({ ...providerRequest(ctx, candidate, apiKey), name: PRODUCT_PROVIDER_NAME });
    } catch (error) {
      if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode'].includes(error?.code)) throw error;
      return record;
    }
    ctx.assertCurrent();

    const removedAny = (record.chatModels ?? []).some((model) => !chatIds.has(model.id));
    const needsRepair = record.pendingSelectionRepair === true || removedAny;
    const repaired = needsRepair ? await repairSelections(candidate) : true;

    const { previousChatModels: _prev, pendingSelectionRepair: _pending, ...cleanRecord } = candidate;
    if (!repaired) cleanRecord.pendingSelectionRepair = true;
    const saved = await persist(ctx, cleanRecord);
    rememberConsumerOwner(ctx, saved);
    await onConfigured?.({ reason: 'catalog-updated' }).catch(() => {});
    return saved;
  };

  const runProbes = async (ctx, record, apiKey, plan, configuration, nativeState, catalog = []) => {
    const request = providerRequest(ctx, record, apiKey);
    let current = record;
    let stopped = null;
    let writes = Promise.resolve();
    const nativeProbeInFlight = new Map();
    const nativeProbeCache = new Map();
    const checkpoint = () => {
      const snapshot = current;
      writes = writes.then(async () => {
        if (stopped === 'account_key_test_state_failed') return false;
        try { await persist(ctx, snapshot); return true; }
        catch { stopped = 'account_key_test_state_failed'; unsavedTests.set(ctx.receiptId, current); return false; }
      });
      return writes;
    };
    const update = (index, patch) => {
      current = { ...current, tests: current.tests.map((row, at) => at === index ? { ...row, ...patch } : row) };
    };
    const outcome = (error) => {
      const code = error?.code;
      if (code === 'model_configuration_provider_http_402' || code === 'platform_insufficient_funds') {
        return { status: 'failed', errorCode: 'platform_insufficient_funds' };
      }
      if (code === 'model_configuration_provider_unreachable' || /^model_configuration_provider_http_(?:408|5\d\d)$/.test(code ?? '') || !code) {
        return { status: 'unknown', errorCode: 'account_key_test_unknown' };
      }
      const safe = errorCode(error, 'test');
      const unknown = ['account_key_session_changed', 'enterprise_mode', 'account_key_test_unknown', 'account_key_configuration_changed', 'account_key_configuration_conflict', 'model_configuration_account_runtime_unavailable'].includes(safe);
      return { status: unknown ? 'unknown' : 'failed', errorCode: safe };
    };
    const probeNativeCached = (modelId) => {
      if (nativeProbeCache.has(modelId)) return Promise.resolve(nativeProbeCache.get(modelId));
      const existing = nativeProbeInFlight.get(modelId);
      if (existing) return existing;
      const promise = (async () => {
        let result;
        try {
          ctx.assertCurrent();
          const response = await provider.probe({ ...request, modelId });
          ctx.assertCurrent();
          if (!date.safeParse(response?.testedAt).success || !['verified', 'failed'].includes(response?.status)) {
            result = { status: 'unknown', errorCode: 'account_key_test_unknown', testedAt: null };
          } else if (response.status === 'verified') {
            result = { status: 'verified', errorCode: null, testedAt: response.testedAt };
          } else {
            result = { ...outcome({ code: response.errorCode ?? 'model_configuration_test_failed' }), testedAt: response.testedAt };
            if (stopErrorCodes.has(result.errorCode)) stopped = result.errorCode;
          }
        } catch (error) {
          result = { ...outcome(error), testedAt: timestamp() };
          if (stopErrorCodes.has(result.errorCode)) stopped = result.errorCode;
        }
        nativeProbeCache.set(modelId, result);
        return result;
      })().finally(() => nativeProbeInFlight.delete(modelId));
      nativeProbeInFlight.set(modelId, promise);
      return promise;
    };

    let cursor = 0;
    const worker = async () => {
      while (!stopped && cursor < plan.length) {
        const index = cursor++;
        const row = plan[index];
        if (row.status === 'skipped') continue;
        try { ctx.assertCurrent(); }
        catch (error) { stopped = outcome(error).errorCode; break; }
        update(index, { status: 'testing', errorCode: null });
        if (!await checkpoint()) break;
        if (stopped) {
          if (stopped === 'platform_insufficient_funds' || stopped === 'platform_model_credits_required' || stopped === 'product_membership_expired') {
            update(index, { status: 'skipped', testedAt: null, errorCode: 'account_key_checks_stopped' });
            await checkpoint();
          }
          break;
        }
        let result;
        if (row.native) {
          result = await probeNativeCached(row.modelId);
        } else {
          try {
            ctx.assertCurrent();
            const input = { revision: row.revision, purpose: row.purpose, model: row.binding.model, parameters: row.binding.parameters };
            if (row.binding.presetId) input.presetId = row.binding.presetId;
            const response = await modelRuntime.testConnection(row.binding.connectionId, input, {
              assertCurrent: ctx.assertCurrent,
              expectedBootstrapCredential: { connection: connectionFor(record), apiKey },
            });
            ctx.assertCurrent();
            if (!date.safeParse(response?.testedAt).success || !['verified', 'failed'].includes(response?.status)) {
              result = { status: 'unknown', errorCode: 'account_key_test_unknown', testedAt: null };
            } else if (response.status === 'verified') {
              result = { status: 'verified', errorCode: null, testedAt: response.testedAt };
            } else {
              result = { ...outcome({ code: response.errorCode ?? 'model_configuration_test_failed' }), testedAt: response.testedAt };
              if (stopErrorCodes.has(result.errorCode)) stopped = result.errorCode;
            }
          } catch (error) {
            result = { ...outcome(error), testedAt: timestamp() };
            if (stopErrorCodes.has(result.errorCode)) stopped = result.errorCode;
          }
        }
        update(index, result);
        await checkpoint();
      }
    };

    await Promise.all(Array.from({ length: Math.min(3, plan.length) }, worker));
    await writes;

    // Auto-repair pass: if any managed chat/auxiliary or non-embedding purpose model failed
    // with a model-level error, probe ordered fallback candidates from the live catalog and
    // automatically switch to the first verified healthy model.
    const canAttemptFallback = (row) => !stopped
      && (row?.status === 'failed' || row?.status === 'unknown')
      && !stopErrorCodes.has(row.errorCode);
    let currentNative = nativeState;
    let applyRevision = configuration.revision;
    let appliedDuringProbes = false;

    if (!stopped && Array.isArray(catalog) && catalog.length > 0) {
      const failedChatModels = new Set(
        current.tests
          .filter((row, index) => plan[index]?.native && canAttemptFallback(row) && row.modelId)
          .map((row) => row.modelId),
      );
      let repairedChat = null;

      for (let index = 0; index < plan.length && !stopped; index++) {
        const row = plan[index];
        const testRow = current.tests[index];
        if (!row.native || !canAttemptFallback(testRow) || !testRow.modelId) continue;
        const currentNativeRow = currentNative?.models?.find((entry) => entry.purpose === row.purpose);
        if (!canReplaceNativeModel(currentNativeRow)) continue;

        const failedModelId = testRow.modelId;
        const candidates = repairedChat
          ? [repairedChat]
          : orderedChatFallbackCandidates(catalog, {
            primaryId: failedModelId,
            excludedIds: failedChatModels,
            limit: MAX_CHAT_FALLBACK_CANDIDATES,
          });
        for (const candidate of candidates) {
          if (stopped) break;
          const fallbackResult = await probeNativeCached(candidate.id);
          if (stopped) break;
          if (fallbackResult.status !== 'verified') {
            failedChatModels.add(candidate.id);
            continue;
          }
          try {
            ctx.assertCurrent();
            if (provider.selectConfiguredModel) {
              await provider.selectConfiguredModel(request, {
                purpose: row.purpose,
                modelId: candidate.id,
                expectedSettings: currentNative?.settings,
                expectedNativeSelections: currentNative?.nativeSelections,
              });
              if (provider.readConfiguredModels) {
                currentNative = await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent });
              }
            }
            repairedChat = candidate;
            if (row.purpose === 'agent') {
              current = { ...current, modelId: candidate.id };
            }
            update(index, {
              modelId: candidate.id,
              status: 'verified',
              errorCode: null,
              testedAt: fallbackResult.testedAt,
              applied: true,
              repairedFrom: failedModelId,
            });
            appliedDuringProbes = true;
            await checkpoint();
          } catch (error) {
            const failed = outcome(error);
            if (stopErrorCodes.has(failed.errorCode)) stopped = failed.errorCode;
            else {
              update(index, { applicationError: failed });
              await checkpoint();
            }
          }
          break;
        }
      }

      for (let index = 0; index < plan.length && !stopped; index++) {
        const row = plan[index];
        const testRow = current.tests[index];
        if (row.native || row.purpose === 'embedding' || !canAttemptFallback(testRow) || !testRow.modelId) continue;
        const failedModelId = testRow.modelId;
        const candidates = orderedPurposeFallbackCandidates(catalog, row.purpose, {
          primaryId: failedModelId,
          limit: MAX_PURPOSE_FALLBACK_CANDIDATES,
        });
        for (const candidate of candidates) {
          if (stopped) break;
          const parameters = row.purpose === 'tts' && candidate.speechOperation
            ? { speechOperation: candidate.speechOperation }
            : {};
          try {
            ctx.assertCurrent();
            const latestConfiguration = await modelRuntime.getPublicConfiguration();
            const response = await modelRuntime.testConnection(row.binding.connectionId, {
              revision: latestConfiguration.revision,
              purpose: row.purpose,
              model: candidate.id,
              parameters,
            }, {
              assertCurrent: ctx.assertCurrent,
              expectedBootstrapCredential: { connection: connectionFor(record), apiKey },
            });
            ctx.assertCurrent();
            if (response?.status !== 'verified' || !date.safeParse(response?.testedAt).success) continue;
            const saved = await modelRuntime.saveAccountKeyConnection({
              revision: latestConfiguration.revision,
              connection: connectionFor(record),
              apiKey,
              bindings: [{ purpose: row.purpose, model: candidate.id, parameters }],
              mode: 'replace-selected',
              pruneNonPlatform: true,
              assertCurrent: ctx.assertCurrent,
            });
            applyRevision = saved.revision;
            const nextPurposeModels = (current.purposeModels ?? []).map((entry) => entry.purpose === row.purpose
              ? { ...entry, modelId: candidate.id, parameters, errorCode: null }
              : entry);
            const nextModels = (current.models ?? []).some((entry) => entry.id === candidate.id)
              ? current.models
              : [...(current.models ?? []), { id: candidate.id, name: candidate.name ?? candidate.id }];
            current = { ...current, purposeModels: nextPurposeModels, models: nextModels };
            update(index, {
              modelId: candidate.id,
              status: 'verified',
              errorCode: null,
              testedAt: response.testedAt,
              applied: true,
              repairedFrom: failedModelId,
            });
            appliedDuringProbes = true;
            await checkpoint();
            break;
          } catch (error) {
            const failed = outcome(error);
            if (stopErrorCodes.has(failed.errorCode)) { stopped = failed.errorCode; break; }
          }
        }
      }
    }

    const insufficientCredits = stopped === 'platform_insufficient_funds' || stopped === 'platform_model_credits_required' || stopped === 'product_membership_expired';
    current = {
      ...current,
      tests: current.tests.map((row) => {
        if (!['queued', 'testing'].includes(row.status)) return row;
        if (insufficientCredits) {
          return { ...row, status: 'skipped', testedAt: null, errorCode: 'account_key_checks_stopped' };
        }
        return { ...row, status: 'unknown', testedAt: null, errorCode: stopped ?? 'account_key_test_unknown' };
      }),
    };

    // Apply any verified purpose bindings that were not already applied during auto-configure.
    for (let index = 0; index < plan.length && !stopped; index++) {
      if (current.tests[index].status !== 'verified' || current.tests[index].applied) continue;
      const row = plan[index];
      try {
        ctx.assertCurrent();
        if (row.account || row.native) {
          const currentRow = currentNative?.models?.find((entry) => entry.purpose === row.purpose);
          if (!canReplaceNativeModel(currentRow)) continue;
          if (provider.selectConfiguredModel) {
            await provider.selectConfiguredModel(request, {
              purpose: row.purpose,
              modelId: row.modelId,
              expectedSettings: currentNative?.settings,
              expectedNativeSelections: currentNative?.nativeSelections,
            });
            if (provider.readConfiguredModels) {
              currentNative = await provider.readConfiguredModels({ assertCurrent: ctx.assertCurrent });
            }
          }
        } else {
          const latestConfiguration = await modelRuntime.getPublicConfiguration();
          applyRevision = latestConfiguration.revision;
          const binding = { purpose: row.purpose, model: row.modelId, parameters: row.binding.parameters };
          const saved = await modelRuntime.saveAccountKeyConnection({
            revision: applyRevision,
            connection: connectionFor(record),
            apiKey,
            bindings: [binding],
            mode: 'replace-selected',
            pruneNonPlatform: true,
            assertCurrent: ctx.assertCurrent,
          });
          applyRevision = saved.revision;
          appliedDuringProbes = true;
        }
        update(index, { applied: true });
        await checkpoint();
      } catch (error) {
        const failed = outcome(error);
        update(index, { applicationError: failed });
        await checkpoint();
      }
    }
    if (appliedDuringProbes) await onConfigured?.({ reason: 'probed' }).catch(() => {});

    const measured = current.tests;
    const testable = measured.filter((row) => row.status !== 'skipped' || row.errorCode === 'account_key_checks_stopped');
    const hasUnknown = measured.some((row) => row.status === 'unknown' || row.applicationError?.status === 'unknown');
    const hasFailed = measured.some((row) => row.status === 'failed' || row.errorCode === 'account_key_checks_stopped');
    const testStatus = !testable.length || hasUnknown ? 'unknown' : hasFailed ? 'failed' : 'verified';
    const finalError = insufficientCredits
      ? stopped
      : stopped ?? (testStatus === 'verified' ? null : testStatus === 'unknown' ? 'account_key_test_unknown' : 'account_key_test_failed');
    current = {
      ...current,
      status: testStatus === 'verified' && !stopped ? 'ready' : testStatus === 'failed' ? 'failed' : 'unknown',
      errorCode: finalError,
      test: { status: stopped && !insufficientCredits ? 'unknown' : testStatus, testedAt: timestamp(), errorCode: finalError },
    };
    try {
      current = await persist(ctx, current);
      unsavedTests.delete(ctx.receiptId);
    } catch {
      current = {
        ...current,
        status: 'unknown',
        errorCode: 'account_key_test_state_failed',
        test: { status: 'unknown', testedAt: null, errorCode: 'account_key_test_state_failed' },
      };
      unsavedTests.set(ctx.receiptId, current);
    }
    return current;
  };

  const needsBindingConvergence = async (record) => {
    if (!record?.key) return false;
    if (record.providerId !== PRODUCT_PROVIDER_ID || record.connectionId !== PRODUCT_PROVIDER_ID) return true;
    const purposes = Array.isArray(record.purposeModels) ? record.purposeModels : [];
    if (purposes.some((entry) => entry.errorCode === 'account_key_existing_configuration_unknown')) return true;
    if (purposes.some((entry) => entry.purpose === 'ocr' && ['paddleocr-vl', 'PaddleOCR-VL-1.6'].includes(entry.modelId))) return true;
    if (await modelRuntime.hasNonPlatformEntries?.()) return true;
    const config = await modelRuntime.getPublicConfiguration();
    return purposes.some((entry) => {
      if (!entry.modelId || entry.errorCode) return false;
      const current = config.bindings.find((binding) => binding.purpose === entry.purpose);
      return !current || current.connectionId !== record.connectionId || current.model !== entry.modelId;
    });
  };

  const reconcileSavedBindingsLocally = async (ctx, record) => {
    if (enterprise() || !record?.key) return;
    if (record.providerId !== PRODUCT_PROVIDER_ID || record.connectionId !== PRODUCT_PROVIDER_ID) return;
    if (record.baseUrl !== llmRouterInferenceApiUrl(env)) return;
    const purposes = Array.isArray(record.purposeModels) ? record.purposeModels : [];
    const hasNonPlatform = Boolean(await modelRuntime.hasNonPlatformEntries?.());
    let latestConfig = await modelRuntime.getPublicConfiguration();
    const missingOrStale = purposes.filter((entry) => {
      if (!entry.modelId || entry.errorCode) return false;
      const current = latestConfig.bindings.find((binding) => binding.purpose === entry.purpose);
      return !current || current.connectionId !== record.connectionId || current.model !== entry.modelId;
    });
    if (!hasNonPlatform && missingOrStale.length === 0) return;
    const apiKey = await store.getSecret(record.secretRef);
    if (!apiKey || store.fingerprint(apiKey) !== record.keyFingerprint) return;
    ctx.assertCurrent();
    latestConfig = await modelRuntime.saveAccountKeyConnection({
      revision: latestConfig.revision,
      connection: connectionFor(record),
      apiKey,
      bindings: [],
      mode: 'fill-missing',
      pruneNonPlatform: true,
      assertCurrent: ctx.assertCurrent,
    });
    for (const selected of missingOrStale) {
      try {
        latestConfig = await modelRuntime.saveAccountKeyConnection({
          revision: latestConfig.revision,
          connection: connectionFor(record),
          apiKey,
          bindings: [{ purpose: selected.purpose, model: selected.modelId, parameters: selected.parameters }],
          mode: 'replace-selected',
          pruneNonPlatform: true,
          assertCurrent: ctx.assertCurrent,
        });
      } catch (error) {
        if (['account_key_session_changed', 'platform_session_changed', 'enterprise_mode'].includes(error?.code)) throw error;
      }
    }
  };

  /**
   * Local-only restart recovery: restores consumer ownership and converges
   * local model-configuration bindings from an existing durable receipt
   * without making any upstream UniHub HTTP calls.
   */
  const restoreExisting = async (input) => {
    const ctx = context(input);
    const record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
    assertOwner(ctx, record);
    if (!record?.key) return null;
    rememberConsumerOwner(ctx, record);
    await reconcileSavedBindingsLocally(ctx, record).catch(() => {});
    await onConfigured?.({ reason: 'restored' }).catch(() => {});
    return record;
  };

  /**
   * Idempotent zero-credit auto-provisioning & module wiring.
   * Safe to invoke on store read (with storeBody), checkout completion (paidConfirmed), or API Key tab open.
   */
  const ensureConfigured = async (input, { forceReconfigure = false, storeBody, paidConfirmed = false } = {}) => {
    const ctx = context(input);
    if (enterprise() || !provider) return null;
    if (ctx.actor.accessTier === 'free' || ctx.actor.usageMode === 'included') return null;

    if (inFlightEnsure.has(ctx.activeId)) return inFlightEnsure.get(ctx.activeId);

    const task = (async () => {
      if (active.has(ctx.activeId)) return null;
      active.add(ctx.activeId);
      try {
        return await journal.withLock(ctx.lockId, async () => {
          let record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
          assertOwner(ctx, record);
          ctx.assertCurrent();

          if (record?.key && record.stage !== 'issue') {
            rememberConsumerOwner(ctx, record);
            const observed = await observe(ctx, record);
            const needsConvergence = await needsBindingConvergence(observed);
            if (!forceReconfigure && !needsConvergence && observed?.stage === 'test' && observed.modelId) {
              return syncCatalogLocked(ctx, observed);
            }
            record = observed ?? record;
          } else {
            if (record?.stage === 'issue' && record.status === 'unknown' && !forceReconfigure) {
              return record;
            }
            const hasPaidAccess = paidConfirmed
              ? true
              : storeBody !== undefined
                ? hasPaidStoreAccess(storeBody)
                : (await readEligibility(ctx, null)).hasPaidAccess;
            if (!hasPaidAccess) return record ?? null;
            record = await issueDeviceKey(ctx, record);
            if (record.stage === 'issue' || !record.key) return record;
          }

          try {
            const configured = await discoverAndConfigure(ctx, record, { preserveTests: !forceReconfigure });
            return configured.record;
          } catch (error) {
            const code = errorCode(error, 'configure');
            return persist(ctx, {
              ...record,
              stage: 'configure',
              status: code === 'account_key_session_changed' ? 'interrupted' : 'failed',
              errorCode: code,
            });
          }
        });
      } finally {
        active.delete(ctx.activeId);
      }
    })().finally(() => {
      inFlightEnsure.delete(ctx.activeId);
    });

    inFlightEnsure.set(ctx.activeId, task);
    return task;
  };

  const read = async (input) => {
    const ctx = context(input);
    let record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
    assertOwner(ctx, record);
    const eligibility = await readEligibility(ctx, record);
    if ((!record || (record.stage === 'issue' && record.status === 'failed')) && eligibility.hasPaidAccess && provider && !enterprise() && !active.has(ctx.activeId)) {
      try {
        const ensured = await ensureConfigured(input);
        if (ensured) record = ensured;
      } catch {
        // Return readable state even if background auto-setup hit a transient error.
      }
      record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
    } else if (record) {
      rememberConsumerOwner(ctx, record);
      record = await observe(ctx, record);
      const needsConvergence = await needsBindingConvergence(record);
      if ((record?.stage === 'configure' || needsConvergence) && record?.key && provider && !enterprise() && !active.has(ctx.activeId)) {
        try {
          const repaired = await ensureConfigured(input);
          if (repaired) record = repaired;
        } catch {
          // Leave failed configure state visible so the user can retry explicitly.
        }
      }
    }
    ctx.assertSession();
    rememberConsumerOwner(ctx, record);
    return project(ctx, record, eligibility);
  };

  const activate = async (input) => {
    let ctx = context(input);
    const action = parse(z.enum(['activate', 'resume', 'retest', 'repair']), input.action, 'model_configuration_invalid_input');
    ctx.assertCurrent();
    if (!provider) fail('model_configuration_account_runtime_unavailable', 503);
    await deviceAccount.refreshSession(input.identity, { force: true });
    ctx.assertCurrent();
    ctx = context(input);

    let existing = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
    assertOwner(ctx, existing);
    const eligibility = await readEligibility(ctx, existing);
    if (eligibility.includedOnly) fail('free_member_token_not_allowed', 403);
    if (!existing?.key && !eligibility.hasPaidAccess) fail('native_credits_unavailable', 409);
    if (active.has(ctx.activeId)) fail('account_key_busy', 409);

    if (action === 'activate' || action === 'resume') {
      const ensured = await ensureConfigured(input, { forceReconfigure: action === 'resume' });
      ctx.assertCurrent();
      return project(ctx, ensured, eligibility);
    }

    // action === 'retest': ensure key & catalog are up to date, then kick off live model probes asynchronously.
    active.add(ctx.activeId);
    let started;
    let probeContext;
    try {
      await journal.withLock(ctx.lockId, async () => {
        let record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
        assertOwner(ctx, record);
        ctx.assertCurrent();
        if (!record || !record.key || record.stage === 'issue') {
          record = await issueDeviceKey(ctx, record);
          if (record.stage === 'issue' || !record.key) { started = record; return; }
        }
        let configured;
        const isRepair = action === 'repair';
        const excludedChatIds = isRepair
          ? new Set(
            (record.tests ?? [])
              .filter((row) => ['agent', 'auxiliary'].includes(row.purpose) && (row.status === 'failed' || row.status === 'unknown') && row.modelId)
              .map((row) => row.modelId),
          )
          : null;
        try {
          configured = await discoverAndConfigure(ctx, record, {
            preserveTests: false,
            excludedChatIds,
            preferDefaultChat: isRepair,
          });
        } catch (error) {
          const code = errorCode(error, 'configure');
          started = await persist(ctx, {
            ...record,
            stage: 'configure',
            status: code === 'account_key_session_changed' ? 'interrupted' : 'failed',
            errorCode: code,
          });
          return;
        }
        const previousTestsById = new Map((record.tests ?? []).map((entry) => [entry.id, entry]));
        const testRunId = randomUUID();
        const testingRecord = await persist(ctx, {
          ...configured.record,
          status: 'testing',
          stage: 'test',
          test: null,
          testRunId,
          errorCode: null,
          tests: configured.plan.map((row, idx) => {
            const prev = previousTestsById.get(row.id);
            const switchedFromFailed = isRepair
              && prev?.modelId
              && row.modelId
              && prev.modelId !== row.modelId
              && (prev.status === 'failed' || prev.status === 'unknown');
            return {
              id: row.id,
              purpose: row.purpose,
              modelId: row.modelId,
              status: row.status ?? 'queued',
              errorCode: row.errorCode ?? null,
              testedAt: null,
              applied: configured.record.tests[idx]?.applied ?? false,
              ...(switchedFromFailed ? { repairedFrom: prev.modelId } : {}),
            };
          }),
        });
        started = testingRecord;
        probeContext = { ...configured, record: testingRecord };
      });
    } catch (error) {
      active.delete(ctx.activeId);
      throw error;
    }

    if (probeContext) {
      void journal.withLock(ctx.lockId, () => runProbes(
        ctx,
        probeContext.record,
        probeContext.apiKey,
        probeContext.plan,
        probeContext.configuration,
        probeContext.nativeState,
        probeContext.catalog,
      )).catch(() => {}).finally(() => {
        active.delete(ctx.activeId);
      });
    } else {
      active.delete(ctx.activeId);
    }

    ctx.assertCurrent();
    rememberConsumerOwner(ctx, started);
    return project(ctx, started, eligibility);
  };

  const captureConsumerOwner = async (binding) => {
    if (!binding?.apiKey || (binding.providerId !== PRODUCT_PROVIDER_ID && binding.providerId !== 'llmrouter') || binding.protocol !== 'openai-compatible') {
      fail('account_key_consumer_owner_unavailable');
    }
    const ctx = consumerOwners.get(binding.connectionId) ?? credentialOwners.get(store.fingerprint(binding.apiKey));
    if (!ctx) fail('account_key_consumer_owner_unavailable');
    ctx.assertCurrent();
    const original = await journal.read(ctx.storageId);
    assertOwner(ctx, original);
    if (!original?.key) fail('account_key_consumer_owner_unavailable');
    const assertCurrent = async () => {
      ctx.assertCurrent();
      const record = await journal.read(ctx.storageId);
      assertOwner(ctx, record);
      if (!record?.key || record.key.id !== original.key.id || record.connectionId !== original.connectionId
        || record.secretRef !== original.secretRef || record.keyFingerprint !== original.keyFingerprint) {
        fail('account_key_configuration_conflict');
      }
      const apiKey = await store.getSecret(record.secretRef);
      if (!apiKey || store.fingerprint(apiKey) !== record.keyFingerprint || apiKey !== binding.apiKey || record.baseUrl !== binding.baseUrl) {
        fail('account_key_configuration_conflict');
      }
      if (binding.connectionId === record.connectionId) {
        await modelRuntime.verifyAccountKeyConnection({ connection: connectionFor(record), apiKey, assertCurrent: ctx.assertCurrent });
      } else {
        const current = await modelRuntime.resolveBinding(binding.purpose, { supportedProtocols: ['openai-compatible'] });
        if (!current || current.connectionId !== binding.connectionId || current.model !== binding.model || current.providerId !== binding.providerId
          || current.protocol !== binding.protocol || current.baseUrl !== binding.baseUrl || current.apiKey !== apiKey) {
          fail('account_key_configuration_conflict');
        }
      }
      ctx.assertCurrent();
    };
    await assertCurrent();
    return { id: ctx.consumerId, assertCurrent };
  };

  const refreshCatalog = async (input, { force = false } = {}) => {
    const ctx = context(input);
    if (enterprise() || !provider) return null;
    if (ctx.actor.accessTier === 'free' || ctx.actor.usageMode === 'included') return null;
    if (isCatalogFresh(ctx, force)) {
      return unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
    }
    if (inFlightCatalogRefresh.has(ctx.activeId)) return inFlightCatalogRefresh.get(ctx.activeId);
    if (active.has(ctx.activeId)) return null;

    const task = (async () => {
      if (active.has(ctx.activeId)) return null;
      active.add(ctx.activeId);
      try {
        return await journal.withLock(ctx.lockId, async () => {
          const record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
          assertOwner(ctx, record);
          ctx.assertCurrent();
          if (!record?.key || record.stage !== 'test' || !record.modelId) return record ?? null;
          rememberConsumerOwner(ctx, record);
          return syncCatalogLocked(ctx, record, { force });
        });
      } finally {
        active.delete(ctx.activeId);
      }
    })().finally(() => {
      inFlightCatalogRefresh.delete(ctx.activeId);
    });

    inFlightCatalogRefresh.set(ctx.activeId, task);
    return task;
  };

  const hasProvisionedKey = async (input) => {
    try {
      const ctx = context(input);
      const record = unsavedTests.get(ctx.receiptId) ?? await journal.read(ctx.storageId);
      assertOwner(ctx, record);
      return Boolean(record?.key && record.stage !== 'issue');
    } catch {
      return false;
    }
  };

  return { read, activate, ensureConfigured, restoreExisting, hasProvisionedKey, refreshCatalog, captureConsumerOwner };
};
