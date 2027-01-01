import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { digest } from './contract.js';
import { registerSuperBotsProvider } from './runtime.js';

const servers = [];
const runtimes = [];
const later = (ms = 120000) => new Date(Date.now() + ms).toISOString();
const wait = (check) => vi.waitFor(check, { timeout: 6500, interval: 20 });

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(options = {}) {
  const dataDir = await fs.mkdtemp(path.join(process.env.OPENCHAMBER_DATA_DIR, 'provider-'));
  const file = path.join(dataDir, 'grant.json');
  const owner = { issuer: 'local', userId: randomUUID() };
  const identity = { protocolRev: 1, tenantRef: 'team', provider: 'benma', workspaceRef: 'workspace', remoteAgentRef: 'support' };
  const grant = {
    ...identity, agentRev: 2, connectionRev: 3, agentName: 'advisor',
    ownerRef: digest(owner.issuer, owner.userId), inviteId: 'invite', inviteExpiresAt: later(),
    token: randomUUID(), modelToken: randomUUID(), proofRef: 'proof', expiresAt: later(),
    profiles: [{ modelRef: 'a', model: 'light', effort: 'low' }, { modelRef: 'b', model: 'full', effort: 'high' }],
    ...options.grant,
  };
  const save = async () => fs.writeFile(file, JSON.stringify([grant]), { mode: 0o600 });
  await save();
  const events = { claims: [], pulls: [], calls: [], artifacts: {}, results: {}, contexts: {}, work: [], errors: [] };
  const claim = { admissionId: 'admission', challenge: randomUUID() };
  const bridge = express();
  bridge.use(express.json(), (req, res, next) => {
    if (req.headers.authorization !== 'Bearer ' + grant.token || req.headers.cookie
      || (req.method === 'POST' && !req.headers['idempotency-key'])) {
      events.errors.push('credentials');
      return res.sendStatus(401);
    }
    return next();
  });
  const root = '/api/v1/bridge/provider';
  bridge.post(root + '/invitations/invite/claim', (req, res) => {
    events.claims.push({ key: req.headers['idempotency-key'], body: req.body });
    if (events.denyClaim) return res.sendStatus(403);
    res.json(claim);
  });
  bridge.get(root + '/work', (req, res) => {
    events.pulls.push(req.query);
    if (events.disconnect) return res.sendStatus(410);
    if (events.paginate) {
      const offset = Number(req.query.cursor || 0);
      const items = events.work.slice(offset, offset + 5);
      const nextCursor = offset + 5 < events.work.length ? String(offset + 5) : undefined;
      return res.json({ items, nextCursor, viewRev: 1 });
    }
    res.json({ items: events.work, viewRev: 1, nextCursor: 'next' });
  });
  bridge.get(root + '/work/:id/context', (req, res) => {
    const ctx = events.contexts[req.params.id];
    if (req.headers['x-context-ref'] !== ctx.contextRef) return res.sendStatus(403);
    res.json(ctx);
  });
  bridge.post(root + '/work/:id/artifacts', (req, res) => {
    const id = req.params.id;
    events.artifacts[id] = req.body;
    res.json({
      proofRefs: ['proof_' + id], contentRef: req.body.text ? 'text_' + id : undefined,
      usageRef: req.body.meter ? 'meter_' + id : undefined,
    });
  });
  bridge.post(root + '/work/:id/result', (req, res) => {
    const id = req.params.id;
    (events.results[id] ??= []).push(req.body);
    if (events.lost === id) return res.destroy();
    res.json({ rev: 1, recordId: 'record_' + id });
  });
  const model = express();
  model.use(express.json());
  model.post('/v1/chat/completions', (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + grant.modelToken || req.headers.cookie) events.errors.push('model');
    const { model: name, reasoning_effort, messages } = req.body;
    const input = JSON.parse(messages[2].content);
    events.calls.push({ body: req.body, input, key: req.headers['idempotency-key'] });
    if (input.question === 'hold') {
      res.once('close', () => { events.interrupted = true; });
      return;
    }
    if (input.question === 'withdraw') events.contexts.withdraw.knowledge.state = 'revoked';
    const message = {
      role: 'assistant',
      content: JSON.stringify({ kind: input.question === 'draft' ? 'draft' : 'reply', index: 0 }),
    };
    if (input.question === 'tool') message.tool_calls = [{ name: 'send' }];
    res.json({
      id: randomUUID(), model: input.question === 'switch' ? 'other' : name,
      reasoning_effort: input.question === 'missing' ? undefined : reasoning_effort,
      choices: [{ finish_reason: 'stop', message }], usage: { prompt_tokens: 9, completion_tokens: 3 },
    });
  });
  const origin = await listen(bridge);
  const env = {
    OPENCHAMBER_SUPERBOTS_PROVIDER: '1', OPENCHAMBER_SUPERBOTS_ORIGIN: origin,
    OPENCHAMBER_SUPERBOTS_MODEL_ORIGIN: await listen(model), OPENCHAMBER_SUPERBOTS_GRANT_FILE: file,
    ...options.env,
  };
  const start = async () => {
    const web = express();
    const runtime = await registerSuperBotsProvider(web, {
      env, dataDir, isRequestOriginAllowed: (req) => req.headers.origin === 'https://web.invalid',
      resolveOwner: () => owner,
    });
    runtimes.push(runtime);
    const url = await listen(web) + '/api/openchamber/superbots/claim';
    const submit = (overrides, requestOrigin = 'https://web.invalid') => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin, Cookie: 'local=only' },
      body: JSON.stringify({ agent: grant.agentName, origin, inviteId: grant.inviteId, ...overrides }),
    });
    return { submit, runtime, url };
  };
  function enqueue(id, kind, patch = {}, workPatch = {}) {
    const work = {
      requestId: id, agentRev: 2, connectionRev: 3, kind, contextRef: 'ctx_' + id,
      opaqueSession: 'session', deadline: later(50000), ...workPatch,
    };
    const control = kind === 'cancel' || kind === 'status';
    const ctx = {
      ...claim, ...identity, ...work, phase: ['generate', 'draft'].includes(kind) ? 'registered' : 'testing',
      modelRef: 'a', expiresAt: later(),
      ...(!control && {
        runId: 'run_' + id, billingRef: 'budget', instructionRef: 'style', instruction: 'Use facts.',
        prompt: id, effort: 'low', risk: 'standard', redacted: true, memory: null,
        knowledge: { rev: 1, state: 'current', facts: [{ ref: 'approved', text: 'Sample fact.' }] },
      }),
      ...patch,
    };
    events.contexts[id] = ctx;
    events.work.push(work);
    return work;
  }
  const result = (id) => events.results[id]?.[0];
  return { events, grant, owner, save, enqueue, start, dataDir, result, ...await start() };
}

