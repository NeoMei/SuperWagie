import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildDispatchResultMessage,
  createDispatchResultsRuntime,
  readDispatchOutcome,
} from './runtime.js';

const temporaryDirectories = [];
const runtimes = [];

afterEach(async () => {
  // Stop first and drain writes, so no timer or write outlives its directory.
  const stopping = runtimes.splice(0);
  for (const runtime of stopping) runtime.stop();
  await Promise.all(stopping.map((runtime) => runtime.flush()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const makeDataDir = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-dispatch-results-'));
  temporaryDirectories.push(directory);
  return directory;
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const assistant = (text, created, extra = {}) => ({
  type: 'assistant',
  id: `msg_a${created}`,
  content: [{ type: 'text', text }],
  time: { created, completed: created + 1 },
  ...extra,
});
const idle = (outcome, created) => ({ type: 'idle', id: `msg_i${created}`, outcome, time: { created } });
const user = (created) => ({ type: 'user', id: `msg_u${created}`, text: 'go', time: { created } });

/**
 * A stand-in for the OpenCode routes the runtime reads and writes. Records
 * are kept oldest first and served newest first, as `order: desc` does.
 */
const createOpenCode = () => {
  const state = {
    active: {},
    children: {},
    jobs: undefined,
    sessions: { ses_child: { id: 'ses_child', title: 'Fix the toolbar' } },
    records: { ses_child: [] },
    synthetic: [],
    syntheticStatus: [],
    seenIds: new Set(),
  };
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/experimental/job') return state.jobs === undefined ? new Response(null, { status: 404 }) : state.jobs instanceof Response ? state.jobs.clone() : json({ data: state.jobs });
    if (pathname === '/api/session/active') return json({ data: state.active });
    if (pathname === '/api/session') {
      const parentID = searchParams.get('parentID');
      return json({ data: (state.children[parentID] ?? []).map((id) => ({ id })), cursor: {} });
    }
    const synthetic = pathname.match(/^\/api\/session\/([^/]+)\/synthetic$/);
    if (synthetic && init.method === 'POST') {
      const status = state.syntheticStatus.shift();
      if (status) return json({ error: 'nope' }, status);
      const body = JSON.parse(init.body);
      if (state.seenIds.has(body.id)) return json({ error: 'conflict' }, 409);
      state.seenIds.add(body.id);
      state.synthetic.push({ sessionID: decodeURIComponent(synthetic[1]), ...body });
      return json({ data: { id: body.id } });
    }
    const messages = pathname.match(/^\/api\/session\/([^/]+)\/message$/);
    if (messages) {
      const id = decodeURIComponent(messages[1]);
      if (!state.sessions[id]) return json({ error: 'not found' }, 404);
      return json({ data: [...(state.records[id] ?? [])].reverse(), cursor: {} });
    }
    const session = pathname.match(/^\/api\/session\/([^/]+)$/);
    if (session) {
      const id = decodeURIComponent(session[1]);
      return state.sessions[id] ? json(state.sessions[id]) : json({ error: 'not found' }, 404);
    }
    return json({ error: `unexpected ${pathname}` }, 500);
  });
  return { state, fetchImpl };
};

const createRuntime = async ({ dataDir, openCode = createOpenCode(), ...overrides } = {}) => {
  const directory = dataDir ?? await makeDataDir();
  const listeners = { event: [], status: [] };
  const globalEventHub = {
    subscribeEvent: (listener) => { listeners.event.push(listener); return () => {}; },
    subscribeStatus: (listener) => { listeners.status.push(listener); return () => {}; },
  };
  const runtime = createDispatchResultsRuntime({
    globalEventHub,
    buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
    getOpenCodeAuthHeaders: () => ({}),
    dataDir: directory,
    fetchImpl: openCode.fetchImpl,
    quietMs: 0,
    retryDelayMs: () => 10,
    subagentRecheckMs: 10,
    settleRecheckMs: 10,
    ...overrides,
  });
  runtimes.push(runtime);
  const emit = (payload) => runtime.processPayload(payload);
  return { runtime, openCode, dataDir: directory, emit, listeners };
};

const settle = async () => {
  for (let round = 0; round < 20; round += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

describe('readDispatchOutcome', () => {
  it('reads the answer of the turn that ended after the dispatch', () => {
    // Newest first, as the message route serves them.
    const records = [idle('succeeded', 30), assistant('Done: toolbar fixed', 20), user(15), idle('succeeded', 5), assistant('older', 4)];
    expect(readDispatchOutcome(records, 10)).toEqual({ state: 'completed', text: 'Done: toolbar fixed', errorMessage: '' });
  });

  it('is not done while the newest run ended before the dispatch', () => {
    expect(readDispatchOutcome([idle('succeeded', 5), assistant('older', 4)], 10)).toBeNull();
    expect(readDispatchOutcome([user(12)], 10)).toBeNull();
  });

  it('matches the turn by record order when the baseline is known, whatever the clocks say', () => {
    // OpenCode's clock lags OpenChamber's: every record looks older than the
    // dispatch at 1000, yet a newer idle record than the baseline ended the turn.
    const records = [idle('succeeded', 30), assistant('Done on the remote', 20), user(15), idle('succeeded', 5), assistant('older', 4)];
    expect(readDispatchOutcome(records, 1000, 'msg_i5')).toEqual({ state: 'completed', text: 'Done on the remote', errorMessage: '' });
    // The baseline is still the newest idle record: the turn has not ended.
    expect(readDispatchOutcome([idle('succeeded', 5), assistant('older', 4)], 1000, 'msg_i5')).toBeNull();
    // A session with no run before the dispatch: its first idle record ends the turn.
    expect(readDispatchOutcome([idle('succeeded', 30), assistant('first', 20), user(15)], 1000, null))
      .toEqual({ state: 'completed', text: 'first', errorMessage: '' });
    // A reply from before the baseline is never this turn's answer.
    expect(readDispatchOutcome([idle('succeeded', 30), user(15), idle('succeeded', 5), assistant('older', 4)], 1000, 'msg_i5'))
      .toEqual({ state: 'completed', text: '', errorMessage: '' });
  });

  it('reports a failed and a stopped turn as their states', () => {
    expect(readDispatchOutcome([idle('failed', 30), assistant('', 20, { error: { type: 'APIError', message: 'rate limited' } })], 10))
      .toEqual({ state: 'error', text: '', errorMessage: 'rate limited' });
    expect(readDispatchOutcome([idle('interrupted', 30), assistant('half', 20)], 10)?.state).toBe('cancelled');
  });

  it('never hands back a reply from before the dispatch', () => {
    expect(readDispatchOutcome([idle('succeeded', 30), assistant('older', 4)], 10)).toEqual({ state: 'completed', text: '', errorMessage: '' });
  });
});

describe('buildDispatchResultMessage', () => {
  it('wraps the answer in an envelope the UI and the agent can read', () => {
    const message = buildDispatchResultMessage({
      sessionId: 'ses_child',
      title: 'Say "hi" <now>',
      outcome: { state: 'completed', text: 'Hello', errorMessage: '' },
    });
    expect(message.text).toBe('<openchamber-session sessionID="ses_child" state="completed" title="Say &quot;hi&quot; &lt;now&gt;">\nHello\n</openchamber-session>');
    expect(message.metadata).toEqual({ source: 'openchamber-session', sessionID: 'ses_child', state: 'completed', title: 'Say "hi" <now>' });
    expect(message.description).toBe('Say "hi" <now>');
  });

  it('states a failure and a stop instead of an empty answer', () => {
    expect(buildDispatchResultMessage({ sessionId: 'ses_c', title: '', outcome: { state: 'error', text: '', errorMessage: 'boom' } }).text)
      .toContain('The session failed: boom');
    expect(buildDispatchResultMessage({ sessionId: 'ses_c', title: '', outcome: { state: 'cancelled', text: 'partial', errorMessage: '' } }).text)
      .toContain('The session was stopped before it finished.\n\nIts last reply:\npartial');
    expect(buildDispatchResultMessage({ sessionId: 'ses_c', title: '', outcome: { state: 'completed', text: '', errorMessage: '' } }).text)
      .toContain('without a text reply');
  });
});

describe('dispatch results runtime', () => {
  it('delivers the answer to the parent and wakes it once the turn ends', async () => {
    const { runtime, openCode, emit, dataDir } = await createRuntime();
    openCode.state.active.ses_child = { type: 'running' };
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    // Running: nothing is delivered and nothing polls it.
    expect(openCode.state.synthetic).toEqual([]);

    delete openCode.state.active.ses_child;
    openCode.state.records.ses_child.push(user(11), assistant('Toolbar fixed', 20), idle('succeeded', 30));
    emit({ type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.synthetic).toEqual([expect.objectContaining({
      sessionID: 'ses_parent',
      id: expect.stringMatching(/^msg_[0-9a-f]{12}[A-Za-z0-9]{14}$/),
      text: expect.stringContaining('Toolbar fixed'),
      description: 'Fix the toolbar',
      metadata: {
        source: 'openchamber-session',
        sessionID: 'ses_child',
        state: 'completed',
        title: 'Fix the toolbar',
        assignment: { id: 'msg_u11', started: 11, ended: 30 },
      },
      delivery: 'steer',
      resume: true,
    })]);
    expect(runtime.pending()).toEqual([]);
    await runtime.flush();
    const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'dispatch-results.json'), 'utf8'));
    expect(stored.entries).toEqual([]);
  });

  it('delivers a turn that ended before the entry existed', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Quick answer', 12), idle('succeeded', 13));
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toHaveLength(1);
  });

  it('waits for the dispatched session\'s subagents before calling the turn over', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Waiting on a subagent', 12), idle('succeeded', 13));
    openCode.state.children.ses_child = ['ses_grandchild'];
    openCode.state.active.ses_grandchild = { type: 'running' };
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([]);

    delete openCode.state.active.ses_grandchild;
    openCode.state.records.ses_child.push(assistant('Final answer', 40), idle('succeeded', 41));
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ text: expect.stringContaining('Final answer') })]);
  });

  it('records the answer in an archived parent without waking it', async () => {
    // Async like the real archive store.
    const { runtime, openCode } = await createRuntime({ isSessionArchived: async (id) => id === 'ses_parent' });
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ resume: false })]);
  });

  it('wakes a parent the async archive store reports as not archived', async () => {
    // Seen live: the store's Promise was read as "archived", and no parent woke.
    const { runtime, openCode } = await createRuntime({ isSessionArchived: async () => false });
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ resume: true })]);
  });

  it('wakes the parent when the archive lookup fails', async () => {
    const { runtime, openCode } = await createRuntime({ isSessionArchived: async () => { throw new Error('store down'); } });
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ resume: true })]);
  });

  it('retries a failed delivery with the same message id, so it lands once', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    openCode.state.syntheticStatus.push(500);
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();

    const posts = openCode.fetchImpl.mock.calls.filter(([url]) => url.endsWith('/synthetic')).map(([, init]) => JSON.parse(init.body).id);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toBe(posts[1]);
    expect(openCode.state.synthetic).toHaveLength(1);
    expect(runtime.pending()).toEqual([]);
  });

  it('treats an id OpenCode already admitted as delivered', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    openCode.state.syntheticStatus.push(409);
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(runtime.pending()).toEqual([]);
  });

  it('drops the delivery when the parent no longer exists', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    openCode.state.syntheticStatus.push(404);
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(runtime.pending()).toEqual([]);
  });

  it('forgets results owed to a parent that was deleted', async () => {
    const { runtime, openCode, emit, dataDir } = await createRuntime();
    openCode.state.active.ses_child = { type: 'running' };
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    emit({ type: 'session.deleted', properties: { sessionID: 'ses_parent', info: { id: 'ses_parent' } } });
    expect(runtime.pending()).toEqual([]);
    await runtime.flush();
    const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'dispatch-results.json'), 'utf8'));
    expect(stored.entries).toEqual([]);
  });

  it('reports a dispatched session deleted before it finished as stopped', async () => {
    const { runtime, openCode, emit } = await createRuntime();
    openCode.state.active.ses_child = { type: 'running' };
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    delete openCode.state.active.ses_child;
    delete openCode.state.sessions.ses_child;
    emit({ type: 'session.deleted', properties: { sessionID: 'ses_child', info: { id: 'ses_child' } } });
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({
      metadata: { source: 'openchamber-session', sessionID: 'ses_child', state: 'cancelled' },
      text: expect.stringContaining('stopped before it finished'),
    })]);
  });

  it('retries when OpenCode cannot be asked, never guessing the turn is over', async () => {
    const openCode = createOpenCode();
    const original = openCode.fetchImpl.getMockImplementation();
    let failing = true;
    openCode.fetchImpl.mockImplementation(async (url, init) => {
      if (failing && url.includes('/api/session/active')) return json({ error: 'down' }, 503);
      return original(url, init);
    });
    const { runtime } = await createRuntime({ openCode });
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([]);

    failing = false;
    await settle();
    expect(openCode.state.synthetic).toHaveLength(1);
  });

  it('reports one result to a parent that sent several prompts into one run', async () => {
    const { runtime, openCode, emit } = await createRuntime();
    openCode.state.active.ses_child = { type: 'running' };
    openCode.state.records.ses_child.push(user(1), assistant('Earlier run', 2), idle('succeeded', 3));
    // Seen live: eight sends steered into the running turn, eight identical results.
    for (let index = 0; index < 8; index += 1) {
      await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 + index, afterIdleId: 'msg_i3' });
    }
    await runtime.register({ parentSessionId: 'ses_other', sessionId: 'ses_child', dispatchedAt: 20, afterIdleId: 'msg_i3' });
    // The first delivery fails, so the retry must reuse the one shared id.
    openCode.state.syntheticStatus.push(500);

    delete openCode.state.active.ses_child;
    openCode.state.records.ses_child.push(user(11), assistant('Toolbar fixed', 20), idle('succeeded', 30));
    emit({ type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'idle' } } });
    emit({ type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.synthetic.map(({ sessionID }) => sessionID).sort()).toEqual(['ses_other', 'ses_parent']);
    expect(openCode.state.synthetic.every(({ text }) => text.includes('Toolbar fixed'))).toBe(true);
    expect(runtime.pending()).toEqual([]);
  });

  it('keeps the answer when one of the shared entries has no baseline', async () => {
    const { runtime, openCode, emit } = await createRuntime();
    openCode.state.active.ses_child = { type: 'running' };
    openCode.state.records.ses_child.push(user(1), assistant('Earlier run', 2), idle('succeeded', 3));
    // Its baseline read failed: it compares clocks and misses the reply that began before it.
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 25 });
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 26, afterIdleId: 'msg_i3' });

    delete openCode.state.active.ses_child;
    openCode.state.records.ses_child.push(user(11), assistant('Toolbar fixed', 20), idle('succeeded', 30));
    emit({ type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'idle' } } });
    await settle();

    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ text: expect.stringContaining('Toolbar fixed') })]);
    expect(runtime.pending()).toEqual([]);
  });

  it('still reports a newer run next to an entry whose earlier attempt landed', async () => {
    const dataDir = await makeDataDir();
    const landed = 'msg_000000000001aaaaaaaaaaaaaa';
    await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), JSON.stringify({
      version: 1,
      entries: [
        { id: 'dispatch-a', parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, afterIdleId: null, messageId: landed },
        { id: 'dispatch-b', parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 20, afterIdleId: 'msg_i13' },
      ],
    }));
    const openCode = createOpenCode();
    // The first run's result landed, but its response was lost before the entry was dropped.
    openCode.state.seenIds.add(landed);
    openCode.state.records.ses_child.push(user(11), assistant('First', 12), idle('succeeded', 13), user(21), assistant('Second', 22), idle('succeeded', 23));
    const { runtime } = await createRuntime({ dataDir, openCode });
    runtime.start();
    await settle();

    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ text: expect.stringContaining('Second') })]);
    expect(runtime.pending()).toEqual([]);
  });

  it('delivers after a restart from what was persisted', async () => {
    const dataDir = await makeDataDir();
    const first = await createRuntime({ dataDir });
    first.openCode.state.active.ses_child = { type: 'running' };
    await first.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    first.runtime.stop();

    const openCode = createOpenCode();
    openCode.state.records.ses_child.push(user(11), assistant('After restart', 12), idle('succeeded', 13));
    const second = await createRuntime({ dataDir, openCode });
    second.runtime.start();
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ sessionID: 'ses_parent', text: expect.stringContaining('After restart') })]);
  });

  it.each([['not JSON', '{ not json'], ['JSON of another shape', '{"version":1}']])('keeps a file that is %s aside instead of overwriting it', async (_label, content) => {
    const dataDir = await makeDataDir();
    await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), content);
    const { runtime } = await createRuntime({ dataDir });
    await runtime.load();
    const files = await fs.readdir(dataDir);
    expect(files.some((name) => name.startsWith('dispatch-results.json.corrupt-'))).toBe(true);
    expect(runtime.pending()).toEqual([]);
  });

  it('fails a registration that did not reach the disk and forgets the entry', async () => {
    const dataDir = await makeDataDir();
    const { runtime, openCode } = await createRuntime({ dataDir });
    openCode.state.active.ses_child = { type: 'running' };
    await runtime.load();
    // A directory where the file goes makes the atomic rename fail.
    await fs.mkdir(path.join(dataDir, 'dispatch-results.json'));
    await expect(runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 })).rejects.toThrow();
    expect(runtime.pending()).toEqual([]);
  });

  it('refuses an entry that would report a session to itself', async () => {
    const { runtime } = await createRuntime();
    await expect(runtime.register({ parentSessionId: 'ses_same', sessionId: 'ses_same', dispatchedAt: 1 })).rejects.toThrow('itself');
  });
});

