import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import express from 'express';
import request from 'supertest';
import { registerKnowledgeLibraryRoutes } from './routes.js';
import { createHash } from 'node:crypto';

import { createKnowledgeLibraryRuntime } from './runtime.js';
import { createModelConfigurationRuntime } from '../model-configuration/runtime.js';
import { DEFAULTS_VERSION } from '../embedded-knowledge/provision.js';
import { createKnowledgeLibraryStore } from './store.js';

const respond = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

/**
 * A stand-in for the knowledge backend endpoints the runtime actually calls. The runtime
 * adopts it through `/health`, so no process is spawned.
 */
const startFakeBackend = async ({ images = [], wikiPages = [], wikiPageDetails = {}, knowledgeDetails = {} } = {}) => {
  const calls = [];
  let rejectDelete = false;
  const server = http.createServer((req, res) => {
    calls.push({ method: req.method, url: req.url });
    if (req.url === '/health') return respond(res, 200, { status: 'ok' });
    if (req.url === '/api/v1/knowledge-bases/kb1/memory-index/capabilities') return respond(res, 200, { data: { engine: 'sqlite-vec', version: 1 } });
    if (req.url.startsWith('/api/v1/knowledge-bases/kb1/images?')) return respond(res, 200, { data: images, total: images.length });
    if (req.url.startsWith('/api/v1/knowledgebase/kb1/wiki/pages?')) return respond(res, 200, { pages: wikiPages, total: wikiPages.length });
    if (req.url.startsWith('/api/v1/knowledgebase/kb1/wiki/pages/')) {
      const slug = req.url.slice('/api/v1/knowledgebase/kb1/wiki/pages/'.length).split('/').map(decodeURIComponent).join('/');
      const detail = wikiPageDetails[slug];
      return detail ? respond(res, 200, detail) : respond(res, 404, { error: 'not found' });
    }
    if (req.url === '/api/v1/knowledge-bases/kb1/knowledge/ref') return respond(res, 200, { data: { id: 'k1' } });
    if (req.url === '/api/v1/knowledge/k1/reparse') return respond(res, 200, { success: true });
    if (req.url === '/api/v1/knowledge/k1' && req.method === 'GET') {
      return respond(res, 200, { data: { id: 'k1', parse_status: 'completed', pending_subtasks_count: 0 } });
    }
    if (req.url.startsWith('/api/v1/knowledge/') && req.method === 'GET') {
      const id = decodeURIComponent(req.url.slice('/api/v1/knowledge/'.length));
      const detail = knowledgeDetails[id];
      return detail ? respond(res, 200, { data: detail }) : respond(res, 404, { error: 'not found' });
    }
    if (req.url === '/api/v1/knowledge/k1' && req.method === 'DELETE') {
      if (rejectDelete) return respond(res, 503, { error: 'unavailable' });
      return respond(res, 200, { success: true });
    }
    if (req.url.startsWith('/api/v1/chunks/k1')) {
      return respond(res, 200, { data: [{ seq_id: 2, content: 'beta' }, { seq_id: 1, content: 'alpha' }] });
    }
    if (req.url === '/api/v1/knowledge-bases/kb1/hybrid-search') {
      return respond(res, 200, {
        data: [{ knowledge_id: 'k1', content: 'alpha', score: 1, chunk_index: 0, start_at: 0, end_at: 5 }],
      });
    }
    return respond(res, 404, { error: 'unexpected ' + req.url });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, calls, port: server.address().port, rejectDeletes: (value) => { rejectDelete = value; } };
};

const waitFor = async (predicate, timeoutMs = 5_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
};

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

const setup = async ({ fsPromises, images = [], wikiPages = [], wikiPageDetails = {}, knowledgeDetails = {}, resolveModelBinding } = {}) => {
  const backend = await startFakeBackend({ images, wikiPages, wikiPageDetails, knowledgeDetails });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-runtime-'));
  const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-files-'));
  await fs.writeFile(path.join(libraryRoot, 'a.md'), '# alpha\n\nbody');
  await fs.writeFile(path.join(libraryRoot, 'skip.exe'), 'binary');
  const past = new Date(Date.now() - 60_000);
  await fs.utimes(path.join(libraryRoot, 'a.md'), past, past);

  const deleteResponses = [];
  const settings = {
    knowledgeLibraryEnabled: true,
    embeddedKnowledgePort: backend.port,
    embeddedKnowledgeTenantId: 5,
    embeddedKnowledgeApiKey: 'runtime-token',
    embeddedKnowledgeBaseId: 'kb1',
    embeddedKnowledgeDefaultsVersion: DEFAULTS_VERSION,
  };
  const runtime = createKnowledgeLibraryRuntime({
    dataDir,
    readSettings: async () => settings,
    saveSettings: async (patch) => Object.assign(settings, patch),
    resolveBinaryPath: () => '/bin/true',
    fsPromises,
    ...(resolveModelBinding ? { resolveModelBinding } : {}),
    fetchImpl: (url, options) => {
      if (options?.method === 'DELETE' && deleteResponses.length) {
        backend.calls.push({ method: 'DELETE', url: new URL(url).pathname });
        return Promise.resolve(Response.json({}, { status: deleteResponses.shift() }));
      }
      return fetch(url, options);
    },
  });
  cleanups.push(() => runtime.stop());
  cleanups.push(() => new Promise((resolve) => backend.server.close(resolve)));
  return { runtime, backend, libraryRoot, settings, dataDir, deleteResponses };
};

describe('local library lookup', () => {
  it('finds retained ready titles while the semantic backend has not started', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-library-local-search-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeDocuments({ d1: { id: 'd1', libraryId: 'l1', absPath: '/docs/architecture.md', relPath: 'architecture.md', title: '架构优化检查', state: 'ready', knowledgeId: 'k1' } });
    const runtime = createKnowledgeLibraryRuntime({ dataDir, readSettings: async () => ({}) });
    await expect(runtime.search({ query: '架构优化检查' })).resolves.toMatchObject({
      documents: [{ documentId: 'd1', title: '架构优化检查' }], passages: [],
      availability: { state: 'degraded', reason: 'semantic_unavailable' },
    });
  });
});