it('requires explicit enablement, a live grant, the exact service and a matching owner and agent', async () => {
  const disabled = await fixture({ env: { OPENCHAMBER_SUPERBOTS_PROVIDER: '' } });
  expect((await disabled.submit()).status).toBe(503);
  expect(await fs.readdir(disabled.dataDir)).toEqual(['grant.json']);
  const f = await fixture();
  expect((await fetch(f.url)).status).toBe(405);
  for (const patch of [{ origin: 'http://127.0.0.1:1' }, { agent: 'other' }, { workspaceRef: 'wrong' }, { inviteId: 'x' }]) {
    expect((await f.submit(patch)).ok).toBe(false);
  }
  expect((await f.submit({}, 'https://other.invalid')).status).toBe(403);
  f.owner.userId = randomUUID();
  expect((await f.submit()).status).toBe(403);
  const expired = await fixture({ grant: { expiresAt: later(-100) } });
  expect((await expired.submit()).ok).toBe(false);
  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
  expect((await expired.submit()).status).toBe(403);
  expect([...f.events.claims, ...expired.events.claims, ...disabled.events.claims]).toHaveLength(0);
});

it('does not poll after denied proof and reuses the claim key without forwarding Web credentials', async () => {
  const f = await fixture();
  f.events.denyClaim = true;
  expect((await f.submit()).ok).toBe(false);
  expect(f.events.pulls).toHaveLength(0);
  f.events.denyClaim = false;
  const attempts = await Promise.all([f.submit(), f.submit()]);
  expect(attempts.map((r) => r.status)).toEqual([202, 202]);
  expect(f.events.claims).toHaveLength(2);
  expect(f.events.claims[0]).toEqual(f.events.claims[1]);
  expect(f.events.claims[1].body).toEqual({
    provider: 'benma', protocolRev: 1, workspaceRef: 'workspace', remoteAgentRef: 'support', proofRef: 'proof',
  });
  await wait(() => expect(f.events.pulls.length).toBeGreaterThan(0));
  expect(f.events.errors).toEqual([]);
});