it('preserves failed run A across restart while run B completes', async () => {
  const first = await createRuntime({ retryDelayMs: () => 60000 });
  first.openCode.state.records.ses_child.push(user(11), assistant('Answer A', 12), idle('succeeded', 13));
  first.openCode.state.syntheticStatus.push(500);
  await first.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, afterIdleId: null });
  await settle();
  first.runtime.stop();
  await first.runtime.flush();
  const pending = first.runtime.pending()[0];
  expect(pending.messageId).toBeDefined();
  const dataDir = await makeDataDir();
  await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), JSON.stringify({ entries: first.runtime.pending() }));
  first.openCode.state.records.ses_child.push(user(21), assistant('Answer B', 22), idle('succeeded', 23));
  const next = await createRuntime({ dataDir, openCode: first.openCode });
  await next.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 20, afterIdleId: 'msg_i13' });
  await settle();
  expect(first.openCode.state.synthetic).toHaveLength(2);
  expect(first.openCode.state.synthetic.find((item) => item.id === pending.messageId).text).toContain('Answer A');
  expect(first.openCode.state.synthetic.filter((item) => item.text.includes('Answer B'))).toHaveLength(1);
});

it('delivers distinct completed runs after the first tick was delayed', async () => {
  const first = await createRuntime({ quietMs: 60000 });
  await first.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, afterIdleId: null });
  await first.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 20, afterIdleId: 'msg_i13' });
  first.runtime.stop();
  await first.runtime.flush();
  const dataDir = await makeDataDir();
  await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), JSON.stringify({ entries: first.runtime.pending() }));
  first.openCode.state.records.ses_child.push(user(11), assistant('Run A', 12), idle('succeeded', 13), user(21), assistant('Run B', 22), idle('succeeded', 23));
  const next = await createRuntime({ dataDir, openCode: first.openCode });
  next.runtime.start();
  await settle();
  expect(first.openCode.state.synthetic).toHaveLength(2);
  expect(first.openCode.state.synthetic.filter((item) => item.text.includes('Run A'))).toHaveLength(1);
  expect(first.openCode.state.synthetic.filter((item) => item.text.includes('Run B'))).toHaveLength(1);
});

