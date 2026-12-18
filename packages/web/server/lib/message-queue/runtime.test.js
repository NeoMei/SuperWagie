import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMessageQueueRuntime, parseQueuedItemInput, registerMessageQueueRoutes } from './runtime.js';

const SESSION = 'ses_queue_test_1';
const DIRECTORY = '/repo';

const item = (overrides = {}) => ({
  content: 'follow up',
  text: 'follow up',
  attachments: [],
  sendConfig: { providerID: 'anthropic', modelID: 'claude', agent: 'build' },
  ...overrides,
});

const tempDirs = [];
const makeDataDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-message-queue-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A fake OpenCode: status map, message tail, command list, and a log of every
 * prompt/command it received.
 */
const createOpenCode = () => {
  const state = {
    // `/api/session/active` lists only running sessions; an absent id is idle.
    active: {},
    sessionSelection: {},
    // Subagent sessions per parent, as `GET /api/session?parentID=` lists them.
    children: {},
    tail: [],
    commands: [],
    models: [],
    skills: [],
    rejectSkillOnce: false,
    promptConnectFailure: false,
    losePromptResponse: false,
    receipts: new Map(),
    beforeActiveOnce: null,
    sent: [],
    switched: [],
    writes: [],
    failNext: null,
    failStatus: 500,
    htmlNext: null,
  };
  // v2 wraps `/api/*` payloads in `{ location, data }`; a message page is
  // `{ data, cursor }` and lists newest first.
  const wrapped = (data) => Response.json({ location: { directory: DIRECTORY }, data });
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const request = new Request(url, init);
    const { pathname, searchParams } = new URL(request.url);
    const { method } = request;
    if (state.failNext && state.failNext.test(pathname)) {
      state.failNext = null;
      return new Response('boom', { status: state.failStatus });
    }
    if (method === 'POST' && state.htmlNext?.test(pathname)) {
      state.htmlNext = null;
      return new Response('<!doctype html><title>OpenChamber</title>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    // Real shape: `{ data }` without a `location`, unlike directory-scoped routes.
    if (pathname === '/api/session/active') {
      const before = state.beforeActiveOnce;
      state.beforeActiveOnce = null;
      await before?.();
      return Response.json({ data: state.active });
    }
    if (pathname === '/api/session' && method === 'GET') {
      const parentID = new URL(url).searchParams.get('parentID');
      return Response.json({ data: (state.children[parentID] ?? []).map((id) => ({ id, parentID })), cursor: {} });
    }
    if (/^\/api\/session\/[^/]+$/.test(pathname) && method === 'GET') {
      const id = decodeURIComponent(pathname.split('/').at(-1));
      const parentID = Object.keys(state.children).find((parent) => state.children[parent].includes(id));
      return wrapped({ id, parentID, ...state.sessionSelection });
    }
    if (pathname.endsWith('/message')) return Response.json({ data: state.tail, cursor: {} });
    if (pathname.includes('/message/')) {
      const receipt = state.receipts.get(pathname.split('/').at(-1));
      return receipt ? wrapped(receipt) : new Response(null, { status: 404 });
    }
    if (pathname === '/api/model') return wrapped(state.models);
    if (pathname === '/api/skill') return wrapped(state.skills);
    if (pathname === '/api/command') return wrapped(state.commands);
    if (pathname === '/api/info') return Response.json({ paths: { tmp: '/kernel/tmp' } });
    if (method === 'POST' && pathname === '/api/experimental/fs/write') {
      const target = searchParams.get('path');
      state.writes.push({ target, directory: request.headers.get('x-opencode-directory'), bytes: [...new Uint8Array(await request.arrayBuffer())] });
      return wrapped({ path: target });
    }
    if (method === 'POST' && (pathname.endsWith('/model') || pathname.endsWith('/agent'))) {
      // Kept apart from `sent`: switching the session is not a message.
      state.switched.push({ path: pathname, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && (pathname.endsWith('/prompt') || pathname.endsWith('/command') || pathname.endsWith('/synthetic'))) {
      const body = JSON.parse(init.body);
      if (pathname.endsWith('/prompt') && state.promptConnectFailure) {
        state.promptConnectFailure = false;
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }) });
      }
      state.sent.push({ path: pathname, body });
      if (body.skills?.length && state.rejectSkillOnce) {
        state.rejectSkillOnce = false;
        return Response.json({ _tag: 'InvalidRequestError', message: 'Skill not found: removed', field: 'skills' }, { status: 400 });
      }
      if (pathname.endsWith('/prompt') && state.losePromptResponse) {
        state.losePromptResponse = false;
        state.receipts.set(body.id, { type: 'user', id: body.id });
        throw new TypeError('lost response', { cause: Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }) });
      }
      return wrapped({ id: `msg_${state.sent.length}` });
    }
    return new Response('not found', { status: 404 });
  });
  return { state, fetchImpl };
};

const createRuntime = ({ dataDir = makeDataDir(), openCode = createOpenCode(), knowledge = null, retryDelayMs, resolveAutoSelection, now, beforeScheduledTaskSend, onScheduledTaskResult, persistSessionGoal } = {}) => {
  let eventHandler = () => {};
  let statusHandler = () => {};
  const broadcasts = [];
  const promptSent = [];
  const options = {
    globalEventHub: {
      subscribeEvent(handler) { eventHandler = handler; return () => {}; },
      subscribeStatus(handler) { statusHandler = handler; return () => {}; },
    },
    buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
    getOpenCodeAuthHeaders: () => ({}),
    sessionKnowledgeRuntime: knowledge,
    broadcastGlobalUiEvent: (event) => broadcasts.push(event),
    onPromptSent: (sessionId) => promptSent.push(sessionId),
    dataDir,
    fetchImpl: openCode.fetchImpl,
    dispatchQuietMs: 0,
    abortHoldMs: 50,
    beforeScheduledTaskSend,
    onScheduledTaskResult,
  };
  if (retryDelayMs) options.retryDelayMs = retryDelayMs;
  if (resolveAutoSelection) options.resolveAutoSelection = resolveAutoSelection;
  if (now) options.now = now;
  if (persistSessionGoal) options.persistSessionGoal = persistSessionGoal;
  const runtime = createMessageQueueRuntime(options);
  return {
    runtime,
    openCode,
    dataDir,
    broadcasts,
    promptSent,
    // The hub hands server-side subscribers already-translated events.
    emit: (payload, directory = DIRECTORY) => eventHandler({ payload, directory, translated: () => [payload] }),
    connect: () => statusHandler({ type: 'connect' }),
  };
};

// Send completion includes the persisted checkpoint, not just the first HTTP
// call. A fixed delay races disk writes under load.
const waitForQueueLength = (runtime, length) => vi.waitFor(() => {
  expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(length);
}, { interval: 5, timeout: 2000 });

const settle = async (ms = 30) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

