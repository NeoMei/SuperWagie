/**
 * Knowledge library runtime.
 *
 * Owns the pieces the routes and the agent tool call: settings-driven
 * enablement, the backend supervisor, provisioning, library records, the
 * reconcile/ingest loop, and search. It is the only module that knows how the
 * the embedded knowledge client, the ledger, the watcher and the queue fit together.
 *
 * Everything that reaches the network or the clock is injected, so the whole
 * flow can be exercised against a fake backend in one process.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import fsPromises from 'node:fs/promises';
import fsp from 'node:fs/promises';
import fs from 'node:fs';

import { createEmbeddedKnowledgeClient, EmbeddedKnowledgeError } from '../embedded-knowledge/client.js';
import { createEmbeddedKnowledgeSupervisor } from '../embedded-knowledge/supervisor.js';
import { DEFAULTS_VERSION, KNOWLEDGE_BASE_NAME, ProvisionError, provisionKnowledgeBackend } from '../embedded-knowledge/provision.js';
import { readLocalDefaults } from '../embedded-knowledge/local-defaults.js';
import { createKnowledgeModelBindings, knowledgeBindingProtocols, knowledgeModelParameters, knowledgeParserConfiguration } from '../embedded-knowledge/model-bindings.js';
import { createAccountKeyOcrBroker } from '../embedded-knowledge/account-key-ocr.js';
import { createKnowledgeLibraryStore } from './store.js';
import { shouldIndex, summarizeLibrary, walkLibrary } from './scan.js';
import { createIngestQueue } from './ingest.js';
import { createLibraryWatcher } from './watcher.js';
import { createSearch } from './search.js';
import { isEnterpriseMode } from '../enterprise-mode.js';

import { z } from 'zod';
import { createProductOcrWorkflow } from './product-ocr.js';
import { createProductOcrReader } from '../embedded-knowledge/product-ocr-reader.js';
import { PRODUCT_OCR_MAX_FILE_BYTES } from '../embedded-knowledge/ocr-contract.js';
import { createKnowledgeAuthorizationServer } from './managed-work.js';
import { managedEmbeddingCatalogEntry } from './managed-embedding-catalog.js';

const PADDLE_OCR_STORE_HOSTS = [
  'paddleocr-store.bj.bcebos.com',
  'paddleocr-store-1.bj.bcebos.com',
  'paddleocr-store-2.bj.bcebos.com',
  'paddleocr-store-3.bj.bcebos.com',
  'paddleocr-store-4.bj.bcebos.com',
  'paddleocr-store-5.bj.bcebos.com',
  'paddleocr-store-6.bj.bcebos.com',
  'paddleocr-store-7.bj.bcebos.com',
  'paddleocr-store-8.bj.bcebos.com',
  'paddleocr-store-9.bj.bcebos.com',
  'paddleocr-store-10.bj.bcebos.com',
];

const DEFAULT_BACKEND_PORT = 17_808;
const STABILITY_MS = 1_500;
const INGEST_PUMP_MS = 2_000;
const MANAGED_BY = 'conversation-memory';
const managedIdentitySchema = z.object({
  projectId: z.string().min(1).max(200).regex(/^[a-z\d][a-z\d._:-]*$/i),
  id: z.string().min(1).max(200).regex(/^[a-z\d][a-z\d._:-]*$/i),
});
const managedDocumentSchema = managedIdentitySchema.extend({
  title: z.string().trim().min(1).max(500),
  markdown: z.string().min(1).max(2_000_000),
});
const knowledgeBaseDerivationPoliciesSchema = z.array(z.object({
  id: z.string(),
  indexing_strategy: z.object({
    wiki_enabled: z.boolean().optional(),
    graph_enabled: z.boolean().optional(),
  }).optional().catch(undefined),
}));
const hashText = (value) => crypto.createHash('sha256').update(value).digest('hex');
const isWithin = (parent, candidate) => {
  const relative = path.relative(parent, candidate);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

const slugify = (value) =>
  value
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'library';

const shortId = () => crypto.randomBytes(3).toString('hex');

export function resolveEmbeddedKnowledgeBinaryPath({ settingsPath = null, env = process.env } = {}) {
  if (env.EMBEDDED_KNOWLEDGE_BIN) return env.EMBEDDED_KNOWLEDGE_BIN;
  if (settingsPath) return settingsPath;
  return null;
}

/**
 * A missing backend is a normal state, not an error: the feature reports
 * `not-installed` and every other part of the app keeps working.
 */