it.each([null, undefined])('recovers an earlier run outside the newest page, baseline %s', async (baseline) => {
  const openCode = createOpenCode();
  openCode.state.records.ses_child.push(user(11), assistant('Old A', 12), idle('succeeded', 13), ...Array.from({ length: 55 }, (_, i) => user(20 + i)), assistant('New B', 80), idle('succeeded', 81));
  const original = openCode.fetchImpl.getMockImplementation();
  openCode.fetchImpl.mockImplementation(async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/message')) {
      const offset = Number(parsed.searchParams.get('cursor') ?? 0);
      const records = [...openCode.state.records.ses_child].reverse();
      return json({ data: records.slice(offset, offset + 50), cursor: offset + 50 < records.length ? { next: String(offset + 50) } : {} });
    }
    return original(url, init);
  });
  const { runtime } = await createRuntime({ openCode });
  await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, afterIdleId: baseline });
  await settle();
  expect(openCode.state.synthetic).toHaveLength(1);
  expect(openCode.state.synthetic[0].text).toContain('Old A');
});

it.each(['failed', 'missing', 'cyclic'])('keeps legacy assigned delivery unknown on %s intermediate history', async (mode) => {
  const dataDir = await makeDataDir();
  const messageId = 'msg_000000000001aaaaaaaaaaaaaa';
  await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), JSON.stringify({ entries: [
    { id: 'legacy', parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, messageId },
  ] }));
  const openCode = createOpenCode();
  const original = openCode.fetchImpl.getMockImplementation();
  openCode.fetchImpl.mockImplementation(async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/message')) {
      if (parsed.searchParams.has('cursor') && mode !== 'cyclic') return json({ error: 'unavailable' }, mode === 'missing' ? 404 : 500);
      return json({ data: [idle('succeeded', 81), assistant('Later B', 80)], cursor: { next: 'same-cursor' } });
    }
    return original(url, init);
  });
  const { runtime } = await createRuntime({ dataDir, openCode, retryDelayMs: () => 60000 });
  runtime.start();
  await settle();
  expect(openCode.state.synthetic).toEqual([]);
  expect(runtime.pending()).toEqual([expect.objectContaining({ id: 'legacy', messageId })]);
});