describe('queued session selection through the HTTP routes', () => {
  const itemsUrl = `/api/message-queue/sessions/${SESSION}/items`;
  const both = { ...item().sendConfig, keepSessionModel: true, keepSessionAgent: true };
  const tokenProvider = 'superwagie-account-fixture-operation';
  const servers = [];
  const start = (options) => {
    const fixture = createRuntime(options);
    const app = express();
    app.use(express.json());
    registerMessageQueueRoutes(app, fixture.runtime);
    fixture.runtime.start();
    servers.push(fixture.runtime);
    return { ...fixture, writer: request.agent(app), reader: request.agent(app) };
  };
  afterEach(async () => {
    for (const runtime of servers.splice(0)) {
      runtime.stop();
      await runtime.flush();
    }
    vi.unstubAllEnvs();
  });

  const enqueue = (writer, sendConfig, extra = {}) => writer.post(itemsUrl)
    .send({ directory: DIRECTORY, item: item({ sendConfig, ...extra }) }).expect(200);
  const waitForDelivery = (fixture) => vi.waitFor(() => expect(fixture.promptSent).toEqual([SESSION]));

  it('restores both flags and delivers a stale tab’s PDF using the current Token Key model', async () => {
    vi.stubEnv('OPENCHAMBER_UNIHUB_MODE', 'on');
    vi.stubEnv('OPENCHAMBER_UNIHUB_DISABLED', '0');
    const first = start();
    const { state } = first.openCode;
    state.active = { [SESSION]: { type: 'running' } };
    const pdf = { filename: 'plan.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,AQID' };
    const { body: added } = await enqueue(first.writer, both, { attachments: [pdf] });
    const publicItem = { id: added.itemId, sendConfig: both };
    expect(added.session.items[0]).toMatchObject(publicItem);
    expect((await first.reader.get('/api/message-queue').expect(200)).body.sessions[0].items[0]).toMatchObject(publicItem);
    expect(first.broadcasts[0].properties.session.items[0]).toMatchObject(publicItem);
    first.runtime.stop();
    await first.runtime.flush();
    const archive = JSON.parse(fs.readFileSync(path.join(first.dataDir, 'message-queue.json'), 'utf8'));
    expect(archive.version).toBe(1);
    expect(archive.sessions[SESSION].items[0]).toMatchObject(publicItem);

    const second = start({ dataDir: first.dataDir, openCode: first.openCode });
    expect((await second.reader.get('/api/message-queue').expect(200)).body.sessions[0].items[0]).toMatchObject(publicItem);
    state.sessionSelection = { model: { providerID: tokenProvider, id: both.modelID, variant: 'high' }, agent: 'plan' };
    state.models = [
      { providerID: both.providerID, modelID: both.modelID, capabilities: { input: ['pdf'] } },
      { providerID: tokenProvider, modelID: both.modelID, capabilities: { input: ['text'] } },
    ];
    state.active = {};
    second.emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForDelivery(second);
    const sessionRead = first.openCode.fetchImpl.mock.calls.find(([url]) => new URL(url).pathname === `/api/session/${SESSION}`);
    expect(new URL(sessionRead[0]).searchParams.get('directory')).toBe(DIRECTORY);
    expect(state.switched).toEqual([]);
    expect(state.writes).toHaveLength(1);
    expect(state.sent).toEqual([{ path: `/api/session/${SESSION}/prompt`, body: {
      id: expect.stringMatching(/^msg_/), text: `follow up\n\n[plan.pdf](<${state.writes[0].target}>)`,
    } }]);
    expect((await second.reader.get('/api/message-queue').expect(200)).body.sessions).toEqual([]);
  });

  it.each([
    { flags: { keepSessionModel: true }, writes: [{ agent: 'build' }] },
    { flags: { keepSessionAgent: true }, writes: [{ model: { providerID: 'anthropic', id: 'claude' } }] },
  ])('applies only the explicit selection with $flags on a command', async ({ flags, writes }) => {
    const fixture = start();
    const { state } = fixture.openCode;
    state.sessionSelection = { model: { providerID: 'local', id: 'new' }, agent: 'plan' };
    state.commands = [{ name: 'review' }];
    const { body: added } = await enqueue(fixture.writer, { ...item().sendConfig, ...flags }, { text: '/review changes' });
    expect(added.session.items[0].sendConfig).toEqual({ ...item().sendConfig, ...flags });
    await waitForDelivery(fixture);
    expect(state.switched.map(({ body }) => body)).toEqual(writes);
    expect(state.sent).toEqual([{ path: `/api/session/${SESSION}/command`, body: { name: 'review', text: 'changes' } }]);
  });

  it('keeps a v1 item with no flags explicit after restart', async () => {
    const dataDir = makeDataDir();
    const stored = { id: 'queued-old', createdAt: 1, ...item() };
    fs.writeFileSync(path.join(dataDir, 'message-queue.json'), JSON.stringify({
      version: 1, revision: 1, sessions: { [SESSION]: { directory: DIRECTORY, items: [stored] } },
    }));
    const fixture = start({ dataDir });
    fixture.openCode.state.sessionSelection = { model: { id: 'new', providerID: 'other' }, agent: 'plan' };
    await waitForDelivery(fixture);
    expect(fixture.openCode.state.switched.map(({ body }) => body)).toEqual([
      { model: { id: 'claude', providerID: 'anthropic' } }, { agent: 'build' },
    ]);
    expect(fixture.openCode.state.sent).toHaveLength(1);
  });

  it.each(['unihub', 'llmrouter', tokenProvider])('replaces a retired %s session model in standalone mode', async (providerID) => {
    vi.stubEnv('OPENCHAMBER_UNIHUB_DISABLED', '1');
    const fixture = start();
    fixture.openCode.state.sessionSelection = { model: { providerID, id: 'old' }, agent: 'plan' };
    await enqueue(fixture.writer, both);
    await waitForDelivery(fixture);
    expect(fixture.openCode.state.switched.map(({ body }) => body)).toEqual([{ model: { id: 'claude', providerID: 'anthropic' } }]);
  });

  it('initializes missing selections from the queued item', async () => {
    const fixture = start();
    await enqueue(fixture.writer, both);
    await waitForDelivery(fixture);
    expect(fixture.openCode.state.switched.map(({ body }) => body)).toEqual([
      { model: { id: 'claude', providerID: 'anthropic' } }, { agent: 'build' },
    ]);
  });

  it.each([
    { label: 'another session', selection: { id: 'ses_other' }, config: both },
    { label: 'an incomplete model', selection: { model: { providerID: 'local' } }, config: both },
    { label: 'two retired providers', selection: { model: { providerID: 'llmrouter', id: 'old' } }, config: { ...both, providerID: tokenProvider } },
  ])('allows another client to take the intact item after reading $label', async ({ selection, config }) => {
    vi.stubEnv('OPENCHAMBER_UNIHUB_DISABLED', '1');
    const backoff = vi.fn(() => 60_000);
    const fixture = start({ retryDelayMs: backoff });
    fixture.openCode.state.sessionSelection = selection;
    const { body: added } = await enqueue(fixture.writer, config);
    await vi.waitFor(() => expect(backoff).toHaveBeenCalled());
    const { body: taken } = await fixture.reader.post(`${itemsUrl}/${added.itemId}/take`).expect(200);
    expect(taken.item.sendConfig).toEqual(config);
    expect(fixture.openCode.state.switched).toEqual([]);
    expect(fixture.openCode.state.sent).toEqual([]);
  });

  it.each([undefined, 'build'])('routes Auto with the current agent and a classifier override of %s', async (override) => {
    const model = { providerID: 'custom', id: 'routed' };
    const resolveAutoSelection = vi.fn(async ({ agent }) => ({ model, agent: override ?? agent }));
    const fixture = start({ resolveAutoSelection });
    fixture.openCode.state.sessionSelection = { agent: 'plan', model: { providerID: 'other', id: 'current' } };
    await enqueue(fixture.writer, { providerID: 'openchamber', modelID: 'auto', agent: 'build', keepSessionAgent: true });
    await waitForDelivery(fixture);
    expect(resolveAutoSelection).toHaveBeenCalledWith(expect.objectContaining({ agent: 'plan' }));
    expect(fixture.openCode.state.switched.map(({ body }) => body)).toEqual(override ? [{ model }, { agent: override }] : [{ model }]);
  });

  it.each(['cancel', 'retry'])('keeps the item available for %s when the session read fails', async (action) => {
    // Keep the retry behind a controlled clock until the second client has read the item.
    let clock = Date.now();
    const backoff = vi.fn(() => 60_000);
    const fixture = start({ now: () => clock, retryDelayMs: backoff });
    const { state } = fixture.openCode;
    state.failNext = new RegExp(`/api/session/${SESSION}$`);
    const { body: added } = await enqueue(fixture.writer, both);
    await vi.waitFor(() => expect(backoff).toHaveBeenCalled());
    expect(state.switched).toEqual([]);
    expect(state.sent).toEqual([]);
    expect((await fixture.reader.get('/api/message-queue').expect(200)).body.sessions[0].items[0].sendConfig).toEqual(both);
    state.sessionSelection = { model: { providerID: 'local', id: 'new' }, agent: 'plan' };
    if (action === 'cancel') await fixture.reader.delete(`${itemsUrl}/${added.itemId}`).expect(200);
    clock += 60_000;
    fixture.emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    if (action === 'retry') await waitForDelivery(fixture);
    expect(state.switched).toEqual([]);
    expect(state.sent).toHaveLength(action === 'retry' ? 1 : 0);
    expect((await fixture.reader.get('/api/message-queue').expect(200)).body.sessions).toEqual([]);
  });
});

