import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { isEnterpriseMode } from '../enterprise-mode.js';
import { MODEL_PRESETS, MODEL_PURPOSES, MODEL_PROBE_PROTOCOLS, PROTOCOLS, PURPOSE_IDS } from './catalog.js';
import { testModelBinding } from './adapters.js';
import { createCredentialReader, credentialDestinationAllowed, credentialSourceSchema } from './credentials.js';

export class ModelConfigurationError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'ModelConfigurationError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => { throw new ModelConfigurationError(code, status); };
const identifier = z.string().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const endpoint = z.string().trim().min(1).max(2048).superRefine((value, context) => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) context.addIssue({ code: 'custom', message: 'Invalid endpoint' });
  } catch { context.addIssue({ code: 'custom', message: 'Invalid endpoint' }); }
}).transform((value) => value.replace(/\/+$/, ''));
const optionalText = z.string().trim().min(1).max(200).optional();
const parametersSchema = z.object({
  speechOperation: z.literal('bailian.audio.speech.create').optional(),
  dimensions: z.number().int().min(1).max(65536).optional(),
  voice: z.string().trim().min(1).max(200).optional(),
  language: z.string().trim().min(1).max(50).optional(),
  workspaceId: optionalText,
  region: optionalText,
}).strict();
const connectionFields = {
  id: identifier, name: z.string().trim().min(1).max(120), providerId: identifier,
  protocol: z.enum(PROTOCOLS), baseUrl: endpoint, region: optionalText, workspaceId: optionalText,
};
const exclusiveCredential = (value) => !(value.apiKey && value.credentialSource);
const storedConnectionSchema = z.object({ ...connectionFields, apiKey: z.string().min(1).max(8192).optional(), credentialSource: credentialSourceSchema.optional() }).strict().refine(exclusiveCredential);
const connectionInputSchema = z.object({
  ...connectionFields, id: identifier.optional(), apiKey: z.string().trim().min(1).max(8192).optional(), credentialSource: credentialSourceSchema.optional(),
}).strict().refine(exclusiveCredential);
const verificationSchema = z.object({
  status: z.enum(['untested', 'verified', 'failed']), testedAt: z.string().datetime().optional(), errorCode: z.string().optional(),
  credentialFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const bindingFields = {
  connectionId: identifier, presetId: identifier.optional(), model: z.string().trim().min(1).max(200), parameters: parametersSchema,
};
const bindingInputSchema = z.object(bindingFields).strict();
const storedBindingSchema = z.object({ purpose: z.enum(PURPOSE_IDS), ...bindingFields, verification: verificationSchema }).strict();
const accountBindingsSchema = z.array(z.object({ purpose: z.enum(PURPOSE_IDS), model: bindingFields.model, parameters: parametersSchema }).strict()).max(PURPOSE_IDS.length);
const stateSchema = z.object({
  version: z.literal(1), revision: z.number().int().nonnegative(),
  connections: z.array(storedConnectionSchema).max(100), bindings: z.array(storedBindingSchema).max(PURPOSE_IDS.length),
}).strict();
const revisionSchema = z.number().int().nonnegative();
const connectionMutationSchema = z.object({ revision: revisionSchema, connection: connectionInputSchema }).strict();
const bindingMutationSchema = z.object({ revision: revisionSchema, binding: bindingInputSchema.nullable() }).strict();
const revisionInputSchema = z.object({ revision: revisionSchema }).strict();
const testBindingInputSchema = z.object({ revision: revisionSchema, idempotencyKey: z.string().min(1).max(200).optional() }).strict();
const connectionProbeSchema = z.object({
  revision: revisionSchema, purpose: z.enum(PURPOSE_IDS), model: bindingFields.model,
  presetId: bindingFields.presetId, parameters: parametersSchema,
}).strict();
const probeErrorCodeSchema = z.string().regex(/^model_configuration_(?:provider_http_[1-5]\d{2}|provider_unreachable|provider_rejected|invalid_provider_response|dimension_mismatch|credential_missing|invalid_input|unsupported_protocol)$/);
const parseInput = (schema, value) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return fail('model_configuration_invalid_input', 400);
  return parsed.data;
};
const emptyState = () => ({ version: 1, revision: 0, connections: [], bindings: [] });
/** Removed recommendations stay recognizable on disk without reappearing in the public catalog. */
const PRODUCT_MEDIA_PURPOSES = {
  tts: { operation: 'speech', models: ['qwen3-tts-flash', 'qwen3-tts-instruct-flash'] },
  'stt-short': { operation: 'transcription', models: ['qwen3-asr-flash'] },
  'stt-realtime': { operation: 'transcription', models: ['qwen3-asr-flash'] },
  'image-generation': { operation: 'image_generation', models: ['qwen-image-2.0', 'qwen-image-2.0-pro'] },
};
const LEGACY_MODEL_PRESETS = [
  {
    id: 'alibaba-qwen3-asr-flash', purposes: ['stt-short'], providerId: 'unihub',
    protocol: 'managed-media', model: 'qwen3-asr-flash', status: 'requires-adapter',
  },
  {
    id: 'paddleocr', purposes: ['ocr'], providerId: 'paddleocr',
    protocol: 'paddleocr', model: 'PaddleOCR-VL-1.6', status: 'compatible',
  },
];
const findPreset = (id) => MODEL_PRESETS.find((entry) => entry.id === id)
  ?? LEGACY_MODEL_PRESETS.find((entry) => entry.id === id);
const assertIntegrity = (state) => {
  const connections = new Set(state.connections.map((entry) => entry.id));
  if (connections.size !== state.connections.length || new Set(state.bindings.map((entry) => entry.purpose)).size !== state.bindings.length) fail('model_configuration_malformed', 500);
  for (const binding of state.bindings) {
    if (!connections.has(binding.connectionId)) fail('model_configuration_malformed', 500);
    try { checkPreset(binding, state.connections.find((entry) => entry.id === binding.connectionId), { allowLegacy: true }); }
    catch { fail('model_configuration_malformed', 500); }
  }
};
const checkPreset = (binding, connection, { allowLegacy = false } = {}) => {
  if (!binding.presetId) return;
  const preset = findPreset(binding.presetId);
  if (!preset || !preset.purposes.includes(binding.purpose) || preset.providerId !== connection.providerId || preset.protocol !== connection.protocol || preset.model !== binding.model) fail('model_configuration_incompatible_preset', 400);
  if (!allowLegacy && LEGACY_MODEL_PRESETS.includes(preset)) fail('model_configuration_unsupported_protocol', 501);
};
const resolved = (state, purpose) => {
  const binding = state.bindings.find((entry) => entry.purpose === purpose);
  if (!binding) return null;
  const connection = state.connections.find((entry) => entry.id === binding.connectionId);
  return {
    purpose, connectionId: connection.id, providerId: connection.providerId, protocol: connection.protocol,
    baseUrl: connection.baseUrl, model: binding.model, apiKey: connection.apiKey,
    parameters: { region: connection.region, workspaceId: connection.workspaceId, ...binding.parameters },
    revision: state.revision,
  };
};
const isLoopback = (baseUrl) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname.toLowerCase());
const credentialFingerprint = (source, apiKey) => createHash('sha256').update(JSON.stringify({ source, apiKey })).digest('hex');
const isAccountKeyProvider = (id) => id === 'superwagie' || id === 'llmrouter';
const isPlatformProvider = (id) => id === 'superwagie' || id === 'unihub' || id === 'llmrouter' || id.startsWith('superwagie-account-');
const baseUrlHost = (baseUrl) => {
  try { return new URL(baseUrl).hostname.toLowerCase().replace(/\.$/, ''); }
  catch { return ''; }
};
const isPlatformConnection = ({ providerId, protocol, baseUrl, credentialSource }) =>
  isPlatformProvider(providerId)
  || protocol === 'managed-media'
  || credentialSource?.type === 'model-bootstrap'
  || (credentialSource?.type === 'opencode' && isPlatformProvider(credentialSource.providerId))
  || ['unihub.quukk.com', 'llmrouter.quukk.com'].includes(baseUrlHost(baseUrl));