it('delivers a recent explicit run without reading 1000 older records', async () => {
  const openCode = createOpenCode();
  const original = openCode.fetchImpl.getMockImplementation();
  openCode.fetchImpl.mockImplementation(async (url, init) => {
    if (new URL(url).pathname.endsWith('/message')) return json({ data: [idle('succeeded', 23), assistant('Recent', 22), user(21), idle('succeeded', 13)], cursor: { next: 'older' } });
    return original(url, init);
  });
  const { runtime } = await createRuntime({ openCode, retryDelayMs: () => 60000 });
  await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 20, afterIdleId: 'msg_i13' });
  await settle();
  expect(openCode.state.synthetic[0]?.text).toContain('Recent');
});
it('delivers a persisted payload while the child is busy and history fails', async () => {
  const dataDir = await makeDataDir();
  await fs.writeFile(path.join(dataDir, 'dispatch-results.json'), JSON.stringify({ entries: [{
    id: 'saved', parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10,
    messageId: 'msg_000000000001aaaaaaaaaaaaaa', deliveryOutcome: { state: 'completed', text: 'Saved A' }, deliveryTitle: 'A',
  }] }));
  const openCode = createOpenCode();
  openCode.state.active.ses_child = { type: 'running' };
  const { runtime } = await createRuntime({ dataDir, openCode });
  runtime.start();
  await settle();
  expect(openCode.state.synthetic[0]?.text).toContain('Saved A');
});