export function createKnowledgeLibraryRuntime({
  dataDir,
  readSettings,
  saveSettings = async () => {},
  resolveBinaryPath,
  resolveModelBinding = async () => null,
  captureAccountKeyOwner,
  productOcrEnabled = () => false,
  requireUnifiedModels = () => false,
  defaultPort = DEFAULT_BACKEND_PORT,
  fetchImpl = fetch,
  spawnImpl,
  fsPromises: fsImpl = fsPromises,
  schedule = setTimeout,
  cancelSchedule = clearTimeout,
  onChanged = () => {},
  now = () => Date.now(),
  log = console,
} = {}) {
  if (!dataDir) throw new Error('knowledge library runtime requires a data dir');
  if (!z.function().safeParse(readSettings).success) throw new Error('knowledge library runtime requires readSettings');

  const store = createKnowledgeLibraryStore({ dataDir, fsPromises: fsImpl, log });
  const managedRoot = path.join(store.directory, 'managed');
  const backendDir = path.join(dataDir, 'embedded-knowledge');
  const secretsFile = path.join(backendDir, 'secrets.json');

  let settings = {};
  let enabled = false;
  let keyConnected = false;
  let memoryDemand = false;
  let supported = false;
  let provisionError = null;
  let startError = null;
  let supervisor = null;
  let supervisorEnv = null;
  let client = null;
  let ingest = null;
  let search = null;
  let watcher = null;
  let pumpTimer = null;
  let pumpBusy = false;
  let pumpFailureCount = 0;
  const pendingRetryTimers = new Set();
  let started = false;
  let initializationComplete = false;
  let lifecycleEpoch = 0;
  let startQueue = Promise.resolve();
  let shuttingDown = false;
  let consumerQueue = Promise.resolve();
  let accountKeyOcr = null;
  const resolveAccountKeyOcr = captureAccountKeyOwner ? async (binding) => {
    accountKeyOcr ??= createAccountKeyOcrBroker({ resolveBinding: resolveModelBinding, captureOwner: captureAccountKeyOwner, fetchImpl });
    return accountKeyOcr.materialize(binding);
  } : undefined;
  let managedWork = null;
  let managedContext = null;
  let managedCallback = null;
  let managedLane = false;
  let wikiState = null;
  let productOcrReader = null;
  const productOcrAvailable = () => productOcrEnabled() && !isEnterpriseMode() && !managedLane && enabled && supervisor?.getState() === 'running' && supervisor.ownsProcess() && provisioned();
  const previews = new Map();

  const notify = (event) => {
    try {
      onChanged(event);
    } catch {
      /* a listener must not fail a request */
    }
  };

  const loadSettings = async () => {
    settings = (await readSettings()) ?? {};
    return settings;
  };

  const knowledgeBaseId = () => settings.embeddedKnowledgeBaseId ?? null;
  const provisioned = () => Boolean(settings.embeddedKnowledgeApiKey && settings.embeddedKnowledgeBaseId);
  const isManaged = (entry) => entry?.managedBy === MANAGED_BY;
  const hasUserLibraries = async () => (await store.readLibraries().catch(() => [])).some((entry) => !isManaged(entry));
  const resolveEffectiveEnabled = async () => {
    const explicit = z.boolean().safeParse(settings.knowledgeLibraryEnabled);
    if (explicit.success) return explicit.data;
    return hasUserLibraries();
  };
  const resolveKeyConnected = async () => {
    if (requireUnifiedModels()) {
      try {
        const binding = await resolveModelBinding('embedding', {
          supportedProtocols: knowledgeBindingProtocols('embedding', Boolean(managedWork)),
        });
        return Boolean(binding);
      } catch {
        return false;
      }
    }
    if (provisioned()) return true;
    if (readLocalDefaults()?.models?.embedding) return true;
    try {
      const binding = await resolveModelBinding('embedding', {
        supportedProtocols: knowledgeBindingProtocols('embedding', Boolean(managedWork)),
      });
      return Boolean(binding);
    } catch {
      return false;
    }
  };
  const assertNativeStorage = async () => {
    if (settings.embeddedKnowledgeManaged === true
      || (await store.readLibraries()).some((entry) => entry.managedBilling)
      || Object.values(await store.readDocuments()).some((entry) => entry.managedBilling)
      || (managedWork && await managedWork.hasStorageAnchor())) {
      throw new ProvisionError('knowledge_work_storage_unavailable', 'Select the managed model for this managed knowledge profile');
    }
  };
  const certifiedManagedBinding = (purpose, binding) => purpose === 'embedding'
    ? Boolean(managedEmbeddingCatalogEntry({ ...binding, purpose }))
    : purpose === 'rerank' && binding?.protocol === 'managed-media' && binding.providerId === 'unihub' && binding.model === 'qwen3-rerank';
  const managedConfiguration = async () => {
    if (!managedWork) throw new ProvisionError('model_configuration_managed_unavailable', 'The managed knowledge runtime is unavailable');
    const bindings = await Promise.all(['embedding', 'rerank'].map((purpose) => resolveModelBinding(purpose)));
    if (!certifiedManagedBinding('embedding', bindings[0]) || bindings[1] && !certifiedManagedBinding('rerank', bindings[1])) {
      throw new ProvisionError('model_configuration_managed_unavailable', 'Select the certified managed knowledge models');
    }
    return bindings.filter(Boolean);
  };
  const readManagedModelConfiguration = async () => {
    assertOwnedManagedWorker();
    const bindings = await managedConfiguration();
    return { status: 'available', models: bindings.map((binding) => ({ purpose: binding.purpose, modelId: `managed-${binding.purpose}`, model: binding.model, baseUrl: '', hasKey: false,
      ...(binding.purpose === 'embedding' ? { dimensions: 1024 } : {}),
    })), unavailablePurposes: ['vision', 'ocr'] };
  };
  const assertOwnedManagedWorker = () => {
    if (!managedLane || supervisor?.getState() !== 'running' || !supervisor.ownsProcess()) {
      throw new ProvisionError('backend_unavailable', 'The owned managed knowledge backend is unavailable');
    }
  };
  const scopedIngestStore = (includes) => ({
    readDocuments: async () => Object.fromEntries(Object.entries(await store.readDocuments()).filter(([, document]) => includes(document))),
    writeDocuments: async (updates) => {
      const documents = await store.readDocuments();
      for (const [id, document] of Object.entries(updates)) documents[id] = document;
      await store.writeDocuments(documents);
    },
  });

  const status = () => {
    const userLibraries = librariesRef.filter((library) => !isManaged(library));
    return {
      supported,
      enabled,
      provisioned: provisioned(),
      keyConnected,
      keyManagedByAccount: Boolean(requireUnifiedModels()),
      backend: {
        state: supervisor?.getState() ?? (supported ? 'stopped' : 'not-installed'),
        port: Number(settings.embeddedKnowledgePort) || defaultPort,
        error: startError ?? supervisor?.getError() ?? null,
        logPath: path.join(backendDir, 'app.log'),
      },
      error: provisionError,
      wiki: managedLane
        ? { supported: false, enabled: false, synthesisModelConfigured: false }
        : (wikiState ?? { supported: true, enabled: null, synthesisModelConfigured: false }),
      stats: {
        libraries: userLibraries.length,
        files: userLibraries.reduce((total, library) => total + (library.stats?.files ?? 0), 0),
        indexable: userLibraries.reduce((total, library) => total + (library.stats?.indexable ?? 0), 0),
        skipped: userLibraries.reduce((total, library) => total + (library.stats?.skipped ?? 0), 0),
      },
    };
  };

  // ── backend ────────────────────────────────────────────────────────────────

  const ensureSecrets = async () => {
    await fsImpl.mkdir(backendDir, { recursive: true });
    try {
      const parsed = JSON.parse(await fsImpl.readFile(secretsFile, 'utf8'));
      if (parsed?.systemAesKey && parsed?.jwtSecret) return parsed;
      if (managedLane) throw new ProvisionError('knowledge_work_storage_unavailable', 'Managed storage secrets are invalid');
    } catch (error) {
      if (managedLane && (error.code !== 'ENOENT' || await managedWork.hasStorageAnchor())) throw new ProvisionError('knowledge_work_storage_unavailable', 'Managed storage secrets are missing or invalid');
    }
    const created = {
      systemAesKey: crypto.randomBytes(16).toString('hex'),
      jwtSecret: crypto.randomBytes(48).toString('base64url'),
    };
    await fsImpl.writeFile(secretsFile, JSON.stringify(created), { mode: 0o600 });
    return created;
  };

  const resolveBackendModelHosts = async () => {
    const modelHosts = new Set();
    for (const purpose of ['embedding', 'rerank', 'vision', 'ocr']) {
      const binding = await resolveModelBinding(purpose, { supportedProtocols: knowledgeBindingProtocols(purpose, false, Boolean(resolveAccountKeyOcr)) });
      if (!binding) continue;
      if (purpose === 'ocr' && binding.protocol === 'openai-compatible' && resolveAccountKeyOcr) {
        modelHosts.add('127.0.0.1');
        continue;
      }
      const hostname = new URL(binding.baseUrl).hostname.replace(/^\[|\]$/g, '');
      // The backend parses this environment value as rules separated by commas.
      // A selected endpoint may authorize only its literal host.
      if (!/^[a-z\d._:-]+$/i.test(hostname)) {
        throw new ProvisionError('model_configuration_invalid_input', 'The selected knowledge endpoint has an invalid hostname');
      }
      modelHosts.add(hostname);
    }
    return modelHosts;
  };

  const buildBackendEnv = async ({ port, binaryPath }) => {
    const secrets = await ensureSecrets();
    const dictionaryDirectory = path.join(path.dirname(binaryPath), 'jieba-dict');
    let dictionaryEnvironment = {};
    try {
      const directory = await fsImpl.stat(dictionaryDirectory);
      if (!directory.isDirectory()) throw Object.assign(new Error('The backend dictionary path is not a directory'), { code: 'backend_dictionary_missing' });
      for (const name of ['jieba.dict.utf8', 'hmm_model.utf8', 'user.dict.utf8', 'idf.utf8', 'stop_words.utf8']) {
        const file = await fsImpl.stat(path.join(dictionaryDirectory, name)).catch(() => null);
        if (!file?.isFile()) throw Object.assign(new Error('The bundled backend dictionary is incomplete'), { code: 'backend_dictionary_missing' });
      }
      dictionaryEnvironment = { JIEBA_DICT_DIR: dictionaryDirectory };
    } catch (error) {
      // A custom backend may keep its own dictionary configuration. A declared
      // adjacent directory must be complete before any child can start.
      if (error.code !== 'ENOENT') throw error;
    }
    if (managedLane) {
      managedCallback = await createKnowledgeAuthorizationServer(managedWork);
      const config = await managedWork.workerConfiguration(managedCallback.url, managedCallback.workerKeyFile);
      return { ...dictionaryEnvironment, GIN_MODE: 'release', LOG_LEVEL: 'warn', SERVER_HOST: '127.0.0.1', SERVER_PORT: String(port), DB_DRIVER: 'sqlite', DB_PATH: path.join(backendDir, 'embedded-knowledge.db'), RETRIEVE_DRIVER: 'sqlite', STORAGE_TYPE: 'local', LOCAL_STORAGE_BASE_DIR: path.join(backendDir, 'files'), LOG_PATH: path.join(backendDir, 'app.log'), SYSTEM_AES_KEY: secrets.systemAesKey, JWT_SECRET: secrets.jwtSecret, NEO4J_ENABLE: 'false', ENABLE_GRAPH_RAG: 'false', CONCURRENCY_POOL_SIZE: '1', AUTO_RECOVER_DIRTY: 'false', SSRF_WHITELIST_EXTRA: '', HOME: backendDir, ...config };
    }
    const modelHosts = requireUnifiedModels()
      ? new Set([
          ...(productOcrEnabled() && !isEnterpriseMode() ? ['127.0.0.1'] : []),
          ...await resolveBackendModelHosts(),
        ])
      : new Set([
          ...(productOcrEnabled() && !isEnterpriseMode() ? ['127.0.0.1'] : []),
          ...(settings.embeddedKnowledgeDeepSeekApiKey ? ['api.deepseek.com'] : []),
          'dashscope.aliyuncs.com',
          'paddleocr.aistudio-app.com',
          ...PADDLE_OCR_STORE_HOSTS,
          ...(readLocalDefaults()?.hosts ?? []),
          ...await resolveBackendModelHosts(),
        ]);
    return {
      ...dictionaryEnvironment,
      GIN_MODE: 'release',
      LOG_LEVEL: 'warn',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(port),
      DB_DRIVER: 'sqlite',
      DB_PATH: path.join(backendDir, 'embedded-knowledge.db'),
      RETRIEVE_DRIVER: 'sqlite',
      STORAGE_TYPE: 'local',
      LOCAL_STORAGE_BASE_DIR: path.join(backendDir, 'files'),
      LOG_PATH: path.join(backendDir, 'app.log'),
      SYSTEM_AES_KEY: secrets.systemAesKey,
      JWT_SECRET: secrets.jwtSecret,
      NEO4J_ENABLE: 'false',
      ENABLE_GRAPH_RAG: 'false',
      CONCURRENCY_POOL_SIZE: '3',
      // Model hosts must be reachable through the backend SSRF guard; on machines
      // with fake-IP DNS the public name resolves into a restricted range.
      SSRF_WHITELIST_EXTRA: [...modelHosts].join(','),
    };
  };

  const createBackendClient = ({ sessionToken } = {}) =>
    createEmbeddedKnowledgeClient({
      baseUrl: `http://127.0.0.1:${Number(settings.embeddedKnowledgePort) || defaultPort}`,
      apiKey: sessionToken ? null : settings.embeddedKnowledgeApiKey ?? null,
      tenantId: settings.embeddedKnowledgeTenantId ?? null,
      sessionToken: sessionToken ?? null,
      fetchImpl: async (...args) => {
        if (managedLane) assertOwnedManagedWorker();
        else await assertNativeStorage();
        const response = await fetchImpl(...args);
        if (managedLane) assertOwnedManagedWorker();
        return response;
      },
    });

  const modelBindings = createKnowledgeModelBindings({
    createClient: createBackendClient,
    getState: () => ({
      email: settings.embeddedKnowledgeLocalEmail,
      password: settings.embeddedKnowledgeLocalPassword,
      knowledgeBaseId: knowledgeBaseId(),
      backendReady: supervisor?.getState() === 'running',
    }),
    readDocuments: () => store.readDocuments(),
    resolveModelBinding,
    resolveAccountKeyOcr,
  });

  const refreshBackendModelHosts = async () => {
    const requestedHosts = await resolveBackendModelHosts();
    if (!supervisor || !supervisorEnv) return;
    const environmentHosts = new Set(supervisorEnv.SSRF_WHITELIST_EXTRA.split(','));
    if (![...requestedHosts].some((hostname) => !environmentHosts.has(hostname))) return;
    const previousEnv = supervisorEnv;
    supervisorEnv = { ...previousEnv, SSRF_WHITELIST_EXTRA: [...new Set([...environmentHosts, ...requestedHosts])].join(',') };
    try {
      const state = await supervisor.restartOwned();
      if (state === null) {
        throw new ProvisionError('model_configuration_knowledge_restart_required', 'Restart the adopted knowledge backend from its original owner to apply the selected model host');
      }
      if (state !== 'running') {
        throw new ProvisionError('model_configuration_knowledge_not_ready', 'The knowledge backend did not restart with the selected model host');
      }
    } catch (error) {
      supervisorEnv = previousEnv;
      throw error;
    }
    adminClient = null;
    adminClientPromise = null;
    modelBindings.reset();
  };

  // Managed knowledge calls lack a verified payer, durable operation identity,
  // and per-operation spending confirmation. Keep them closed at the consumer
  // boundary, including automatic scans, until those contracts are wired.
  const assertUnmanagedModels = async () => {
    await assertNativeStorage();
    for (const purpose of ['embedding', 'rerank', 'vision', 'ocr']) {
      const binding = await resolveModelBinding(purpose);
      if (binding?.protocol === 'managed-media') {
        throw new ProvisionError('model_configuration_managed_unavailable', 'Managed knowledge models are not available until billing authorization is established');
      }
    }
  };

  const syncConfiguredModels = async () => {
    try {
      if (managedLane) {
        assertOwnedManagedWorker();
        await managedConfiguration();
        if (provisionError?.startsWith('model_configuration_')) provisionError = null;
        return;
      }
      await assertUnmanagedModels();
      await refreshBackendModelHosts();
      await modelBindings.syncModelBindings();
      wikiState = null;
      if (provisionError?.startsWith('model_configuration_') || provisionError === 'account_key_consumer_owner_unavailable') provisionError = null;
    } catch (error) {
      if (error.code === 'backend_error' && supervisor && !supervisor.ownsProcess()) {
        error = new ProvisionError(error.code, 'The adopted knowledge backend rejected model configuration; check its original owner environment and backend logs', { cause: error });
      }
      provisionError = error.code || 'model_configuration_knowledge_not_ready';
      notify({ type: 'status' });
      throw error;
    }
  };

  const consumeBackend = (consume, { allowMemory = false } = {}) => {
    const operation = consumerQueue.then(async () => {
      if (!started) {
        await loadSettings();
        enabled = await resolveEffectiveEnabled();
      }
      if (!enabled && !allowMemory) throw new ProvisionError('knowledge_library_disabled', 'The document library is disabled');
      return consume();
    });
    consumerQueue = operation.catch(() => {});
    return operation;
  };

  const withConfiguredModels = (consume = async () => {}) =>
    consumeBackend(async () => {
      await syncConfiguredModels();
      return consume();
    });

  // Recheck only configuration while managed access is blocked. No file scan
  // or backend call runs until the ordinary consumer gate succeeds again.
  const scheduleManagedRecovery = (queue) => {
    if (!queue || queue !== ingest || !started || pumpTimer) return;
    pumpTimer = schedule(() => {
      pumpTimer = null;
      void assertUnmanagedModels().then(() => {
        if (started && ingest === queue) startIngestLoop();
      }, () => scheduleManagedRecovery(queue));
    }, INGEST_PUMP_MS);
    pumpTimer?.unref?.();
  };

  const startIngestLoop = () => {
    if (!started || shuttingDown || !enabled || !ingest || pumpTimer || pumpBusy) return;
    pumpBusy = true;
    let managedBlocked = false;
    let passFailed = false;
    const activeQueue = ingest;
    withConfiguredModels(() => activeQueue?.processOnce())
      .catch((error) => {
        passFailed = true;
        managedBlocked = error?.code === 'model_configuration_managed_unavailable';
        log.warn?.('[KnowledgeLibrary] ingest pass failed', error?.message ?? error);
      })
      .finally(async () => {
        const stats = activeQueue && ingest === activeQueue ? await activeQueue.getStats().catch(() => null) : null;
        pumpBusy = false;
        if (!started || shuttingDown || !enabled || ingest !== activeQueue) return;
        const hasWork = Boolean(stats && (stats.queued > 0 || stats.parsing > 0));
        if (managedBlocked && hasWork) {
          pumpFailureCount = 0;
          scheduleManagedRecovery(activeQueue);
        } else if (hasWork) {
          pumpFailureCount = passFailed ? pumpFailureCount + 1 : 0;
          const delayMs = passFailed
            ? Math.min(60_000, INGEST_PUMP_MS * (2 ** Math.min(pumpFailureCount - 1, 5)))
            : INGEST_PUMP_MS;
          pumpTimer = schedule(() => {
            pumpTimer = null;
            startIngestLoop();
          }, delayMs);
          pumpTimer?.unref?.();
        } else {
          pumpFailureCount = 0;
        }
        notify({ type: 'progress' });
      });
  };

  const startWatching = async () => {
    const libraries = await store.readLibraries();
    librariesRef = libraries;
    for (const library of libraries) {
      if (library.enabled === false || isManaged(library) || library.managedBilling) continue;
      watcher.watch(library.root);
    }
  };

  const stopDocumentActivity = () => {
    if (pumpTimer) cancelSchedule(pumpTimer);
    pumpTimer = null;
    pumpFailureCount = 0;
    for (const timer of pendingRetryTimers) cancelSchedule(timer);
    pendingRetryTimers.clear();
    watcher?.stop();
    watcher = null;
    ingest = null;
    search = null;
  };

  const startDocumentActivity = async () => {
    if (managedLane || !enabled || !client || ingest) return;
    watcher = createLibraryWatcher({
      schedule,
      cancelSchedule,
      now,
      onDirty: (root) => {
        const library = librariesRef.find((entry) => entry.root === root);
        if (library) void reconcileLibrary(library).catch((error) => log.warn?.('[KnowledgeLibrary] reconcile failed', error?.message ?? error));
      },
    });
    ingest = createIngestQueue({
      client,
      store: scopedIngestStore((document) => !isManaged(document) && !document.managedBilling),
      getLibraries: async () => (await store.readLibraries()).map((library) => ({ ...library, knowledgeBaseId: knowledgeBaseId() })),
      onDocumentChange: (document) => notify({ type: 'document', documentId: document.id }),
      fsPromises: fsImpl,
      now,
    });
    search = createSearch({ client, store, getKnowledgeBaseId: knowledgeBaseId });
    await startWatching();
    const pendingStats = await ingest.getStats().catch(() => null);
    if (pendingStats && (pendingStats.queued > 0 || pendingStats.parsing > 0)) {
      startIngestLoop();
    }
  };

  const startRuntime = async () => {
    await loadSettings();
    enabled = await resolveEffectiveEnabled();
    const binaryPath = resolveBinaryPath?.({ settingsPath: settings.embeddedKnowledgeBinaryPath ?? null }) ?? null;
    supported = Boolean(binaryPath);
    keyConnected = await resolveKeyConnected();

    if ((!enabled && !memoryDemand) || !supported) {
      await stopInternal();
      notify({ type: 'status' });
      return status();
    }
    const selected = await resolveModelBinding('embedding');
    const nextManagedLane = selected?.protocol === 'managed-media';
    if (nextManagedLane && !managedWork) await assertUnmanagedModels();
    if (nextManagedLane && managedWork) await managedConfiguration();
    if (nextManagedLane && provisioned() && settings.embeddedKnowledgeManaged !== true) throw new ProvisionError('knowledge_work_storage_unavailable', 'Use an isolated managed knowledge profile');
    if (started && nextManagedLane !== managedLane) await stopInternal();
    if (started && initializationComplete) {
      if (enabled) await startDocumentActivity();
      else stopDocumentActivity();
      notify({ type: 'status' });
      return status();
    }
    managedLane = nextManagedLane;
    if (managedLane && !managedWork) await assertUnmanagedModels();
    if (managedLane && provisioned() && settings.embeddedKnowledgeManaged !== true) throw new ProvisionError('knowledge_work_storage_unavailable', 'Use an isolated managed knowledge profile');
    if (!managedLane) await assertUnmanagedModels();

    if (!started) {
      const port = Number(settings.embeddedKnowledgePort) || defaultPort;
      if (managedLane && await managedWork.hasStorageAnchor()) {
        try { await fsImpl.access(path.join(backendDir, 'embedded-knowledge.db')); }
        catch { throw new ProvisionError('knowledge_work_storage_unavailable', 'The managed knowledge database is missing'); }
      }
      supervisorEnv = await buildBackendEnv({ port, binaryPath });
      let backendCwd = path.dirname(binaryPath);
      if (managedLane) {
        backendCwd = path.join(backendDir, 'managed-runtime');
        await fsImpl.mkdir(backendCwd, { recursive: true, mode: 0o700 });
        for (const resource of ['config', 'migrations']) await fsImpl.cp(path.join(path.dirname(binaryPath), resource), path.join(backendCwd, resource), { recursive: true });
      }

      const supervisorOptions = {
        resolveBinaryPath: () => binaryPath,
        buildEnv: () => supervisorEnv,
        managed: managedLane,
        spawnArgs: () => [],
        port,
        dataDir: backendDir,
        // The Lite binary resolves `config/` and `migrations/` from its working
        // directory, so it must not inherit the server's cwd.
        cwd: backendCwd,
        fetchImpl,
        onStateChange: () => notify({ type: 'status' }),
        log,
      };
      if (spawnImpl) supervisorOptions.spawnImpl = spawnImpl;
      supervisor = createEmbeddedKnowledgeSupervisor(supervisorOptions);

      started = true;
    }
    const epoch = lifecycleEpoch;
    if (shuttingDown || epoch !== lifecycleEpoch || !supervisor) return status();
    await supervisor.start();
    if (shuttingDown || epoch !== lifecycleEpoch || !supervisor) return status();
    if (supervisor.getState() !== 'running') {
      notify({ type: 'status' });
      return status();
    }

    if (managedLane) {
      assertOwnedManagedWorker();
      if (!provisioned()) await provisionManagedBackend();
      assertOwnedManagedWorker();
      client = createBackendClient();
      initializationComplete = true;
      notify({ type: 'status' });
      return status();
    }

    // A local WeKnora Lite installation supplies working model credentials, so
    // a fresh backend can provision itself without asking the user for a key,
    // and an already-provisioned one picks up extended defaults once. Without
    // that installation the model-key prompt stays in charge.
    const configuredEmbedding = await resolveModelBinding('embedding', { supportedProtocols: knowledgeBindingProtocols('embedding') });
    const localEmbedding = requireUnifiedModels() ? null : readLocalDefaults()?.models?.embedding;
    const staleDefaults = (settings.embeddedKnowledgeDefaultsVersion ?? 0) < DEFAULTS_VERSION;
    if ((!provisioned() || staleDefaults) && (configuredEmbedding || localEmbedding)) {
      await provisionBackend(null).catch((error) => {
        if (error?.code === 'account_key_consumer_owner_unavailable') provisionError = error.code;
        log.warn?.('[KnowledgeLibrary] automatic provisioning skipped', error?.message ?? error);
      });
      if (shuttingDown || epoch !== lifecycleEpoch || !supervisor) return status();
      keyConnected = await resolveKeyConnected();
    }

    if (!provisioned() || shuttingDown || epoch !== lifecycleEpoch || !supervisor) {
      notify({ type: 'status' });
      return status();
    }

    client = createBackendClient();
    await syncConfiguredModels();
    if (shuttingDown || epoch !== lifecycleEpoch || !supervisor) return status();
    if ((settings.embeddedKnowledgeDefaultsVersion ?? 0) < DEFAULTS_VERSION
      && settings.embeddedKnowledgeLocalEmail && settings.embeddedKnowledgeLocalPassword) {
      await applyWikiStateUpdate(true)
        .then(async () => {
          await saveSettings({ embeddedKnowledgeDefaultsVersion: DEFAULTS_VERSION });
          settings.embeddedKnowledgeDefaultsVersion = DEFAULTS_VERSION;
        })
        .catch((error) => {
          log.warn?.('[KnowledgeLibrary] automatic wiki default migration skipped', error?.message ?? error);
        });
    } else if (settings.embeddedKnowledgeLocalEmail && settings.embeddedKnowledgeLocalPassword) {
      await readNativeWikiState();
    }
    initializationComplete = true;
    if (enabled) await startDocumentActivity();
    notify({ type: 'status' });
    return status();
  };

  const start = () => {
    // Initialization includes local model creation. Serialize it while letting
    // each caller re-read settings once the previous start has settled.
    const operation = startQueue.then(async () => {
      if (shuttingDown) return status();
      startError = null;
      try {
        return await startRuntime();
      } catch (error) {
        startError = error?.code ?? 'backend_start_failed';
        if (!supervisor?.ownsProcess()) { await managedCallback?.close(); managedCallback = null; }
        notify({ type: 'status' });
        throw error;
      }
    });
    startQueue = operation.catch(() => {});
    return operation;
  };

  const stopInternal = async () => {
    lifecycleEpoch += 1;
    started = false;
    initializationComplete = false;
    startError = null;
    wikiState = null;
    adminClient = null;
    adminClientPromise = null;
    modelBindings.reset();
    stopDocumentActivity();
    client = null;
    const activeSupervisor = supervisor;
    const activeCallback = managedCallback;
    const activeProductOcr = productOcrReader;
    const activeAccountOcr = accountKeyOcr;
    supervisor = null;
    supervisorEnv = null;
    managedCallback = null;
    productOcrReader = null;
    accountKeyOcr = null;
    if (activeSupervisor) await activeSupervisor.stop().catch(() => {});
    await activeCallback?.close();
    await activeProductOcr?.close();
    await activeAccountOcr?.close();
  };

  const stop = () => {
    const operation = startQueue.then(() => stopInternal());
    startQueue = operation.catch(() => {});
    return operation;
  };

  // ── libraries ──────────────────────────────────────────────────────────────

  let librariesRef = [];

  const readLibraries = async () => {
    librariesRef = await store.readLibraries();
    return librariesRef;
  };

  const validateRoot = async (root) => {
    const parsedRoot = z.string().safeParse(root);
    if (!parsedRoot.success || !path.isAbsolute(parsedRoot.data)) return { error: 'path_not_absolute' };
    let stat;
    try {
      stat = await fsImpl.stat(root);
    } catch {
      return { error: 'path_missing' };
    }
    if (!stat.isDirectory()) return { error: 'path_not_directory' };
    try {
      await fsImpl.access(root, fs.constants.R_OK);
    } catch {
      return { error: 'path_unreadable' };
    }
    return { root };
  };

  const managedPathsForRoot = async (root) => {
    const canonicalRoot = await fsImpl.realpath(root);
    let canonicalManaged = path.resolve(managedRoot);
    try {
      canonicalManaged = await fsImpl.realpath(managedRoot);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    return { canonicalRoot, canonicalManaged };
  };

  const ordinaryFiles = async (root, onUnreadable) => {
    const { canonicalRoot, canonicalManaged } = await managedPathsForRoot(root);
    if (isWithin(canonicalManaged, canonicalRoot)) return [];
    return (await walkLibrary(root, { fsPromises: fsImpl, onUnreadable }))
      .filter((file) => !isWithin(canonicalManaged, path.join(canonicalRoot, file.relPath)));
  };

  /**
   * What adding this folder would do, without touching the ledger. The panel
   * asks before the first indexing run because that run costs a remote call
   * per file.
   */
  const freezeManagedFiles = async (root, files) => {
    const selected = files.filter((file) => shouldIndex(file.relPath, { size: file.size }).ok);
    if (selected.length !== 1 || !selected[0].relPath.endsWith('.txt') || selected[0].size > 300) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed indexing accepts one TXT file up to 300 bytes');
    const file = selected[0]; const realRoot = await fsImpl.realpath(root); const absolute = path.join(realRoot, file.relPath);
    const info = await fsImpl.lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink() || await fsImpl.realpath(absolute) !== absolute) throw new ProvisionError('knowledge_work_document_invalid', 'The selected file must be a regular TXT file');
    const bytes = await fsImpl.readFile(absolute);
    if (bytes.length > 300) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed indexing accepts one TXT file up to 300 bytes');
    return [{ relPath: file.relPath, size: bytes.length, sha256: hashText(bytes) }];
  };
  const requireManagedOwner = async (entry, execution) => {
    if (!managedWork || !execution?.identity) throw new ProvisionError('knowledge_work_auth_required', 'Sign in to use the managed index');
    const captured = await managedWork.captureScope(execution.identity, execution.context);
    if (entry.namespace !== captured.namespace || entry.projectId !== captured.scope.projectId || entry.spaceId !== captured.scope.spaceId) throw new ProvisionError('knowledge_work_scope_required', 'Select the project that owns this index');
    return captured;
  };
  const recoverManagedDocument = async (document, execution) => {
    assertOwnedManagedWorker();
    if (!managedWork || !client || !execution?.identity || !document.managedWorkId) throw new ProvisionError('knowledge_work_auth_required', 'Sign in to use the managed index');
    await requireManagedOwner(document, execution);
    const request = (purpose) => managedWork.workerRequest(execution.identity, document.managedWorkId, purpose, execution.context);
    try {
      const storageRequest = await request('storage');
      const storage = await managedWork.acceptResponse(document.managedWorkId, storageRequest, await client.managedRequest(storageRequest));
      const discoverRequest = await request('discover');
      const completion = await managedWork.acceptResponse(document.managedWorkId, discoverRequest, await client.managedRequest(discoverRequest));
      const useRequest = await request('use');
      await managedWork.acceptResponse(document.managedWorkId, useRequest, await client.managedRequest(useRequest));
      return { completion, storage };
    } finally { assertOwnedManagedWorker(); }
  };
  const addManagedLibrary = async (root, execution) => {
    if (!managedWork) await assertUnmanagedModels();
    if (!execution?.confirmed || !execution.previewId || !execution.intentId) throw new ProvisionError('knowledge_work_confirmation_required', 'Preview and confirm this file before indexing');
    const preview = previews.get(execution.previewId);
    if (!preview || preview.expiresAt <= now() || preview.root !== root || preview.execution.identity.type !== execution.identity?.type || preview.execution.identity.token !== execution.identity?.token) throw new ProvisionError('knowledge_work_confirmation_required', 'Preview and confirm this file again');
    const captured = await managedWork.captureScope(execution.identity, execution.context);
    const scope = captured.scope;
    if (captured.namespace !== preview.namespace || captured.actor.authSession !== preview.actor.authSession) throw new ProvisionError('knowledge_work_auth_changed', 'Sign in and confirm the file again');
    if (JSON.stringify(scope) !== JSON.stringify(preview.scope)) throw new ProvisionError('knowledge_work_scope_required', 'The selected project changed');
    const manifest = await freezeManagedFiles(root, await ordinaryFiles(root));
    if (JSON.stringify(manifest) !== JSON.stringify(preview.manifest)) throw new ProvisionError('knowledge_work_document_changed', 'The selected file changed; preview it again');
    if (!started || !managedLane) await start();
    if (!client || !managedLane || !supervisor?.ownsProcess()) throw new ProvisionError('backend_unavailable', 'The owned managed knowledge backend is unavailable');
    const identifiers = await managedWork.documentIdentity(execution.identity, execution.context, root, manifest[0].relPath);
    const libraries = await store.readLibraries();
    let library = libraries.find((entry) => entry.root === root && entry.namespace === captured.namespace);
    if (library && (!library.managedBilling || library.namespace !== captured.namespace || library.projectId !== scope.projectId || library.spaceId !== scope.spaceId)) throw new ProvisionError('knowledge_work_scope_required', 'This folder belongs to another indexing configuration');
    if (!library) {
      library = { id: identifiers.libraryId, root, name: path.basename(root), slug: `${slugify(path.basename(root))}-${shortId()}`, enabled: true, createdAt: now(), managedBilling: true, namespace: captured.namespace, projectId: scope.projectId, spaceId: scope.spaceId };
      libraries.push(library); await store.writeLibraries(libraries); librariesRef = libraries;
    }
    const documents = await store.readDocuments(); const frozen = manifest[0];
    let document = Object.values(documents).find((entry) => entry.libraryId === library.id && entry.relPath === frozen.relPath);
    let intentId = execution.intentId;
    if (document?.managedWorkId) {
      const prior = await managedWork.revisionState(execution.identity, document.managedWorkId, execution.context);
      if (document.sha256 === frozen.sha256 && (prior.pending || prior.committed)) {
        const recovered = await recoverManagedDocument(document, execution);
        document.state = 'ready'; document.knowledgeId = recovered.completion.scope.binding.knowledge_id;
        await store.writeDocuments(documents); return { library };
      }
      if (!prior.committed) {
        if (prior.pending || document.sha256 !== frozen.sha256 || !document.managedIntentId) throw new ProvisionError('knowledge_work_outcome_unknown', 'The previous indexing result is unresolved');
        intentId = document.managedIntentId;
      } else {
        document.state = 'pending'; document.knowledgeId = null;
        await store.writeDocuments(documents);
      }
    }
    if (!document) {
      document = { id: identifiers.documentId, libraryId: library.id, relPath: frozen.relPath, absPath: path.join(root, frozen.relPath), size: frozen.size, sha256: frozen.sha256, state: 'pending', attempts: 0, managedBilling: true, namespace: captured.namespace, projectId: scope.projectId, spaceId: scope.spaceId };
      documents[document.id] = document; await store.writeDocuments(documents);
    }
    const prepared = await managedWork.prepare(execution.identity, document.id, intentId, execution.context, frozen.sha256);
    document.managedWorkId = prepared.workId; document.managedIntentId = intentId; document.sha256 = frozen.sha256; document.size = frozen.size; document.state = 'parsing'; await store.writeDocuments(documents);
    try {
      const storageRequest = await managedWork.workerRequest(execution.identity, prepared.workId, 'storage', execution.context);
      await managedWork.acceptResponse(prepared.workId, storageRequest, await client.managedRequest(storageRequest));
      const ingestRequest = await managedWork.workerRequest(execution.identity, prepared.workId, 'ingest', execution.context);
      await client.managedRequest(ingestRequest);
      // Reference ingestion queues asynchronous work. Only later authenticated
      // completion discovery may promote this existing revision to ready.
      await assertOwnedManagedWorker();
      await requireManagedOwner(document, execution);
      delete document.lastError;
    } catch (error) {
      document.state = 'pending'; document.lastError = { code: error.code ?? 'knowledge_work_outcome_unknown' };
      await store.writeDocuments(documents); notify({ type: 'documents' }); throw error;
    }
    await store.writeDocuments(documents); notify({ type: 'documents' }); return { library };
  };
  const searchManagedLibrary = async (input) => {
    if (!managedWork) await assertUnmanagedModels();
    if (!input.execution?.identity || !input.execution.intentId) throw new ProvisionError('knowledge_work_confirmation_required', 'Submit a search to use the managed index');
    const captured = await managedWork.captureScope(input.execution.identity, input.execution.context); const scope = captured.scope;
    const libraries = new Map((await store.readLibraries()).map((entry) => [entry.id, entry]));
    const documents = Object.values(await store.readDocuments()).filter((entry) => entry.managedBilling && entry.namespace === captured.namespace && libraries.get(entry.libraryId)?.enabled !== false && entry.projectId === scope.projectId && entry.spaceId === scope.spaceId && (!input.libraryId || input.libraryId === entry.libraryId) && entry.managedWorkId);
    if (!documents.length) return { query: input.query, documents: [], passages: [] };
    if (documents.length !== 1) throw new ProvisionError('knowledge_work_plan_unsupported', 'Select one managed document to search');
    const document = documents[0];
    const recovered = await recoverManagedDocument(document, input.execution);
    const prepared = await managedWork.prepareSearch(input.execution.identity, document.managedWorkId, input.query.trim(), input.execution.intentId, input.execution.context);
    const request = await managedWork.workerRequest(input.execution.identity, prepared.workId, 'search', input.execution.context);
    let raw;
    try { raw = await client.managedRequest(request); }
    catch (error) {
      if (!(error instanceof EmbeddedKnowledgeError) || error.code !== 'timeout') throw error;
      await assertOwnedManagedWorker();
      await requireManagedOwner(document, input.execution);
      throw new ProvisionError('knowledge_work_outcome_pending', 'The search is pending; continue the same search to recover its result');
    }
    const result = await managedWork.acceptSearchResponse(prepared.workId, request, raw, recovered.storage.worker_boot_id);
    await recoverManagedDocument(document, input.execution);
    const hits = z.array(z.object({ knowledge_id: z.literal(recovered.completion.scope.binding.knowledge_id), content: z.string(), score: z.number().finite(), chunk_index: z.number().optional(), start_at: z.number().optional(), end_at: z.number().optional() }).passthrough()).parse(result.Results);
    const base = { documentId: document.id, title: path.basename(document.relPath), path: document.absPath, relPath: document.relPath, libraryId: document.libraryId };
    return { query: input.query, documents: [], passages: hits.slice(0, input.limit ?? 8).map((hit) => ({ ...base, content: hit.content.slice(0, 1200), score: hit.score, chunkIndex: hit.chunk_index ?? 0, startAt: hit.start_at ?? 0, endAt: hit.end_at ?? 0 })) };
  };
  const provisionManagedBackend = async () => {
    const save = async (patch) => { await saveSettings(patch); Object.assign(settings, patch); };
    const newPassword = () => `${crypto.randomBytes(18).toString('base64url')}Aa1!`;
    const hasNoLedgerFiles = async () => {
      for (const name of ['libraries.json', 'documents.json']) {
        try { await fsImpl.lstat(path.join(store.directory, name)); return false; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      return true;
    };
    if (!settings.embeddedKnowledgeLocalEmail || !settings.embeddedKnowledgeLocalPassword) await save({ embeddedKnowledgeLocalEmail: `superwagie-${crypto.randomUUID()}@local.superwagie`, embeddedKnowledgeLocalPassword: newPassword() });
    const anonymous = createBackendClient(); let session;
    try { session = await anonymous.login(settings.embeddedKnowledgeLocalEmail, settings.embeddedKnowledgeLocalPassword); }
    catch (error) {
      if (error.code !== 'unauthorized') throw error;
      // The previous managed generator exceeded A4's 32-character registration
      // limit. Keep any authenticated account and all partially provisioned stores.
      if (/^superwagie-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@local\.superwagie$/.test(settings.embeddedKnowledgeLocalEmail)
        && /^[A-Za-z0-9_-]{32}Aa1!$/.test(settings.embeddedKnowledgeLocalPassword)
        && settings.embeddedKnowledgeTenantId == null && settings.embeddedKnowledgeBaseId == null && settings.embeddedKnowledgeApiKey == null
        && settings.embeddedKnowledgeManaged !== true && settings.embeddedKnowledgeDefaultsVersion == null
        && !(await managedWork.hasStorageAnchor()) && await hasNoLedgerFiles()) {
        assertOwnedManagedWorker();
        await save({ embeddedKnowledgeLocalPassword: newPassword() });
      }
      await anonymous.register({ email: settings.embeddedKnowledgeLocalEmail, password: settings.embeddedKnowledgeLocalPassword, username: `SuperWagie-${crypto.randomUUID().slice(0, 8)}` });
      session = await anonymous.login(settings.embeddedKnowledgeLocalEmail, settings.embeddedKnowledgeLocalPassword);
    }
    const admin = createBackendClient({ sessionToken: session.token }); const tenant = session.user?.tenant_id;
    if (!tenant) throw new ProvisionError('provision_account_failed', 'The backend returned no tenant');
    // The managed worker replaces all model IO with host callbacks. This record
    // is dimension metadata only and contains no provider credential or fallback.
    let model = (await admin.listModels()).find((entry) => entry.name === 'text-embedding-v4' && entry.type === 'Embedding');
    if (!model) model = await admin.createModel({ name: 'text-embedding-v4', type: 'Embedding', source: 'remote', parameters: { base_url: '', api_key: '', embedding_parameters: { dimension: 1024 } } });
    let kb = (await admin.listKnowledgeBases()).find((entry) => entry.name === 'SuperWagie managed knowledge');
    if (!kb) kb = await admin.createKnowledgeBase({ name: 'SuperWagie managed knowledge', embeddingModelId: model.id });
    await admin.updateKnowledgeBase(kb.id, { name: 'SuperWagie managed knowledge', description: '', config: { chunking_config: { chunk_size: 512, chunk_overlap: 0, separators: ['\n\n'], parser_engine_rules: [{ file_types: ['txt'], engine: 'simple' }] }, indexing_strategy: { vector_enabled: true, keyword_enabled: true, wiki_enabled: false, graph_enabled: false } }, vlm_config: { enabled: false } });
    const api = await admin.createApiKey(tenant, { name: 'superwagie-managed-runtime', capabilities: ['retrieve', 'ingest'], knowledgeBaseIds: [kb.id] });
    if (!api.apiKey) throw new ProvisionError('provision_key_failed', 'The backend returned no API key');
    assertOwnedManagedWorker();
    await save({ embeddedKnowledgeTenantId: tenant, embeddedKnowledgeBaseId: kb.id, embeddedKnowledgeApiKey: api.apiKey, embeddedKnowledgeManaged: true });
  };

  const previewLibrary = async (root, execution) => {
    const validated = await validateRoot(root);
    if (validated.error) return { error: validated.error };
    let files;
    try {
      files = await ordinaryFiles(validated.root);
    } catch {
      return { error: 'path_unreadable' };
    }
    const summary = summarizeLibrary(files);
    if ((await resolveModelBinding('embedding'))?.protocol !== 'managed-media') return summary;
    if (!managedContext || !execution?.identity) throw new ProvisionError('knowledge_work_auth_required', 'Sign in to confirm managed indexing');
    const captured = await managedWork.captureScope(execution.identity, execution.context);
    const scope = captured.scope;
    const manifest = await freezeManagedFiles(root, files);
    const previewId = crypto.randomUUID();
    if (previews.size >= 128) previews.delete(previews.keys().next().value);
    previews.set(previewId, { root, scope, namespace: captured.namespace, actor: captured.actor, manifest, execution, expiresAt: now() + 600_000 });
    return { ...summary, previewId };
  };

  const addLibrary = async (root, execution) => {
    if ((await resolveModelBinding('embedding'))?.protocol === 'managed-media') return addManagedLibrary(root, execution);
    await assertUnmanagedModels();
    if (!provisioned()) throw new ProvisionError('not_provisioned', 'The knowledge backend is not ready');
    const validated = await validateRoot(root);
    if (validated.error) return { error: validated.error };
    const { canonicalRoot, canonicalManaged } = await managedPathsForRoot(validated.root);
    if (isWithin(canonicalManaged, canonicalRoot)) return { error: 'managed_path' };

    const normalizedRoot = path.resolve(validated.root);
    const libraries = await store.readLibraries();
    const sameRoot = async (entry) => {
      if (path.resolve(entry.root) === normalizedRoot) return true;
      try {
        return (await fsImpl.realpath(entry.root)) === canonicalRoot;
      } catch {
        return false;
      }
    };
    for (const existingLibrary of libraries) {
      if (await sameRoot(existingLibrary)) return { error: 'already_added' };
    }

    const base = path.basename(normalizedRoot);
    const library = {
      id: crypto.randomUUID(),
      root: normalizedRoot,
      name: base,
      slug: `${slugify(base)}-${shortId()}`,
      enabled: true,
      createdAt: now(),
      lastScanAt: null,
    };
    libraries.push(library);
    await store.writeLibraries(libraries);
    librariesRef = libraries;
    watcher?.watch(library.root);
    notify({ type: 'libraries' });
    await reconcileLibraryOnce(library);
    return { library };
  };

  const removeLibrary = async (id, { deleteRemote = false, execution } = {}) => {
    const libraries = await store.readLibraries();
    const library = libraries.find((entry) => entry.id === id);
    if (!library || isManaged(library)) return { error: 'not_found' };
    if (library.managedBilling) await requireManagedOwner(library, execution);

    const documents = await store.readDocuments();
    const owned = Object.values(documents).filter((document) => document.libraryId === id);
    for (const document of owned) if (document.managedWorkId && !(await managedWork.revisionState(execution.identity, document.managedWorkId, execution.context)).committed) throw new ProvisionError('knowledge_work_outcome_unknown', 'The previous indexing result is unresolved');
    if (deleteRemote && client) {
      for (const document of owned) {
        if (!document.knowledgeId) continue;
        await client.deleteKnowledge(document.knowledgeId).catch(() => {});
      }
    }
    for (const document of owned) delete documents[document.id];
    await store.writeDocuments(documents);

    watcher?.unwatch(library.root);
    const next = libraries.filter((entry) => entry.id !== id);
    await store.writeLibraries(next);
    librariesRef = next;
    notify({ type: 'libraries' });
    return { ok: true };
  };

  const setLibraryEnabled = async (id, nextEnabled, execution) => {
    const libraries = await store.readLibraries();
    const library = libraries.find((entry) => entry.id === id);
    if (!library || isManaged(library)) return { error: 'not_found' };
    if (library.managedBilling) await requireManagedOwner(library, execution);
    if (library.managedBilling) { library.enabled = nextEnabled === true; await store.writeLibraries(libraries); librariesRef = libraries; return { library }; }
    if (nextEnabled === true) await assertUnmanagedModels();
    library.enabled = nextEnabled === true;
    await store.writeLibraries(libraries);
    librariesRef = libraries;
    if (library.enabled) {
      watcher?.watch(library.root);
      await reconcileLibraryOnce(library);
    } else {
      watcher?.unwatch(library.root);
    }
    notify({ type: 'libraries' });
    return { library };
  };

  const reconcileLibraryOnce = async (library) => {
    await assertUnmanagedModels();
    if (library.enabled === false || isManaged(library) || library.managedBilling) return { scanned: 0 };
    const unreadable = new Set();
    let files;
    try {
      files = await ordinaryFiles(library.root, (relPath) => unreadable.add(relPath));
    } catch (error) {
      log.warn?.('[KnowledgeLibrary] could not read library', library.root, error?.message ?? error);
      return { error: 'path_unreadable' };
    }

    const documents = await store.readDocuments();
    const existing = new Map(
      Object.values(documents)
        .filter((document) => document.libraryId === library.id)
        .map((document) => [document.relPath, document]),
    );
    const seen = new Set();
    const ignored = new Set(Array.isArray(library.ignoredPaths) ? library.ignoredPaths : []);
    let indexableCount = 0;
    let skippedCount = 0;

    for (const file of files) {
      seen.add(file.relPath);
      const rule = shouldIndex(file.relPath, { size: file.size });
      const previous = existing.get(file.relPath);

      // A file removed from the library stays on disk but must not come back
      // on the next scan.
      if (ignored.has(file.relPath)) {
        if (previous) delete documents[previous.id];
        continue;
      }

      if (!rule.ok) {
        // Unsupported and ignored files are not documents. Listing them made
        // the tree a dump of the folder instead of the index, so only the
        // count survives; a record left by an older build is dropped.
        skippedCount += 1;
        if (previous) delete documents[previous.id];
        continue;
      }
      indexableCount += 1;

      const settled = now() - file.mtimeMs > STABILITY_MS;
      if (!previous) {
        const id = crypto.randomUUID();
        documents[id] = {
          id,
          libraryId: library.id,
          relPath: file.relPath,
          absPath: file.absPath,
          size: file.size,
          mtimeMs: file.mtimeMs,
          state: settled ? 'queued' : 'pending',
          attempts: 0,
        };
        continue;
      }

      previous.absPath = file.absPath;
      // A file first seen while it was still being written stays `pending`
      // until a later pass confirms it has settled. Its stat was already
      // recorded then, so the size/mtime comparison below would never fire.
      if (previous.state === 'pending') {
        if (settled) {
          previous.size = file.size;
          previous.mtimeMs = file.mtimeMs;
          previous.state = 'queued';
        }
        continue;
      }
      if (previous.state === 'missing') {
        previous.size = file.size;
        previous.mtimeMs = file.mtimeMs;
        previous.state = settled ? 'queued' : 'pending';
      } else if (previous.size !== file.size || previous.mtimeMs !== file.mtimeMs) {
        previous.size = file.size;
        previous.mtimeMs = file.mtimeMs;
        previous.state = settled ? 'queued' : 'pending';
      }
    }

    for (const [relPath, document] of existing) {
      if (seen.has(relPath)) continue;
      // A skipped subtree says nothing about its previous contents.
      let candidate = relPath;
      while (!unreadable.has(candidate)) {
        const slash = candidate.lastIndexOf('/');
        if (slash < 0) {
          document.state = 'missing';
          break;
        }
        candidate = candidate.slice(0, slash);
      }
    }

    await store.writeDocuments(documents);
    const pending = Object.values(documents).filter((document) => document.libraryId === library.id && document.state === 'pending');
    if (pending.length > 0) {
      let retry;
      retry = schedule(() => {
        pendingRetryTimers.delete(retry);
        const current = librariesRef.find((entry) => entry.id === library.id);
        if (current) void reconcileLibrary(current).catch(() => {});
      }, STABILITY_MS);
      pendingRetryTimers.add(retry);
      retry?.unref?.();
    }

    if (unreadable.size === 0) {
      const stats = { files: files.length, indexable: indexableCount, skipped: skippedCount, scannedAt: now() };
      const nextLibraries = (await store.readLibraries()).map((entry) =>
        entry.id === library.id ? { ...entry, lastScanAt: stats.scannedAt, stats } : entry,
      );
      await store.writeLibraries(nextLibraries);
      librariesRef = nextLibraries;
    }

    startIngestLoop();
    notify({ type: 'documents' });
    return unreadable.size ? { error: 'path_unreadable' } : { scanned: files.length };
  };

  const reconcileLibrary = (library) => consumeBackend(() => {
    // The watcher may have queued this scan behind a pause or a removal.
    const current = librariesRef.find((entry) => entry.id === library.id);
    if (current) return reconcileLibraryOnce(current);
  });

  const rescan = async (libraryId, execution) => {
    if ((await resolveModelBinding('embedding'))?.protocol === 'managed-media') {
      if (!managedWork) await assertUnmanagedModels();
      if (!execution?.identity) throw new ProvisionError('knowledge_work_auth_required', 'Sign in to use the managed index');
      const documents = await visibleDocuments(undefined, execution);
      for (const document of documents.filter((entry) => entry.managedBilling && (!libraryId || entry.libraryId === libraryId))) {
        await requireManagedOwner(document, execution);
        const bytes = await fsImpl.readFile(document.absPath);
        if (hashText(bytes) !== document.sha256) throw new ProvisionError('knowledge_work_rebuild_required', 'Preview and explicitly import the changed file again');
        if (document.managedWorkId && client) await recoverManagedDocument(document, execution);
      }
      return { ok: true };
    }
    await assertUnmanagedModels();
    const libraries = await store.readLibraries();
    const library = libraryId ? libraries.find((entry) => entry.id === libraryId) : null;
    if (libraryId && !library) return { error: 'not_found' };
    const targets = library ? [library] : libraries;
    let failure;
    for (const target of targets) {
      const result = await reconcileLibraryOnce(target);
      if (result.error) failure = result;
    }
    return failure ?? { ok: true };
  };

  const visibleDocuments = async (projectId, execution) => {
    const namespace = execution?.identity && managedWork ? (await managedWork.captureScope(execution.identity, execution.context)).namespace : null;
    const libraries = new Map((await store.readLibraries()).map((library) => [library.id, library]));
    const documents = Object.values(await store.readDocuments()).filter((document) => {
      const library = libraries.get(document.libraryId);
      if (document.managedBilling || library?.managedBilling) return Boolean(namespace) && document.namespace === namespace && library?.namespace === namespace;
      if (!isManaged(document) && !isManaged(library)) return true;
      return Boolean(projectId) && (library?.projectId ?? document.projectId) === projectId && document.state !== 'deleting';
    });
    if (namespace) await managedWork.captureScope(execution.identity, execution.context);
    return documents;
  };

  const listDocuments = async ({ libraryId, projectId, execution, state, limit = 200, offset = 0 } = {}) => {
    if (managedLane && execution?.identity && client) {
      const stored = await store.readDocuments(); let changed = false;
      for (const document of await visibleDocuments(projectId, execution)) {
        if (!document.managedWorkId) continue;
        try {
          const recovered = await recoverManagedDocument(document, execution);
          Object.assign(stored[document.id], { state: 'ready', knowledgeId: recovered.completion.scope.binding.knowledge_id, parseStatus: 'completed' });
          delete stored[document.id].lastError; changed = true;
        } catch (error) {
          if (stored[document.id].state === 'ready') { stored[document.id].state = 'pending'; stored[document.id].lastError = { code: error.code ?? 'knowledge_work_storage_unavailable' }; changed = true; }
        }
      }
      if (changed) await store.writeDocuments(stored);
    }
    const documents = (await visibleDocuments(projectId, execution))
      .filter((document) => (libraryId ? document.libraryId === libraryId : true))
      .filter((document) => (state ? document.state === state : true))
      .sort((left, right) => left.relPath.localeCompare(right.relPath));
    return {
      total: documents.length,
      documents: documents.slice(offset, offset + limit).map((document) => ({
        id: document.id,
        libraryId: document.libraryId,
        relPath: document.relPath,
        absPath: document.absPath,
        size: document.size ?? 0,
        state: document.state,
        parseStatus: document.parseStatus ?? null,
        lastError: document.lastError ?? null,
        ...(productOcrAvailable() && !document.managedBilling && !isManaged(document) && path.extname(document.relPath).toLowerCase() === '.pdf'
          && document.size <= PRODUCT_OCR_MAX_FILE_BYTES && (['ready', 'failed'].includes(document.state) || document.state === 'parsing' && document.productOcrCall) && { productOcr: true }),
      })),
    };
  };

  const retryDocument = async (id, execution) => {
    const documents = await store.readDocuments();
    const document = documents[id];
    if (!document || isManaged(document)) return { error: 'not_found' };
    if (document.managedBilling) await requireManagedOwner(document, execution);
    if (document.managedBilling) {
      await requireManagedOwner(document, execution);
      const recovered = await recoverManagedDocument(document, execution);
      Object.assign(document, { state: 'ready', knowledgeId: recovered.completion.scope.binding.knowledge_id, parseStatus: 'completed' });
      delete document.lastError; await store.writeDocuments(documents); return { ok: true };
    }
    await assertUnmanagedModels();
    // A retry is a fresh index, not a reparse of the same record: a parse can
    // fail because the backend's parser configuration changed, and reparse
    // keeps the task's original engine choice. Dropping the record makes the
    // next pass register the file again with the current configuration.
    if (document.knowledgeId && client) {
      await client.deleteKnowledge(document.knowledgeId).catch(() => {});
    }
    document.knowledgeId = null;
    delete document.productOcrCall;
    document.sha256 = null;
    document.parseStatus = undefined;
    document.state = 'queued';
    document.attempts = 0;
    document.lastError = undefined;
    await store.writeDocuments(documents);
    startIngestLoop();
    return { ok: true };
  };

  const removeDocument = async (id, execution) => {
    const documents = await store.readDocuments();
    const document = documents[id];
    if (!document || isManaged(document)) return { error: 'not_found' };
    if (document.managedBilling) await requireManagedOwner(document, execution);
    if (document.managedWorkId && !(await managedWork.revisionState(execution.identity, document.managedWorkId, execution.context)).committed) throw new ProvisionError('knowledge_work_outcome_unknown', 'The previous indexing result is unresolved');
    if (document.knowledgeId && client) {
      await client.deleteKnowledge(document.knowledgeId).catch(() => {});
    }
    delete documents[id];

    // The source file stays on disk; remember the path so a rescan does not
    // register it again.
    const libraries = await store.readLibraries();
    const library = libraries.find((entry) => entry.id === document.libraryId);
    if (library) {
      const ignored = new Set(Array.isArray(library.ignoredPaths) ? library.ignoredPaths : []);
      ignored.add(document.relPath);
      library.ignoredPaths = [...ignored];
      await store.writeLibraries(libraries);
      librariesRef = libraries;
    }
    await store.writeDocuments(documents);
    notify({ type: 'documents' });
    return { ok: true };
  };

  /**
   * Retry every failed document in one ledger write. Calling the single
   * retry for each one races the ingest pass and the other retries: each is a
   * read-modify-write of the whole map, so the last writer wins and most
   * retries disappear. One write cannot lose them.
   */
  const retryFailed = async () => {
    await assertUnmanagedModels();
    const libraries = await store.readLibraries();
    const enabledLibraries = new Set(libraries.filter((library) => library.enabled !== false).map((library) => library.id));
    const documents = await store.readDocuments();
    let queued = 0;
    for (const document of Object.values(documents)) {
      if (document.state !== 'failed' || isManaged(document) || document.managedBilling) continue;
      if (!enabledLibraries.has(document.libraryId)) continue;
      if (document.knowledgeId && client) {
        await client.deleteKnowledge(document.knowledgeId).catch(() => {});
      }
      document.knowledgeId = null;
      delete document.productOcrCall;
      document.sha256 = null;
      document.parseStatus = undefined;
      document.state = 'queued';
      document.attempts = 0;
      document.lastError = undefined;
      queued += 1;
    }
    if (queued > 0) {
      await store.writeDocuments(documents);
      startIngestLoop();
    }
    return { queued };
  };

  const cleanMissing = async () => {
    const documents = await store.readDocuments();
    const roots = new Map((await store.readLibraries()).map((library) => [library.id, library.root]));
    let removed = 0;
    let failure;
    for (const [id, document] of Object.entries(documents)) {
      if (document.state !== 'missing' || isManaged(document) || document.managedBilling) continue;
      // The file may have returned, or the volume may have gone offline since
      // the scan. Only a confirmed absence under an accessible root is safe.
      try {
        await fsImpl.lstat(document.absPath);
        continue;
      } catch (error) {
        if (error.code !== 'ENOENT' || (await validateRoot(roots.get(document.libraryId))).error) {
          failure = new ProvisionError('path_unreadable', 'Cannot verify a missing document');
          continue;
        }
      }
      if (document.knowledgeId) {
        try {
          if (!client) throw new ProvisionError('backend_unavailable', 'The knowledge backend is unavailable');
          await client.deleteKnowledge(document.knowledgeId);
        } catch (error) {
          if (error.status !== 404) {
            failure = error;
            continue;
          }
        }
      }
      delete documents[id];
      removed += 1;
    }
    if (removed > 0) {
      await store.writeDocuments(documents);
      notify({ type: 'documents' });
    }
    if (failure) throw failure;
    return { removed };
  };

  // ── documents ──────────────────────────────────────────────────────────────

  const readDocument = async (id, projectId, execution) => {
    return (await visibleDocuments(projectId, execution)).find((document) => document.id === id) ?? null;
  };

  const findDocument = async ({ id, path: absPath, projectId, execution } = {}) => {
    const documents = await visibleDocuments(projectId, execution);
    if (id) return documents.find((document) => document.id === id) ?? null;
    if (!absPath) return null;
    return documents.find((document) => document.absPath === absPath) ?? null;
  };

  const readContent = async (id, { maxChars = 100_000, projectId, execution } = {}) => {
    const document = await readDocument(id, projectId, execution);
    if (document?.managedBilling) {
      await recoverManagedDocument(document, execution);
      const bytes = await fsImpl.readFile(document.absPath);
      if (hashText(bytes) !== document.sha256) throw new ProvisionError('knowledge_work_document_changed', 'The indexed file changed');
      await requireManagedOwner(document, execution);
      assertOwnedManagedWorker();
      const text = bytes.toString('utf8');
      return { documentId: document.id, relPath: document.relPath, content: text.slice(0, maxChars), truncated: text.length > maxChars };
    }
    if (!document?.knowledgeId || (isManaged(document) && document.state !== 'ready')) return { error: 'not_indexed' };
    if (!enabled || !client) return { error: 'backend_unavailable' };
    const chunks = await client.listChunks(document.knowledgeId);
    const ordered = (Array.isArray(chunks) ? chunks : []).slice().sort((left, right) => (left.seq_id ?? 0) - (right.seq_id ?? 0));
    const text = ordered.map((chunk) => chunk.content ?? '').join('\n\n');
    return {
      documentId: document.id,
      relPath: document.relPath,
      content: text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[truncated]` : text,
      truncated: text.length > maxChars,
    };
  };

  const getFile = async (id, { projectId, execution } = {}) => {
    const document = await readDocument(id, projectId, execution);
    if (!document) return { error: 'not_found' };
    if (document.managedBilling) {
      const content = await readContent(id, { projectId, execution });
      return { stream: Readable.from([content.content]), fileName: path.basename(document.relPath), contentType: 'text/plain; charset=utf-8' };
    }
    try {
      const stat = await fsImpl.lstat(document.absPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error('not a regular file'), { code: 'EINVAL' });
      const libraries = await store.readLibraries();
      const library = libraries.find((entry) => entry.id === document.libraryId);
      if (!library) throw Object.assign(new Error('library missing'), { code: 'ENOENT' });
      const [realRoot, realTarget] = await Promise.all([
        fsImpl.realpath(library.root),
        fsImpl.realpath(document.absPath),
      ]);
      const relative = path.relative(realRoot, realTarget);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw Object.assign(new Error('path escapes library root'), { code: 'EACCES' });
      }
      await fsImpl.access(realTarget, fs.constants.R_OK);
      return {
        stream: fs.createReadStream(realTarget),
        fileName: path.basename(document.absPath),
      };
    } catch {
      if (!enabled || !document.knowledgeId || !client) return { error: 'not_found' };
      const response = await client.previewKnowledge(document.knowledgeId);
      if (!response.body) return { error: 'backend_unavailable' };
      return {
        stream: Readable.fromWeb(response.body),
        fileName: path.basename(document.relPath),
        contentType: response.headers.get('content-type') ?? undefined,
      };
    }
  };

  // ── wiki, gallery and provisioning ─────────────────────────────────────────

  // Image bytes and wiki file proxies only accept a tenant session, not the
  // scoped runtime API key, so the runtime logs in with the generated local
  // account and keeps that session for these reads.
  let adminClient = null;
  let adminClientPromise = null;
  const getAdminClient = async ({ refresh = false } = {}) => {
    if (refresh) {
      adminClient = null;
      adminClientPromise = null;
    }
    if (adminClient) return adminClient;
    if (!adminClientPromise) {
      adminClientPromise = (async () => {
        const anonymous = createBackendClient();
        const session = await anonymous.login(
          String(settings.embeddedKnowledgeLocalEmail ?? ''),
          String(settings.embeddedKnowledgeLocalPassword ?? ''),
        );
        adminClient = createBackendClient({ sessionToken: session.token });
        return adminClient;
      })().finally(() => {
        adminClientPromise = null;
      });
    }
    return adminClientPromise;
  };

  const listImages = async ({ page = 1, pageSize = 24 } = {}) => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    const payload = await client.listImages({ knowledgeBaseId: knowledgeBaseId(), page, pageSize });
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const documents = Object.values(await store.readDocuments());
    const sourcesByKnowledgeId = new Map(documents
      .filter((document) => document.state === 'ready' && document.knowledgeId)
      .map((document) => [document.knowledgeId, {
        documentId: document.id,
        path: document.absPath,
        relPath: document.relPath,
      }]));
    return {
      images: rows.map((row) => ({
        id: String(row?.id ?? ''),
        source: sourcesByKnowledgeId.get(row?.knowledge_id) ?? null,
        sourceName: String(row?.source_name ?? ''),
        caption: String(row?.caption ?? ''),
        url: String(row?.url ?? ''),
      })),
      total: Number(payload?.total ?? rows.length),
    };
  };

  const readImage = async (url) => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    if (!url.startsWith('resource://')) return { error: 'not_found' };
    let response;
    try {
      const admin = await getAdminClient();
      response = await admin.fetchFile({ knowledgeBaseId: knowledgeBaseId(), filePath: url });
    } catch (error) {
      if (error?.code !== 'unauthorized') throw error;
      const admin = await getAdminClient({ refresh: true });
      response = await admin.fetchFile({ knowledgeBaseId: knowledgeBaseId(), filePath: url });
    }
    if (!response.body) return { error: 'backend_unavailable' };
    return {
      stream: Readable.fromWeb(response.body),
      contentType: response.headers.get('content-type') ?? undefined,
    };
  };

  const pickWikiSynthesisModelId = (base, models) => {
    const list = Array.isArray(models) ? models : [];
    const exists = (id) => Boolean(id && list.some((entry) => entry?.id === id));
    const currentSynthesisId = base?.config?.wiki_config?.synthesis_model_id ?? base?.wiki_config?.synthesis_model_id ?? '';
    if (exists(currentSynthesisId)) return currentSynthesisId;
    const vlmId = base?.vlm_config?.enabled === false ? '' : (base?.vlm_config?.model_id ?? '');
    if (exists(vlmId)) return vlmId;
    const chatModel = list.find((entry) => entry?.type === 'KnowledgeQA' && entry?.id);
    if (chatModel) return chatModel.id;
    const visionModel = list.find((entry) => entry?.type === 'VLLM' && entry?.id);
    if (visionModel) return visionModel.id;
    return null;
  };

  const loginNativeAdmin = async () => {
    const kbId = knowledgeBaseId();
    if (!kbId || !settings.embeddedKnowledgeLocalEmail || !settings.embeddedKnowledgeLocalPassword) {
      throw new ProvisionError('not_provisioned', 'The knowledge backend is not provisioned');
    }
    const session = await createBackendClient().login(
      settings.embeddedKnowledgeLocalEmail,
      settings.embeddedKnowledgeLocalPassword,
    );
    return { kbId, admin: createBackendClient({ sessionToken: session.token }) };
  };

  const readNativeWikiState = async () => {
    if (managedLane) return { supported: false, enabled: false, synthesisModelConfigured: false };
    if (supervisor?.getState() !== 'running' || !provisioned()) return null;
    try {
      const { kbId, admin } = await loginNativeAdmin();
      let models = null;
      const base = await admin.getKnowledgeBase(kbId);
      try {
        const listed = await admin.listModels();
        if (Array.isArray(listed)) models = listed;
      } catch {
        models = null;
      }
      const strategy = base?.config?.indexing_strategy ?? base?.indexing_strategy;
      const wikiConfig = base?.config?.wiki_config ?? base?.wiki_config;
      const parsedWikiFlag = z.boolean().safeParse(strategy?.wiki_enabled);
      const wikiEnabled = parsedWikiFlag.success ? parsedWikiFlag.data : null;
      const configuredId = wikiConfig?.synthesis_model_id || base?.summary_model_id || '';
      const hasModel = Boolean(configuredId && (models === null || models.some((m) => m?.id === configuredId)));
      wikiState = { supported: true, enabled: wikiEnabled, synthesisModelConfigured: hasModel };
      return wikiState;
    } catch {
      return wikiState;
    }
  };

  const applyWikiStateUpdate = async (nextEnabled) => {
    const { kbId, admin } = await loginNativeAdmin();
    const [base, models] = await Promise.all([
      admin.getKnowledgeBase(kbId),
      admin.listModels().catch(() => null),
    ]);
    const existingChunking = base?.config?.chunking_config ?? base?.chunking_config ?? {};
    const existingStrategy = base?.config?.indexing_strategy ?? base?.indexing_strategy ?? {};
    const existingImageProcessing = base?.config?.image_processing_config ?? base?.image_processing_config;
    const parsedWikiConfig = z.looseObject({}).safeParse(base?.config?.wiki_config ?? base?.wiki_config);
    const existingWikiConfig = parsedWikiConfig.success ? parsedWikiConfig.data : null;
    const synthesisModelId = nextEnabled
      ? (models === null
        ? (existingWikiConfig?.synthesis_model_id || base?.summary_model_id || null)
        : pickWikiSynthesisModelId(base, models))
      : (existingWikiConfig?.synthesis_model_id || base?.summary_model_id || null);
    const config = {
      chunking_config: existingChunking,
      indexing_strategy: {
        vector_enabled: existingStrategy.vector_enabled ?? true,
        keyword_enabled: existingStrategy.keyword_enabled ?? true,
        graph_enabled: existingStrategy.graph_enabled ?? false,
        wiki_enabled: nextEnabled,
      },
    };
    if (existingImageProcessing) {
      config.image_processing_config = existingImageProcessing;
    }
    if (nextEnabled && synthesisModelId) {
      config.wiki_config = existingWikiConfig
        ? { ...existingWikiConfig, synthesis_model_id: synthesisModelId }
        : { synthesis_model_id: synthesisModelId };
    } else if (existingWikiConfig) {
      config.wiki_config = existingWikiConfig;
    }
    await admin.updateKnowledgeBase(kbId, {
      name: base?.name || KNOWLEDGE_BASE_NAME,
      description: base?.description ?? '',
      config,
    });
    wikiState = { supported: true, enabled: nextEnabled, synthesisModelConfigured: Boolean(synthesisModelId) };
    return wikiState;
  };

  const backfillWiki = ({ libraryId } = {}) => consumeBackend(async () => {
    const targetLibraryId = z.string().trim().min(1).optional().parse(libraryId);
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not support Wiki');
    if (!provisioned()) throw new ProvisionError('not_provisioned', 'The knowledge backend is not provisioned');
    if (!client || supervisor?.getState() !== 'running') return { error: 'backend_unavailable' };
    await assertUnmanagedModels();
    await syncConfiguredModels();
    const currentWiki = await readNativeWikiState();
    if (!currentWiki || currentWiki.enabled == null) return { error: 'backend_unavailable' };
    if (currentWiki.enabled === false) return { error: 'wiki_disabled' };
    if (!currentWiki.synthesisModelConfigured) return { error: 'wiki_synthesis_model_missing' };
    const libraries = await store.readLibraries();
    const enabledLibraries = new Set(libraries.filter((library) => library.enabled !== false).map((library) => library.id));
    const documents = await store.readDocuments();
    let queued = 0;
    for (const document of Object.values(documents)) {
      if (isManaged(document) || document.managedBilling) continue;
      if (!enabledLibraries.has(document.libraryId)) continue;
      if (targetLibraryId && document.libraryId !== targetLibraryId) continue;
      if (document.state === 'ready' || document.state === 'failed') {
        if (document.state === 'failed' && document.knowledgeId) {
          await client.deleteKnowledge(document.knowledgeId).catch(() => {});
          document.knowledgeId = null;
          delete document.productOcrCall;
        }
        document.sha256 = null;
        document.parseStatus = undefined;
        document.lastError = undefined;
        document.attempts = 0;
        document.state = 'queued';
        queued += 1;
      }
    }
    if (queued > 0) {
      await store.writeDocuments(documents);
      startIngestLoop();
      notify({ type: 'documents' });
    }
    return { queued };
  });

  const setWikiEnabled = (nextEnabled) => consumeBackend(async () => {
    const target = z.boolean().parse(nextEnabled);
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not support Wiki');
    if (!provisioned()) throw new ProvisionError('not_provisioned', 'The knowledge backend is not provisioned');
    if (!client || supervisor?.getState() !== 'running') return { error: 'backend_unavailable' };
    await assertUnmanagedModels();
    await syncConfiguredModels();
    const next = await applyWikiStateUpdate(target);
    notify({ type: 'status' });
    return next;
  });

  const parseWikiSourceRef = (raw) => {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    const pipeIndex = text.indexOf('|');
    if (pipeIndex < 0) return { knowledgeId: text, title: '' };
    const knowledgeId = text.slice(0, pipeIndex).trim();
    const title = text.slice(pipeIndex + 1).trim();
    if (!knowledgeId) return null;
    return { knowledgeId, title };
  };

  const buildLocalWikiSourceIndex = async () => {
    const documents = Object.values(await store.readDocuments());
    return new Map(
      documents
        .filter((document) => document?.knowledgeId && document.absPath && !isManaged(document) && !document.managedBilling && document.state !== 'missing' && document.state !== 'deleting')
        .map((document) => [document.knowledgeId, {
          documentId: document.id,
          path: document.absPath,
          relPath: document.relPath,
          title: String(document.title || '').trim() || path.basename(document.relPath || document.absPath),
        }]),
    );
  };

  const resolveWikiSources = async (sourceRefs, localSources, { hydrateMissingTitles = false } = {}) => {
    if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) return [];
    const entries = [];
    const byId = new Map();
    for (const raw of sourceRefs) {
      const parsed = parseWikiSourceRef(raw);
      if (!parsed) continue;
      const existing = byId.get(parsed.knowledgeId);
      if (existing) {
        if (!existing.rawTitle && parsed.title) existing.rawTitle = parsed.title;
        continue;
      }
      const entry = { knowledgeId: parsed.knowledgeId, rawTitle: parsed.title };
      byId.set(parsed.knowledgeId, entry);
      entries.push(entry);
    }

    const hydratedTitles = new Map();
    if (hydrateMissingTitles && typeof client?.getKnowledge === 'function') {
      const missingIds = entries
        .filter((entry) => !entry.rawTitle && !localSources.has(entry.knowledgeId))
        .slice(0, 20)
        .map((entry) => entry.knowledgeId);
      await Promise.all(missingIds.map(async (id) => {
        try {
          const detail = await client.getKnowledge(id);
          const title = String(detail?.title || detail?.file_name || detail?.fileName || '').trim();
          if (title) hydratedTitles.set(id, title);
        } catch {
          // Keep truncated-ID fallback when the source document was deleted or is inaccessible.
        }
      }));
    }

    return entries.map(({ knowledgeId, rawTitle }) => {
      const local = localSources.get(knowledgeId) ?? null;
      const fallbackId = knowledgeId.length > 20 ? `${knowledgeId.slice(0, 8)}...` : knowledgeId;
      const title = local?.title || rawTitle || hydratedTitles.get(knowledgeId) || fallbackId;
      return {
        knowledgeId,
        title,
        source: local
          ? { documentId: local.documentId, path: local.path, relPath: local.relPath }
          : null,
      };
    });
  };

  const resolveWikiInLinks = (inLinks, inLinkTitles) => {
    if (!Array.isArray(inLinks) || inLinks.length === 0) return [];
    const titles = inLinkTitles && typeof inLinkTitles === 'object' ? inLinkTitles : {};
    const seen = new Set();
    const resolved = [];
    for (const raw of inLinks) {
      const slug = String(raw ?? '').trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const title = String(titles[slug] ?? '').trim() || slug;
      resolved.push({ slug, title });
    }
    return resolved;
  };

  const listWikiPages = async ({ page = 1, pageSize = 200, folderId, folderRecursive = false, query } = {}) => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    try {
      const payload = await client.wikiPages({
        knowledgeBaseId: knowledgeBaseId(),
        page,
        pageSize,
        folderId,
        folderRecursive,
        query,
      });
      const rows = Array.isArray(payload?.pages) ? payload.pages : [];
      const localSources = await buildLocalWikiSourceIndex();
      if (wikiState && wikiState.enabled !== true) {
        wikiState = { ...wikiState, supported: true, enabled: true };
      }
      return {
        enabled: true,
        total: Number(payload?.total ?? rows.length),
        pages: await Promise.all(rows.map(async (row) => ({
          slug: String(row?.slug ?? ''),
          title: String(row?.title ?? row?.slug ?? ''),
          pageType: String(row?.page_type ?? ''),
          status: String(row?.status ?? ''),
          summary: String(row?.summary ?? ''),
          content: String(row?.content ?? ''),
          folderId: String(row?.folder_id ?? ''),
          categoryPath: Array.isArray(row?.category_path) ? row.category_path.map(String) : [],
          sources: await resolveWikiSources(row?.source_refs, localSources),
          inLinks: resolveWikiInLinks(row?.in_links, row?.in_link_titles),
          updatedAt: String(row?.updated_at ?? ''),
        }))),
      };
    } catch (error) {
      // A disabled wiki answers 400; that is an empty state, not a failure.
      if (error?.status === 400) {
        if (wikiState && wikiState.enabled !== false) {
          wikiState = { ...wikiState, supported: true, enabled: false };
        }
        return { enabled: false, pages: [], total: 0 };
      }
      throw error;
    }
  };

  const listWikiFolders = async ({ parentId } = {}) => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    try {
      const payload = await client.wikiFolders({ knowledgeBaseId: knowledgeBaseId(), parentId });
      const rows = Array.isArray(payload?.folders) ? payload.folders : [];
      return {
        enabled: true,
        folders: rows.map((row) => ({
          id: String(row?.id ?? ''),
          name: String(row?.name ?? ''),
          path: String(row?.path ?? ''),
          parentId: String(row?.parent_id ?? ''),
          pageCount: Number(row?.page_count ?? 0),
          hasChildren: Boolean(row?.has_children),
        })),
      };
    } catch (error) {
      if (error?.status === 400) return { enabled: false, folders: [] };
      throw error;
    }
  };

  const readWikiPage = async (slug) => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    if (!slug) return { error: 'not_found' };
    try {
      const [payload, localSources] = await Promise.all([
        client.wikiPage({ knowledgeBaseId: knowledgeBaseId(), slug }),
        buildLocalWikiSourceIndex(),
      ]);
      return {
        slug: String(payload?.slug ?? slug),
        title: String(payload?.title ?? slug),
        pageType: String(payload?.page_type ?? ''),
        status: String(payload?.status ?? ''),
        folderId: String(payload?.folder_id ?? ''),
        categoryPath: Array.isArray(payload?.category_path) ? payload.category_path.map(String) : [],
        summary: String(payload?.summary ?? ''),
        content: String(payload?.content ?? ''),
        sources: await resolveWikiSources(payload?.source_refs, localSources, { hydrateMissingTitles: true }),
        inLinks: resolveWikiInLinks(payload?.in_links, payload?.in_link_titles),
        updatedAt: String(payload?.updated_at ?? ''),
      };
    } catch (error) {
      if (error?.status === 404 || error?.code === 'not_found') return { error: 'not_found' };
      if (error?.code === 'bad_request') return { error: 'invalid_request' };
      if (error?.status === 400) return { error: 'wiki_disabled' };
      throw error;
    }
  };

  const readWikiGraph = async () => {
    if (managedLane) throw new ProvisionError('knowledge_work_plan_unsupported', 'Managed TXT indexes do not provide Wiki or gallery content');
    if (!enabled || !client) return { error: 'backend_unavailable' };
    try {
      const payload = await client.wikiGraph({ knowledgeBaseId: knowledgeBaseId() });
      return {
        enabled: true,
        nodes: Array.isArray(payload?.nodes) ? payload.nodes : [],
        edges: Array.isArray(payload?.edges) ? payload.edges : [],
      };
    } catch (error) {
      if (error?.status === 400) return { enabled: false, nodes: [], edges: [] };
      throw error;
    }
  };

  // ── search and provisioning ────────────────────────────────────────────────

  const managedLocation = ({ projectId, id }) => {
    const projectKey = hashText(projectId);
    const documentKey = hashText(id);
    const root = path.join(managedRoot, projectKey);
    return {
      root,
      libraryId: `conversation-memory:${projectKey}`,
      documentId: `conversation-memory:${projectKey}:${documentKey}`,
      relPath: `${documentKey}.md`,
      absPath: path.join(root, `${documentKey}.md`),
    };
  };

  const managedResult = (document) => {
    const result = {
      documentId: document.id,
      state: ['ready', 'parsing', 'failed'].includes(document.state) ? document.state : document.state === 'deleting' ? 'failed' : 'pending',
    };
    if (document.knowledgeId) result.knowledgeId = document.knowledgeId;
    if (document.lastError) result.error = document.lastError;
    return result;
  };

  const assertManagedAccess = () => {
    if (isEnterpriseMode()) throw new ProvisionError('enterprise_mode', 'Conversation memory indexing is unavailable in enterprise mode');
  };

  const assertManagedDerivationScope = async () => {
    const unavailable = () => new ProvisionError('managed_derivation_scope_unavailable', 'The current knowledge base must explicitly disable Wiki and graph derivation before indexing conversation memory');
    let parsed;
    try {
      parsed = knowledgeBaseDerivationPoliciesSchema.safeParse(await client.listKnowledgeBases());
    } catch {
      throw unavailable();
    }
    const strategy = parsed.success ? parsed.data.find((base) => base.id === knowledgeBaseId())?.indexing_strategy : null;
    if (strategy?.wiki_enabled !== false || strategy?.graph_enabled !== false) throw unavailable();
  };

  // Managed entries advance only through explicit calls from conversation memory.
  // Ordinary sweeps and the user-library pump cannot recreate or index them.
  const indexManagedDocument = async (documentId) => {
    const documents = await store.readDocuments();
    const document = documents[documentId];
    if (!document || document.state === 'deleting') return null;
    if (!client || !enabled || !provisioned()) {
      return { ...managedResult(document), error: { code: 'backend_unavailable' } };
    }
    try {
      assertManagedAccess();
      await syncConfiguredModels();
      if (['pending', 'queued', 'failed'].includes(document.state)) await assertManagedDerivationScope();
      const markdown = await fsImpl.readFile(managedLocation({ projectId: document.projectId, id: document.managedId }).absPath, 'utf8');
      if (hashText(markdown) !== document.contentHash) {
        throw new ProvisionError('managed_document_write_incomplete', 'Write the stored managed document again before indexing it');
      }
      if (document.state === 'failed' || document.state === 'pending') {
        const retryFailedParse = document.state === 'failed';
        document.state = 'queued';
        // A failed parse must run again even when its bytes have not changed.
        if (retryFailedParse) document.sha256 = null;
        document.lastError = undefined;
        await store.writeDocuments(documents);
      }
      if (document.state !== 'ready') {
        const queue = createIngestQueue({
          client,
          store: scopedIngestStore((entry) => entry.id === documentId),
          getLibraries: async () => (await store.readLibraries()).map((library) => ({ ...library, knowledgeBaseId: knowledgeBaseId() })),
          fsPromises: fsImpl,
          now,
          onDocumentChange: (entry) => notify({ type: 'document', documentId: entry.id }),
        });
        await queue.processOnce();
      }
    } catch (error) {
      const current = await store.readDocuments();
      current[documentId].state = 'failed';
      current[documentId].lastError = { code: error?.code ?? 'ingest_failed' };
      await store.writeDocuments(current);
    }
    return managedResult((await store.readDocuments())[documentId]);
  };

  const upsertManagedDocument = (input) => consumeBackend(async () => {
    const parsed = managedDocumentSchema.parse(input);
    assertManagedAccess();
    const location = managedLocation(parsed);
    await fsImpl.mkdir(location.root, { recursive: true, mode: 0o700 });
    await fsImpl.chmod(managedRoot, 0o700);
    await fsImpl.chmod(location.root, 0o700);
    const libraries = await store.readLibraries();
    let library = libraries.find((entry) => entry.id === location.libraryId);
    if (!library) {
      library = {
        id: location.libraryId, root: location.root, name: 'Conversation memory',
        slug: `conversation-memory-${hashText(parsed.projectId)}`, enabled: true,
        managedBy: MANAGED_BY, projectId: parsed.projectId, createdAt: now(), lastScanAt: null,
      };
      libraries.push(library);
      await store.writeLibraries(libraries);
      librariesRef = libraries;
    }
    const documents = await store.readDocuments();
    const previous = documents[location.documentId];
    if (previous?.state === 'deleting') throw new ProvisionError('cleanup_pending', 'Remove the previous managed document before indexing it again');
    const contentHash = hashText(parsed.markdown);
    let existingMarkdown = null;
    if (previous) {
      try {
        existingMarkdown = await fsImpl.readFile(location.absPath, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    if (!previous || previous.contentHash !== contentHash || existingMarkdown !== parsed.markdown) {
      documents[location.documentId] = {
        ...previous,
        id: location.documentId, libraryId: location.libraryId,
        relPath: location.relPath, absPath: location.absPath,
        managedBy: MANAGED_BY, projectId: parsed.projectId, managedId: parsed.id,
        title: parsed.title, contentHash, size: Buffer.byteLength(parsed.markdown),
        state: 'pending', attempts: 0, lastError: undefined,
      };
      // Hide the old revision before replacing its local reference. A failed
      // ledger commit after rename must leave no ready citation to stale bytes.
      await store.writeDocuments(documents);
      const temporary = `${location.absPath}.${crypto.randomUUID()}.tmp`;
      try {
        await fsImpl.writeFile(temporary, parsed.markdown, { mode: 0o600 });
        await fsImpl.rename(temporary, location.absPath);
      } finally {
        await fsImpl.rm(temporary, { force: true });
      }
      const stat = await fsImpl.stat(location.absPath);
      Object.assign(documents[location.documentId], { size: stat.size, mtimeMs: stat.mtimeMs, state: 'queued' });
      await store.writeDocuments(documents);
    } else if (previous.title !== parsed.title) {
      previous.title = parsed.title;
      await store.writeDocuments(documents);
    }
    return indexManagedDocument(location.documentId);
  });

  const ensureManagedDocumentIndexed = (input) => consumeBackend(async () => {
    const identity = managedIdentitySchema.parse(input);
    return indexManagedDocument(managedLocation(identity).documentId);
  });

  const readManagedDocument = async (input) => {
    const identity = managedIdentitySchema.parse(input);
    const location = managedLocation(identity);
    const document = (await store.readDocuments())[location.documentId];
    if (!document || document.state === 'deleting') return null;
    return { ...managedResult(document), title: document.title, markdown: await fsImpl.readFile(location.absPath, 'utf8') };
  };

  const removeManagedDocument = (input) => consumeBackend(async () => {
    const identity = managedIdentitySchema.parse(input);
    const location = managedLocation(identity);
    const documents = await store.readDocuments();
    const document = documents[location.documentId];
    if (!document) return { removed: false };
    document.state = 'deleting';
    document.lastError = { code: 'cleanup_pending' };
    await store.writeDocuments(documents);
    notify({ type: 'document', documentId: document.id });
    if (document.knowledgeId) {
      if (!client) throw new ProvisionError('backend_unavailable', 'The knowledge backend is unavailable for cleanup');
      try {
        await client.deleteKnowledge(document.knowledgeId);
      } catch (error) {
        if (error?.code !== 'not_found') throw error;
      }
    }
    await fsImpl.rm(location.absPath, { force: true });
    delete documents[document.id];
    await store.writeDocuments(documents);
    notify({ type: 'document', documentId: document.id });
    return { removed: true, documentId: document.id };
  }, { allowMemory: true });

  const searchManagedDocuments = async (input) => {
    const { projectId } = managedIdentitySchema.pick({ projectId: true }).parse(input);
    assertManagedAccess();
    return searchDocuments({ ...input, projectId, managedOnly: true, limit: input.limit ?? 5 });
  };

  const searchDocuments = async (input) => {
    if ((await resolveModelBinding('embedding'))?.protocol === 'managed-media') return consumeBackend(() => searchManagedLibrary(input));
    await assertNativeStorage();
    const scoped = isEnterpriseMode() ? { ...input, projectId: undefined } : input;
    const local = () => createSearch({ store, getKnowledgeBaseId: knowledgeBaseId }).search(scoped);
    if (!search) return local();
    try {
      return await withConfiguredModels(() => search.search(scoped));
    } catch (error) {
      const result = await local();
      const reason = ['model_configuration_knowledge_restart_required', 'enterprise_mode'].includes(error?.code) ? error.code : 'semantic_unavailable';
      return { ...result, availability: { state: 'degraded', reason } };
    }
  };

  const provisionBackend = async (modelApiKey) => {
    await assertUnmanagedModels();
    const unifiedOnly = Boolean(requireUnifiedModels());
    const bindings = {};
    for (const purpose of ['embedding', 'rerank', 'vision']) {
      const binding = await resolveModelBinding(purpose, { supportedProtocols: knowledgeBindingProtocols(purpose) });
      if (binding) bindings[purpose] = { name: binding.model, parameters: knowledgeModelParameters(purpose, binding) };
    }
    if (unifiedOnly && !bindings.embedding) {
      throw new ProvisionError('unihub_key_required', 'Sign in to SuperWagie with an active UniHub account key before initializing the knowledge library');
    }
    const ocrBinding = await resolveModelBinding('ocr', { supportedProtocols: knowledgeBindingProtocols('ocr', false, Boolean(resolveAccountKeyOcr)) });
    const ocr = ocrBinding?.protocol === 'openai-compatible' && resolveAccountKeyOcr ? await resolveAccountKeyOcr(ocrBinding) : ocrBinding;
    const provisionOptions = {
      createClient: createBackendClient,
      getState: () => ({
        tenantId: settings.embeddedKnowledgeTenantId ?? null,
        email: settings.embeddedKnowledgeLocalEmail ?? null,
        password: settings.embeddedKnowledgeLocalPassword ?? null,
        knowledgeBaseId: settings.embeddedKnowledgeBaseId ?? null,
        apiKey: settings.embeddedKnowledgeApiKey ?? null,
        defaultsVersion: settings.embeddedKnowledgeDefaultsVersion ?? null,
      }),
      saveState: async (patch) => {
        const mapped = {};
        if (patch.tenantId !== undefined) mapped.embeddedKnowledgeTenantId = patch.tenantId;
        if (patch.email !== undefined) mapped.embeddedKnowledgeLocalEmail = patch.email;
        if (patch.password !== undefined) mapped.embeddedKnowledgeLocalPassword = patch.password;
        if (patch.knowledgeBaseId !== undefined) mapped.embeddedKnowledgeBaseId = patch.knowledgeBaseId;
        if (patch.apiKey !== undefined) mapped.embeddedKnowledgeApiKey = patch.apiKey;
        if (patch.defaultsVersion !== undefined) mapped.embeddedKnowledgeDefaultsVersion = patch.defaultsVersion;
        await saveSettings(mapped);
        Object.assign(settings, mapped);
      },
      modelApiKey: unifiedOnly ? null : modelApiKey,
      deepSeekApiKey: unifiedOnly ? null : (settings.embeddedKnowledgeDeepSeekApiKey ?? null),
      modelBindings: bindings,
      parserConfiguration: ocr ? knowledgeParserConfiguration(ocr) : undefined,
    };
    if (unifiedOnly) {
      provisionOptions.localDefaults = null;
      provisionOptions.allowLocalDefaults = false;
    }
    return provisionKnowledgeBackend(provisionOptions);
  };

  const provision = (modelApiKey) => consumeBackend(async () => {
    provisionError = null;
    try {
      await loadSettings();
      if (requireUnifiedModels() && z.string().trim().min(1).safeParse(modelApiKey).success) {
        throw new ProvisionError('unihub_key_required', 'Knowledge library models are managed by your UniHub account key');
      }
      await assertUnmanagedModels();
      await refreshBackendModelHosts();
      const result = await provisionBackend(modelApiKey);
      await stop();
      await start();
      return { ok: true, knowledgeBaseId: result.knowledgeBaseId };
    } catch (error) {
      provisionError = error?.code ?? 'provision_failed';
      return { error: provisionError };
    }
  });

  const reconnect = async () => {
    await stop();
    try {
      return await start();
    } catch (error) {
      startError = error?.code ?? 'backend_start_failed';
      notify({ type: 'status' });
      return status();
    }
  };

  const rebuild = async () => {
    await assertUnmanagedModels();
    const libraries = await store.readLibraries();
    const enabledLibraries = new Set(libraries.filter((library) => library.enabled !== false).map((library) => library.id));
    const documents = await store.readDocuments();
    for (const document of Object.values(documents)) {
      if (isManaged(document) || document.managedBilling) continue;
      if (!enabledLibraries.has(document.libraryId)) continue;
      if (document.state === 'ready' || document.state === 'failed') {
        if (document.state === 'failed' && document.knowledgeId && client) {
          await client.deleteKnowledge(document.knowledgeId).catch(() => {});
          document.knowledgeId = null;
          delete document.productOcrCall;
        }
        document.sha256 = null;
        document.parseStatus = undefined;
        document.lastError = undefined;
        document.attempts = 0;
        document.state = 'queued';
      }
    }
    await store.writeDocuments(documents);
    await rescan();
    return { ok: true };
  };

  const ingestStats = async () => (ingest ? ingest.getStats() : { queued: 0, parsing: 0, ready: 0, failed: 0, skipped: 0, missing: 0 });

  // This server-only view is used to prepare a managed work intent. Paths and
  // model credentials are never returned to the browser by this operation.
  const managedWorkDocument = async (id) => {
    await loadSettings();
    const document = (await store.readDocuments())[id];
    if (!document || document.id !== id || document.state === 'missing' || document.state === 'skipped') return null;
    const library = (await store.readLibraries()).find((item) => item.id === document.libraryId && item.enabled !== false);
    if (!library) return null;
    const tenantId = Number(settings.embeddedKnowledgeTenantId);
    if (!Number.isSafeInteger(tenantId) || tenantId < 1 || !z.string().safeParse(settings.embeddedKnowledgeBaseId).success || !settings.embeddedKnowledgeBaseId) return null;
    return { id: document.id, libraryId: library.id, relPath: document.relPath, root: library.root, slug: library.slug, tenantId, knowledgeBaseId: settings.embeddedKnowledgeBaseId, knowledgeId: document.knowledgeId ?? null };
  };

  const getOcrDocument = async (id) => {
    if (!productOcrAvailable() || !managedWork) throw new ProvisionError('knowledge_work_ocr_unavailable', 'Product OCR needs the owned local knowledge library');
    const current = (await store.readDocuments())[id];
    const document = await managedWorkDocument(id);
    if (!document || !current || current.managedBilling || isManaged(current)) throw Object.assign(new Error('knowledge_work_document_invalid'), { code: 'knowledge_work_document_invalid', status: 404 });
    return { ...document, state: current.state, productOcrCall: current.productOcrCall };
  };
  const workflow = createProductOcrWorkflow({
    authorize: (document, execution) => managedWork.authorizeProductOcr(document, execution),
    applyResult: ({ document, result, original, sourceHash, sourceBytes, assertCurrent }) => withConfiguredModels(async () => {
      const valid = await getOcrDocument(document.id);
      const current = (await store.readDocuments())[document.id];
      if (!current || valid.libraryId !== document.libraryId || valid.relPath !== document.relPath || valid.root !== document.root) throw new ProvisionError('knowledge_work_document_changed', 'The selected document changed');
      await assertCurrent();
      if ((current.state === 'ready' && current.productOcrCall === original) || (current.state === 'parsing' && await productOcrReader?.has(original))) return;
      productOcrReader ??= createProductOcrReader({ available: productOcrAvailable, now });
      const remote = current.knowledgeId ? await client.getKnowledge(current.knowledgeId).catch((error) => {
        if (error?.code !== 'not_found') throw error;
        return null;
      }) : null;
      const job = await productOcrReader.open({
        original, document: result, fileName: path.basename(remote?.file_name ?? current.relPath), sourceHash, bytes: sourceBytes, assertCurrent,
      });
      try {
        let knowledgeId = current.knowledgeId;
        if (remote) {
          await client.reparseKnowledge(current.knowledgeId, job.processConfig);
        } else {
          const reference = await client.registerReference({ knowledgeBaseId: valid.knowledgeBaseId, path: current.absPath,
            title: path.basename(current.relPath), processConfig: job.processConfig,
            folderPath: [valid.slug, path.posix.dirname(current.relPath)].filter((segment) => segment && segment !== '.').join('/'),
            metadata: { sw_document_id: current.id, sw_library_id: current.libraryId, sw_rel_path: current.relPath, sw_sha256: sourceHash },
          });
          if (!reference?.id) throw new ProvisionError('knowledge_work_ocr_unavailable', 'The local parser did not register the document');
          knowledgeId = reference.id;
        }
        await assertCurrent();
        const documents = await store.readDocuments();
        const latest = documents[document.id];
        if (!latest || latest.libraryId !== current.libraryId || latest.relPath !== current.relPath || latest.knowledgeId !== current.knowledgeId) {
          throw new ProvisionError('knowledge_work_document_changed', 'The selected document changed');
        }
        Object.assign(latest, { knowledgeId, productOcrCall: original, sha256: sourceHash, state: 'parsing', parseStatus: 'pending', uploadedAt: now() });
        delete latest.lastError;
        await store.writeDocuments(documents);
        startIngestLoop();
        notify({ type: 'documents' });
      } catch (error) {
        productOcrReader.closeJob(job.id);
        throw error;
      }
    }),
  });
  const runProductOcr = async (id, execution, command) => {
    const document = await getOcrDocument(id);
    if (!['ready', 'failed'].includes(document.state) && !(document.state === 'parsing' && document.productOcrCall)) {
      throw Object.assign(new Error('knowledge_work_ocr_unavailable'), { code: 'knowledge_work_ocr_unavailable', status: 409 });
    }
    if (command.action === 'preview') return workflow.preview(document, execution);
    if (command.action === 'confirm') return workflow.confirm(document, execution, command.approvalId);
    return workflow.resume(document, execution);
  };

  return {
    start,
    stop,
    async prepareForShutdown() {
      shuttingDown = true;
      // Interrupt worker readiness/backoff. Keep a ready backend available
      // while conversation memory drains, then stop() releases its resources.
      if (supervisor && supervisor.getState() !== 'running') await supervisor.stop();
      await startQueue;
    },
    status,
    getStatus: async ({ includeModelConfiguration = false } = {}) => {
      await loadSettings();
      enabled = await resolveEffectiveEnabled();
      if (!started && resolveBinaryPath) {
        supported = Boolean(resolveBinaryPath({ settingsPath: settings.embeddedKnowledgeBinaryPath ?? null }));
      }
      keyConnected = await resolveKeyConnected();
      if (!managedLane && supervisor?.getState() === 'running' && provisioned() && wikiState?.enabled == null
        && settings.embeddedKnowledgeLocalEmail && settings.embeddedKnowledgeLocalPassword) {
        await readNativeWikiState();
      }
      const result = { ...status(), indexing: await ingestStats() };
      if (includeModelConfiguration) result.modelConfiguration = supervisor?.getState() === 'running' && provisioned()
        ? await (managedLane ? readManagedModelConfiguration() : modelBindings.readModelConfiguration())
        : { status: 'unavailable', reason: 'backend_unavailable' };
      return result;
    },
    hasUserLibraries,
    notifyStatusChanged: () => notify({ type: 'status' }),
    previewLibrary,
    addLibrary: (root, execution) => consumeBackend(() => addLibrary(root, execution)),
    configureManaged: (work, context) => { managedWork = work; managedContext = context; },
    managedAgentExecution: async (input) => (await resolveModelBinding('embedding'))?.protocol === 'managed-media' ? managedContext?.agent(input) : undefined,
    removeLibrary: (id, options) => consumeBackend(() => removeLibrary(id, options)),
    setLibraryEnabled: (id, nextEnabled, execution) => consumeBackend(() => setLibraryEnabled(id, nextEnabled, execution)),
    rescan: (id, execution) => consumeBackend(() => rescan(id, execution)),
    listDocuments: (input) => consumeBackend(() => listDocuments(input)),
    managedWorkDocument,
    runProductOcr,
    retryDocument: (id, execution) => consumeBackend(() => retryDocument(id, execution)),
    removeDocument: (id, execution) => consumeBackend(() => removeDocument(id, execution)),
    retryFailed: () => consumeBackend(retryFailed),
    listImages,
    readImage,
    listWikiPages,
    listWikiFolders,
    readWikiPage,
    readWikiGraph,
    setWikiEnabled,
    backfillWiki,
    cleanMissing: () => consumeBackend(cleanMissing),
    readContent: (id, options) => consumeBackend(() => readContent(id, options)),
    findDocument: (input) => consumeBackend(() => findDocument(input)),
    getFile: (id, options) => consumeBackend(() => getFile(id, options)),
    upsertManagedDocument,
    ensureManagedDocumentIndexed,
    readManagedDocument,
    removeManagedDocument,
    searchManagedDocuments,
    setMemoryDemand: (next) => consumeBackend(async () => {
      memoryDemand = z.boolean().parse(next);
      return start();
    }, { allowMemory: true }),
    memoryIndex: async (action, input = {}) => {
      if (action === 'embed') assertManagedAccess();
      return consumeBackend(async () => {
        memoryDemand = true;
        // Account OCR/model-owner recovery must still fail start. Memory embed
        // may use an already running backend and its stored model set.
        await start().catch((error) => {
          if (error?.code !== 'account_key_consumer_owner_unavailable') throw error;
        });
        if (!client || supervisor?.getState() !== 'running') throw new ProvisionError('memory_backend_unavailable', 'The shared memory backend is unavailable');
        if (action === 'embed' || action === 'capabilities' && !isEnterpriseMode()) {
          await syncConfiguredModels().catch((error) => {
            if (error?.code !== 'account_key_consumer_owner_unavailable') throw error;
            log.warn?.('[KnowledgeLibrary] memory embed uses existing backend models', error?.message ?? error);
          });
        }
        const id = knowledgeBaseId();
        if (!id) throw new ProvisionError('memory_backend_unavailable', 'The shared memory backend is not configured');
        return client.memoryIndex({ knowledgeBaseId: id, action, input });
      }, { allowMemory: true });
    },
    search: searchDocuments,
    provision,
    prepareModelBindingChange: async (purpose, next) => {
      await loadSettings();
      if (purpose === 'embedding' && next?.protocol !== 'managed-media') await assertNativeStorage();
      if (next?.protocol === 'managed-media') {
        if (!certifiedManagedBinding(purpose, next)) throw new ProvisionError('model_configuration_unsupported_protocol', 'This managed knowledge model is not supported');
        const nativeIndex = Object.values(await store.readDocuments()).some((document) => !document.managedBilling && document.knowledgeId && document.state !== 'missing');
        if (settings.embeddedKnowledgeManaged !== true && (provisioned() || nativeIndex)) throw new ProvisionError('model_configuration_embedding_rebuild_required', 'Use an isolated managed knowledge profile instead of replacing an existing native index');
        if (!managedWork) throw new ProvisionError('model_configuration_unsupported_protocol', 'The managed knowledge runtime is unavailable');
        return;
      }
      return modelBindings.prepareModelBindingChange(purpose, next);
    },
    syncModelBindings: () => consumeBackend(syncConfiguredModels, { allowMemory: memoryDemand }),
    reconnect,
    rebuild: () => consumeBackend(rebuild),
    readLibraries: async ({ projectId, execution } = {}) => {
      const namespace = execution?.identity && managedWork ? (await managedWork.captureScope(execution.identity, execution.context)).namespace : null;
      const libraries = (await readLibraries()).filter((library) => library.managedBilling ? Boolean(namespace) && library.namespace === namespace : !isManaged(library) || (projectId && library.projectId === projectId));
      if (namespace) await managedWork.captureScope(execution.identity, execution.context);
      return libraries;
    },
    isReady: () => supervisor?.getState() === 'running' && (!managedLane || supervisor.ownsProcess()) && provisioned(),
  };
}