/** Server-only state. Each operation reads fresh state; callers must not cache resolved keys. */
export const createModelConfigurationRuntime = ({ dataDir, enterpriseOptions, fetchImpl = fetch, prepareBindingChange, readOpenCodeCredentials, readOpenCodeProviderMetadata, readModelBootstrapCredential, deleteModelBootstrapCredential, platformServicesEnabled = () => true, requirePlatformConnections = () => false, useProductManagedMedia = () => false, isProductMediaOperationConfigured = () => false, env = process.env } = {}) => {
  if (!dataDir) throw new Error('Model configuration needs a data directory');
  const filePath = path.join(dataDir, 'model-configuration.json');
  let mutationQueue = Promise.resolve();
  const enterpriseMode = () => isEnterpriseMode(enterpriseOptions);
  const connectionAvailable = (connection) => {
    if (requirePlatformConnections()) return platformServicesEnabled() && isPlatformConnection(connection);
    return platformServicesEnabled() || !isPlatformConnection(connection);
  };
  const requireConnectionAvailable = (connection) => {
    if (!connectionAvailable(connection)) fail('model_configuration_managed_unavailable', 409);
  };
  const guardEntry = () => { if (enterpriseMode()) fail('enterprise_mode', 403); };
  const guardEgress = (binding) => { if (enterpriseMode() && !isLoopback(binding.baseUrl)) fail('enterprise_mode', 403); };
  const legacyProductOcr = (binding, connection) => useProductManagedMedia() && binding.purpose === 'ocr'
    && connection.credentialSource?.type === 'model-bootstrap';
  const managedMediaPurpose = (binding, connection) => {
    const purpose = PRODUCT_MEDIA_PURPOSES[binding.purpose];
    if (!useProductManagedMedia() || !purpose) return null;
    const accountKey = connection.id.startsWith('account-key-') && connection.credentialSource?.type === 'model-bootstrap'
      && credentialDestinationAllowed(connection, [], env);
    return purpose.models.includes(binding.model) && (accountKey || connection.protocol === 'managed-media') ? purpose : null;
  };
  const readCredentials = createCredentialReader({ readOpenCodeCredentials, readOpenCodeProviderMetadata });
  const referenceKey = async (connection, snapshot) => {
    if (connection.credentialSource.type === 'model-bootstrap') {
      if (!credentialDestinationAllowed(connection, [], env)) return fail('model_configuration_credential_destination_denied', 403);
      const key = await readModelBootstrapCredential?.(connection.credentialSource.ref, connection.id);
      if (!key) return fail('model_configuration_credential_missing', 409);
      return key;
    }
    if (snapshot.status !== 'available') return fail('model_configuration_credential_unavailable', 503);
    if (!credentialDestinationAllowed(connection, snapshot.metadata)) return fail('model_configuration_credential_destination_denied', 403);
    const credential = snapshot.credentials[connection.credentialSource.providerId];
    if (credential?.type !== 'api') return fail('model_configuration_credential_missing', 409);
    return credential.key;
  };
  const resolveStateBinding = async (state, purpose, { allowUnavailable = false } = {}) => {
    const value = resolved(state, purpose);
    if (!value) return null;
    const connection = state.connections.find((entry) => entry.id === value.connectionId);
    if (!connectionAvailable(connection)) return null;
    if (!connection.credentialSource) return value;
    const snapshot = await readCredentials();
    try { return { ...value, apiKey: await referenceKey(connection, snapshot) }; }
    catch (error) { if (!allowUnavailable) throw error; return value; }
  };
  const readState = async () => {
    let text;
    try { text = await fs.readFile(filePath, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return emptyState();
      return fail('model_configuration_unreadable', 500);
    }
    let raw;
    try { raw = JSON.parse(text); } catch { return fail('model_configuration_malformed', 500); }
    const parsed = stateSchema.safeParse(raw);
    if (!parsed.success) return fail('model_configuration_malformed', 500);
    assertIntegrity(parsed.data);
    return parsed.data;
  };
  const publicState = async (storedState) => {
    const activeConnections = storedState.connections.filter(connectionAvailable);
    const activeIds = new Set(activeConnections.map(({ id }) => id));
    const state = { ...storedState, connections: activeConnections, bindings: storedState.bindings.filter(({ connectionId }) => activeIds.has(connectionId)) };
    const snapshot = await readCredentials();
    const bootstrapKeys = new Map();
    for (const connection of state.connections) {
      const source = connection.credentialSource;
      if (source?.type !== 'model-bootstrap' || !credentialDestinationAllowed(connection, [], env)) continue;
      try {
        const key = await readModelBootstrapCredential?.(source.ref, connection.id);
        if (key) bootstrapKeys.set(connection.id, key);
      } catch { /* A missing or unreadable bootstrap secret is unavailable. */ }
    }
    const bindings = state.bindings.map((binding) => {
      const { credentialFingerprint: fingerprint, ...verification } = binding.verification;
      const connection = state.connections.find((entry) => entry.id === binding.connectionId);
      const managed = managedMediaPurpose(binding, connection);
      if (managed || legacyProductOcr(binding, connection)) return { ...binding, verification: { status: 'untested' },
        managedMediaReady: managed !== null && !enterpriseMode() && isProductMediaOperationConfigured(binding.model, managed.operation) };
      if (!connection.credentialSource || verification.status === 'untested') return { ...binding, verification };
      if (connection.credentialSource.type === 'model-bootstrap') {
        const key = bootstrapKeys.get(connection.id);
        const current = key && fingerprint === credentialFingerprint(connection.credentialSource, key);
        return { ...binding, verification: current ? verification : { status: 'untested' } };
      }
      const credential = snapshot.credentials[connection.credentialSource.providerId];
      const current = snapshot.status === 'available' && credential?.type === 'api' && credentialDestinationAllowed(connection, snapshot.metadata)
        && fingerprint === credentialFingerprint(connection.credentialSource, credential.key);
      return { ...binding, verification: current ? verification : { status: 'untested' } };
    });
    const connections = state.connections.map(({ apiKey, credentialSource, ...connection }) => {
      const publicConnection = {
        ...connection,
        hasApiKey: credentialSource?.type === 'model-bootstrap'
          ? Boolean(bootstrapKeys.get(connection.id))
          : credentialSource
            ? snapshot.status === 'available' && snapshot.credentials[credentialSource.providerId]?.type === 'api' && credentialDestinationAllowed({ ...connection, credentialSource }, snapshot.metadata)
            : Boolean(apiKey),
      };
      if (credentialSource) publicConnection.credentialSource = credentialSource.type === 'model-bootstrap' ? { type: 'model-bootstrap', providerId: credentialSource.providerId } : credentialSource;
      return publicConnection;
    });
    return {
      version: state.version, revision: state.revision, enterpriseMode: enterpriseMode(), purposes: MODEL_PURPOSES,
      presets: MODEL_PRESETS.filter(connectionAvailable), connections,
      credentialSources: {
        status: snapshot.status,
        sources: snapshot.sources.filter(({ providerId }) => (
          requirePlatformConnections()
            ? platformServicesEnabled() && isPlatformProvider(providerId)
            : platformServicesEnabled() || !isPlatformProvider(providerId)
        )),
      }, bindings,
    };
  };
  const writeState = async (state, expectedBootstrapCredential, assertCurrent) => {
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await fs.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(state, null, 2), 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      if (expectedBootstrapCredential) {
        let currentKey;
        try {
          currentKey = expectedBootstrapCredential.connection
            ? await referenceKey(expectedBootstrapCredential.connection, await readCredentials())
            : (await resolveStateBinding(state, expectedBootstrapCredential.purpose))?.apiKey;
        }
        catch { return fail('model_configuration_credential_changed', 409); }
        if (currentKey !== expectedBootstrapCredential.apiKey) return fail('model_configuration_credential_changed', 409);
      }
      assertCurrent?.();
      await fs.rename(temporaryPath, filePath);
    } catch (error) {
      if (error instanceof ModelConfigurationError) throw error;
      return fail('model_configuration_write_failed', 500);
    } finally {
      await handle?.close().catch(() => {});
      await fs.unlink(temporaryPath).catch(() => {});
    }
  };
  const withLock = async (action) => {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    let lock;
    try { lock = await fs.open(`${filePath}.lock`, 'wx', 0o600); }
    catch (error) { return fail(error.code === 'EEXIST' ? 'model_configuration_busy' : 'model_configuration_write_failed', 409); }
    try { return await action(); }
    finally { await lock.close(); await fs.unlink(`${filePath}.lock`).catch(() => {}); }
  };
  const mutate = (revision, change, expectedBootstrapCredential, assertCurrent) => {
    const result = mutationQueue.then(() => withLock(async () => {
      const state = await readState();
      if (state.revision !== revision) return fail('model_configuration_revision_conflict', 409);
      const next = await change(state);
      assertCurrent?.();
      if (next === state) return publicState(state);
      next.revision += 1;
      const validated = parseInput(stateSchema, next);
      assertIntegrity(validated);
      await writeState(validated, expectedBootstrapCredential, assertCurrent);
      return publicState(validated);
    }));
    mutationQueue = result.catch(() => {});
    return result;
  };
  const prepareChanges = async (previous, next, purposes) => {
    if (!prepareBindingChange) return;
    for (const purpose of purposes) {
      try { await prepareBindingChange(purpose, await resolveStateBinding(next, purpose), await resolveStateBinding(previous, purpose, { allowUnavailable: true })); }
      catch (error) {
        if (error.code === 'model_configuration_embedding_rebuild_required') fail(error.code, 409);
        if (error.code === 'model_configuration_knowledge_not_ready') fail(error.code, 503);
        if (error.code === 'model_configuration_ocr_unavailable') fail(error.code, 503);
        if (error.code === 'model_configuration_unsupported_protocol') fail(error.code, 501);
        throw error;
      }
    }
  };
  const getPublicConfiguration = async () => publicState(await readState());
  const hasNonPlatformEntries = async () => {
    const state = await readState();
    const platformIds = new Set(state.connections.filter(isPlatformConnection).map((entry) => entry.id));
    return state.connections.some((entry) => !platformIds.has(entry.id))
      || state.bindings.some((entry) => !platformIds.has(entry.connectionId));
  };
  const findBootstrapConnection = async ({ revision, baseUrl, apiKey }) => {
    const state = await readState();
    if (state.revision !== revision) return fail('model_configuration_revision_conflict', 409);
    const snapshot = await readCredentials();
    for (const connection of state.connections) {
      if (!isAccountKeyProvider(connection.providerId) || connection.protocol !== 'openai-compatible' || connection.baseUrl !== baseUrl) continue;
      let currentKey = connection.apiKey;
      if (connection.credentialSource) {
        try { currentKey = await referenceKey(connection, snapshot); }
        catch { continue; }
      }
      if (currentKey && currentKey === apiKey) return connection.id;
    }
    return null;
  };
  const saveConnection = async (input) => {
    guardEntry();
    const { revision, connection } = parseInput(connectionMutationSchema, input);
    requireConnectionAvailable(connection);
    return mutate(revision, async (state) => {
      guardEntry();
      const id = connection.id ?? randomUUID();
      const previous = state.connections.find((entry) => entry.id === id);
      if (connection.id && !previous) return fail('model_configuration_connection_missing', 404);
      const destinationChanged = previous && (previous.providerId !== connection.providerId || previous.protocol !== connection.protocol || previous.baseUrl !== connection.baseUrl || previous.workspaceId !== connection.workspaceId || previous.region !== connection.region);
      if (destinationChanged && previous.apiKey && !connection.apiKey && !connection.credentialSource) return fail('model_configuration_replacement_key_required', 400);
      const credentialSource = connection.credentialSource ?? (connection.apiKey ? undefined : previous?.credentialSource);
      const nextConnection = credentialSource
        ? { ...connection, id, credentialSource }
        : { ...connection, id, apiKey: connection.apiKey ?? previous?.apiKey };
      requireConnectionAvailable(nextConnection);
      if (credentialSource) await referenceKey(nextConnection, await readCredentials());
      const next = structuredClone(state);
      next.connections = [...next.connections.filter((entry) => entry.id !== id), nextConnection];
      const affected = next.bindings.filter((entry) => entry.connectionId === id);
      for (const binding of affected) {
        checkPreset(binding, nextConnection);
        binding.verification = { status: 'untested' };
      }
      await prepareChanges(state, next, affected.map((entry) => entry.purpose));
      return next;
    });
  };
  // Server-only activation receipt: deterministic IDs make a committed write
  // recoverable without editing a user's existing connection or purpose.
  const saveAccountKeyConnection = async ({ revision, connection: input, apiKey, bindings = [], assertCurrent, mode = 'fill-missing', pruneNonPlatform = false }) => {
    const connection = parseInput(storedConnectionSchema, input);
    parseInput(revisionSchema, revision);
    parseInput(z.enum(['fill-missing', 'replace-selected']), mode);
    const selected = parseInput(accountBindingsSchema, bindings);
    if (new Set(selected.map((binding) => binding.purpose)).size !== selected.length) return fail('model_configuration_invalid_input', 400);
    if (selected.some((binding) => MODEL_PURPOSES.find((purpose) => purpose.id === binding.purpose).status !== 'available')) return fail('model_configuration_not_connected', 501);
    if (!(assertCurrent instanceof Function) || !apiKey || !isAccountKeyProvider(connection.providerId) || connection.protocol !== 'openai-compatible' || connection.credentialSource?.type !== 'model-bootstrap' || connection.credentialSource.providerId !== connection.providerId) return fail('model_configuration_invalid_input', 400);
    const guard = () => { guardEntry(); assertCurrent(); };
    guard();
    return mutate(revision, async (state) => {
      guard();
      const previous = state.connections.find((entry) => entry.id === connection.id);
      const canUpdateManaged = previous
        && connection.id === 'superwagie'
        && previous.credentialSource?.type === 'model-bootstrap'
        && isAccountKeyProvider(previous.providerId)
        && previous.protocol === 'openai-compatible';
      if (previous && JSON.stringify(previous) !== JSON.stringify(connection) && !canUpdateManaged) return fail('model_configuration_account_key_conflict', 409);
      const actualKey = await referenceKey(connection, await readCredentials());
      guard();
      if (actualKey !== apiKey) return fail('model_configuration_credential_changed', 409);
      const baseConnections = previous
        ? state.connections.map((entry) => (entry.id === connection.id ? connection : entry))
        : [...state.connections, connection];
      const nextConnections = pruneNonPlatform
        ? baseConnections.filter((entry) => entry.id === connection.id || isPlatformConnection(entry))
        : baseConnections;
      const keptConnectionIds = new Set(nextConnections.map((entry) => entry.id));
      const keptBindings = pruneNonPlatform
        ? state.bindings.filter((binding) => keptConnectionIds.has(binding.connectionId))
        : state.bindings;
      const additions = selected.map((binding) => ({ ...binding, connectionId: connection.id, verification: { status: 'untested' } }))
        .filter((binding) => mode === 'replace-selected' || !keptBindings.some((existing) => existing.purpose === binding.purpose));
      const pruned = nextConnections.length !== baseConnections.length || keptBindings.length !== state.bindings.length;
      const connectionUnchanged = previous && JSON.stringify(previous) === JSON.stringify(connection);
      if (connectionUnchanged && !additions.length && !pruned) return state;
      const next = {
        ...state,
        connections: nextConnections,
        bindings: [...keptBindings.filter((binding) => !additions.some((added) => added.purpose === binding.purpose)), ...additions],
      };
      await prepareChanges(state, next, additions.map((binding) => binding.purpose));
      guard();
      return next;
    }, { connection, apiKey }, guard);
  };
  const verifyAccountKeyConnection = async ({ connection: input, apiKey, assertCurrent }) => {
    const connection = parseInput(storedConnectionSchema, input);
    if (!(assertCurrent instanceof Function)) return fail('model_configuration_invalid_input', 400);
    assertCurrent();
    const state = await readState();
    const previous = state.connections.find((entry) => entry.id === connection.id);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(connection)) return fail('model_configuration_account_key_conflict', 409);
    if (await referenceKey(previous, await readCredentials()) !== apiKey) return fail('model_configuration_credential_changed', 409);
    if ((await readState()).revision !== state.revision) return fail('model_configuration_revision_conflict', 409);
    assertCurrent();
  };
  const verifyAccountKeyBindings = async ({ connection: input, apiKey, bindings, assertCurrent }) => {
    const connection = parseInput(storedConnectionSchema, input);
    const expected = parseInput(accountBindingsSchema, bindings);
    if (!(assertCurrent instanceof Function) || !apiKey) return fail('model_configuration_invalid_input', 400);
    assertCurrent();
    const state = await readState();
    if (!isDeepStrictEqual(state.connections.find((entry) => entry.id === connection.id), connection)) return fail('model_configuration_account_key_conflict', 409);
    for (const binding of expected) {
      const actual = state.bindings.find((entry) => entry.purpose === binding.purpose);
      if (!actual || actual.connectionId !== connection.id || actual.model !== binding.model || !isDeepStrictEqual(actual.parameters, binding.parameters)) return fail('model_configuration_account_key_conflict', 409);
      const resolved = await resolveStateBinding(state, binding.purpose);
      if (resolved.apiKey !== apiKey) return fail('model_configuration_credential_changed', 409);
      assertCurrent();
    }
    if ((await readState()).revision !== state.revision) return fail('model_configuration_revision_conflict', 409);
    assertCurrent();
    return publicState(state);
  };
  const removeConnection = async (id, input) => {
    const { revision } = parseInput(revisionInputSchema, input);
    parseInput(identifier, id);
    let removedCredentialRef;
    const result = await mutate(revision, async (state) => {
      if (!state.connections.some((entry) => entry.id === id)) return fail('model_configuration_connection_missing', 404);
      const affected = state.bindings.filter((entry) => entry.connectionId === id);
      if (affected.length) return fail('model_configuration_connection_in_use', 409);
      const connection = state.connections.find((entry) => entry.id === id);
      if (connection.credentialSource?.type === 'model-bootstrap') removedCredentialRef = connection.credentialSource.ref;
      return { ...state, connections: state.connections.filter((entry) => entry.id !== id) };
    });
    if (removedCredentialRef && deleteModelBootstrapCredential) await deleteModelBootstrapCredential(removedCredentialRef);
    return result;
  };
  const saveBinding = async (purpose, input) => {
    parseInput(z.enum(PURPOSE_IDS), purpose);
    const { revision, binding } = parseInput(bindingMutationSchema, input);
    const purposeDefinition = MODEL_PURPOSES.find((entry) => entry.id === purpose);
    if (purposeDefinition.status === 'native') return fail('model_configuration_native_purpose', 400);
    return mutate(revision, async (state) => {
      if (binding) {
        const connection = state.connections.find((entry) => entry.id === binding.connectionId);
        if (!connection) return fail('model_configuration_connection_missing', 404);
        requireConnectionAvailable(connection);
        checkPreset({ ...binding, purpose }, connection);
      }
      const next = { ...state, bindings: state.bindings.filter((entry) => entry.purpose !== purpose) };
      if (binding) next.bindings.push({ ...binding, purpose, verification: { status: 'untested' } });
      await prepareChanges(state, next, [purpose]);
      return next;
    });
  };
  const applyBootstrap = async ({ revision, connection, connectionInput, expectedApiKey, bindings = [], assertCurrent } = {}) => mutate(revision, async (state) => {
    const next = structuredClone(state);
    let connectionId = connection?.id;
    if (connectionId && expectedApiKey) {
      const existing = state.connections.find((entry) => entry.id === connectionId);
      if (!existing) return fail('model_configuration_connection_missing', 404);
      const currentKey = existing.credentialSource ? await referenceKey(existing, await readCredentials()) : existing.apiKey;
      if (currentKey !== expectedApiKey) return fail('model_configuration_credential_changed', 409);
    }
    if (connectionInput) {
      const parsed = parseInput(connectionInputSchema, connectionInput);
      connectionId = parsed.id ?? randomUUID();
      const previous = next.connections.find((entry) => entry.id === connectionId);
      if (parsed.id && !previous) return fail('model_configuration_connection_missing', 404);
      const credentialSource = parsed.credentialSource ?? (parsed.apiKey ? undefined : previous?.credentialSource);
      if (credentialSource) await referenceKey(parsed, await readCredentials());
      const nextConnection = credentialSource ? { ...parsed, id: connectionId, credentialSource } : { ...parsed, id: connectionId, apiKey: parsed.apiKey ?? previous?.apiKey };
      next.connections = [...next.connections.filter((entry) => entry.id !== connectionId), nextConnection];
    }
    if (!connectionId && bindings.length) return fail('model_configuration_connection_missing', 404);
    const purposes = [];
    for (const binding of bindings) {
      const { purpose: purposeValue, ...bindingInput } = binding;
      const purpose = parseInput(z.enum(PURPOSE_IDS), purposeValue);
      const parsed = parseInput(bindingInputSchema, { ...bindingInput, connectionId });
      const target = next.connections.find((entry) => entry.id === parsed.connectionId);
      if (!target) return fail('model_configuration_connection_missing', 404);
      checkPreset({ ...parsed, purpose }, target);
      next.bindings = [...next.bindings.filter((entry) => entry.purpose !== purpose), { ...parsed, purpose, verification: { status: 'untested' } }];
      purposes.push(purpose);
    }
    await prepareChanges(state, next, purposes);
    return next;
  }, expectedApiKey ? { purpose: bindings[0]?.purpose, apiKey: expectedApiKey } : undefined, assertCurrent);
  const resolveBinding = async (purpose, { supportedProtocols } = {}) => {
    parseInput(z.enum(PURPOSE_IDS), purpose);
    const state = await readState();
    const binding = state.bindings.find((entry) => entry.purpose === purpose);
    if (!binding) return null;
    if (MODEL_PURPOSES.find((entry) => entry.id === purpose).status !== 'available') return fail('model_configuration_not_connected', 501);
    const connection = state.connections.find((entry) => entry.id === binding.connectionId);
    if (!connectionAvailable(connection)) return null;
    const preset = findPreset(binding.presetId);
    const selected = resolved(state, purpose);
    guardEgress(selected);
    if (legacyProductOcr(binding, connection)) return fail('model_configuration_managed_unavailable', 409);
    if (managedMediaPurpose(binding, connection)) {
      if (enterpriseMode()) return fail('enterprise_mode', 403);
      if (supportedProtocols && !supportedProtocols.includes('managed-media')) return fail('model_configuration_unsupported_protocol', 501);
      const productBinding = { ...selected, protocol: 'managed-media' };
      delete productBinding.apiKey;
      return productBinding;
    }
    if (preset && preset.status !== 'compatible') return fail('model_configuration_unsupported_protocol', 501);
    const value = await resolveStateBinding(state, purpose);
    if (supportedProtocols && !supportedProtocols.includes(value.protocol)) return fail('model_configuration_unsupported_protocol', 501);
    return value;
  };
  const testBinding = async (purpose, input) => {
    const { revision, idempotencyKey } = parseInput(testBindingInputSchema, input);
    const before = await readState();
    if (before.revision !== revision) return fail('model_configuration_revision_conflict', 409);
    const binding = await resolveBinding(purpose);
    if (!binding) return fail('model_configuration_binding_missing', 404);
    if (!MODEL_PROBE_PROTOCOLS[purpose]?.includes(binding.protocol)) return fail('model_configuration_probe_unavailable', 501);
    const connection = before.connections.find((entry) => entry.id === binding.connectionId);
    const assertProbeCurrent = async () => {
      const current = await readState();
      if (current.revision !== revision) return fail('model_configuration_revision_conflict', 409);
      if (connection.credentialSource) {
        const currentKey = await referenceKey(connection, await readCredentials());
        if (currentKey !== binding.apiKey) return fail('model_configuration_credential_changed', 409);
      }
      guardEgress(binding);
    };
    let verification;
    try {
      await testModelBinding(binding, { fetchImpl, idempotencyKey, assertCurrent: assertProbeCurrent });
      verification = { status: 'verified', testedAt: new Date().toISOString() };
    } catch (error) {
      if (error instanceof ModelConfigurationError) throw error;
      verification = { status: 'failed', testedAt: new Date().toISOString(), errorCode: error.code ?? 'model_configuration_test_failed' };
    }
    if (connection.credentialSource) verification.credentialFingerprint = credentialFingerprint(connection.credentialSource, binding.apiKey);
    return mutate(revision, async (state) => {
      guardEgress(binding);
      if (connection.credentialSource) {
        const currentKey = await referenceKey(connection, await readCredentials());
        if (verification.credentialFingerprint !== credentialFingerprint(connection.credentialSource, currentKey)) return fail('model_configuration_credential_changed', 409);
      }
      return { ...state, bindings: state.bindings.map((entry) => entry.purpose === purpose ? { ...entry, verification } : entry) };
    });
  };
  const testConnection = async (id, input, { assertCurrent = () => {}, expectedBootstrapCredential } = {}) => {
    assertCurrent();
    parseInput(identifier, id);
    const { revision, purpose, ...model } = parseInput(connectionProbeSchema, input);
    const before = await readState();
    if (before.revision !== revision) return fail('model_configuration_revision_conflict', 409);
    const connection = before.connections.find((entry) => entry.id === id);
    if (!connection) return fail('model_configuration_connection_missing', 404);
    if (expectedBootstrapCredential && JSON.stringify(connection) !== JSON.stringify(parseInput(storedConnectionSchema, expectedBootstrapCredential.connection))) return fail('model_configuration_account_key_conflict', 409);
    if (MODEL_PURPOSES.find((entry) => entry.id === purpose).status !== 'available') return fail('model_configuration_not_connected', 501);
    requireConnectionAvailable(connection);
    const candidate = { ...model, purpose, connectionId: id };
    checkPreset(candidate, connection);
    const preset = findPreset(candidate.presetId);
    if (preset && preset.status !== 'compatible') return fail('model_configuration_unsupported_protocol', 501);
    if (!MODEL_PROBE_PROTOCOLS[purpose]?.includes(connection.protocol)) return fail('model_configuration_probe_unavailable', 501);
    const probeState = { ...before, bindings: [candidate] };
    guardEgress(resolved(probeState, purpose));
    const binding = await resolveStateBinding(probeState, purpose);
    if (expectedBootstrapCredential && binding.apiKey !== expectedBootstrapCredential.apiKey) return fail('model_configuration_credential_changed', 409);
    assertCurrent();
    const assertProbeCurrent = async () => {
      assertCurrent();
      const current = await readState();
      if (current.revision !== revision) return fail('model_configuration_revision_conflict', 409);
      if (connection.credentialSource) {
        const currentKey = await referenceKey(connection, await readCredentials());
        if (currentKey !== binding.apiKey) return fail('model_configuration_credential_changed', 409);
      }
      guardEgress(binding);
      assertCurrent();
    };
    let result;
    try {
      await testModelBinding(binding, { fetchImpl, assertCurrent: assertProbeCurrent });
      result = { status: 'verified', testedAt: new Date().toISOString() };
    } catch (error) {
      if (error instanceof ModelConfigurationError) throw error;
      const parsedCode = probeErrorCodeSchema.safeParse(error.code);
      result = { status: 'failed', testedAt: new Date().toISOString(), errorCode: parsedCode.success ? parsedCode.data : 'model_configuration_test_failed' };
    }
    // Keep the final checks atomic with configuration writes without persisting
    // a binding or turning a connection probe into purpose verification.
    // Read-only probes may finish together; serialize their final guards with
    // configuration mutations without racing for the cross-process file lock.
    const checked = mutationQueue.then(() => withLock(async () => {
      const current = await readState();
      if (current.revision !== revision) return fail('model_configuration_revision_conflict', 409);
      if (connection.credentialSource) {
        const currentKey = await referenceKey(connection, await readCredentials());
        if (credentialFingerprint(connection.credentialSource, binding.apiKey) !== credentialFingerprint(connection.credentialSource, currentKey)) return fail('model_configuration_credential_changed', 409);
      }
      guardEgress(binding);
      assertCurrent();
      return result;
    }));
    mutationQueue = checked.catch(() => {});
    return checked;
  };
  return { getPublicConfiguration, hasNonPlatformEntries, findBootstrapConnection, saveConnection, saveAccountKeyConnection, verifyAccountKeyConnection, verifyAccountKeyBindings, removeConnection, saveBinding, applyBootstrap, testBinding, testConnection, resolveBinding };
};