it('retries unavailable older history after settle checks without another idle event', async () => {
  const openCode = createOpenCode();
  let unavailable = true;
  const original = openCode.fetchImpl.getMockImplementation();
  openCode.fetchImpl.mockImplementation(async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/message')) {
      if (!parsed.searchParams.has('cursor')) return json({ data: [idle('succeeded', 81), assistant('B', 80), user(79)], cursor: { next: 'older' } });
      if (unavailable) return json({ error: 'temporarily unavailable' }, 500);
      return json({ data: [idle('succeeded', 13), assistant('Recovered A', 12), user(11)], cursor: {} });
    }
    return original(url, init);
  });
  const { runtime } = await createRuntime({ openCode, settleRecheckMs: 1, retryDelayMs: () => 5 });
  await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10, afterIdleId: null });
  await settle();
  expect(openCode.state.synthetic).toEqual([]);
  unavailable = false;
  await settle();
  expect(openCode.state.synthetic[0]?.text).toContain('Recovered A');
});


describe('dispatch result job authority', () => {
  it('waits for an app-created workflow child absent from the native job list', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Waiting on workflow', 12), idle('succeeded', 13));
    openCode.state.jobs = [];
    openCode.state.active.ses_workflow = { type: 'running' };
    openCode.state.sessions.ses_workflow = { id: 'ses_workflow', parentID: 'ses_child' };
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([]);
    delete openCode.state.active.ses_workflow;
    openCode.state.records.ses_child.push(assistant('Workflow ready', 40), idle('succeeded', 41));
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ text: expect.stringContaining('Workflow ready') })]);
  });

  it('holds a descendant image result and delivers once jobs are authoritatively empty', async () => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Image pending', 12), idle('succeeded', 13));
    openCode.state.jobs = [{ kind: 'image', sessionID: 'ses_grandchild', status: 'running', time: { started: 12 } }];
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([]);
    openCode.state.jobs = [];
    openCode.state.records.ses_child.push(assistant('Image ready', 40), idle('succeeded', 41));
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ text: expect.stringContaining('Image ready') })]);
    expect(openCode.fetchImpl.mock.calls.some(([url]) => new URL(url).searchParams.has('parentID'))).toBe(false);
  });

  it.each(['http', 'unknown-status'])('retains pending delivery on %s job failure without using legacy children', async (failure) => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.records.ses_child.push(user(11), assistant('Done', 12), idle('succeeded', 13));
    openCode.state.jobs = failure === 'http' ? new Response(null, { status: 503 }) : [
      { kind: 'image', sessionID: 'ses_child', status: 'not-a-job-status', time: { started: 12 } },
    ];
    await runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await settle();
    expect(openCode.state.synthetic).toEqual([]);
    expect(openCode.fetchImpl.mock.calls.some(([url]) => new URL(url).searchParams.has('parentID'))).toBe(false);
  });
});