const setupConfiguredBackend = async ({ adopted = false, provisioned = true, dictionary = false, prepareModelBindings = false, captureAccountKeyOwner, probeHealth, beforeModelCreate = async () => {} } = {}) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-model-hosts-'));
  vi.stubEnv('OPENCHAMBER_EMBEDDED_KNOWLEDGE_IMPORT_DB', path.join(dataDir, 'absent-import.db'));
  const binaryPath = dictionary ? path.join(dataDir, 'backend/embedded-knowledge') : '/fixture/embedded-knowledge';
  const dictionaryPath = path.join(path.dirname(binaryPath), 'jieba-dict');
  if (dictionary) {
    await fs.mkdir(dictionaryPath, { recursive: true });
    for (const name of ['jieba.dict.utf8', 'hmm_model.utf8', 'user.dict.utf8', 'idf.utf8', 'stop_words.utf8']) await fs.writeFile(path.join(dictionaryPath, name), 'fixture');
  }
  const enterpriseEnv = {};
  const store = createKnowledgeLibraryStore({ dataDir });
  let runtime;
  const modelConfiguration = createModelConfigurationRuntime({
    dataDir,
    ...(prepareModelBindings ? { prepareBindingChange: (...args) => runtime.prepareModelBindingChange(...args) } : {}),
    enterpriseOptions: {
      env: enterpriseEnv,
      readFile: () => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); },
    },
  });
  const settings = {
    knowledgeLibraryEnabled: true,
    embeddedKnowledgePort: 17809,
    embeddedKnowledgeTenantId: 5,
    embeddedKnowledgeLocalEmail: 'fixture@local.invalid',
    embeddedKnowledgeLocalPassword: 'fixture-password',
    embeddedKnowledgeDefaultsVersion: provisioned ? DEFAULTS_VERSION : 0,
  };
  if (provisioned) {
    settings.embeddedKnowledgeApiKey = 'fixture-runtime-token';
    settings.embeddedKnowledgeBaseId = 'kb1';
  }
  const models = provisioned ? [
    { id: 'e1', name: 'text-embedding-v4', type: 'Embedding', parameters: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' } },
    { id: 'v1', name: 'legacy-vision', type: 'VLLM', parameters: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' } },
  ] : [];
  const base = { id: 'kb1', name: 'Fixture', embedding_model_id: 'e1', vlm_config: { enabled: true, model_id: 'v1' } };
  let baseCreated = provisioned;
  const spawns = [];
  const updates = [];
  const reparses = [];
  const deletes = [];
  const reparseBodies = [];
  const parser = {};
  let child = null;
  let kills = 0;
  let rejectModelUpdates = false;
  let modelListFailure = null;
  let activeHosts = 'dashscope.aliyuncs.com';
  let searchBarrier = null;
  let searchEntered = null;
  let spawnFailure = null;
  let externalRunning = adopted;
  let adoptOnRestart = false;
  let settingsReads = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname;
    if (route === '/health' && probeHealth) return probeHealth(options.signal);
    if (route === '/health') return json({ status: child || externalRunning ? 'ok' : 'stopped' }, child || externalRunning ? 200 : 503);
    if (route === '/api/v1/auth/login') return json({ token: 'fixture-session', user: { tenant_id: 5 } });
    if (route === '/api/v1/models') {
      if (options.method === 'POST') {
        await beforeModelCreate();
        const model = JSON.parse(options.body);
        const host = new URL(model.parameters.base_url).hostname.replace(/^\[|\]$/g, '');
        if (!activeHosts.split(',').includes(host)) return json({ error: 'SSRF rejected fixture model host' }, 500);
        const created = { ...model, id: `m${models.length + 1}` };
        models.push(created);
        return json({ data: created });
      }
      if (modelListFailure === 'unavailable') return json({ error: 'offline' }, 503);
      if (modelListFailure === 'malformed') return json({ data: {} });
      return json({ data: models });
    }
    const modelRoute = /^\/api\/v1\/models\/([^/]+)(\/credentials)?$/.exec(route);
    if (modelRoute && options.method === 'PUT') {
      const stored = models.find((entry) => entry.id === decodeURIComponent(modelRoute[1]));
      if (!stored) return json({ error: 'Fixture model not found' }, 404);
      const body = JSON.parse(options.body);
      if (modelRoute[2]) {
        for (const field of ['api_key', 'app_secret']) {
          if (body[field]) stored.parameters[field] = body[field];
        }
        return json({ data: { fields: {
          api_key: { configured: Boolean(stored.parameters.api_key) },
          app_secret: { configured: Boolean(stored.parameters.app_secret) },
        } } });
      }
      const host = new URL(body.parameters.base_url).hostname.replace(/^\[|\]$/g, '');
      if (rejectModelUpdates || !activeHosts.split(',').includes(host)) return json({ error: 'SSRF rejected fixture model host' }, 500);
      const { api_key, app_secret } = stored.parameters;
      Object.assign(stored, body, { parameters: { ...body.parameters, api_key, app_secret } });
      updates.push(body);
      return json({ data: { ...stored, parameters: { ...stored.parameters, api_key: undefined, app_secret: undefined } } });
    }
    if (route === '/api/v1/knowledge-bases') {
      if (options.method === 'POST') {
        Object.assign(base, JSON.parse(options.body));
        baseCreated = true;
        return json({ data: base });
      }
      return json({ data: baseCreated ? [base] : [] });
    }
    if (route === '/api/v1/knowledge-bases/kb1') {
      if (options.method === 'PUT') Object.assign(base, JSON.parse(options.body));
      return json({ data: base });
    }
    if (route === '/api/v1/system/parser-engines') return json({ data: [{ Name: 'paddleocr_vl_cloud', Available: Boolean(parser.paddleocr_vl_cloud_token) }] });
    if (route === '/api/v1/tenants/kv/parser-engine-config') {
      if (options.method === 'PUT') Object.assign(parser, JSON.parse(options.body));
      return json({ data: parser });
    }
    if (route === '/api/v1/tenants/5/api-keys') return json({ data: { id: 'key1', token: 'fixture-runtime-token' } });
    if (route === '/api/v1/knowledge-bases/kb1/knowledge') return json({ data: [], total: 0 });
    const reparseMatch = /^\/api\/v1\/knowledge\/([^/]+)\/reparse$/.exec(route);
    if (reparseMatch && options.method === 'POST') {
      reparses.push(decodeURIComponent(reparseMatch[1]));
      reparseBodies.push(JSON.parse(options.body));
      return json({ success: true });
    }
    const knowledgeMatch = /^\/api\/v1\/knowledge\/([^/]+)$/.exec(route);
    if (knowledgeMatch && options.method === 'DELETE') {
      deletes.push(knowledgeMatch[1]);
      return json({ success: true });
    }
    if (knowledgeMatch && (options.method ?? 'GET') === 'GET') {
      return json({ data: { id: decodeURIComponent(knowledgeMatch[1]), parse_status: 'completed', pending_subtasks_count: 0 } });
    }
    if (route === '/api/v1/knowledge-bases/kb1/hybrid-search') {
      searchEntered?.();
      if (searchBarrier) await searchBarrier;
      return json({ data: [] });
    }
    if (route === '/api/v1/knowledge-bases/kb1/memory-index/embed') {
      const body = JSON.parse(options.body);
      return json({ data: { vectors: body.texts.map(() => [1, 0]), space_id: 'fixture-space', dimensions: 2 } });
    }
    throw new Error(`Unexpected fixture backend route ${route}`);
  };
  runtime = createKnowledgeLibraryRuntime({
    dataDir,
    readSettings: async () => { settingsReads += 1; return settings; },
    saveSettings: async (patch) => Object.assign(settings, patch),
    resolveBinaryPath: () => binaryPath,
    resolveModelBinding: modelConfiguration.resolveBinding,
    captureAccountKeyOwner,
    fetchImpl,
    spawnImpl: (_binary, _args, options) => {
      spawns.push(options.env);
      if (spawnFailure) {
        const error = spawnFailure;
        spawnFailure = null;
        throw error;
      }
      activeHosts = options.env.SSRF_WHITELIST_EXTRA;
      const current = new EventEmitter();
      current.exitCode = null;
      current.stderr = new EventEmitter();
      current.kill = () => {
        kills += 1;
        current.exitCode = 0;
        child = null;
        if (adoptOnRestart) externalRunning = true;
        current.emit('exit', 0, null);
      };
      child = current;
      return current;
    },
    log: { warn() {} },
  });
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  cleanups.push(() => runtime.stop());
  const connectPurpose = async (purpose, baseUrl, apiKey, model) => {
    const { revision, connections } = await modelConfiguration.getPublicConfiguration();
    const name = `Fixture ${purpose}`;
    const existing = connections.find((connection) => connection.name === name);
    const connectionInput = { name, providerId: purpose === 'ocr' ? 'llmrouter' : 'deepseek', protocol: 'openai-compatible', baseUrl, apiKey };
    if (existing) connectionInput.id = existing.id;
    const configuration = await modelConfiguration.saveConnection({ revision, connection: connectionInput });
    const connection = configuration.connections.find((entry) => entry.name === name);
    return modelConfiguration.saveBinding(purpose, { revision: configuration.revision, binding: { connectionId: connection.id, model, parameters: {} } });
  };
  return {
    runtime, modelConfiguration, enterpriseEnv, models, spawns, updates, reparses, deletes, reparseBodies, store, dictionaryPath, parser, settings,
    settingsReads: () => settingsReads,
    connectOcr: () => connectPurpose('ocr', 'https://llmrouter.quukk.com/v1', 'fixture-account-key', 'PaddleOCR-VL-1.8'),
    connectVision: (baseUrl = 'https://api.deepseek.com/v1', apiKey = 'fixture-vision-key') => connectPurpose('vision', baseUrl, apiKey, 'deepseek-flash'),
    connectEmbedding: () => connectPurpose('embedding', 'https://embed.fixture.example/v1', 'fixture-embedding-key', 'fixture-embedding'),
    kills: () => kills,
    failModelList: (failure) => { modelListFailure = failure; },
    rejectModelUpdates: () => { rejectModelUpdates = true; },
    failNextSpawn: () => { spawnFailure = new Error('Fixture spawn failed'); },
    adoptOnNextRestart: () => { adoptOnRestart = true; },
    holdSearch: () => {
      let release;
      searchBarrier = new Promise((resolve) => { release = resolve; });
      const entered = new Promise((resolve) => { searchEntered = resolve; });
      return { entered, release: () => { searchBarrier = null; searchEntered = null; release(); } };
    },
  };
};

