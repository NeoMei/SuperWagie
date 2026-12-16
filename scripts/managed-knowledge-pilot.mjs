import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import { createPlatformModelRuntime } from '../packages/web/server/lib/platform-model/runtime.js';
import { createManagedWorkAdmission, createKnowledgeAuthorizationServer } from '../packages/web/server/lib/knowledge-library/managed-work.js';
import { createEmbeddedKnowledgeClient } from '../packages/web/server/lib/embedded-knowledge/client.js';
import { provisionKnowledgeBackend } from '../packages/web/server/lib/embedded-knowledge/provision.js';

const source = process.env.WEKNORA_PILOT_SOURCE;
const binary = process.env.WEKNORA_PILOT_BINARY;
if (!source || !binary || !path.isAbsolute(source) || !path.isAbsolute(binary)) throw new Error('Set absolute WEKNORA_PILOT_SOURCE and WEKNORA_PILOT_BINARY paths for an isolated fixture');
await fs.access(binary, fs.constants.X_OK);
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-managed-pilot-'));
const fixture = path.join(dir, 'fixture'); await fs.mkdir(fixture);
const filename = process.env.WEKNORA_PILOT_CHINESE === '1' ? '收益分析.txt' : 'pilot.txt';
const documentPath = path.join(fixture, filename);
const chinese = process.env.WEKNORA_PILOT_CHINESE === '1';
const sample = process.env.WEKNORA_PILOT_MULTILINE === '1'
  ? (chinese ? `${'收益折现率'.repeat(10)}\n${'收益折现率'.repeat(9)}收益折现` : `${'0123456789'.repeat(15)}\n${'0123456789'.repeat(14)}012345678`)
  : (chinese ? '收益折现率'.repeat(20) : '0123456789'.repeat(30));