describe('scheduled task items', () => {
  const scheduled = (projectId = 'project-1', overrides = {}) => item({
    scheduledTask: { projectId, taskId: 'task-1' }, sendConfig: {}, ...overrides,
  });

  it('deduplicates project and task across sessions, but not across projects', async () => {
    const { runtime, openCode } = createRuntime();
    openCode.state.active = { [SESSION]: { type: 'running' } };
    await runtime.enqueue(SESSION, DIRECTORY, scheduled());
    await expect(runtime.enqueue('ses_other', DIRECTORY, scheduled())).rejects.toMatchObject({ status: 409 });
    await runtime.enqueue(SESSION, DIRECTORY, scheduled('project-2'));
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(2);
    runtime.stop();
    await runtime.flush();
  });

  it('inherits without a model POST and reports sent without waiting for completion', async () => {
    const results = [];
    const { runtime, openCode } = createRuntime({ onScheduledTaskResult: (task, status) => results.push({ task, status }) });
    await runtime.enqueue(SESSION, DIRECTORY, scheduled());
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.switched).toEqual([]);
    expect(openCode.state.sent).toHaveLength(1);
    expect(openCode.state.sent[0].body).toEqual({ id: expect.stringMatching(/^msg_/), text: 'follow up' });
    expect(runtime.sessionSnapshot(SESSION).items).toEqual([]);
    expect(results).toEqual([{ task: { projectId: 'project-1', taskId: 'task-1' }, status: 'sent' }]);
    runtime.stop();
    await runtime.flush();
  });

  it('applies explicit selection and keeps the existing directory query', async () => {
    const { runtime, openCode } = createRuntime();
    await runtime.enqueue(SESSION, DIRECTORY, scheduled('project-1', { sendConfig: { providerID: 'openai', modelID: 'chosen', agent: 'plan' } }));
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.switched.map((entry) => entry.body)).toEqual([{ model: { providerID: 'openai', id: 'chosen' } }, { agent: 'plan' }]);
    const promptCall = openCode.fetchImpl.mock.calls.find(([url]) => new URL(url).pathname.endsWith('/prompt'));
    expect(new URL(promptCall[0]).searchParams.get('directory')).toBe(DIRECTORY);
    runtime.stop();
    await runtime.flush();
  });

  it('supports an agent override without switching the target model', async () => {
    const { runtime, openCode } = createRuntime();
    await runtime.enqueue(SESSION, DIRECTORY, scheduled('project-1', { sendConfig: { agent: 'plan' } }));
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.switched.map((entry) => entry.body)).toEqual([{ agent: 'plan' }]);
    runtime.stop();
    await runtime.flush();
  });

  it('keeps an agent-only override across persistence and restart', async () => {
    const first = createRuntime();
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    await first.runtime.enqueue(SESSION, DIRECTORY, scheduled('project-1', { sendConfig: { agent: 'plan' } }));
    first.runtime.stop();
    await first.runtime.flush();
    const second = createRuntime({ dataDir: first.dataDir });
    await second.runtime.load();
    expect(second.runtime.sessionSnapshot(SESSION).items[0].sendConfig).toEqual({ agent: 'plan' });
    second.runtime.start();
    await waitForQueueLength(second.runtime, 0);
    expect(second.openCode.state.switched.map((entry) => entry.body)).toEqual([{ agent: 'plan' }]);
    expect(second.openCode.state.sent).toHaveLength(1);
    second.runtime.stop();
    await second.runtime.flush();
  });

  it('passes a timer item to the paused-task send guard after restart', async () => {
    const first = createRuntime();
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    await first.runtime.enqueue(SESSION, DIRECTORY, scheduled('project-1', {
      scheduledTask: { projectId: 'project-1', taskId: 'task-1', scheduled: true },
    }));
    first.runtime.stop();
    await first.runtime.flush();

    const second = createRuntime({
      dataDir: first.dataDir,
      beforeScheduledTaskSend: async (_session, _directory, queuedItem) => {
        if (queuedItem.scheduledTask.scheduled) throw Object.assign(new Error('Scheduled task is paused'), { statusCode: 409 });
      },
    });
    await second.runtime.load();
    second.runtime.start();
    try {
      await vi.waitFor(() => expect(second.runtime.sessionSnapshot(SESSION).items).toEqual([]));
      expect(second.openCode.state.sent).toEqual([]);
    } finally {
      second.runtime.stop();
      await second.runtime.flush();
    }
  });

  it.each([404, 409])('drops a target refusal %s without holding ordinary items behind it', async (statusCode) => {
    const results = [];
    const { runtime, openCode } = createRuntime({
      beforeScheduledTaskSend: async () => { throw Object.assign(new Error('Scheduled target is unavailable'), { statusCode }); },
      onScheduledTaskResult: (_task, status) => results.push(status),
    });
    await runtime.enqueue(SESSION, DIRECTORY, scheduled());
    await runtime.enqueue(SESSION, DIRECTORY, item({ text: 'ordinary' }));
    await waitForQueueLength(runtime, 0);
    expect(results).toEqual(['failed']);
    expect(openCode.state.sent[0].body.text).toBe('ordinary');
    runtime.stop();
    await runtime.flush();
  });

  it.each([
    { operation: 'prompt', status: 'pre-connect refusal' },
    { operation: 'model', status: 500 },
    { operation: 'model', status: 404 },
    { operation: 'model', status: 409 },
    { operation: 'target lookup', status: 503 },
  ])('uses the ordinary retry policy for scheduled $operation failure $status', async ({ operation, status }) => {
    const results = [];
    let checks = 0;
    const { runtime, openCode, emit } = createRuntime({
      retryDelayMs: () => 100,
      beforeScheduledTaskSend: async () => {
        checks += 1;
        if (operation === 'target lookup' && checks === 1) throw Object.assign(new Error('upstream unavailable'), { statusCode: 503 });
      },
      onScheduledTaskResult: (_task, status) => results.push(status),
    });
    runtime.start();
    if (operation === 'prompt') openCode.state.promptConnectFailure = true;
    else openCode.state.failStatus = status;
    if (operation === 'model') openCode.state.failNext = /\/model$/;
    await runtime.enqueue(SESSION, DIRECTORY, operation === 'model'
      ? scheduled('project-1', { sendConfig: { providerID: 'openai', modelID: 'chosen' } })
      : scheduled());
    await runtime.enqueue(SESSION, DIRECTORY, item({ text: 'ordinary' }));
    await vi.waitFor(() => expect(checks).toBe(1), { interval: 5 });
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(2);
    expect(results).toEqual([]);
    expect(openCode.state.sent).toEqual([]);
    await expect(runtime.enqueue(SESSION, DIRECTORY, scheduled())).rejects.toMatchObject({ status: 409 });
    await vi.waitFor(() => expect(results).toEqual(['sent']));
    expect(checks).toBe(2);
    expect(openCode.state.sent.map((entry) => entry.body.text)).toEqual(['follow up']);
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => {
      expect(openCode.state.sent.map((entry) => entry.body.text)).toEqual(['follow up', 'ordinary']);
    });
    runtime.stop();
    await runtime.flush();
  });

  it('rejects scheduled takes, leaves them in bulk take, and allows reorder and remove', async () => {
    const results = [];
    const { runtime, openCode } = createRuntime({ onScheduledTaskResult: (task, status) => results.push({ task, status }) });
    openCode.state.active = { [SESSION]: { type: 'running' } };
    const first = await runtime.enqueue(SESSION, DIRECTORY, scheduled());
    const ordinary = await runtime.enqueue(SESSION, DIRECTORY, item());
    const second = await runtime.enqueue(SESSION, DIRECTORY, scheduled('project-1', { scheduledTask: { projectId: 'project-1', taskId: 'task-2' } }));
    await runtime.reorder(SESSION, [second.itemId, ordinary.itemId, first.itemId]);
    await expect(runtime.take(SESSION, first.itemId)).rejects.toMatchObject({ status: 409 });
    expect((await runtime.takeAll(SESSION)).items.map((entry) => entry.id)).toEqual([ordinary.itemId]);
    expect(runtime.sessionSnapshot(SESSION).items.map((entry) => entry.id)).toEqual([second.itemId, first.itemId]);
    expect(results).toEqual([]);
    await runtime.remove(SESSION, second.itemId);
    expect(results).toEqual([{ task: { projectId: 'project-1', taskId: 'task-2' }, status: 'cancelled' }]);
    runtime.stop();
    await runtime.flush();
  });

  it('ignores creation-only policy fields on stored scheduled provenance', () => {
    const parsed = parseQueuedItemInput(scheduled('project-1', {
      scheduledTask: { projectId: 'project-1', taskId: 'task-1', goalEnabled: true, goalTokenBudget: 5000, permissionAutoAccept: true },
    }));
    expect(parsed.scheduledTask).toEqual({ projectId: 'project-1', taskId: 'task-1' });
  });

  it('cancels only the requested task and survives a restart with provenance', async () => {
    const results = [];
    const first = createRuntime({ onScheduledTaskResult: (_task, status) => results.push(status) });
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    await first.runtime.enqueue(SESSION, DIRECTORY, scheduled());
    await first.runtime.enqueue(SESSION, DIRECTORY, item());
    first.runtime.stop();
    await first.runtime.flush();
    const second = createRuntime({ dataDir: first.dataDir, onScheduledTaskResult: (_task, status) => results.push(status) });
    await second.runtime.load();
    expect(second.runtime.sessionSnapshot(SESSION).items[0].scheduledTask).toEqual({ projectId: 'project-1', taskId: 'task-1' });
    await second.runtime.cancelScheduledTask('project-1', 'task-1');
    expect(second.runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
    expect(results).toEqual(['cancelled']);
    second.runtime.stop();
    await second.runtime.flush();
  });
});