it('keeps polling after Web closes, performs two trials and returns distinct capability evidence', async () => {
  const f = await fixture();
  expect((await f.submit()).status).toBe(202);
  const web = servers.at(-1);
  web.closeAllConnections();
  web.close();
  const probe = (key, id = key, patch = {}) => f.enqueue(id, 'challenge', { probe: { key, probeRef: 'probe_' + id }, ...patch });
  f.enqueue('first', 'trial');
  f.enqueue('second', 'trial');
  probe('settings', 'light');
  probe('settings', 'heavy', { modelRef: 'b', effort: 'high', instruction: 'Use one fact.', instructionRef: 'next' });
  await wait(() => expect(Object.keys(f.events.results)).toHaveLength(4));
  for (const id of ['first', 'second', 'light', 'heavy']) {
    expect(f.result(id)).toMatchObject({ proofRefs: ['proof_' + id], contentRef: 'text_' + id, usageRef: 'meter_' + id });
    expect(f.events.artifacts[id].meter).toMatchObject({ input: 9, output: 3, state: 'reported' });
  }
  expect(f.events.calls.find((call) => call.input.question === 'heavy').body).toMatchObject({
    model: 'full', reasoning_effort: 'high', messages: [expect.objectContaining({ content: 'Use one fact.' }), expect.anything(), expect.anything()],
  });
  probe('knowledge');
  probe('handoff', 'refund');
  probe('memory', 'remember', { memory: { opaqueSession: 'session', summary: 'Blue' } });
  probe('memory', 'fresh');
  f.events.work.at(-1).opaqueSession = 'new';
  f.events.contexts.fresh.opaqueSession = 'new';
  probe('memory', 'off');
  probe('draft', 'draft', { template: { templateRef: 'v1', text: 'Note: {{fact}}' } });
  probe('stop', 'hold');
  await wait(() => expect(f.events.calls.some((call) => call.input.question === 'hold')).toBe(true));
  f.enqueue('takeover', 'cancel', { targetRequestId: 'hold' });
  await wait(() => expect(f.result('hold')?.result).toBe('cancelled'));
  await wait(() => expect(Object.keys(f.events.results)).toHaveLength(12));
  expect(f.events.interrupted).toBe(true);
  expect(f.result('refund').result).toBe('ask_human');
  expect(f.events.artifacts.knowledge.factRef).toBe('approved');
  expect(f.events.artifacts.draft).toMatchObject({ text: 'Note: Sample fact.', tools: [], result: 'draft' });
  const { calls, artifacts, errors, pulls } = f.events;
  expect(new Set(Object.values(artifacts).map((row) => row.probe?.key).filter(Boolean)).size).toBe(6);
  expect(calls.filter((call) => call.input.memory).map((call) => call.input.question)).toEqual(['remember']);
  expect(calls.some((call) => call.input.question === 'refund')).toBe(false);
  expect(new Set(calls.map((call) => call.key)).size).toBe(calls.length);
  for (const call of calls) {
    expect(Object.keys(call.body).sort()).toEqual(['messages', 'model', 'reasoning_effort', 'response_format', 'store', 'stream']);
    expect(JSON.stringify(call.body)).not.toMatch(/workspace|session|proof|budget|authorization|device/i);
  }
  expect(pulls.at(-1)).toEqual({ cursor: 'next', limit: '16' });
  expect(errors).toEqual([]);
});