describe('Lead dispatch delivery', () => {
  it.each([false, true])('retains the result without waking a paid lead (initial resume %s)', async (resume) => {
    const { runtime, openCode } = await createRuntime();
    openCode.state.sessions.ses_lead = { id: 'ses_lead', model: { providerID: 'unihub' }, location: { directory: '/repo' } };
    openCode.state.sessions.ses_child.location = { directory: '/repo/job' };
    openCode.state.records.ses_child = [user(10), assistant('Done', 11), idle('succeeded', 12)];
    await runtime.register({ parentSessionId: 'ses_lead', sessionId: 'ses_child', dispatchedAt: 9, afterIdleId: null, resume,
      parentDirectory: '/repo', directory: '/repo/job' });
    await settle();
    expect(openCode.state.synthetic).toEqual([expect.objectContaining({ sessionID: 'ses_lead', resume: false })]);
    expect(openCode.fetchImpl.mock.calls.find(([url]) => new URL(url).pathname === '/api/session/ses_child/message')[1].headers)
      .toMatchObject({ 'x-opencode-directory': encodeURIComponent('/repo/job') });
    expect(openCode.fetchImpl.mock.calls.find(([url]) => new URL(url).pathname === '/api/session/ses_lead/synthetic')[1].headers)
      .toMatchObject({ 'x-opencode-directory': encodeURIComponent('/repo') });
  });

  it('gates startup reconcile until hub connect, resets retry backoff on connect, and preserves non-failed wait timers', async () => {
    const dataDir = await makeDataDir();
    const seed = await createRuntime({ dataDir });
    seed.openCode.state.active.ses_child = { type: 'running' };
    await seed.runtime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    seed.runtime.stop();
    await seed.runtime.flush();

    const openCode = createOpenCode();
    openCode.state.records.ses_child.push(user(11), assistant('Recovered', 12), idle('succeeded', 13));
    let connected = false;
    const statusListeners = [];
    const hub = {
      isConnected: () => connected,
      subscribeEvent: () => () => {},
      subscribeStatus: (listener) => { statusListeners.push(listener); return () => {}; },
    };

    const failFirst = openCode.fetchImpl;
    let failCount = 1;
    const wrappedFetch = vi.fn(async (url, init) => {
      if (failCount > 0 && String(url).includes('/api/session/active')) {
        failCount -= 1;
        return new Response('unavailable', { status: 503 });
      }
      return failFirst(url, init);
    });

    const runtime = createDispatchResultsRuntime({
      globalEventHub: hub,
      buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
      getOpenCodeAuthHeaders: () => ({}),
      dataDir,
      fetchImpl: wrappedFetch,
      quietMs: 0,
      retryDelayMs: () => 60_000,
      settleRecheckMs: 10,
    });
    runtimes.push(runtime);
    runtime.start();
    await runtime.load();
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setImmediate(resolve));

    expect(wrappedFetch).not.toHaveBeenCalled();

    // First connect hits the 503 and enters a 60s retry backoff.
    connected = true;
    for (const listener of statusListeners) listener({ type: 'connect' });
    await vi.waitFor(() => expect(wrappedFetch).toHaveBeenCalledTimes(1));
    expect(openCode.state.synthetic).toEqual([]);

    // Second connect clears the 60s retry backoff timer and delivers immediately.
    for (const listener of statusListeners) listener({ type: 'connect' });
    await vi.waitFor(() => expect(openCode.state.synthetic).toHaveLength(1));
    expect(openCode.state.synthetic[0].text).toContain('Recovered');

    // Intentional non-failed subagent recheck timer must NOT be clobbered on reconnect.
    const waitDir = await makeDataDir();
    const waitOpenCode = createOpenCode();
    waitOpenCode.state.records.ses_child.push(user(11), assistant('Working', 12), idle('succeeded', 13));
    waitOpenCode.state.jobs = [{ kind: 'image', sessionID: 'ses_grandchild', status: 'running', time: { started: 12 } }];
    const waitStatusListeners = [];
    const waitHub = {
      isConnected: () => true,
      subscribeEvent: () => () => {},
      subscribeStatus: (listener) => { waitStatusListeners.push(listener); return () => {}; },
    };
    const waitRuntime = createDispatchResultsRuntime({
      globalEventHub: waitHub,
      buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
      getOpenCodeAuthHeaders: () => ({}),
      dataDir: waitDir,
      fetchImpl: waitOpenCode.fetchImpl,
      quietMs: 0,
      subagentRecheckMs: 60_000,
    });
    runtimes.push(waitRuntime);
    waitRuntime.start();
    await waitRuntime.register({ parentSessionId: 'ses_parent', sessionId: 'ses_child', dispatchedAt: 10 });
    await vi.waitFor(() => expect(waitOpenCode.fetchImpl.mock.calls.some(([url]) => String(url).includes('/api/experimental/job'))).toBe(true));
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    const callsBeforeReconnect = waitOpenCode.fetchImpl.mock.calls.length;

    for (const listener of waitStatusListeners) listener({ type: 'connect' });
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(waitOpenCode.fetchImpl.mock.calls.length).toBe(callsBeforeReconnect);
  });
});