const query = chinese ? '折现率' : '0123456789';
if (Buffer.byteLength(sample) > 300) throw new Error('fixture exceeds 300 bytes');
await fs.writeFile(documentPath, sample);
const socket = net.createServer(); await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port; await new Promise((resolve) => socket.close(resolve));
const baseUrl = `http://127.0.0.1:${port}`;
const env = {
  // Only text fixtures run here. Do not download DuckDB spreadsheet extensions on startup.
  DUCKDB_SKIP_EXTENSION_LOAD: '1',
  PATH: process.env.PATH, TMPDIR: dir, HOME: dir, LANG: 'C.UTF-8', GIN_MODE: 'release', LOG_LEVEL: 'warn', SERVER_HOST: '127.0.0.1', SERVER_PORT: String(port),
  DB_DRIVER: 'sqlite', DB_PATH: path.join(dir, 'embedded.db'), RETRIEVE_DRIVER: 'sqlite', STORAGE_TYPE: 'local', LOCAL_STORAGE_BASE_DIR: path.join(dir, 'files'),
  LOG_PATH: path.join(dir, 'weknora.log'), SYSTEM_AES_KEY: crypto.randomBytes(16).toString('hex'), JWT_SECRET: crypto.randomBytes(48).toString('base64url'), NEO4J_ENABLE: 'false', ENABLE_GRAPH_RAG: 'false', CONCURRENCY_POOL_SIZE: '3', SSRF_WHITELIST_EXTRA: 'localhost,127.0.0.1,example.invalid',
};
const dictionary = path.join(source, 'jieba-dict');
if ((await fs.stat(dictionary).catch(() => null))?.isDirectory()) env.JIEBA_DICT_DIR = dictionary;
let child; let logs = '';
const start = async (extra = {}) => {
  child = spawn(binary, [], { cwd: source, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.stdout.on('data', (chunk) => { logs += chunk.toString(); }); child.stderr.on('data', (chunk) => { logs += chunk.toString(); });
  let started = false;
  for (const deadline = Date.now() + 120_000; Date.now() < deadline;) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try { const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) }); if (r.ok) { started = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!started) throw new Error(`backend did not start; exit ${child.exitCode}`);
};
const stop = async () => {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('close', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timer); }
};
let authServer;
try {
  await start();
  const state = {};
  const provision = await provisionKnowledgeBackend({ createClient: (opts={}) => createEmbeddedKnowledgeClient({ baseUrl, ...opts }), getState: () => state, saveState: (patch) => Object.assign(state, patch), modelApiKey: null, localDefaults: null, modelBindings: { embedding: { name: 'text-embedding-v4', parameters: { base_url: 'http://127.0.0.1:1/v1', provider: 'aliyun', api_key: 'fixture-key', embedding_parameters: { dimension: 1024 } } }, rerank: { name: 'qwen3-rerank', parameters: { base_url: 'http://127.0.0.1:1', provider: 'aliyun', api_key: 'fixture-key' } } } });
  await stop();
  let attempts = 0; let reranks = 0; let dispatchedBody; let queryBody; let rerankBody; let unavailableRerankResult = true;
  const expiresAt = Date.now() + 300_000;
  const route = (_identity, { model, wireOperation }) => ({
    instanceId: 'default', actorId: 'actor-a', accountId: 'account-a', model, wireOperation,
    policyDigest: 'a'.repeat(64), routeGeneration: '6'.repeat(64),
    embeddingSpace: { provider: 'aliyun', model: 'text-embedding-v4', version: 'v4', dimensions: 1024, input_semantics: 'text' },
  });
  const account = {
    preflightKnowledgeRoute: route,
    readCurrentKnowledgeRoute: route,
    actor: () => ({ actingUserId: 'actor-a', billingAccountId: 'account-a', authSession: 'mock-session', expiresAt }),
    instancePrincipal: () => ({ issuer: 'https://mock-authority.invalid', userId: 'actor-a' }),
    captureCommerceSession: () => ({ actingUserId: 'actor-a', billingAccountId: 'account-a', serviceId: 'mock-service', request: async () => [{ id: 'account-a', role: 'owner' }] }),
    dispatchKnowledgeEmbeddingPinned: async (_identity, call) => { if (call.policyDigest !== 'a'.repeat(64)) throw new Error('fixture policy mismatch'); attempts++; if (attempts === 1) dispatchedBody = JSON.parse(call.body.toString()); else queryBody = JSON.parse(call.body.toString()); },
    dispatchKnowledgeRerankPinned: async (_identity, call) => { reranks++; rerankBody = JSON.parse(call.body.toString()); },
    readKnowledgeResultWithEvidence: async (_identity, call) => {
      if (call.model === 'qwen3-rerank' && unavailableRerankResult) { unavailableRerankResult = false; throw new Error('mock result unavailable'); }
      const rawBytes = Buffer.from(JSON.stringify(call.model === 'qwen3-rerank' ? { output: { results: [{ index: 0, relevance_score: 0.9 }] }, usage: { total_tokens: 100 } } : { model: 'text-embedding-v4', data: [{ index: 0, embedding: Array.from({length:1024},(_,i)=>i===0?0.5:0) }], usage: { prompt_tokens: 100, total_tokens: 100 } }));
      const receipt = {
        ...route(_identity, call), taskId: call.taskId, callId: call.callId, attemptId: 1,
        producerCredentialId: 'pilot-producer', authorizedCredentialId: 'pilot-reader',
        contentSha256: crypto.createHash('sha256').update(rawBytes).digest('hex'),
      };
      return { rawBytes, receipt };
    },
  };
  const identity = { type: 'client', token: 'fixture-device' };
  const context = { directory: fixture };
  const work = createManagedWorkAdmission({
    dataDir: dir, enabled: () => true, getAccountRuntime: () => account,
    authorizeOwner: p => p.issuer === 'https://mock-authority.invalid' && p.userId === 'actor-a',
    resolveNamespace: async (_identity, scope) => {
      if (scope?.directory !== fixture) throw new Error('unexpected pilot directory');
      return { projectId: 'pilot', spaceId: 'host', directory: fixture };
    },
    resolveModelBinding: async purpose => ({
      protocol: 'managed-media', providerId: 'unihub', purpose,
      model: purpose === 'rerank' ? 'qwen3-rerank' : 'text-embedding-v4', parameters: { dimensions: 1024 },
    }),
    resolveDocument: async () => ({
      id: 'doc-1', libraryId: 'lib-1', relPath: filename, root: fixture,
      tenantId: provision.tenantId, knowledgeBaseId: provision.knowledgeBaseId,
    }),
  });
  authServer = await createKnowledgeAuthorizationServer(work);
  await start(await work.workerConfiguration(authServer.url, authServer.workerKeyFile));
  const client = createEmbeddedKnowledgeClient({ baseUrl, apiKey: provision.apiKey, tenantId: provision.tenantId });
  const { workId } = await work.prepare(identity, 'doc-1', 'fixture-300', context);
  const verify = async purpose => {
    const request = await work.workerRequest(identity, workId, purpose, context);
    return work.acceptResponse(workId, request, await client.managedRequest(request));
  };
  const expectRefused = async ({ path, body, proof }, reason) => {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': provision.apiKey, 'X-Tenant-ID': String(provision.tenantId) };
    if (proof) headers['X-WeKnora-Managed-Proof'] = proof;
    const response = await fetch(baseUrl + path, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) });
    await response.body?.cancel();
    if (response.status < 400 || response.status >= 500) throw new Error(reason + ' returned ' + response.status);
  };
  const storage = await verify('storage');
  const registration = await work.workerRequest(identity, workId, 'ingest', context);
  await expectRefused({ ...registration, proof: undefined }, 'missing proof');
  await expectRefused({ ...registration, body: registration.body + ' ' }, 'altered body');
  await client.managedRequest(registration);
  await expectRefused(registration, 'repeated ingest');

  // Registration only queues the document. Read the signed completion before using its ID.
  const deadline = Date.now() + 30000;
  let completion;
  while (!completion) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try { completion = await verify('discover'); }
    catch (error) {
      if (Date.now() >= deadline || !['not_found', 'conflict', 'knowledge_work_not_ready'].includes(error.code)) throw error;
    }
  }
  await verify('use');
  const search = await work.prepareSearch(identity, workId, query, 'search-fixture', context);
  const searchRequest = await work.workerRequest(identity, search.workId, 'search', context);
  const raw = await client.managedRequest(searchRequest);
  const { Results: hits } = await work.acceptSearchResponse(search.workId, searchRequest, raw, storage.worker_boot_id);
  await expectRefused(searchRequest, 'repeated search');
  // Search activates the index again. Re-establish the storage anchor for a fresh read.
  await verify('storage');
  await verify('use');
  console.log('search results', hits.length, 'attempts', attempts, 'reranks', reranks);
  if (hits.length !== 1 || attempts !== 2 || reranks !== 1 || unavailableRerankResult) throw new Error('search acceptance or read-only result recovery failed');
  const inputMatches = dispatchedBody?.input?.[0] === filename + '\n' + sample;
  if (!inputMatches || queryBody?.input?.[0] !== query || rerankBody?.input?.query !== query
      || rerankBody?.input?.documents?.length !== 1 || rerankBody.input.documents[0] !== sample) {
    throw new Error('worker model inputs differ from authorized bytes');
  }
  const [selected] = hits;
  if (selected.knowledge_id !== completion.scope.binding.knowledge_id || selected.content !== sample) throw new Error('search scope mismatch');
  let chatCalls = 0; let observedContext = false;
  const chatServer = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ call_id: 'answer-1', status: 'SETTLED' })); return; }
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); chatCalls++;
    observedContext = body.messages?.some(message => message.content?.includes(selected.content) && message.content?.includes(filename));
    if (req.url !== '/platform/v1/chat/completions' || !observedContext || req.headers['idempotency-key'] !== 'answer-1') { res.writeHead(400); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `The authorized document contains the fixture text (${filename}).` } }] })}\n\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => chatServer.listen(0, '127.0.0.1', resolve));
  const chatOrigin = `http://127.0.0.1:${chatServer.address().port}`;
  account.request = async (_identity, target, init) => { const body = JSON.parse(init.body); return { id:'mock-grant', token:'mock-chat-token', actor_id:'actor-a', account_id:'account-a', origin_product_id:'superwagie', task_id:body.task_id, models:body.models, expires_at:new Date(Date.now()+60000).toISOString() }; };
  const session = { id:'ses_pilot', model:{ providerID:'unihub', id:'fixture-chat' } };
  const chat = await createPlatformModelRuntime({ dataDir: path.join(dir,'chat'), instanceDir:path.join(dir,'run'), env:{ OPENCHAMBER_UNIHUB_GATEWAY_URL:`${chatOrigin}/platform/v1`, OPENCHAMBER_UNIHUB_MODELS:JSON.stringify([{ id:'fixture-chat', name:'Fixture chat', context:8192, maxOutput:100 }]) }, getAccountRuntime:()=>account, readExecution:async()=>({ promptID:'msg_pilot', idle:null, model:session.model }), isManaged:()=>true, enterprise:()=>false });
  try {
    await chat.materializePlugin(); await chat.admit(identity,session,'msg_pilot');
    const childEnv = chat.createChildEnv();
    const headers = { authorization:`Bearer ${childEnv.OPENCHAMBER_UNIHUB_PROXY_TOKEN}`, 'content-type':'application/json' };
    const prepared = await fetch(childEnv.OPENCHAMBER_UNIHUB_PROXY_URL + '/prepare', { method:'POST', headers, body:JSON.stringify({ sessionID:'ses_pilot', callID:'answer-1', model:'fixture-chat', kind:'primary' }) });
    if (!prepared.ok) throw new Error('chat prepare failed');
    const answer = await fetch(childEnv.OPENCHAMBER_UNIHUB_PROXY_URL + '/v1/chat/completions', { method:'POST', headers:{ ...headers, 'x-unihub-session-id':'ses_pilot', 'idempotency-key':'answer-1' }, body:JSON.stringify({ model:'fixture-chat', stream:true, messages:[{ role:'user', content:`Question: What does the document contain?\nSource ${filename}: ${selected.content}` }] }) });
    const stream = await answer.text();
    if (!answer.ok || !stream.includes('authorized document contains') || !stream.includes(filename) || chatCalls !== 1 || !observedContext) throw new Error('mock answer failed');
    console.log('answer', answer.status, 'mockChatCalls', chatCalls, 'authorizedSource', observedContext);
  } finally { await chat.close(); chatServer.closeAllConnections(); await new Promise(resolve=>chatServer.close(resolve)); }
  await stop();
  const workerLogs = logs + await fs.readFile(env.LOG_PATH, 'utf8');
  if (workerLogs.includes(registration.proof) || workerLogs.includes(searchRequest.proof) || workerLogs.includes(JSON.parse(registration.body).capability) || workerLogs.includes(JSON.parse(searchRequest.body).capability) || workerLogs.includes(sample.slice(0, 30))) throw new Error('sensitive material in worker logs');
  console.log('worker logs sensitive data absent');
  console.log(JSON.stringify({
    registration: 'ok', documentBytes: Buffer.byteLength(sample), parseStatus: 'completed', providerAttempts: attempts,
    queryAndRerankMatch: true, inputMatches, resultStored: true, note: 'isolated fake authority and fake gateway, no production or paid calls',
  }));
} catch (error) {
  console.error('pilot failed', error.code ?? error.name, error.message);
  process.exitCode = 1;
} finally {
  await stop();
  await authServer?.close();
  await fs.rm(dir, { recursive: true, force: true });
}