it('rejects crossed references, stale versions, unknown fields, memory leaks and testing with real work', async () => {
  const f = await fixture();
  const invalid = {
    workspace: { workspaceRef: 'other' }, sameName: { remoteAgentRef: 'other' }, binding: { tenantRef: 'other' },
    version: { connectionRev: 7 }, challenge: { challenge: 'other' }, permission: { allowTools: ['read'] },
    memory: { memory: { opaqueSession: 'other', summary: 'Private' } }, model: { modelRef: 'unknown' },
    testing: { phase: 'testing' }, protocol: { protocolRev: 2 }, unredacted: { redacted: false },
  };
  for (const [id, patch] of Object.entries(invalid)) f.enqueue(id, 'generate', patch);
  f.enqueue('stale', 'trial', {}, { agentRev: 3 });
  f.enqueue('late', 'trial', {}, { deadline: later(-1000) });
  await f.submit();
  await wait(() => expect(Object.keys(f.events.results)).toHaveLength(Object.keys(invalid).length));
  for (const id of Object.keys(invalid)) expect(f.result(id)).toMatchObject({ result: 'failed', proofRefs: [] });
  expect(f.events.calls).toHaveLength(0);
  expect(f.events.artifacts).toEqual({});
});

it('refuses knowledge fallback, model substitution, tool output and post-inference withdrawal', async () => {
  const f = await fixture();
  for (const state of ['unavailable', 'revoked']) f.enqueue(state, 'trial', { knowledge: { rev: 2, state, facts: [] } });
  f.enqueue('risk', 'trial', { prompt: '订单号 123456789' });
  for (const id of ['switch', 'missing', 'tool', 'withdraw']) f.enqueue(id, 'generate');
  f.enqueue('draft', 'draft', { template: { templateRef: 'followup', text: 'Draft {{fact}}' } });
  await f.submit();
  await wait(() => expect(Object.keys(f.events.results)).toHaveLength(8));
  expect(f.events.calls).toHaveLength(5);
  for (const id of ['switch', 'missing', 'tool', 'withdraw']) {
    expect(f.result(id)).toMatchObject({ result: 'failed', usageRef: 'meter_' + id });
    expect(f.events.artifacts[id].text).toBeUndefined();
  }
  for (const id of ['risk', 'unavailable', 'revoked']) expect(f.result(id).result).toBe('ask_human');
  expect(f.result('draft').result).toBe('draft');
});

it('deduplicates replays and reports the original uncertain attempt after a restart', async () => {
  const f = await fixture();
  const work = f.enqueue('lost', 'generate');
  f.events.work.push(work);
  f.events.lost = 'lost';
  await f.submit();
  await wait(() => expect(f.result('lost')?.result).toBe('reply'));
  await f.runtime.close();
  f.enqueue('check', 'status', { targetRequestId: 'lost' });
  f.enqueue('next', 'trial');
  await f.start();
  await wait(() => expect(f.result('check')?.result).toBe('unknown'));
  await wait(() => expect(f.result('next')?.result).toBe('reply'));
  expect(f.events.artifacts.check.status).toMatchObject({
    state: 'unknown', meter: { attemptId: f.events.calls[0].key, input: 9, output: 3 },
  });
  expect(f.events.results.lost).toHaveLength(1);
  expect(f.events.calls).toHaveLength(2);
  expect(f.events.claims).toHaveLength(1);
  const bytes = await fs.readFile(path.join(f.dataDir, 'superbots-provider', 'provider.sqlite'));
  for (const value of [f.grant.token, f.grant.modelToken, f.grant.proofRef + '"', 'Use facts.', 'Sample fact.']) {
    expect(bytes.includes(value)).toBe(false);
  }
});