describe('knowledge worker shutdown', () => {
  it('aborts pending readiness and skips queued starts once shutdown begins', async () => {
    const entered = Promise.withResolvers();
    const probeHealth = vi.fn((signal) => {
      entered.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const f = await setupConfiguredBackend({ probeHealth });
    const starting = f.runtime.start();
    const signal = await entered.promise;
    const queued = f.runtime.start();
    await f.runtime.prepareForShutdown();
    await Promise.all([starting, queued, f.runtime.start()]);
    expect(signal.aborted).toBe(true);
    expect(probeHealth).toHaveBeenCalledTimes(1);
    expect(f.spawns).toHaveLength(0);
    expect(f.runtime.status().backend.state).toBe('stopped');
  });

  it('keeps a ready worker available until its consumers finish draining', async () => {
    const f = await setupConfiguredBackend();
    await f.runtime.start();
    await f.runtime.prepareForShutdown();
    expect(f.runtime.status().backend.state).toBe('running');
    expect(f.kills()).toBe(0);
    await f.runtime.stop();
    expect(f.kills()).toBe(1);
  });
});

describe('portable knowledge dictionary', () => {
  it('uses the dictionaries beside the selected backend without a build-machine path', async () => {
    const { runtime, spawns, dictionaryPath } = await setupConfiguredBackend({ dictionary: true });
    await runtime.start();
    expect(spawns[0].JIEBA_DICT_DIR).toBe(dictionaryPath);
  });

  it('fails before spawning when packaged dictionary resources are incomplete', async () => {
    const { runtime, spawns, dictionaryPath } = await setupConfiguredBackend({ dictionary: true });
    await fs.rm(path.join(dictionaryPath, 'hmm_model.utf8'));
    await expect(runtime.start()).rejects.toMatchObject({ code: 'backend_dictionary_missing' });
    expect(spawns).toHaveLength(0);
    expect(runtime.status()).toMatchObject({ backend: { error: 'backend_dictionary_missing' } });
  });
});

it('real configuration preserves an indexed BYOK profile when managed embedding is selected', async () => {
  const f = await setupConfiguredBackend({ prepareModelBindings: true });
  await f.runtime.start();
  const documents = { existing: { id: 'existing', libraryId: 'native-library', knowledgeId: 'native-index', state: 'ready' } };
  await f.store.writeDocuments(documents);
  await f.modelConfiguration.saveConnection({ revision: 0, connection: { name: 'UniHub', providerId: 'unihub', protocol: 'managed-media', baseUrl: 'https://llmrouter.quukk.com/platform/v1' } });
  const before = await f.modelConfiguration.getPublicConfiguration(); const updates = f.updates.length;
  await expect(f.modelConfiguration.saveBinding('embedding', { revision: before.revision, binding: { connectionId: before.connections[0].id, model: 'text-embedding-v4', parameters: { dimensions: 1024 } } })).rejects.toMatchObject({ status: 409, code: 'model_configuration_embedding_rebuild_required' });
  expect(await f.modelConfiguration.getPublicConfiguration()).toEqual(before);
  expect(await f.store.readDocuments()).toEqual(documents); expect(f.updates).toHaveLength(updates);
});

describe('knowledge model hosts', () => {
  it('queues a later start until initialization finishes and then reads its changed enable setting', async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let created;
    const entered = new Promise((resolve) => { created = resolve; });
    const f = await setupConfiguredBackend({ provisioned: false, beforeModelCreate: async () => { created(); await held; } });
    await f.connectEmbedding();
    const first = f.runtime.start();
    await entered;
    const reads = f.settingsReads();
    f.settings.knowledgeLibraryEnabled = false;
    const second = f.runtime.start();
    const readBeforeFirstCompleted = f.settingsReads() !== reads;
    release();
    const results = await Promise.allSettled([first, second]);
    expect(readBeforeFirstCompleted).toBe(false);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(f.models.filter((model) => model.type === 'Embedding')).toHaveLength(1);
    expect(f.spawns).toHaveLength(1);
    expect(f.runtime.status()).toMatchObject({ enabled: false, provisioned: true, backend: { state: 'stopped', error: null } });
  });

  it.each([true, false])('resumes incomplete account OCR initialization after login when provisioned=%s', async (provisioned) => {
    let authenticated = false;
    const f = await setupConfiguredBackend({ provisioned, prepareModelBindings: true, captureAccountKeyOwner: async () => {
      if (!authenticated) throw Object.assign(new Error('owner unavailable'), { code: 'account_key_consumer_owner_unavailable' });
      return { id: 'fixture-owner', assertCurrent: async () => {} };
    } });
    if (!provisioned) await f.connectEmbedding();
    await f.connectOcr();
    await f.runtime.start().catch((error) => { expect(error.code).toBe('account_key_consumer_owner_unavailable'); });
    const blocked = f.runtime.status();
    expect(blocked.backend.state).toBe('running');
    expect(blocked.error ?? blocked.backend.error).toBe('account_key_consumer_owner_unavailable');
    expect(f.parser.paddleocr_vl_cloud_token).toBeUndefined();
    authenticated = true;
    await Promise.all([f.runtime.start(), f.runtime.start()]);
    expect(f.runtime.status()).toMatchObject({ provisioned: true, error: null, backend: { state: 'running', error: null } });
    expect(f.parser.paddleocr_vl_cloud_base_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v2\/ocr\/jobs$/);
    expect(f.spawns).toHaveLength(1);
    expect(f.models.filter((model) => model.type === 'Embedding')).toHaveLength(1);
    const result = await f.runtime.search({ query: 'restored' });
    expect(result).toEqual({ query: 'restored', documents: [], passages: [] });
  });

  it('uses a bounded account OCR parser scope and replaces it after a runtime restart', async () => {
    let captures = 0;
    const f = await setupConfiguredBackend({ prepareModelBindings: true, captureAccountKeyOwner: async () => {
      captures += 1;
      return { id: 'fixture-owner', assertCurrent: async () => {} };
    } });
    await f.connectOcr();
    await f.runtime.start();
    const firstUrl = f.parser.paddleocr_vl_cloud_base_url;
    const firstToken = f.parser.paddleocr_vl_cloud_token;
    expect(firstUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v2\/ocr\/jobs$/);
    expect(firstToken).not.toBe('fixture-account-key');
    expect(f.spawns.at(-1).SSRF_WHITELIST_EXTRA.split(',')).toContain('127.0.0.1');
    expect(captures).toBeGreaterThan(0);
    await f.runtime.stop();
    await expect(fetch(firstUrl)).rejects.toThrow();
    await f.runtime.start();
    expect(f.parser.paddleocr_vl_cloud_token).not.toBe(firstToken);
    expect((await fetch(f.parser.paddleocr_vl_cloud_base_url)).status).toBe(403);
  });

  it('refuses account OCR configuration when the runtime has no account owner resolver', async () => {
    const f = await setupConfiguredBackend({ prepareModelBindings: true });
    await expect(f.connectOcr()).rejects.toMatchObject({ code: 'model_configuration_unsupported_protocol' });
    expect(f.parser).toEqual({});
  });

  it('applies a newly bound host before activating an unprovisioned backend', async () => {
    const { runtime, connectEmbedding, spawns, models } = await setupConfiguredBackend({ provisioned: false });
    await runtime.start();
    await connectEmbedding();
    await expect(runtime.provision('fixture-legacy-key')).resolves.toEqual({ ok: true, knowledgeBaseId: 'kb1' });
    expect(models).toMatchObject([{ name: 'fixture-embedding', parameters: { base_url: 'https://embed.fixture.example/v1' } }]);
    expect(spawns).toHaveLength(3);
    expect(spawns[1].SSRF_WHITELIST_EXTRA.split(',')).toContain('embed.fixture.example');
  });

  it('starts with exact bound hosts and the observed PaddleOCR result hosts', async () => {
    const { runtime, connectVision, spawns, updates, modelConfiguration } = await setupConfiguredBackend();
    await connectVision();
    const { revision } = await modelConfiguration.getPublicConfiguration();
    await modelConfiguration.saveConnection({ revision, connection: {
      name: 'Unbound', providerId: 'custom', protocol: 'openai-compatible', baseUrl: 'https://unbound.example/v1', apiKey: 'fixture-unbound-key',
    } });
    await runtime.start();
    expect(spawns[0].SSRF_WHITELIST_EXTRA.split(',')).toEqual(expect.arrayContaining([
      'api.deepseek.com',
      'paddleocr-store.bj.bcebos.com',
      'paddleocr-store-1.bj.bcebos.com',
      'paddleocr-store-2.bj.bcebos.com',
      'paddleocr-store-3.bj.bcebos.com',
      'paddleocr-store-7.bj.bcebos.com',
      'paddleocr-store-9.bj.bcebos.com',
    ]));
    expect(spawns[0].SSRF_WHITELIST_EXTRA).not.toMatch(/unbound\.example|\*|fixture-vision-key/);
    expect(updates.at(-1)).toMatchObject({ name: 'deepseek-flash', parameters: { base_url: 'https://api.deepseek.com/v1' } });
  });

  it('applies a new bound host before concurrent consumers and retains it on key rotation and unbinding', async () => {
    const { runtime, connectVision, spawns, models, modelConfiguration, kills } = await setupConfiguredBackend();
    await runtime.start();
    await connectVision('https://coding.dashscope.aliyuncs.com/v1');
    const results = await Promise.all([runtime.search({ query: 'one' }), runtime.search({ query: 'two' })]);
    expect(results.every((result) => Array.isArray(result.passages))).toBe(true);
    expect(spawns).toHaveLength(2);
    expect(kills()).toBe(1);
    expect(spawns[1].SSRF_WHITELIST_EXTRA.split(',')).toContain('coding.dashscope.aliyuncs.com');
    await connectVision('https://coding.dashscope.aliyuncs.com/v1', 'fixture-rotated-key');
    await runtime.search({ query: 'rotated' });
    expect(models.find((model) => model.id === 'v1').parameters.api_key).toBe('fixture-rotated-key');
    const { revision } = await modelConfiguration.getPublicConfiguration();
    await modelConfiguration.saveBinding('vision', { revision, binding: null });
    await runtime.search({ query: 'unbound' });
    expect(spawns).toHaveLength(2);
    expect(kills()).toBe(1);
  });

  it('does not restart an adopted backend when a new bound host needs its owner', async () => {
    const { runtime, connectVision, spawns, kills } = await setupConfiguredBackend({ adopted: true });
    await runtime.start();
    await connectVision();
    await expect(runtime.search({ query: 'one' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'model_configuration_knowledge_restart_required' } });
    await expect(runtime.search({ query: 'retry' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'model_configuration_knowledge_restart_required' } });
    expect(spawns).toEqual([]);
    expect(kills()).toBe(0);
  });

  it('does not claim the refreshed environment was applied when restart adopts another owner', async () => {
    const { runtime, connectVision, adoptOnNextRestart, spawns, updates, kills } = await setupConfiguredBackend();
    await runtime.start();
    await connectVision();
    adoptOnNextRestart();
    await expect(runtime.search({ query: 'first' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'model_configuration_knowledge_restart_required' } });
    await expect(runtime.search({ query: 'retry' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'model_configuration_knowledge_restart_required' } });
    expect(spawns).toHaveLength(1);
    expect(kills()).toBe(1);
    expect(updates).toEqual([]);
  });

  it('preserves an adopted backend rejection code without claiming its environment was applied', async () => {
    const { runtime, connectVision, spawns, kills } = await setupConfiguredBackend({ adopted: true });
    await connectVision();
    await expect(runtime.start()).rejects.toMatchObject({ code: 'backend_error', name: 'ProvisionError' });
    expect(spawns).toEqual([]);
    expect(kills()).toBe(0);
  });

  it('waits for an in-flight search before restarting for a newly bound host', async () => {
    const { runtime, connectVision, holdSearch, spawns, kills, store } = await setupConfiguredBackend();
    await runtime.start();
    await store.writeDocuments({ d1: { id: 'd1', libraryId: 'l1', relPath: 'a.md', absPath: '/fixture/a.md', state: 'ready', knowledgeId: 'k1' } });
    const held = holdSearch();
    const first = runtime.search({ query: 'first' });
    await held.entered;
    await connectVision();
    const second = runtime.search({ query: 'second' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(kills()).toBe(0);
    held.release();
    await Promise.all([first, second]);
    expect(spawns).toHaveLength(2);
    expect(kills()).toBe(1);
  });

  it('uses an exact unbracketed IPv6 host for a local knowledge binding', async () => {
    const { runtime, connectVision, spawns } = await setupConfiguredBackend();
    await connectVision('http://[::1]:11434/v1');
    await runtime.start();
    expect(spawns[0].SSRF_WHITELIST_EXTRA.split(',')).toContain('::1');
    expect(spawns[0].SSRF_WHITELIST_EXTRA).not.toContain('[::1]');
  });

  it('retries a failed environment refresh without treating its host as applied', async () => {
    const { runtime, connectVision, failNextSpawn, spawns, kills } = await setupConfiguredBackend();
    await runtime.start();
    await connectVision();
    failNextSpawn();
    await expect(runtime.search({ query: 'first' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'semantic_unavailable' } });
    await expect(runtime.search({ query: 'retry' })).resolves.toMatchObject({ query: 'retry', passages: [] });
    expect(spawns).toHaveLength(3);
    expect(kills()).toBe(1);
  });

  it('refuses enterprise external binding resolution before any restart or model write', async () => {
    const { runtime, connectVision, enterpriseEnv, spawns, updates } = await setupConfiguredBackend();
    await runtime.start();
    await connectVision();
    enterpriseEnv.OPENCHAMBER_ENTERPRISE_MODE = '1';
    await expect(runtime.search({ query: 'one' })).resolves.toMatchObject({ availability: { state: 'degraded', reason: 'enterprise_mode' } });
    expect(spawns).toHaveLength(1);
    expect(updates).toEqual([]);
  });

  it.each(['https://safe.example,*.example/v1', 'https://safe.example%2cother.example/v1', 'https://*.example/v1'])(
    'rejects whitelist rule syntax in a saved endpoint %s', async (baseUrl) => {
      const { runtime, connectVision, spawns } = await setupConfiguredBackend();
      await connectVision(baseUrl);
      await expect(runtime.start()).rejects.toMatchObject({ code: 'model_configuration_invalid_input' });
      expect(spawns).toEqual([]);
    },
  );

  it('maps an asynchronous post-provision synchronization failure into the provision result', async () => {
    const { runtime, connectVision, rejectModelUpdates } = await setupConfiguredBackend();
    await connectVision('https://dashscope.aliyuncs.com/compatible-mode/v1');
    await runtime.start();
    rejectModelUpdates();
    await expect(runtime.provision('fixture-legacy-key')).resolves.toEqual({ error: 'backend_error' });
    expect(runtime.status().error).toBe('backend_error');
  });
});

describe('managed knowledge safety gate', () => {
  it.each(['embedding','rerank','vision','ocr'])('does not start or adopt the backend with a managed %s binding', async purpose => {
    const f=await setup({resolveModelBinding:async requested=>requested===purpose ? {purpose,protocol:'managed-media',model:'fixture'} : null});
    await expect(f.runtime.start()).rejects.toMatchObject({code:'model_configuration_managed_unavailable'});
    expect(f.backend.calls).toEqual([]);
  });
  it('resumes queued work after the binding returns to BYOK without another scan', async () => {
    let armed=false, managed=false, count=0;
    const f=await setup({resolveModelBinding:async purpose=>{
      if (armed && ++count===9) managed=true;
      return managed && purpose==='embedding' ? {purpose,protocol:'managed-media',model:'fixture'} : null;
    }});
    await f.runtime.start(); armed=true;
    const added=await f.runtime.addLibrary(f.libraryRoot);
    expect(await waitFor(async()=>f.runtime.status().error==='model_configuration_managed_unavailable')).toBe(true);
    expect(await waitFor(()=>count>=10,3500)).toBe(true);
    expect(f.backend.calls.filter(call=>call.url.endsWith('/knowledge/ref'))).toHaveLength(0);
    armed=false; managed=false;
    expect(await waitFor(async()=>(await f.runtime.listDocuments({libraryId:added.library.id})).documents.some(doc=>doc.state==='ready'),4500)).toBe(true);
    expect(f.backend.calls.filter(call=>call.url.endsWith('/knowledge/ref'))).toHaveLength(1);
  }, 8000);
  it('refuses real indexing and search routes after a managed binding is selected, without touching the backend', async () => {
    let managed=false;
    const f=await setup({resolveModelBinding:async purpose=>managed && purpose==='embedding' ? {purpose,protocol:'managed-media',model:'fixture'} : null});
    await f.runtime.start(); const app=express(); registerKnowledgeLibraryRoutes(app,{runtime:f.runtime});
    const preview=await request(app).post('/api/knowledge-library/libraries/preview').send({path:f.libraryRoot}); expect(preview.status).toBe(200);
    managed=true; const before=f.backend.calls.length;
    const add=await request(app).post('/api/knowledge-library/libraries').send({path:f.libraryRoot}); expect(add.status).toBe(503); expect(add.body.error).toBe('model_configuration_managed_unavailable');
    const scan=await request(app).post('/api/knowledge-library/rescan'); expect(scan.status).toBe(503); expect(scan.body.error).toBe('model_configuration_managed_unavailable');
    const search=await request(app).post('/api/knowledge-library/search').send({query:'private'}); expect(search.status).toBe(503); expect(search.body.error).toBe('model_configuration_managed_unavailable');
    const rebuild=await request(app).post('/api/knowledge-library/rebuild'); expect(rebuild.status).toBe(503);
    expect(rebuild.body.error).toBe('model_configuration_managed_unavailable');
    expect(await f.runtime.readLibraries()).toEqual([]); expect(f.backend.calls.slice(before)).toEqual([]);
  });
});

describe('knowledge library runtime end to end', () => {
  it('links gallery images to their exact source beyond the limited document list', async () => {
    const { runtime, dataDir } = await setup({ images: [
      { id: 'i1', knowledge_id: 'k2', source_name: 'report.pdf', caption: 'Second report', url: 'resource://second' },
      { id: 'i2', knowledge_id: 'k1', source_name: 'report.pdf', caption: 'First report', url: 'resource://first' },
    ] });
    await runtime.start();
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeDocuments({
      d1: { id: 'd1', libraryId: 'l1', relPath: 'reports/report.pdf', absPath: '/first/reports/report.pdf', state: 'ready', knowledgeId: 'k1' },
      d2: { id: 'd2', libraryId: 'l2', relPath: 'report.pdf', absPath: '/second/report.pdf', state: 'ready', knowledgeId: 'k2' },
    });

    const visibleDocuments = await runtime.listDocuments({ limit: 1 });
    expect(visibleDocuments.documents.map(({ id }) => id)).toEqual(['d2']);
    await expect(runtime.listImages()).resolves.toEqual({ images: [
      { id: 'i1', source: { documentId: 'd2', path: '/second/report.pdf', relPath: 'report.pdf' }, sourceName: 'report.pdf', caption: 'Second report', url: 'resource://second' },
      { id: 'i2', source: { documentId: 'd1', path: '/first/reports/report.pdf', relPath: 'reports/report.pdf' }, sourceName: 'report.pdf', caption: 'First report', url: 'resource://first' },
    ], total: 2 });
  });

  it('leaves gallery sources unlinked when their knowledge record has no ready ledger document', async () => {
    const { runtime, dataDir } = await setup({ images: [
      { id: 'unknown', knowledge_id: 'external', source_name: 'report.pdf', caption: '', url: 'resource://unknown' },
      { id: 'missing', knowledge_id: 'missing', source_name: 'report.pdf', caption: '', url: 'resource://missing' },
      { id: 'parsing', knowledge_id: 'parsing', source_name: 'report.pdf', caption: '', url: 'resource://parsing' },
      { id: 'no-source', source_name: 'report.pdf', caption: '', url: 'resource://no-source' },
    ] });
    await runtime.start();
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeDocuments({
      d1: { id: 'd1', libraryId: 'l1', relPath: 'report.pdf', absPath: '/first/report.pdf', state: 'ready', knowledgeId: 'k1' },
      d2: { id: 'd2', libraryId: 'l1', relPath: 'old/report.pdf', absPath: '/first/old/report.pdf', state: 'missing', knowledgeId: 'missing' },
      d3: { id: 'd3', libraryId: 'l1', relPath: 'new/report.pdf', absPath: '/first/new/report.pdf', state: 'parsing', knowledgeId: 'parsing' },
      d4: { id: 'd4', libraryId: 'l1', relPath: 'draft/report.pdf', absPath: '/first/draft/report.pdf', state: 'ready' },
    });

    const result = await runtime.listImages();
    expect(result.images.map(({ id, source }) => ({ id, source }))).toEqual([
      { id: 'unknown', source: null },
      { id: 'missing', source: null },
      { id: 'parsing', source: null },
      { id: 'no-source', source: null },
    ]);
  });

  it('adopts the backend, indexes a folder, searches it, reads it and removes it', async () => {
    const { runtime, backend, libraryRoot } = await setup();
    const status = await runtime.start();
    expect(status.backend.state).toBe('running');

    const preview = await runtime.previewLibrary(libraryRoot);
    expect(preview).toMatchObject({ total: 2, indexable: 1, skipped: 1 });
    expect(preview.estimate.tokensMin).toBeGreaterThan(0);
    expect(preview.estimate.tokensMax).toBeGreaterThanOrEqual(preview.estimate.tokensMin);
    expect(preview.estimate.secondsMax).toBeGreaterThan(0);

    const added = await runtime.addLibrary(libraryRoot);
    expect(added.library).toMatchObject({ root: libraryRoot, enabled: true });

    const ready = await waitFor(async () => {
      const { documents } = await runtime.listDocuments({ libraryId: added.library.id });
      return documents.some((document) => document.state === 'ready');
    });
    expect(ready).toBe(true);

    const { documents } = await runtime.listDocuments({ libraryId: added.library.id });
    // Unsupported files are counted, not listed: the tree is the index.
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({ relPath: 'a.md', state: 'ready' });
    const libraries = await runtime.readLibraries();
    expect(libraries[0].stats).toMatchObject({ files: 2, indexable: 1, skipped: 1 });
    const registration = backend.calls.find((call) => call.url.endsWith('/knowledge/ref'));
    expect(registration).toBeTruthy();

    const found = await runtime.search({ query: 'a' });
    expect(found.documents.map((entry) => entry.relPath)).toContain('a.md');
    expect(found.passages).toHaveLength(1);

    const document = documents.find((entry) => entry.relPath === 'a.md');
    const content = await runtime.readContent(document.id);
    expect(content.content).toBe('alpha\n\nbeta');

    const removed = await runtime.removeLibrary(added.library.id);
    expect(removed).toEqual({ ok: true });
    expect(await runtime.readLibraries()).toEqual([]);
    expect((await runtime.listDocuments()).documents).toEqual([]);
  });

  it('preserves unreadable paths, reports an incomplete rescan and still reconciles readable siblings', async () => {
    const denied = new Set();
    const check = (file) => {
      if (denied.has(file)) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
    };
    const { runtime, libraryRoot, dataDir } = await setup({ fsPromises: {
      ...fs,
      readdir: async (dir, options) => { check(dir); return fs.readdir(dir, options); },
      lstat: async (file) => { check(file); return fs.lstat(file); },
    } });
    const store = createKnowledgeLibraryStore({ dataDir });
    const library = { id: 'lib', root: libraryRoot, enabled: true };
    const blocked = path.join(libraryRoot, 'sub');
    await fs.mkdir(blocked);
    denied.add(blocked);
    denied.add(path.join(libraryRoot, 'a.md'));
    const record = (relPath) => ({ id: relPath, libraryId: 'lib', relPath, absPath: path.join(libraryRoot, relPath), state: 'ready' });
    const records = ['sub/child/b.md', 'a.md', 'submarine/gone.md'].map(record);
    await store.writeLibraries([library]);
    await store.writeDocuments(Object.fromEntries(records.map((row) => [row.id, row])));
    await runtime.start();
    const app = express();
    registerKnowledgeLibraryRoutes(app, { runtime });
    await request(app).post('/api/knowledge-library/libraries/lib/rescan').expect(400, { error: 'path_unreadable' });
    const ledger = await store.readDocuments();
    expect(ledger['sub/child/b.md']).toEqual(records[0]);
    expect(ledger['a.md']).toEqual(records[1]);
    expect(ledger['submarine/gone.md'].state).toBe('missing');
    denied.clear();
    await runtime.rescan();
    expect((await store.readDocuments())['sub/child/b.md'].state).toBe('missing');
  });

  it('reports an unavailable root while still scanning the other libraries', async () => {
    const { runtime, libraryRoot, dataDir } = await setup();
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeLibraries([
      { id: 'offline', root: path.join(libraryRoot, 'absent'), enabled: true },
      { id: 'live', root: libraryRoot, enabled: true },
    ]);
    await runtime.start();
    await expect(runtime.rescan()).resolves.toEqual({ error: 'path_unreadable' });
    expect((await runtime.listDocuments()).documents).toMatchObject([{ libraryId: 'live', relPath: 'a.md' }]);
  });

  it('checks missing files again at cleanup and preserves the backend ID on a failed deletion', async () => {
    const { runtime, libraryRoot, dataDir, backend } = await setup();
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeLibraries([{ id: 'lib', root: libraryRoot, enabled: true }]);
    const missing = { id: 'd', libraryId: 'lib', relPath: 'a.md', absPath: path.join(libraryRoot, 'a.md'), state: 'missing', knowledgeId: 'k1' };
    await store.writeDocuments({ d: missing });
    await runtime.start();
    await expect(runtime.cleanMissing()).resolves.toEqual({ removed: 0 });
    expect(backend.calls.filter(({ method }) => method === 'DELETE')).toHaveLength(0);
    await fs.rm(missing.absPath);
    await store.writeDocuments({ d: missing, stale: { ...missing, id: 'stale', knowledgeId: 'gone' } });
    backend.rejectDeletes(true);
    await expect(runtime.cleanMissing()).rejects.toMatchObject({ status: 503 });
    expect(await store.readDocuments()).toEqual({ d: missing });
    backend.rejectDeletes(false);
    await expect(runtime.cleanMissing()).resolves.toEqual({ removed: 1 });
    expect(await store.readDocuments()).toEqual({});
  });

  it('removes one file from the library and keeps it out of the next scan', async () => {
    const { runtime, backend, libraryRoot } = await setup();
    await runtime.start();
    const added = await runtime.addLibrary(libraryRoot);
    await waitFor(async () => {
      const { documents } = await runtime.listDocuments({ libraryId: added.library.id });
      return documents.some((document) => document.relPath === 'a.md' && document.state === 'ready');
    });

    const { documents } = await runtime.listDocuments({ libraryId: added.library.id });
    const target = documents.find((document) => document.relPath === 'a.md');
    expect(target).toBeTruthy();
    expect(await runtime.removeDocument(target.id)).toEqual({ ok: true });
    expect((await runtime.listDocuments({ libraryId: added.library.id })).documents).toEqual([]);
    expect(backend.calls.some((call) => call.method === 'DELETE' && call.url === '/api/v1/knowledge/k1')).toBe(true);

    // The file still exists on disk, but a rescan must not bring it back.
    await runtime.rescan(added.library.id);
    expect((await runtime.listDocuments({ libraryId: added.library.id })).documents).toEqual([]);
  });

  it('keeps a document and its scan eligibility until the index can be removed', async () => {
    const { runtime, dataDir, libraryRoot } = await setup();
    const store = createKnowledgeLibraryStore({ dataDir });
    const library = { id: 'lib', root: libraryRoot, enabled: true };
    const document = { id: 'd', libraryId: 'lib', relPath: 'a.md', knowledgeId: 'k1', state: 'ready' };
    await store.writeLibraries([library]);
    await store.writeDocuments({ d: document });

    await expect(runtime.removeDocument('d')).rejects.toMatchObject({ code: 'backend_unavailable' });
    expect(await store.readLibraries()).toEqual([library]);
    expect(await store.readDocuments()).toEqual({ d: document });
    await runtime.start();
    await expect(runtime.removeDocument('d')).resolves.toEqual({ ok: true });
    expect((await store.readLibraries())[0].ignoredPaths).toEqual(['a.md']);
    expect(await store.readDocuments()).toEqual({});
  });

  it('can finish a requested folder purge after a partial backend failure', async () => {
    const { runtime, dataDir, libraryRoot, backend, deleteResponses } = await setup();
    deleteResponses.push(200, 503, 404, 200);
    await runtime.start();
    const store = createKnowledgeLibraryStore({ dataDir });
    const library = { id: 'lib', root: libraryRoot, enabled: false };
    const rows = {
      first: { id: 'first', libraryId: 'lib', knowledgeId: 'k1', state: 'ready' },
      second: { id: 'second', libraryId: 'lib', knowledgeId: 'k2', state: 'ready' },
    };
    await store.writeLibraries([library]);
    await store.writeDocuments(rows);
    const purge = () => runtime.removeLibrary('lib', { deleteRemote: true });
    await expect(purge()).rejects.toMatchObject({ status: 503 });
    expect(await store.readLibraries()).toEqual([library]);
    expect(await store.readDocuments()).toEqual(rows);
    await expect(purge()).resolves.toEqual({ ok: true });
    expect(await store.readLibraries()).toEqual([]);
    expect(await store.readDocuments()).toEqual({});
    const deletions = backend.calls.filter((call) => call.method === 'DELETE').map((call) => call.url);
    expect(deletions).toEqual(['k1', 'k2', 'k1', 'k2'].map((id) => '/api/v1/knowledge/' + id));
  });

  it('can detach a folder without deleting its index even when offline', async () => {
    const { runtime, dataDir, libraryRoot } = await setup();
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeLibraries([{ id: 'lib', root: libraryRoot, enabled: false }]);
    await store.writeDocuments({ d: { id: 'd', libraryId: 'lib', knowledgeId: 'k1', state: 'ready' } });
    await expect(runtime.removeLibrary('lib')).resolves.toEqual({ ok: true });
    expect(await store.readLibraries()).toEqual([]);
    expect(await store.readDocuments()).toEqual({});
  });

  it('holds a freshly written file until it settles, then indexes it', async () => {
    const { runtime, libraryRoot } = await setup();
    await runtime.start();
    const fresh = path.join(libraryRoot, 'fresh.md');
    await fs.writeFile(fresh, '# fresh');
    const added = await runtime.addLibrary(libraryRoot);
    expect(added.library).toBeTruthy();

    const indexed = await waitFor(async () => {
      const { documents } = await runtime.listDocuments({ libraryId: added.library.id });
      return documents.some((document) => document.relPath === 'fresh.md' && document.state === 'ready');
    }, 10_000);
    expect(indexed).toBe(true);
  });

  it('rejects a relative path before touching the backend', async () => {
    const { runtime } = await setup();
    await runtime.start();
    await expect(runtime.addLibrary('relative/dir')).resolves.toEqual({ error: 'path_not_absolute' });
  });

  it('reports not-installed when no binary is configured', async () => {
    const { settings } = await setup();
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-none-'));
    const runtime = createKnowledgeLibraryRuntime({
      dataDir,
      readSettings: async () => settings,
      resolveBinaryPath: () => null,
    });
    cleanups.push(() => runtime.stop());
    const status = await runtime.start();
    expect(status.supported).toBe(false);
    expect(status.backend.state).toBe('not-installed');
  });

  it('keeps the actual start failure after an explicit retry', async () => {
    const backend = await startFakeBackend();
    cleanups.push(() => new Promise((resolve) => backend.server.close(resolve)));
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-start-error-'));
    let failStart = true;
    const runtime = createKnowledgeLibraryRuntime({
      dataDir,
      readSettings: async () => ({
        knowledgeLibraryEnabled: true,
        embeddedKnowledgePort: backend.port,
        embeddedKnowledgeApiKey: 'runtime-token',
        embeddedKnowledgeBaseId: 'kb1',
      }),
      resolveBinaryPath: () => '/fixture/embedded-knowledge',
      resolveModelBinding: async () => {
        if (failStart) {
          throw Object.assign(new Error('invalid saved endpoint'), { code: 'model_configuration_invalid_input' });
        }
        return null;
      },
    });
    cleanups.push(() => runtime.stop());
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

    await expect(runtime.start()).rejects.toMatchObject({ code: 'model_configuration_invalid_input' });
    expect(runtime.status().backend).toMatchObject({
      state: 'stopped',
      error: 'model_configuration_invalid_input',
      logPath: path.join(dataDir, 'embedded-knowledge', 'app.log'),
    });

    const retried = await runtime.reconnect();
    expect(retried.backend).toMatchObject({
      state: 'stopped',
      error: 'model_configuration_invalid_input',
    });

    failStart = false;
    const recovered = await runtime.reconnect();
    expect(recovered.backend).toMatchObject({ state: 'running', error: null });
  });
});

describe('shared memory backend demand', () => {
  const setupMemoryOnly = async () => {
    const { runtime, backend, libraryRoot, settings, dataDir } = await setup();
    settings.knowledgeLibraryEnabled = false;
    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeLibraries([{ id: 'retained', root: libraryRoot, name: 'Retained files', slug: 'retained', enabled: true }]);
    await store.writeDocuments({ retained: { id: 'retained', libraryId: 'retained', absPath: path.join(libraryRoot, 'a.md'), relPath: 'a.md', state: 'queued' } });
    return { runtime, backend, libraryRoot, settings, store, dataDir };
  };

  it('starts memory storage with the document library disabled and keeps document APIs closed', async () => {
    const { runtime, backend, libraryRoot } = await setupMemoryOnly();
    expect((await runtime.start()).enabled).toBe(false);
    expect(runtime.isReady()).toBe(false);
    const response = await runtime.memoryIndex('capabilities');
    expect(response).toMatchObject({ engine: 'sqlite-vec' });
    expect(runtime.status()).toMatchObject({ enabled: false, backend: { state: 'running' } });
    expect(await runtime.listImages()).toEqual({ error: 'backend_unavailable' });
    await expect(runtime.addLibrary(libraryRoot)).rejects.toMatchObject({ code: 'knowledge_library_disabled' });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(backend.calls.some((call) => call.url.includes('/knowledge/ref') || call.url.includes('/hybrid-search') || call.url.includes('/images?'))).toBe(false);
  });

  it('library toggles preserve a demanded memory process and resume only document activity', async () => {
    const { runtime, backend, settings } = await setupMemoryOnly();
    await runtime.setMemoryDemand(true);
    expect(runtime.isReady()).toBe(true);
    settings.knowledgeLibraryEnabled = true; await runtime.start();
    expect(runtime.status().enabled).toBe(true);
    settings.knowledgeLibraryEnabled = false; await runtime.start();
    expect(runtime.status()).toMatchObject({ enabled: false, backend: { state: 'running' } });
    await expect(runtime.memoryIndex('capabilities')).resolves.toMatchObject({ engine: 'sqlite-vec' });
    await runtime.setMemoryDemand(false);
    expect(runtime.isReady()).toBe(false);
    expect(runtime.status().backend.state).toBe('stopped');
    expect(backend.calls.filter((call) => call.url.includes('/memory-index/capabilities'))).toHaveLength(1);
  });

  it('legacy managed cleanup remains available while document activity is disabled', async () => {
    const { runtime, backend, store } = await setupMemoryOnly();
    await runtime.setMemoryDemand(true);
    await store.writeDocuments({});
    await expect(runtime.removeManagedDocument({ projectId: 'p', id: 'new-hy-card' })).resolves.toEqual({ removed: false });
    expect(backend.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('removes retained managed document content and its backend row in memory-only mode', async () => {
    const { runtime, backend, store, dataDir } = await setupMemoryOnly();
    await runtime.setMemoryDemand(true);
    const hash = (text) => createHash('sha256').update(text).digest('hex');
    const id = `conversation-memory:${hash('p')}:${hash('legacy')}`;
    const file = path.join(dataDir, 'knowledge-library', 'managed', hash('p'), `${hash('legacy')}.md`);
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'Retained source prose.');
    await store.writeDocuments({ [id]: { id, libraryId: `conversation-memory:${hash('p')}`, absPath: file,
      relPath: `${hash('legacy')}.md`, knowledgeId: 'k1', state: 'ready' } });
    await expect(runtime.removeManagedDocument({ projectId: 'p', id: 'legacy' })).resolves.toEqual({ removed: true, documentId: id });
    expect(await store.readDocuments()).toEqual({});
    await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(backend.calls.filter((call) => call.method === 'DELETE')).toEqual([{ method: 'DELETE', url: '/api/v1/knowledge/k1' }]);
  });
});

describe('wiki enablement defaults and toggle', () => {
  it('enables wiki and wires the synthesis model once when upgrading from an older defaults version', async () => {
    const f = await setupConfiguredBackend({ provisioned: true });
    f.settings.embeddedKnowledgeDefaultsVersion = DEFAULTS_VERSION - 1;
    await f.runtime.start();
    expect(f.settings.embeddedKnowledgeDefaultsVersion).toBe(DEFAULTS_VERSION);
    expect((await f.runtime.getStatus()).wiki).toEqual({
      supported: true,
      enabled: true,
      synthesisModelConfigured: true,
    });
  });

  it.each(['unavailable', 'malformed'])('refuses Wiki backfill when the current model list is %s', async (failure) => {
    const f = await setupConfiguredBackend();
    await f.runtime.start();
    await f.runtime.setWikiEnabled(true);
    const doc = { id: 'd', libraryId: 'l', state: 'ready', knowledgeId: 'k', relPath: 'one.md' };
    await f.store.writeLibraries([{ id: 'l', root: '/fixture', enabled: true }]);
    await f.store.writeDocuments({ d: doc });
    const app = express();
    registerKnowledgeLibraryRoutes(app, { runtime: f.runtime });
    f.failModelList(failure);
    await request(app).post('/api/knowledge-library/wiki/backfill').send({}).expect(503, { error: 'backend_unavailable' });
    expect(await f.store.readDocuments()).toEqual({ d: doc });
    expect(f.reparses).toEqual([]);
    f.failModelList(null);
    await expect(f.runtime.backfillWiki({ libraryId: 'unrelated' })).resolves.toEqual({ queued: 0 });
    expect((await f.runtime.getStatus()).wiki.synthesisModelConfigured).toBe(true);
    f.models.splice(1);
    await expect(f.runtime.backfillWiki()).resolves.toEqual({ error: 'wiki_synthesis_model_missing' });
  });

  it('toggles wiki on and off via setWikiEnabled while preserving chunking config and reporting status', async () => {
    const f = await setupConfiguredBackend({ provisioned: true });
    await f.runtime.start();

    const disabled = await f.runtime.setWikiEnabled(false);
    expect(disabled).toMatchObject({ supported: true, enabled: false });
    expect((await f.runtime.getStatus()).wiki).toMatchObject({ supported: true, enabled: false });

    const enabled = await f.runtime.setWikiEnabled(true);
    expect(enabled).toEqual({ supported: true, enabled: true, synthesisModelConfigured: true });
    expect((await f.runtime.getStatus()).wiki).toEqual({ supported: true, enabled: true, synthesisModelConfigured: true });
  });

  it('queues a large failed batch without deleting references or starting work for paused libraries', async () => {
    const f = await setupConfiguredBackend();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-retry-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    await f.store.writeLibraries([
      { id: 'active', root, enabled: true },
      { id: 'paused', root: path.join(root, 'paused'), enabled: false },
    ]);
    const failed = (id, libraryId) => ({
      id, libraryId, relPath: id, absPath: path.join(root, id), state: 'failed', knowledgeId: 'k-' + id,
    });
    const documents = Object.fromEntries(Array.from({ length: 1311 }, (_, index) => {
      const id = index + '.md';
      return [id, failed(id, 'active')];
    }));
    documents.paused = failed('paused', 'paused');
    await f.store.writeDocuments(documents);
    await f.runtime.start();

    await expect(f.runtime.retryFailed()).resolves.toEqual({ queued: 1311 });
    await f.runtime.listDocuments({ limit: 1 });
    expect(f.deletes).toHaveLength(0);
    const ledger = await f.store.readDocuments();
    expect(ledger.paused).toEqual(documents.paused);
    expect(ledger['1310.md']).toMatchObject({ state: 'queued', knowledgeId: 'k-1310.md' });
  });

  it.each(['single', 'batch', 'wiki', 'rebuild'])('keeps failed references and resets stale parser choices on %s retry', async (action) => {
    const f = await setupConfiguredBackend();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-retry-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    const absPath = path.join(root, 'a.md');
    await fs.writeFile(absPath, 'same');
    const { size, mtimeMs } = await fs.stat(absPath);
    await f.store.writeLibraries([{ id: 'lib', root, enabled: true }]);
    await f.store.writeDocuments({
      d: { id: 'd', libraryId: 'lib', relPath: 'a.md', absPath, size, mtimeMs, state: 'failed', knowledgeId: 'k-original',
        parseStatus: 'failed', lastError: { code: 'parse_failed' }, sha256: createHash('sha256').update('same').digest('hex') },
    });
    await f.runtime.start();
    if (action === 'single') await f.runtime.retryDocument('d');
    if (action === 'batch') await f.runtime.retryFailed();
    if (action === 'wiki') {
      await f.runtime.setWikiEnabled(true);
      await f.runtime.backfillWiki();
    }
    if (action === 'rebuild') await f.runtime.rebuild();
    expect(f.deletes).toHaveLength(0);
    await vi.waitFor(async () => expect((await f.store.readDocuments()).d).toMatchObject({
      state: 'ready', knowledgeId: 'k-original', parseStatus: 'completed',
    }));
    expect(f.reparses).toEqual(['k-original']);
    expect(f.reparseBodies).toEqual([{ process_config: {} }]);
  });

  it('reparses unchanged documents on demand via backfillWiki (all or single library) and rebuild', async () => {
    const f = await setupConfiguredBackend({ provisioned: true });
    const rootA = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-a-'));
    const rootB = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-b-'));
    cleanups.push(() => fs.rm(rootA, { recursive: true, force: true }));
    cleanups.push(() => fs.rm(rootB, { recursive: true, force: true }));
    const fileA = path.join(rootA, 'a.md');
    const fileB = path.join(rootB, 'b.md');
    await fs.writeFile(fileA, 'alpha');
    await fs.writeFile(fileB, 'beta');
    const statA = await fs.stat(fileA);
    const statB = await fs.stat(fileB);
    await f.store.writeLibraries([
      { id: 'lib-a', root: rootA, name: 'A', slug: 'a', enabled: true },
      { id: 'lib-b', root: rootB, name: 'B', slug: 'b', enabled: true },
    ]);
    const sha = (text) => createHash('sha256').update(text).digest('hex');
    await f.store.writeDocuments({
      'doc-a': { id: 'doc-a', libraryId: 'lib-a', relPath: 'a.md', absPath: fileA, size: statA.size, mtimeMs: statA.mtimeMs, state: 'ready', knowledgeId: 'k-a', sha256: sha('alpha') },
      'doc-b': { id: 'doc-b', libraryId: 'lib-b', relPath: 'b.md', absPath: fileB, size: statB.size, mtimeMs: statB.mtimeMs, state: 'ready', knowledgeId: 'k-b', sha256: sha('beta') },
    });
    await f.runtime.start();

    await f.runtime.setWikiEnabled(false);
    await expect(f.runtime.backfillWiki()).resolves.toEqual({ error: 'wiki_disabled' });

    await f.runtime.setWikiEnabled(true);
    await expect(f.runtime.backfillWiki({ libraryId: 'lib-a' })).resolves.toEqual({ queued: 1 });
    await vi.waitFor(() => expect(f.reparses).toEqual(['k-a']));

    await expect(f.runtime.backfillWiki()).resolves.toEqual({ queued: 2 });
    await vi.waitFor(() => {
      expect(f.reparses).toHaveLength(3);
      expect([...f.reparses.slice(1)].sort()).toEqual(['k-a', 'k-b']);
    });

    await expect(f.runtime.rebuild()).resolves.toEqual({ ok: true });
    await vi.waitFor(() => {
      expect(f.reparses).toHaveLength(5);
      expect([...f.reparses.slice(3)].sort()).toEqual(['k-a', 'k-b']);
    });
  });

  it('defaults fresh installations to disabled and tracks keyConnected from embedding bindings while keeping existing library users enabled', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-default-off-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    vi.stubEnv('OPENCHAMBER_EMBEDDED_KNOWLEDGE_IMPORT_DB', path.join(dataDir, 'absent-import.db'));
    let embeddingBound = false;
    const runtime = createKnowledgeLibraryRuntime({
      dataDir,
      readSettings: async () => ({}),
      resolveBinaryPath: () => '/fixture/embedded-knowledge',
      resolveModelBinding: async (purpose) => purpose === 'embedding' && embeddingBound
        ? { purpose, protocol: 'openai-compatible', providerId: 'llmrouter', baseUrl: 'https://llmrouter.example/v1', model: 'text-embedding-v4', apiKey: 'fixture-key', parameters: {} }
        : null,
    });
    cleanups.push(() => runtime.stop());

    const initial = await runtime.getStatus();
    expect(initial).toMatchObject({ supported: true, enabled: false, keyConnected: false });

    embeddingBound = true;
    const connected = await runtime.getStatus();
    expect(connected).toMatchObject({ supported: true, enabled: false, keyConnected: true });

    const store = createKnowledgeLibraryStore({ dataDir });
    await store.writeLibraries([{ id: 'existing-lib', root: '/tmp/existing', name: 'Existing', slug: 'existing', enabled: true }]);
    const legacyUser = await runtime.getStatus();
    expect(legacyUser).toMatchObject({ supported: true, enabled: true, keyConnected: true });
  });

  it('resolves wiki page source_refs to local files, hydrates remote titles, and preserves in_links', async () => {
    const wikiPage = {
      slug: 'entity/weknora',
      title: 'WeKnora',
      page_type: 'entity',
      status: 'published',
      summary: 'Knowledge backend',
      content: '# WeKnora\n\nBuilt on SQLite.',
      folder_id: 'f1',
      category_path: ['Architecture'],
      source_refs: ['k-local', 'k-local|Duplicate', 'k-legacy|Legacy Manual.pdf', 'k-remote-only', 'k-missing-0123456789abcdef'],
      in_links: ['concept/rag', 'concept/rag', 'summary/overview'],
      in_link_titles: { 'concept/rag': 'RAG Pipeline' },
      updated_at: '2026-12-09T00:00:00Z',
    };
    const { runtime, dataDir, libraryRoot } = await setup({
      wikiPages: [wikiPage],
      wikiPageDetails: { 'entity/weknora': wikiPage },
      knowledgeDetails: { 'k-remote-only': { id: 'k-remote-only', title: 'Remote Spec.md' } },
    });
    const store = createKnowledgeLibraryStore({ dataDir });
    const absPath = path.join(libraryRoot, 'docs/architecture.md');
    await store.writeDocuments({
      d1: {
        id: 'd1',
        libraryId: 'lib1',
        relPath: 'docs/architecture.md',
        absPath,
        state: 'ready',
        knowledgeId: 'k-local',
      },
      dManaged: {
        id: 'conversation-memory:p:1',
        libraryId: 'conversation-memory:p',
        relPath: 'secret.md',
        absPath: '/tmp/secret.md',
        managedBy: 'conversation-memory',
        state: 'ready',
        knowledgeId: 'k-remote-only',
      },
    });
    await runtime.start();

    const listed = await runtime.listWikiPages();
    expect(listed.enabled).toBe(true);
    expect(listed.pages[0].sources).toEqual([
      {
        knowledgeId: 'k-local',
        title: 'architecture.md',
        source: { documentId: 'd1', path: absPath, relPath: 'docs/architecture.md' },
      },
      { knowledgeId: 'k-legacy', title: 'Legacy Manual.pdf', source: null },
      { knowledgeId: 'k-remote-only', title: 'k-remote-only', source: null },
      { knowledgeId: 'k-missing-0123456789abcdef', title: 'k-missin...', source: null },
    ]);

    const detail = await runtime.readWikiPage('entity/weknora');
    expect(detail.sources).toEqual([
      {
        knowledgeId: 'k-local',
        title: 'architecture.md',
        source: { documentId: 'd1', path: absPath, relPath: 'docs/architecture.md' },
      },
      { knowledgeId: 'k-legacy', title: 'Legacy Manual.pdf', source: null },
      { knowledgeId: 'k-remote-only', title: 'Remote Spec.md', source: null },
      { knowledgeId: 'k-missing-0123456789abcdef', title: 'k-missin...', source: null },
    ]);
    expect(detail.inLinks).toEqual([
      { slug: 'concept/rag', title: 'RAG Pipeline' },
      { slug: 'summary/overview', title: 'summary/overview' },
    ]);
  });

  it('enforces unified UniHub models when requireUnifiedModels is enabled without third-party hosts or manual keys', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-kb-unified-only-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const spawnedEnvs = [];
    const binding = {
      purpose: 'embedding',
      providerId: 'superwagie',
      protocol: 'openai-compatible',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      model: 'text-embedding-v4',
      apiKey: 'uh_live_unified_key',
      parameters: { dimensions: 1024 },
      revision: 1,
    };
    const runtime = createKnowledgeLibraryRuntime({
      dataDir,
      readSettings: async () => ({
        knowledgeLibraryEnabled: true,
        embeddedKnowledgePort: 17819,
        embeddedKnowledgeDeepSeekApiKey: 'sk-legacy-deepseek',
      }),
      saveSettings: async () => {},
      resolveBinaryPath: () => '/fixture/embedded-knowledge',
      requireUnifiedModels: () => true,
      resolveModelBinding: async (purpose) => (purpose === 'embedding' ? binding : null),
      spawnImpl: (_bin, _args, options) => {
        spawnedEnvs.push(options.env);
        const child = new EventEmitter();
        child.pid = 99999;
        child.exitCode = null;
        child.stderr = new EventEmitter();
        child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); };
        return child;
      },
      fetchImpl: async (url) => {
        if (spawnedEnvs.length === 0) throw new Error('ECONNREFUSED');
        if (String(url).endsWith('/health')) return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
        return new Response(JSON.stringify({ error: 'fixture_stop' }), { status: 500 });
      },
    });
    cleanups.push(() => runtime.stop());

    const status = await runtime.getStatus();
    expect(status.keyManagedByAccount).toBe(true);
    expect(status.keyConnected).toBe(true);

    const manualProvision = await runtime.provision('sk-manual-dashscope-key');
    expect(manualProvision).toEqual({ error: 'unihub_key_required' });

    await runtime.start().catch(() => {});
    expect(spawnedEnvs.length).toBeGreaterThan(0);
    const whitelist = spawnedEnvs[0].SSRF_WHITELIST_EXTRA.split(',').filter(Boolean);
    expect(whitelist).toContain('llmrouter.quukk.com');
    expect(whitelist).not.toContain('dashscope.aliyuncs.com');
    expect(whitelist).not.toContain('paddleocr.aistudio-app.com');
    expect(whitelist).not.toContain('api.deepseek.com');
  });
});
