import os from 'node:os';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { asNonEmptyString, isRecord, isString } from '../shared/guards.js';
import { parseModelSelection } from '../opencode/config-v2.js';
import { MANAGED_CONFIG_FILE_NAME } from '../opencode/instance-dir.js';
import { readTitleModel } from './title-model.js';
import { fetchWithRequestTimeout } from '../shared/request-timeout.js';

const isTrustRefusal = (value) => isRecord(value) && (value.code === 'opencode_trust_refused' || value.status === 403 && value.body?.code === 'opencode_trust_refused');

export function getTrustRefusal(cause) {
  if (isTrustRefusal(cause)) return cause;
  if (isRecord(cause) && isTrustRefusal(cause.cause)) return cause.cause;
  return null;
}

// The running OpenCode instance is the only transport this module has. It is
// wired once from `server/index.js`, and re-read on every call because the
// port and the server password both move across an OpenCode restart.
let connection = null;

/**
 * Wires this module to the running OpenCode instance. Pass `null` to detach.
 * Until it is wired, every lookup answers "no client", which the callers
 * report as "no small model available" rather than guessing.
 */
export function configureOpenCodeRuntimeProviders(next) {
  connection = next ?? null;
}

/**
 * Drops anything cached about the running instance. An OpenCode restart can
 * change the port, the password and the model list.
 */
export function resetOpenCodeRuntimeProviders() {
  modelCache = null;
  modelCacheKey = '';
  modelCacheAt = 0;
}

const stripTrailingSlash = (value) => value.replace(/\/+$/, '');

/**
 * A `@opencode/client` bound to the running instance and scoped to
 * `directory`, or `null` when OpenCode is not reachable yet.
 *
 * Built per call on purpose: `OpenCode.make` only closes over a base URL and
 * headers, and both change when OpenCode restarts.
 */
export function getSmallModelClient(directory, request) {
  if (!connection) return null;
  let baseUrl;
  try {
    baseUrl = stripTrailingSlash(connection.buildOpenCodeUrl('', ''));
  } catch {
    // The port is not known yet — OpenCode has not finished starting.
    return null;
  }
  const headers = { ...connection.getOpenCodeAuthHeaders() };
  // Model and provider lists are read through a location; without a directory
  // OpenCode would start its own working directory, MCP servers included.
  const requested = isString(directory) ? directory.trim() : '';
  if (requested) headers['x-opencode-directory'] = encodeURIComponent(requested);
  const { getDefaultDirectory } = connection;
  const needsCustomFetch = Boolean((!requested && getDefaultDirectory) || request?.signal || request?.timeoutMs !== undefined);
  if (!needsCustomFetch) return OpenCode.make({ baseUrl, headers });
  return OpenCode.make({
    baseUrl,
    headers,
    fetch: async (input, init) => {
      const scope = requested || await getDefaultDirectory?.() || null;
      const scopedHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (scope) scopedHeaders.set('x-opencode-directory', encodeURIComponent(scope));
      const signal = request?.signal && init?.signal
        ? AbortSignal.any([request.signal, init.signal])
        : request?.signal ?? init?.signal;
      signal?.throwIfAborted();
      const { body, ...rest } = init ?? {};
      const fetchOptions = { ...rest, headers: scopedHeaders };
      if (body !== undefined) fetchOptions.body = body;
      if (signal) fetchOptions.signal = signal;
      return fetchWithRequestTimeout(globalThis.fetch, input, fetchOptions, request?.timeoutMs);
    },
  });
}

const MODEL_CACHE_TTL_MS = 30_000;
let modelCache = null;
let modelCacheKey = '';
let modelCacheAt = 0;

const unwrap = (payload) => (Array.isArray(payload?.data) ? payload.data : []);

/**
 * Every model the running OpenCode knows about for `directory`.
 *
 * Cached briefly: a generation needs the model's context and output limits,
 * and paying a round trip for them on every title or summary would be the
 * wrong trade. An empty array means "asked and got nothing", so callers fall
 * back to conservative defaults rather than refusing.
 *
 * An empty answer is not cached: OpenCode 2 answers with an empty catalog
 * while it is still starting, and keeping that would hide every provider from
 * the pickers until the cache expired.
 */
export async function listModelInfos(client, directory) {
  const key = typeof directory === 'string' ? directory : '';
  if (modelCache && modelCacheKey === key && Date.now() - modelCacheAt < MODEL_CACHE_TTL_MS) {
    return modelCache;
  }
  try {
    const models = unwrap(await client.model.list());
    if (models.length === 0) return models;
    modelCache = models;
    modelCacheKey = key;
    modelCacheAt = Date.now();
    return models;
  } catch {
    // Keep the previous answer for this directory when there is one: a
    // momentarily unreachable OpenCode must not retract model limits.
    return modelCacheKey === key && modelCache ? modelCache : [];
  }
}