it('aborts a timed out call, preserves its request number and never retries inference', async () => {
  const f = await fixture();
  f.enqueue('hold', 'trial', {}, { deadline: later(700) });
  await f.submit();
  await wait(() => expect(f.result('hold')?.result).toBe('cancelled'));
  expect(f.events.artifacts.hold).toMatchObject({ interrupted: true, meter: { state: 'unknown', attemptId: f.events.calls[0].key } });
  expect(f.events.calls).toHaveLength(1);
  expect(f.events.interrupted).toBe(true);
});

it.each(['disconnect', 'policy', 'grant'])('drops in-flight work on loss of authority: %s', async (failure) => {
  const f = await fixture();
  f.enqueue('hold', 'trial');
  await f.submit();
  await wait(() => expect(f.events.calls).toHaveLength(1));
  if (failure === 'disconnect') f.events.disconnect = true;
  if (failure === 'policy') vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
  if (failure === 'grant') {
    f.grant.connectionRev++;
    await f.save();
  }
  await wait(() => expect(f.events.interrupted).toBe(true));
  expect(f.events.results).toEqual({});
  expect(f.events.artifacts).toEqual({});
  expect((await f.submit()).ok).toBe(false);
});

it('rejects a redirect without giving the target credentials', async () => {
  const target = express();
  const hits = [];
  target.post('/receive', (_req, res) => { hits.push(true); res.sendStatus(200); });
  const url = await listen(target);
  const redirect = express();
  redirect.post('/api/v1/bridge/provider/invitations/invite/claim', (_req, res) => res.redirect(307, url + '/receive'));
  const origin = await listen(redirect);
  const env = { OPENCHAMBER_SUPERBOTS_ORIGIN: origin };
  const other = await fixture({ env });
  expect((await other.submit({ origin })).ok).toBe(false);
  expect(hits).toEqual([]);
});

it('cancels ahead of same-page admission and reserves each challenge only once', async () => {
  const f = await fixture();
  f.enqueue('late', 'trial');
  f.enqueue('stop', 'cancel', { targetRequestId: 'late' });
  const probe = { key: 'settings', probeRef: 'once' };
  f.enqueue('probe1', 'challenge', { probe });
  f.enqueue('probe2', 'challenge', { probe });
  await f.submit();
  await wait(() => expect(Object.keys(f.events.results)).toHaveLength(3));
  expect(f.result('stop').result).toBe('cancelled');
  expect([f.result('probe1').result, f.result('probe2').result].sort()).toEqual(['failed', 'reply']);
  expect(f.events.calls).toHaveLength(1);
  expect(f.result('late')).toBeUndefined();
});

it('reserves status capacity when four inference slots are busy', async () => {
  const f = await fixture();
  for (let index = 0; index < 4; index++) f.enqueue('busy_' + index, 'trial', { prompt: 'hold' });
  await f.submit();
  await wait(() => expect(f.events.calls).toHaveLength(4));
  f.enqueue('lookup', 'status', { targetRequestId: 'busy_2' }, { deadline: later(2000) });
  await vi.waitFor(() => expect(f.result('lookup')?.result).toBe('unknown'), { timeout: 2500 });
  expect(f.events.artifacts.lookup.status).toMatchObject({
    state: 'running', meter: { runId: 'run_busy_2', state: 'unknown' },
  });
  expect(f.events.calls).toHaveLength(4);
});

it('reaches controls on later pages at capacity, then revisits deferred generations', async () => {
  const f = await fixture();
  f.events.paginate = true;
  for (let index = 0; index < 4; index++) f.enqueue('busy_' + index, 'trial', { prompt: 'hold' });
  f.enqueue('deferred', 'trial');
  await f.submit();
  await wait(() => expect(f.events.calls).toHaveLength(4));
  f.enqueue('stop', 'cancel', { targetRequestId: 'busy_0' }, { deadline: later(2500) });
  await vi.waitFor(() => expect(f.result('stop')?.result).toBe('cancelled'), { timeout: 3000 });
  await wait(() => expect(f.result('deferred')?.result).toBe('reply'));
  expect(f.events.calls).toHaveLength(5);
});