describe('auto routing', () => {
  it('switches a queued prompt and a queued command onto the routed model and agent', async () => {
    const resolveAutoSelection = vi.fn(async ({ model }) => (model?.id === 'auto'
      ? { model: { providerID: 'openai', id: 'gpt-6-astra' }, agent: 'plan', decision: {} }
      : null));
    const { runtime, openCode, emit } = createRuntime({ resolveAutoSelection });
    runtime.start();
    openCode.state.statuses = { [SESSION]: { type: 'busy' } };
    openCode.state.commands = [{ name: 'review', template: 'Review $ARGUMENTS' }];
    const auto = { providerID: 'openchamber', modelID: 'auto', agent: 'build' };
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'plain', text: 'plain', sendConfig: auto }));
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '/review src', text: '/review src', sendConfig: auto }));

    openCode.state.statuses = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 1);
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    // v2 carries no model in a prompt body: the session is switched first.
    const switched = openCode.state.switched.filter((entry) => entry.path.endsWith('/model'));
    expect(switched.map((entry) => entry.body.model)).toEqual([
      { providerID: 'openai', id: 'gpt-6-astra' },
      { providerID: 'openai', id: 'gpt-6-astra' },
    ]);
    expect(openCode.state.switched.filter((entry) => entry.path.endsWith('/agent')).map((entry) => entry.body.agent))
      .toEqual(['plan', 'plan']);
    expect(resolveAutoSelection).toHaveBeenCalledTimes(2);
    expect(resolveAutoSelection.mock.calls[0][0]).toMatchObject({ sessionId: SESSION, directory: DIRECTORY, requestText: 'plain' });
  });

  it('tells the classifier about an image attached to a queued send', async () => {
    const resolveAutoSelection = vi.fn(async () => null);
    const { runtime, openCode, emit } = createRuntime({ resolveAutoSelection });
    runtime.start();
    openCode.state.statuses = { [SESSION]: { type: 'busy' } };
    const auto = { providerID: 'openchamber', modelID: 'auto', agent: 'build' };
    const image = { id: 'a', filename: 'shot.png', mimeType: 'image/png', size: 1, source: 'local', dataUrl: 'data:image/png;base64,AAAA' };
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: "what's wrong?", text: "what's wrong?", attachments: [image], sendConfig: auto }));

    openCode.state.statuses = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    expect(resolveAutoSelection.mock.calls[0][0].requestText).toBe("what's wrong?\n\n[The user attached an image: shot.png]");
  });
});

describe('parseQueuedItemInput', () => {
  it('rejects an item the server could not deliver later', () => {
    expect(() => parseQueuedItemInput({ content: 'x' })).toThrow(TypeError);
    expect(() => parseQueuedItemInput(item({ content: '', text: '' }))).toThrow(TypeError);
    expect(() => parseQueuedItemInput(item({ attachments: [{ filename: 'a.png' }] }))).toThrow(TypeError);
  });

  it('keeps delivery fields and trims blank edges of the content', () => {
    const parsed = parseQueuedItemInput(item({ content: '\n\nhello\n', text: 'hello', agentMention: 'reviewer' }));
    expect(parsed).toEqual({
      content: 'hello',
      text: 'hello',
      agentMention: 'reviewer',
      attachments: [],
      context: [],
      sendConfig: { providerID: 'anthropic', modelID: 'claude', agent: 'build' },
    });
  });

  it('keeps captured context and rejects a malformed part', () => {
    const context = [
      { kind: 'context', text: 'Comment on `a.ts`', metadata: { openchamberContext: { kind: 'code-comment' } }, instructions: '' },
      { kind: 'instruction', text: 'use the skill' },
      { kind: 'synthetic', text: 'conflict payload' },
    ];
    expect(parseQueuedItemInput(item({ context })).context).toEqual([
      { kind: 'context', text: 'Comment on `a.ts`', metadata: { openchamberContext: { kind: 'code-comment' } } },
      { kind: 'instruction', text: 'use the skill' },
      { kind: 'synthetic', text: 'conflict payload' },
    ]);
    expect(() => parseQueuedItemInput(item({ context: [{ kind: 'context', text: 'no metadata' }] }))).toThrow(TypeError);
    expect(() => parseQueuedItemInput(item({ context: [{ kind: 'other', text: 'x' }] }))).toThrow(TypeError);
  });

  it('accepts an item that is only context', () => {
    const parsed = parseQueuedItemInput(item({ content: '', text: '', context: [{ kind: 'synthetic', text: 'just context' }] }));
    expect(parsed.text).toBe('');
    expect(parsed.context).toHaveLength(1);
  });

  it('keeps a goal captured with the message and rejects one it could not start', () => {
    expect(parseQueuedItemInput(item({ goal: { tokenBudget: null } })).goal).toEqual({ tokenBudget: null });
    expect(parseQueuedItemInput(item({ goal: { objective: ' the plan ', tokenBudget: 5000 } })).goal)
      .toEqual({ objective: 'the plan', tokenBudget: 5000 });
    expect(parseQueuedItemInput(item()).goal).toBeUndefined();
    expect(() => parseQueuedItemInput(item({ goal: { tokenBudget: -1 } }))).toThrow(TypeError);
    expect(() => parseQueuedItemInput(item({ goal: 'yes' }))).toThrow(TypeError);
    expect(() => parseQueuedItemInput(item({ content: '', text: '', context: [{ kind: 'synthetic', text: 'x' }], goal: { tokenBudget: null } }))).toThrow(TypeError);
  });
});

describe('a message queued as a goal', () => {
  const previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
  });

  it('starts the goal when that message goes out, not with the message before it', async () => {
    const goalsDataDir = makeDataDir();
    process.env.OPENCHAMBER_DATA_DIR = goalsDataDir;
    const persisted = [];
    const { runtime, openCode, emit } = createRuntime({
      persistSessionGoal: async (sessionID, directory, goal) => {
        persisted.push({ sessionID, directory, goal, sentBefore: openCode.state.sent.length });
      },
    });
    runtime.start();
    openCode.state.active = { [SESSION]: { type: 'running' } };
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'plain first', text: 'plain first' }));
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'build the parser', text: 'build the parser', goal: { tokenBudget: 5000 } }));
    expect(runtime.sessionSnapshot(SESSION).items.map((entry) => entry.goal)).toEqual([undefined, { tokenBudget: 5000 }]);

    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1));
    expect(openCode.state.sent.map((entry) => entry.body.text)).toEqual(['plain first']);
    expect(persisted).toEqual([]);

    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'busy' } } });
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(runtime.sessionSnapshot(SESSION).items).toEqual([]));

    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      sessionID: SESSION,
      directory: DIRECTORY,
      goal: { status: 'active', objectiveFile: true, tokenBudget: 5000 },
      sentBefore: 1,
    });
    expect(fs.readFileSync(path.join(goalsDataDir, 'goals', `${SESSION}.md`), 'utf8')).toBe('build the parser');
    // The briefing goes ahead of the message, as for a scheduled goal.
    expect(openCode.state.sent.slice(1).map((entry) => [entry.path, entry.body])).toEqual([
      [`/api/session/${SESSION}/synthetic`, { text: expect.stringContaining('Goal mode is active'), resume: false }],
      [`/api/session/${SESSION}/prompt`, { id: expect.stringMatching(/^msg_/), text: 'build the parser' }],
    ]);
    expect(openCode.state.sent[1].body.text).toContain('A token budget of 5000 tokens');
  });

  it('admits nothing when the goal cannot be saved, so a retry cannot duplicate the context', async () => {
    process.env.OPENCHAMBER_DATA_DIR = makeDataDir();
    const { runtime, openCode, emit } = createRuntime({
      retryDelayMs: () => 60_000,
      persistSessionGoal: async () => { throw new Error('metadata store down'); },
    });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({ context: [{ kind: 'synthetic', text: 'attached' }], goal: { tokenBudget: null } }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toEqual([]);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
  });

  it('uses the objective the arming flow supplied', async () => {
    process.env.OPENCHAMBER_DATA_DIR = makeDataDir();
    const persisted = [];
    const { runtime, emit } = createRuntime({
      persistSessionGoal: async (_sessionID, _directory, goal) => { persisted.push(goal); },
    });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'Implement this plan: X', text: 'Implement this plan: X', goal: { objective: 'the whole plan', tokenBudget: null } }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(persisted).toHaveLength(1);
    expect(fs.readFileSync(path.join(process.env.OPENCHAMBER_DATA_DIR, 'goals', `${SESSION}.md`), 'utf8')).toBe('the whole plan');
  });
});

