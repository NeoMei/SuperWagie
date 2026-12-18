import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildDispatchResultMessage } from '../dispatch-results/message.js';
import { createWatchRuntime } from './runtime.js';

const owner = 'ses_parent';
let directory;
let now;
let runtime;
let sent;
const start = (send = async (batch) => sent.push(batch), onDeferred) => createWatchRuntime({
  onDeferred,
  dataDir: directory,
  now: () => now,
  send,
  archiveState: async () => 'active',
  recordReport: async () => {},
  readUsage: async () => null,
});
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'oc-watch-'));
  now = Date.now();
  sent = [];
  runtime = start();
});
afterEach(async () => {
  runtime.stop();
  await rm(directory, { recursive: true, force: true });
});

const report = (status, text = 'answer', extra = {}) => buildDispatchResultMessage({
  sessionId: 'ses_child',
  title: 'Test',
  status,
  outcome: { state: 'completed', text, errorMessage: '' },
  ...extra,
});

it('signals a committed deferred report once without sending a synthetic message', async () => {
  runtime.stop();
  const changes = [];
  runtime = start(undefined, (id) => changes.push([id, runtime.read(id, {}).events[0].id]));
  await runtime.execute(owner, 'watch.start', { mode: 'intervention' });
  for (const id of ['a', 'a', 'b']) await runtime.reports.accept(owner, id, report(id === 'b' ? 'failed' : 'done'), true);
  expect(changes).toEqual([[owner, 'a']]);
  expect(sent).toEqual([]);
});

it('keeps the quota feed separate from scheduled reviews and continues after the last sequence', async () => {
  runtime.stop();
  let remainingPercent = 80;
  runtime = createWatchRuntime({
    dataDir: directory,
    now: () => now,
    archiveState: async () => 'active',
    send: async () => {},
    recordReport: () => {},
    readUsage: async () => ({ ok: true, fetchedAt: now, usage: { windows: { day: { remainingPercent } } } }),
  });
  await runtime.execute(owner, 'watch.start', { mode: 'overview', minutes: 1 });
  await runtime.execute(owner, 'watch.start', { mode: 'quota', providerId: 'p', window: 'day', minutes: 1, remainingPercent: 50 });
  await runtime.reconcile();
  for (remainingPercent of [45, 40, 85, 25]) {
    now += 60_000;
    await runtime.reconcile();
  }
  const events = runtime.readQuota(owner, 0);
  expect(events).toHaveLength(2);
  expect(runtime.readQuota(owner, events[0].seq)).toEqual([events[1]]);
  expect(runtime.readQuota('ses_other', 0)).toEqual([]);
});

it('retries a frozen batch across restart without consuming the next results or replaying acknowledged input', async () => {
  await runtime.execute(owner, 'watch.start', { mode: 'batch', minutes: 1 });
  await runtime.reports.accept(owner, 'm1', report('done', 'x'.repeat(20000)), true);
  runtime.stop();
  runtime = start(async (batch) => { sent.push(batch); throw new Error('lost response'); });
  now += 90_000;
  await runtime.reconcile();
  expect(sent[0].text.length).toBeLessThanOrEqual(8000);
  runtime.stop();
  runtime = start(async (batch) => {
    sent.push(batch);
    if (batch.id === sent[0].id) throw Object.assign(new Error(), { status: 409 });
  });
  await runtime.reports.accept(owner, 'm2', report('done'), true);
  await runtime.reconcile();
  expect(sent[1]).toEqual(sent[0]);
  expect(await runtime.reports.accept(owner, 'm1', report('done'), true)).toBe(true);
  now += 60_000;
  await runtime.reconcile();
  expect(sent).toHaveLength(3);
  expect(sent[2].metadata.count).toBe(1);
  const first = runtime.read(owner, { limit: 1 });
  expect(first.events[0].text).toHaveLength(20000);
  expect(runtime.read(owner, { cursor: first.cursor }).events.map((e) => e.id)).toEqual(['m2']);
  expect(runtime.read('ses_other', {}).events).toEqual([]);
});

it('keeps waiting notes out of the session and passes interventions through immediately', async () => {
  await runtime.execute(owner, 'watch.start', { mode: 'batch', childIds: ['ses_child'], minutes: 1 });
  const forwarded = [];
  for (const [id, status] of ['waiting', 'needs-decision', 'failed', 'waiting'].entries()) {
    const message = report(status, 'answer', {
      origin: { kind: 'node', id: 'node', name: 'Worker' },
      wakesLead: id === 3 ? true : undefined,
    });
    const deferred = await runtime.reports.accept(owner, `msg_${id}`, message, id !== 0);
    if (!deferred) forwarded.push(message.metadata.status);
  }
  now += 60_000;
  await runtime.reconcile();
  expect(forwarded).toEqual(['needs-decision', 'failed', 'waiting']);
  expect(sent).toEqual([]);
  expect(runtime.read(owner, {}).events[0]).toMatchObject({ machine: 'Worker', state: 'waiting' });
});