export async function listProviderInfos(client) {
  try {
    return unwrap(await client.provider.list());
  } catch {
    return [];
  }
}

/**
 * The model OpenCode would pick on its own, or `null` when it cannot say.
 */
export async function getDefaultModelInfo(client) {
  try {
    const payload = await client.model.default();
    const info = payload?.data ?? payload;
    return info && typeof info === 'object' && typeof info.id === 'string' ? info : null;
  } catch {
    return null;
  }
}

const readUserTitleModelRef = async (client) => {
  const entries = await client.config.get();
  if (!Array.isArray(entries)) return null;
  for (const entry of entries.toReversed()) {
    if (entry?.type !== 'document' || (entry.path && path.basename(entry.path) === MANAGED_CONFIG_FILE_NAME)) continue;
    const ref = parseModelSelection(entry.info?.agents?.title?.model);
    if (ref) return ref;
  }
  return null;
};

/**
 * The model and thinking variant the user configured for OpenCode's hidden
 * `title` agent, or `null` when there is none. OpenCode 2 merges
 * `agents.title.model` and the v1 `small_model` (migrated onto that agent)
 * across every config layer, and its own session titles run on this model
 * before any family scan.
 */
export async function getConfiguredSmallModelRef(client) {
  try {
    const { model } = (await client.agent.get({ agentID: 'title' })).data;
    if (!model) return null;
    const picked = readTitleModel();
    if (picked?.providerID === model.providerID && picked.modelID === model.id) return await readUserTitleModelRef(client);
    const ref = { providerID: model.providerID, modelID: model.id };
    const variant = asNonEmptyString(model.variant);
    if (variant) ref.variant = variant;
    return ref;
  } catch {
    // No `title` agent (removed in config, or a cold location still loading
    // its agents) or OpenCode unreachable: nothing configured to honor.
    return null;
  }
}

/**
 * The model entry for a `provider/model` reference. `id` is the catalog key a
 * reference holds; `modelID` is the provider API name, shared by derived
 * entries (`gpt-6-luna` and `gpt-6-luna-fast`), so an exact `id` match wins.
 */
export function findModelInfo(models, providerID, modelID) {
  const ofProvider = models.filter((model) => model?.providerID === providerID);
  return ofProvider.find((model) => model.id === modelID)
    ?? ofProvider.find((model) => model.modelID === modelID)
    ?? null;
}

const PLUGIN_POLL_MS = 25;
const PLUGIN_WAIT_LIMIT_MS = 5_000;

const sleepWithSignal = (ms, signal) => new Promise((resolve) => {
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

const waitForLocationPlugins = async (client, signal) => {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), PLUGIN_WAIT_LIMIT_MS);
  const bounded = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  try {
    while (!bounded.aborted) {
      let plugins;
      try {
        plugins = unwrap(await client.plugin.list(undefined, { signal: bounded }));
      } catch {
        return false;
      }
      if (plugins.length > 0) return true;
      await sleepWithSignal(PLUGIN_POLL_MS, bounded);
    }
    return false;
  } finally {
    clearTimeout(timer);
  }
};

export async function isModelMissingFromGlobalCatalog(directory, providerID, modelID, signal) {
  const globalDir = process.env.XDG_CONFIG_HOME
    ? path.join(process.env.XDG_CONFIG_HOME, 'opencode')
    : path.join(os.homedir(), '.config', 'opencode');
  if (path.resolve(directory) === path.resolve(globalDir)) return false;
  const globalClient = getSmallModelClient(globalDir);
  if (!globalClient) return false;
  try {
    if (!(await waitForLocationPlugins(globalClient, signal))) return false;
    const models = unwrap(await globalClient.model.list(undefined, signal ? { signal } : undefined));
    if (models.length === 0) return false;
    return findModelInfo(models, providerID, modelID) === null;
  } catch {
    return false;
  }
}

export async function readOpenCodeCatalog(directory) {
  const client = getSmallModelClient(directory);
  if (!client) throw new Error('Engine on this computer is not running');
  const [models, providers] = await Promise.all([client.model.list(), client.provider.list()]);
  const modelList = unwrap(models);
  const providerList = unwrap(providers);
  if (!Array.isArray(providerList) || !Array.isArray(modelList)) {
    throw new Error('Engine answered no provider list');
  }
  return { providers: providerList, models: modelList };
}