describe('message queue runtime', () => {
  it('rechecks a prompt checkpoint when an older idle probe finishes late', async () => {
    const { runtime, openCode, emit } = createRuntime({ retryDelayMs: () => 1_000 });
    let resumeIdleProbe;
    const idleProbe = new Promise((resolve) => { resumeIdleProbe = resolve; });
    openCode.state.beforeActiveOnce = () => idleProbe;
    openCode.state.losePromptResponse = true;
    runtime.start();
    try {
      await runtime.enqueue(SESSION, DIRECTORY, item());
      await vi.waitFor(() => expect(openCode.state.beforeActiveOnce).toBeNull());
      emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
      await vi.waitFor(() => {
        expect(runtime.sessionSnapshot(SESSION).items[0]?.deliveryUnconfirmed).toBe(true);
        expect(runtime.sessionSnapshot(SESSION).sendingId).toBeNull();
      });
      resumeIdleProbe();
      await settle();
      expect(openCode.state.sent).toHaveLength(1);
      expect(runtime.sessionSnapshot(SESSION).items[0]?.deliveryUnconfirmed).toBe(true);
    } finally {
      resumeIdleProbe();
      runtime.stop();
      await runtime.flush();
    }
  });

  it('reconciles a lost prompt response by its persisted id after restart', async () => {
    const openCode = createOpenCode();
    const first = createRuntime({ openCode, retryDelayMs: () => 1000 });
    openCode.state.losePromptResponse = true;
    const { itemId } = await first.runtime.enqueue(SESSION, DIRECTORY, item());
    try {
      await vi.waitFor(() => {
        expect(first.runtime.sessionSnapshot(SESSION).items[0]?.deliveryUnconfirmed).toBe(true);
        expect(first.runtime.sessionSnapshot(SESSION).sendingId).toBeNull();
      });
      await expect(first.runtime.take(SESSION, itemId)).rejects.toMatchObject({ status: 409 });
      expect((await first.runtime.takeAll(SESSION)).items).toEqual([]);
    } finally {
      first.runtime.stop();
      await first.runtime.flush();
    }
    const [prompt] = openCode.state.sent;
    expect(prompt.body.id).toMatch(/^msg_/);
    const receipt = openCode.state.receipts.get(prompt.body.id);
    openCode.state.receipts.clear();
    const second = createRuntime({ openCode, dataDir: first.dataDir, retryDelayMs: () => 10 });
    try {
      second.runtime.start();
      second.connect();
      await settle(50);
      expect(second.runtime.sessionSnapshot(SESSION).items[0]?.deliveryUnconfirmed).toBe(true);
      expect(openCode.state.sent).toEqual([prompt]);
      // The restored checkpoint excludes just the uncertain item from manual
      // dispatch. A separate ordinary item is still eligible for a bulk take.
      await second.runtime.enqueue(SESSION, DIRECTORY, item({ text: 'later' }));
      expect((await second.runtime.takeAll(SESSION)).items.map(({ text }) => text)).toEqual(['later']);
      expect(second.runtime.sessionSnapshot(SESSION).items.map(({ id }) => id)).toEqual([itemId]);
      openCode.state.receipts.set(prompt.body.id, receipt);
      await vi.waitFor(() => expect(second.runtime.sessionSnapshot(SESSION).items).toEqual([]));
      expect(second.promptSent).toEqual([SESSION]);
      expect(openCode.state.sent).toEqual([prompt]);
    } finally {
      second.runtime.stop();
      await second.runtime.flush();
    }
  });

  it('attaches the captured skill from the queued directory after restart', async () => {
    const openCode = createOpenCode();
    const first = createRuntime({ openCode });
    openCode.state.active = { [SESSION]: { type: 'running' } };
    const queued = await first.runtime.enqueue(SESSION, DIRECTORY, item({ text: 'use $audit', skills: ['audit', 'audit'] }));
    expect(queued.session.items[0]).toMatchObject({ skills: ['audit'] });
    first.runtime.stop();
    await first.runtime.flush();
    openCode.state.active = {};
    openCode.state.skills = [{ name: 'audit', id: 'local-audit' }];
    const second = createRuntime({ openCode, dataDir: first.dataDir });
    second.runtime.start();
    second.connect();
    await vi.waitFor(() => expect(openCode.state.sent).toHaveLength(1));
    expect(openCode.state.sent).toEqual([
      { path: `/api/session/${SESSION}/prompt`, body: expect.objectContaining({ text: 'use $audit', skills: [{ id: 'local-audit' }] }) },
    ]);
    const catalog = openCode.fetchImpl.mock.calls.map(([url]) => new URL(url)).find((url) => url.pathname === '/api/skill');
    expect(catalog?.searchParams.get('location[directory]')).toBe(DIRECTORY);
    second.runtime.stop();
    await second.runtime.flush();
  });

  it('falls back on a removed skill with the same prompt id and one instruction', async () => {
    const openCode = createOpenCode();
    const { runtime } = createRuntime({ openCode });
    openCode.state.skills = [{ name: 'audit', id: 'removed' }];
    openCode.state.rejectSkillOnce = true;
    await runtime.enqueue(SESSION, DIRECTORY, item({ text: 'use $audit', skills: ['audit'] }));
    await waitForQueueLength(runtime, 0);
    const [initial, fallback, retried] = openCode.state.sent;
    expect(openCode.state.sent).toHaveLength(3);
    expect(initial.body).toMatchObject({ id: expect.any(String), skills: [{ id: 'removed' }] });
    expect(fallback).toEqual({ path: `/api/session/${SESSION}/synthetic`, body: {
      id: expect.any(String), text: expect.stringContaining('$audit'), resume: false,
    } });
    expect(retried).toEqual({ path: initial.path, body: { id: initial.body.id, text: 'use $audit' } });
    runtime.stop();
    await runtime.flush();
  });
  it('delivers the head of the queue when the session goes idle, in order', async () => {
    const { runtime, openCode, emit, promptSent, broadcasts } = createRuntime();
    runtime.start();
    openCode.state.active = { [SESSION]: { type: 'running' } };

    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'first', text: 'first' }));
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'second', text: 'second' }));
    await settle();
    expect(openCode.state.sent).toHaveLength(0);

    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 1);

    expect(openCode.state.sent).toHaveLength(1);
    expect(openCode.state.sent[0].path).toBe(`/api/session/${SESSION}/prompt`);
    // v2 selects model and agent on the session, so the prompt carries text
    // and attachments only.
    expect(openCode.state.sent[0].body).toEqual({ id: expect.stringMatching(/^msg_/), text: 'first' });
    expect(promptSent).toEqual([SESSION]);
    expect(runtime.sessionSnapshot(SESSION).items.map((entry) => entry.content)).toEqual(['second']);
    // Clients learned about the in-flight item and then the removal.
    expect(broadcasts.at(-1)).toMatchObject({
      type: 'openchamber:message-queue.updated',
      properties: { session: { sessionId: SESSION, sendingId: null } },
    });

    // The next turn: busy, then idle again — the second message goes out.
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'busy' } } });
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(2);
    expect(runtime.sessionSnapshot(SESSION).items).toEqual([]);
  });

  it('waits for a background subagent before sending the queued message', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    // The parent paused: it is idle while its background subagent works.
    openCode.state.children = { [SESSION]: ['ses_child'] };
    openCode.state.active = { ses_child: { type: 'running' } };

    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'next', text: 'next' }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toHaveLength(0);

    // The subagent finished and OpenCode ran the parent again with its result.
    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'busy' } } });
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
    expect(openCode.state.sent[0].body).toEqual({ id: expect.stringMatching(/^msg_/), text: 'next' });
  });

  it('keeps queued messages until a nested background subagent finishes', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.children = { [SESSION]: ['ses_child'], ses_child: ['ses_grandchild'] };
    openCode.state.active = { ses_grandchild: { type: 'running' } };
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'first', text: 'first' }));
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'second', text: 'second' }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toHaveLength(0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(2);

    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1));
    expect(openCode.state.sent.map((entry) => entry.body.text)).toEqual(['first']);
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'busy' } } });
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(0));
    expect(openCode.state.sent.map((entry) => entry.body.text)).toEqual(['first', 'second']);
    runtime.stop();
  });

  it('keeps the queue intact when a nested lineage read fails', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.children = { [SESSION]: ['ses_child'], ses_child: ['ses_grandchild'] };
    openCode.state.active = { ses_grandchild: { type: 'running' } };
    openCode.state.failNext = /\/api\/session\/ses_child$/;
    await runtime.enqueue(SESSION, DIRECTORY, item());
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toHaveLength(0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
    runtime.stop();
  });

  it('does not send into a running turn even when the status event says idle', async () => {
    const { runtime, openCode, emit } = createRuntime({ now: () => 10_000 });
    runtime.start();
    // Live unfinished turn: created after this runtime started.
    openCode.state.tail = [{ type: 'assistant', time: { created: 10_001 } }];
    await runtime.enqueue(SESSION, DIRECTORY, item());
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toHaveLength(0);

    // The reply completes: that alone drains the queue (a missed idle event
    // must not strand it).
    openCode.state.tail = [{ type: 'assistant', time: { created: 10_001, completed: 10_002 } }];
    emit({ type: 'message.updated', properties: { info: { role: 'assistant', sessionID: SESSION, time: { created: 10_001, completed: 10_002 } } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
  });

  it('delivers past an unfinished tail that predates this runtime (dead pre-restart run)', async () => {
    const { runtime, openCode, emit } = createRuntime({ now: () => 10_000 });
    runtime.start();
    // Assistant reply interrupted by a server restart: unfinished, but older
    // than this runtime — no completion event will ever arrive for it, so it
    // must not block a restored queue forever.
    openCode.state.tail = [{ type: 'assistant', time: { created: 1 } }];
    await runtime.enqueue(SESSION, DIRECTORY, item());
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
    expect(openCode.state.sent[0].path).toBe(`/api/session/${SESSION}/prompt`);
  });

  it('treats an unreachable OpenCode as unknown, not idle', async () => {
    const { runtime, openCode, emit } = createRuntime({ retryDelayMs: () => 10 });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    openCode.state.failNext = /\/api\/session\/active$/;
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle(5);
    expect(openCode.state.sent).toHaveLength(0);
    // Retried after the status fetch recovers.
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
  });

  it('retries a prompt when the OpenCode connection was refused', async () => {
    // Hold the retry until the failed attempt has been observed. The actual
    // dispatch timer must still deliver the second attempt without a new event.
    let clock = Date.now();
    const backoff = vi.fn(() => 20);
    const { runtime, openCode, emit, broadcasts } = createRuntime({ now: () => clock, retryDelayMs: backoff });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({ context: [{ kind: 'synthetic', text: 'note' }] }));
    openCode.state.promptConnectFailure = true;
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(backoff).toHaveBeenCalledWith(1), { interval: 5, timeout: 2000 });
    expect(openCode.state.sent.filter(({ path }) => path.endsWith('/prompt'))).toHaveLength(0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
    expect(runtime.sessionSnapshot(SESSION).sendingId).toBeNull();
    expect(broadcasts.at(-1).properties.session.sendingId).toBeNull();
    clock += 20;
    await waitForQueueLength(runtime, 0);
    expect(backoff).toHaveBeenCalledTimes(1);
    expect(openCode.state.sent.map(({ body }) => body.text)).toEqual(['note', 'follow up']);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(0);
  });

  it('keeps a queued prompt when the runtime returns an HTML app shell', async () => {
    const { runtime, openCode, emit, promptSent } = createRuntime({ retryDelayMs: () => 1_000 });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    openCode.state.htmlNext = /prompt$/;
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.sent).toHaveLength(0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
    expect(promptSent).toEqual([]);
    runtime.stop();
  });

  it('keeps a queued command when the runtime returns an HTML app shell', async () => {
    const { runtime, openCode, emit, promptSent } = createRuntime({ retryDelayMs: () => 1_000 });
    runtime.start();
    openCode.state.commands = [{ name: 'review' }];
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '/review src', text: '/review src' }));
    openCode.state.htmlNext = /command$/;
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.sent).toHaveLength(0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
    expect(promptSent).toEqual([]);
    runtime.stop();
  });

  it('holds delivery briefly after a user abort', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    // v2 reports a user abort as `session.execution.interrupted`, which the
    // translator turns into an aborted `session.idle`.
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    emit({ type: 'session.idle', properties: { sessionID: SESSION, aborted: true, reason: 'user' } });
    await settle(10);
    expect(openCode.state.sent).toHaveLength(0);
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
  });

  it('honors a hold until it is released', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    runtime.setHold(SESSION, true, 60_000);
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();
    expect(openCode.state.sent).toHaveLength(0);

    runtime.setHold(SESSION, false);
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
  });

  it('survives a restart and delivers once OpenCode reconnects', async () => {
    const dataDir = makeDataDir();
    const first = createRuntime({ dataDir });
    first.runtime.start();
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    await first.runtime.enqueue(SESSION, DIRECTORY, item({ content: 'persisted', text: 'persisted', contextPreview: 'Saved context preview' }));
    await first.runtime.flush();
    first.runtime.stop();

    const second = createRuntime({ dataDir });
    second.runtime.start();
    await second.runtime.load();
    expect(second.runtime.sessionSnapshot(SESSION).items.map((entry) => entry.content)).toEqual(['persisted']);
    expect(second.runtime.sessionSnapshot(SESSION).items[0].contextPreview).toBe('Saved context preview');
    second.connect();
    await waitForQueueLength(second.runtime, 0);
    expect(second.openCode.state.sent).toHaveLength(1);
    expect(second.openCode.state.sent[0].body).toEqual({ id: expect.stringMatching(/^msg_/), text: 'persisted' });
  });

  it('moves an unreadable queue file aside instead of treating it as empty', async () => {
    const dataDir = makeDataDir();
    fs.writeFileSync(path.join(dataDir, 'message-queue.json'), '{ not json');
    const { runtime } = createRuntime({ dataDir });
    await runtime.load();
    expect(runtime.snapshot().sessions).toEqual([]);
    expect(fs.readdirSync(dataDir).some((name) => name.startsWith('message-queue.json.corrupt-'))).toBe(true);
  });

  it('refuses to remove or take the item currently being sent', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    let release;
    // active map, message tail, the subagent check (empty active map),
    // model switch, then the prompt itself (held open until released)
    openCode.fetchImpl.mockImplementationOnce(async () => Response.json({ location: {}, data: {} }))
      .mockImplementationOnce(async () => Response.json({ data: [], cursor: {} }))
      .mockImplementationOnce(async () => Response.json({ data: {} }))
      .mockImplementationOnce(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(new Response(null, { status: 204 })); }));
    const { itemId } = await runtime.enqueue(SESSION, DIRECTORY, item());
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await vi.waitFor(() => expect(runtime.sessionSnapshot(SESSION).sendingId).toBe(itemId), { interval: 5 });
    expect(runtime.sessionSnapshot(SESSION).sendingId).toBe(itemId);

    await expect(runtime.remove(SESSION, itemId)).rejects.toMatchObject({ status: 409 });
    await expect(runtime.take(SESSION, itemId)).rejects.toMatchObject({ status: 409 });
    const taken = await runtime.takeAll(SESSION);
    expect(taken.items).toEqual([]);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);

    release();
    await waitForQueueLength(runtime, 0);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(0);
  });

  it('take hands back the full payload and leaves the rest queued', async () => {
    const { runtime } = createRuntime();
    runtime.start();
    const attachment = { id: 'a1', filename: 'shot.png', mimeType: 'image/png', size: 3, source: 'local', dataUrl: 'data:image/png;base64,AAA=' };
    const first = await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'with image', attachments: [attachment] }));
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'plain' }));

    expect(runtime.sessionSnapshot(SESSION).items[0].attachments[0]).not.toHaveProperty('dataUrl');
    const taken = await runtime.take(SESSION, first.itemId);
    expect(taken.item.attachments[0].dataUrl).toBe(attachment.dataUrl);
    expect(runtime.sessionSnapshot(SESSION).items.map((entry) => entry.content)).toEqual(['plain']);

    const all = await runtime.takeAll(SESSION);
    expect(all.items.map((entry) => entry.content)).toEqual(['plain']);
    expect(runtime.snapshot().sessions).toEqual([]);
  });

  it('retains a bounded context preview in snapshots and broadcasts without exposing the full payload', async () => {
    const { runtime, broadcasts } = createRuntime();
    runtime.start();
    const context = [{ kind: 'context', text: 'Full quoted content', metadata: { openchamberContext: { kind: 'chat-quote', quote: 'Original answer', text: 'Explain this' } } }];
    const { itemId } = await runtime.enqueue(SESSION, DIRECTORY, item({ content: '', text: '', context, contextPreview: 'Explain this' }));
    const projected = runtime.sessionSnapshot(SESSION).items[0];
    expect(projected.contextPreview).toBe('Explain this');
    expect(projected.content).toBe('');
    expect(projected.text).toBe('');
    expect(projected).not.toHaveProperty('context');
    expect(broadcasts.at(-1).properties.session.items[0].contextPreview).toBe('Explain this');
    const taken = await runtime.take(SESSION, itemId);
    expect(taken.item.context).toEqual(context);
    expect(taken.item.content).toBe('');

    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '', text: '', context, contextPreview: 'a'.repeat(5000) }));
    expect(runtime.sessionSnapshot(SESSION).items[0].contextPreview).toBe('a'.repeat(100) + '...');
  });

  it('derives a preview for older queued annotations without a saved summary', async () => {
    const { runtime } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '', text: '', context: [
      { kind: 'instruction', text: 'Use the skill' },
      { kind: 'context', text: 'Model-facing wrapper', metadata: { openchamberContext: { kind: 'browser-annotation', text: 'Fix the button\nMore detail' } } },
    ] }));
    expect(runtime.sessionSnapshot(SESSION).items[0].contextPreview).toBe('Fix the button...');
  });

  it('names the directory in the broadcast that empties a queue', async () => {
    // The UI keys its projection by directory; without it the client cannot
    // tell which queue just delivered its last message and keeps showing it.
    const { runtime, emit, broadcasts, openCode } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    openCode.state.active = {};
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    expect(openCode.state.sent).toHaveLength(1);
    expect(runtime.snapshot().sessions).toEqual([]);
    expect(broadcasts.at(-1).properties.session).toEqual({ sessionId: SESSION, directory: DIRECTORY, items: [], sendingId: null });
  });

  it('reorders only with a complete permutation', async () => {
    const { runtime } = createRuntime();
    runtime.start();
    const a = await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'a' }));
    const b = await runtime.enqueue(SESSION, DIRECTORY, item({ content: 'b' }));
    await expect(runtime.reorder(SESSION, [b.itemId])).rejects.toThrow(TypeError);
    await runtime.reorder(SESSION, [b.itemId, a.itemId]);
    expect(runtime.sessionSnapshot(SESSION).items.map((entry) => entry.content)).toEqual(['b', 'a']);
  });

  it('drops the queue of a deleted session', async () => {
    const { runtime, emit, broadcasts } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item());
    emit({ type: 'session.deleted', properties: { info: { id: SESSION } } });
    expect(runtime.snapshot().sessions).toEqual([]);
    expect(broadcasts.at(-1).properties.session).toMatchObject({ sessionId: SESSION, items: [] });
  });

  it('dispatches a queued slash command through the command endpoint', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.commands = [{ name: 'review' }];
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '/review src', text: '/review src', sendConfig: { providerID: 'p', modelID: 'm', agent: 'build', variant: 'max' } }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent).toHaveLength(1);
    expect(openCode.state.sent[0].path).toBe(`/api/session/${SESSION}/command`);
    // v2's command route takes `text`, and the selection lives on the session.
    expect(openCode.state.sent[0].body).toEqual({ name: 'review', text: 'src' });
  });

  it('delivers captured context as synthetic messages, instructions first', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    const metadata = { openchamberContext: { kind: 'github-pr', number: 7, title: 'PR', url: 'https://x/pr/7' } };
    await runtime.enqueue(SESSION, DIRECTORY, item({
      agentMention: 'reviewer',
      attachments: [{ id: 'a', filename: 'f.txt', mimeType: 'text/plain', size: 1, source: 'local', dataUrl: 'data:text/plain,hi' }],
      context: [
        { kind: 'context', text: 'the diff', metadata, instructions: 'how to read it' },
        { kind: 'synthetic', text: 'conflict payload' },
        { kind: 'instruction', text: 'use the skill' },
      ],
    }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    // v2 has no inline synthetic parts: everything attached to the message is
    // admitted as its own synthetic message, before the prompt.
    expect(openCode.state.sent.map((entry) => entry.path)).toEqual([
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/prompt`,
    ]);
    expect(openCode.state.sent.slice(0, 4).map((entry) => entry.body)).toEqual([
      { text: 'how to read it', resume: false },
      { text: 'the diff', resume: false, metadata },
      { text: 'conflict payload', resume: false },
      { text: 'use the skill', resume: false },
    ]);
    expect(openCode.state.sent.at(-1).body).toEqual({
      id: expect.stringMatching(/^msg_/),
      text: 'follow up',
      files: [{ uri: 'data:text/plain,hi', name: 'f.txt' }],
      agents: [{ name: 'reviewer' }],
    });
  });

  it('keeps files on the command route, which is all that route accepts', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.commands = [{ name: 'review' }];
    await runtime.enqueue(SESSION, DIRECTORY, item({
      content: '/review',
      text: '/review',
      attachments: [{ id: 'a', filename: 'f.txt', mimeType: 'text/plain', size: 1, source: 'local', dataUrl: 'data:text/plain,hi' }],
    }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent[0].path).toBe(`/api/session/${SESSION}/command`);
    expect(openCode.state.sent[0].body).toEqual({
      name: 'review',
      text: '',
      files: [{ uri: 'data:text/plain,hi', name: 'f.txt' }],
    });
  });

  it('hands the model an attachment\'s resolved on-disk path as its name', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({
      attachments: [{
        id: 'a', filename: 'report.txt', mimeType: 'text/plain', size: 1, source: 'local',
        dataUrl: 'data:text/plain,hi', agentPath: '/Users/me/Documents/中 %25 report.txt  ',
      }],
    }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent.at(-1).body).toEqual({
      id: expect.stringMatching(/^msg_/),
      text: 'follow up',
      files: [{ uri: 'data:text/plain,hi', name: '/Users/me/Documents/中 %25 report.txt  ' }],
    });
  });

  it('rebuilds a queued image path from durable bytes in its own directory at delivery', async () => {
    const dataDir = makeDataDir();
    const first = createRuntime({ dataDir });
    const directory = '/spaces/isolated/project folder';
    const image = { id: 'shot', filename: 'shot.png', mimeType: 'image/png', size: 3, source: 'local',
      dataUrl: 'data:image/png;base64,AQID', composerAnchor: 'shot.png', deliverAsPath: true };
    const draft = item({ content: 'Look at [shot.png]', text: 'Look at [shot.png]', attachments: [image] });
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    const { itemId } = await first.runtime.enqueue(SESSION, directory, draft);
    const taken = await first.runtime.take(SESSION, itemId);
    expect(taken.item).toMatchObject({ content: draft.content, attachments: [image] });
    await first.runtime.enqueue(SESSION, directory, draft);
    await first.runtime.flush();
    first.runtime.stop();

    const { runtime, openCode, emit } = createRuntime({ dataDir });
    await runtime.load();
    runtime.start();
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } }, directory);
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.writes).toEqual([{
      target: expect.stringMatching(/^\/kernel\/tmp\/openchamber\/[a-f0-9]+\/image-1\.png$/),
      directory: encodeURIComponent(directory), bytes: [1, 2, 3],
    }]);
    const [{ target }] = openCode.state.writes;
    expect(openCode.state.sent.at(-1).body).toEqual({ id: expect.stringMatching(/^msg_/), text: `Look at [shot.png]\n\n[shot.png](<${target}>)` });
    runtime.stop();
    await runtime.flush();
  });

  it('keeps a queued image and its context editable when a kernel cannot prepare its path', async () => {
    const { runtime, openCode } = createRuntime({ retryDelayMs: () => 200 });
    const image = { id: 'shot', filename: 'shot.png', mimeType: 'image/png', size: 3, source: 'local',
      dataUrl: 'data:image/png;base64,AQID', deliverAsPath: true };
    openCode.state.failNext = /\/api\/experimental\/fs\/write$/;
    const { itemId } = await runtime.enqueue(SESSION, DIRECTORY, item({
      attachments: [image], context: [{ kind: 'synthetic', text: 'Saved context' }],
    }));
    await settle();
    expect(openCode.state.sent).toEqual([]);
    expect(openCode.state.switched).toEqual([]);
    const taken = await runtime.take(SESSION, itemId);
    expect(taken.item).toMatchObject({ attachments: [image], context: [{ kind: 'synthetic', text: 'Saved context' }] });
    runtime.stop();
    await runtime.flush();
  });

  it('keeps an image-bearing slash command on the command route even without original arguments', async () => {
    const { runtime, openCode } = createRuntime();
    openCode.state.commands = [{ name: 'review' }];
    const image = { id: 'shot', filename: 'shot.png', mimeType: 'image/png', size: 3, source: 'local',
      dataUrl: 'data:image/png;base64,AQID', deliverAsPath: true };
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '/review', text: '/review', attachments: [image] }));
    await waitForQueueLength(runtime, 0);
    const [{ target }] = openCode.state.writes;
    expect(openCode.state.sent).toEqual([{
      path: `/api/session/${SESSION}/command`, body: { name: 'review', text: `[shot.png](<${target}>)` },
    }]);
    runtime.stop();
    await runtime.flush();
  });

  it('uses the routed model to prepare a queued Office original and unsupported media before admission', async () => {
    const resolveAutoSelection = vi.fn(async () => ({ model: { providerID: 'custom', id: 'text' } }));
    const { runtime, openCode } = createRuntime({ resolveAutoSelection });
    openCode.state.models = [
      { providerID: 'custom', modelID: 'text', capabilities: { input: ['text'] } },
      { providerID: 'other', modelID: 'text', capabilities: { input: ['text', 'pdf'] } },
    ];
    const original = { filename: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', dataUrl: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,AAEC' };
    const pdf = { filename: 'sheet.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,AwQF' };
    const extracted = { filename: 'extracted.docx', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,dGV4dA==' };
    try {
      await runtime.enqueue(SESSION, DIRECTORY, item({
        sendConfig: { providerID: 'openchamber', modelID: 'auto' },
        attachments: [original, pdf, extracted],
      }));
      await waitForQueueLength(runtime, 0);
      expect(openCode.state.writes.map(({ directory, bytes }) => [directory, bytes]))
        .toEqual([[encodeURIComponent(DIRECTORY), [0, 1, 2]], [encodeURIComponent(DIRECTORY), [3, 4, 5]]]);
      expect(openCode.state.sent.at(-1).body).toEqual({
        id: expect.stringMatching(/^msg_/),
        text: `follow up\n\n[report.docx](<${openCode.state.writes[0].target}>) [sheet.pdf](<${openCode.state.writes[1].target}>)`,
        files: [{ uri: extracted.dataUrl, name: extracted.filename }],
      });
    } finally {
      runtime.stop();
      await runtime.flush();
    }
  });

  it('leaves a new queued Office original with its exact bytes when its write fails', async () => {
    const { runtime, openCode } = createRuntime({ retryDelayMs: () => 200 });
    const original = { id: 'office', filename: 'report.odt', mimeType: 'application/vnd.oasis.opendocument.text',
      dataUrl: 'data:application/vnd.oasis.opendocument.text;base64,AAEC', composerAnchor: 'report.odt' };
    try {
      openCode.state.failNext = /\/api\/experimental\/fs\/write$/;
      const { itemId } = await runtime.enqueue(SESSION, DIRECTORY, item({ attachments: [original] }));
      await settle();
      expect(openCode.state.sent).toEqual([]);
      expect(openCode.state.switched).toEqual([]);
      expect((await runtime.take(SESSION, itemId)).item.attachments).toMatchObject([original]);
    } finally {
      runtime.stop();
      await runtime.flush();
    }
  });

  it('persists and delivers a large desktop reference as a bounded note', async () => {
    const dataDir = makeDataDir();
    const first = createRuntime({ dataDir });
    first.openCode.state.active = { [SESSION]: { type: 'running' } };
    first.runtime.start();
    const note = 'File on disk: /Users/me/季度 报告.pdf (25 MB). Its content is not in this message.\n';
    const dataUrl = `data:text/plain;base64,${Buffer.from(note).toString('base64')}`;
    await first.runtime.enqueue(SESSION, DIRECTORY, item({ attachments: [{
      id: 'note', filename: '季度 报告.pdf', mimeType: 'text/plain', size: 25 * 1024 * 1024,
      source: 'local', dataUrl, agentPath: '/Users/me/季度 报告.pdf', serverPath: '/Users/me/季度 报告.pdf',
    }] }));
    await first.runtime.flush();
    first.runtime.stop();
    const { runtime, openCode, emit } = createRuntime({ dataDir });
    await runtime.load();
    runtime.start();
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    const sent = openCode.state.sent.at(-1);
    expect(sent.path).toBe(`/api/session/${SESSION}/prompt`);
    expect(sent.body.files).toEqual([{ uri: dataUrl, name: '/Users/me/季度 报告.pdf' }]);
    expect(Buffer.byteLength(JSON.stringify(sent.body))).toBeLessThan(1024);
    expect(JSON.stringify(sent.body)).not.toContain('file://');
    runtime.stop();
  });

  it('admits captured context as synthetic messages and still runs a queued command through the command route', async () => {
    // The command route takes attachments only, so the context goes ahead as
    // synthetic messages; the command itself keeps its route, because sending
    // "/review ..." as a prompt would skip the template OpenCode expands there.
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.commands = [{ name: 'review', description: 'Review' }];
    const metadata = { openchamberContext: { kind: 'chat-quote', quote: 'q', text: 'why?' } };
    await runtime.enqueue(SESSION, DIRECTORY, item({
      content: '/review src "error handling"',
      text: '/review src "error handling"',
      context: [{ kind: 'context', text: 'quoted', metadata }],
    }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    expect(openCode.state.sent.map((entry) => entry.path)).toEqual([
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/command`,
    ]);
    expect(openCode.state.sent[0].body).toEqual({ text: 'quoted', resume: false, metadata });
    expect(openCode.state.sent[1].body).toEqual({ name: 'review', text: 'src "error handling"' });
  });

  it('writes the project knowledge into the session before a queued command', async () => {
    const openCode = createOpenCode();
    const knowledge = {
      sync: async (sessionId, directory, query) => { openCode.state.sent.push({ path: 'knowledge', body: { sessionId, directory, query } }); },
    };
    const { runtime, emit } = createRuntime({ openCode, knowledge });
    runtime.start();
    openCode.state.commands = [{ name: 'review' }];
    await runtime.enqueue(SESSION, DIRECTORY, item({ content: '/review', text: '/review' }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);

    expect(openCode.state.sent).toEqual([
      { path: 'knowledge', body: { sessionId: SESSION, directory: DIRECTORY, query: '/review' } },
      expect.objectContaining({ path: `/api/session/${SESSION}/command` }),
    ]);
  });

  it('admits nothing when the command lookup fails, so a retry cannot duplicate the context', async () => {
    const { runtime, openCode, emit } = createRuntime();
    runtime.start();
    openCode.state.failNext = /^\/api\/command$/;
    await runtime.enqueue(SESSION, DIRECTORY, item({
      content: '/review',
      text: '/review',
      context: [{ kind: 'context', text: 'quoted', metadata: {} }],
    }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.sent).toEqual([]);
    expect(runtime.sessionSnapshot(SESSION).items).toHaveLength(1);
  });

  it('keeps captured context out of snapshots and broadcasts, and hands it back on take', async () => {
    const { runtime, broadcasts } = createRuntime();
    runtime.start();
    const context = [{ kind: 'synthetic', text: 'a large diff' }];
    const { itemId } = await runtime.enqueue(SESSION, DIRECTORY, item({ context }));
    expect(runtime.sessionSnapshot(SESSION).items[0]).not.toHaveProperty('context');
    expect(runtime.sessionSnapshot(SESSION).items[0].text).toBe('follow up');
    expect(broadcasts.at(-1).properties.session.items[0]).not.toHaveProperty('context');
    const taken = await runtime.take(SESSION, itemId);
    expect(taken.item.context).toEqual(context);
  });

  it('writes the project knowledge into the session before the prompt, and sends anyway when that fails', async () => {
    const openCode = createOpenCode();
    const knowledge = {
      // `sync` reports failure by resolving false; it never throws.
      sync: async (sessionId, directory, query) => { openCode.state.sent.push({ path: 'knowledge', body: { sessionId, directory, query } }); return false; },
    };
    const { runtime, emit } = createRuntime({ openCode, knowledge });
    runtime.start();
    await runtime.enqueue(SESSION, DIRECTORY, item({ context: [{ kind: 'context', text: 'quoted', metadata: {} }] }));
    emit({ type: 'session.status', properties: { sessionID: SESSION, status: { type: 'idle' } } });
    await waitForQueueLength(runtime, 0);
    expect(openCode.state.sent.map((entry) => entry.path)).toEqual([
      'knowledge',
      `/api/session/${SESSION}/synthetic`,
      `/api/session/${SESSION}/prompt`,
    ]);
    expect(openCode.state.sent[0].body).toEqual({ sessionId: SESSION, directory: DIRECTORY, query: 'follow up' });
  });

  it('does not tick persisted queues before OpenCode connects, and clears backoff timers on hub connect', async () => {
    const dataDir = makeDataDir();
    const openCode = createOpenCode();
    let connected = false;
    let statusHandler = () => {};
    const hub = {
      isConnected: () => connected,
      subscribeEvent: () => () => {},
      subscribeStatus: (handler) => { statusHandler = handler; return () => {}; },
    };

    const seed = createMessageQueueRuntime({
      globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
      buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
      getOpenCodeAuthHeaders: () => ({}),
      dataDir,
      fetchImpl: openCode.fetchImpl,
      dispatchQuietMs: 60_000,
    });
    await seed.enqueue(SESSION, DIRECTORY, item());
    seed.stop();
    await seed.flush();

    openCode.fetchImpl.mockClear();
    openCode.state.failNext = /\/model$/;
    const runtime = createMessageQueueRuntime({
      globalEventHub: hub,
      buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
      getOpenCodeAuthHeaders: () => ({}),
      dataDir,
      fetchImpl: openCode.fetchImpl,
      dispatchQuietMs: 0,
      retryDelayMs: () => 60_000,
    });
    runtime.start();
    await runtime.load();
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setImmediate(resolve));

    expect(openCode.fetchImpl).not.toHaveBeenCalled();

    // A timer armed by connect must not tick if the hub disconnects before it runs.
    connected = true;
    statusHandler({ type: 'connect' });
    connected = false;
    await settle();
    expect(openCode.fetchImpl).not.toHaveBeenCalled();

    // The next connect attempts delivery, fails model switch, and arms a 60s backoff timer.
    connected = true;
    statusHandler({ type: 'connect' });
    await vi.waitFor(() => expect(
      openCode.fetchImpl.mock.calls.filter(([url, init]) => init?.method === 'POST' && new URL(url).pathname.endsWith('/model'))
    ).toHaveLength(1));
    await settle();
    expect(openCode.state.sent).toEqual([]);

    // Reconnect clears the 60s backoff timer and resets transient failure backoff immediately.
    statusHandler({ type: 'connect' });
    await vi.waitFor(() => expect(openCode.state.sent).toHaveLength(1));
    runtime.stop();
    await runtime.flush();
  });
});
