import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeMetadataPatch } from '../openchamber-sessions/session-metadata-store.js';
import { decideAssist, decideWaitingOnYou, decideWrapUp } from './questions.js';
import { createSessionWorkRuntime } from './runtime.js';
import { createSessionLineage } from '../session-lineage.js';

const ENDPOINT = { url: 'https://jev.test', model: 'jev', headers: {} };

// v2 serves a session's messages newest first.
const settledPair = [
  { id: 'msg_a1', type: 'assistant', content: [{ type: 'text', text: 'Here is how it works.' }], finish: 'stop', time: { completed: 2 } },
  { id: 'msg_u1', type: 'user', text: 'How does the sidebar work?', time: { created: 1 } },
];
const answeredTurn = [
  { id: 'msg_idle', type: 'idle', outcome: 'succeeded' },
  { id: 'msg_a2', type: 'assistant', content: [{ type: 'text', text: 'Done, try it.' }], finish: 'stop', time: { completed: 4 } },
  { id: 'msg_u2', type: 'user', text: 'Implement it', time: { created: 3 } },
  ...settledPair,
];

const wrapUpYes = {
  report: { noul: 0.9 },
  agent_continues: { noul: 0.1 },
  waits_reader: { noul: 0.1 },
  offers_agent: { noul: 0.1 },
};

const busy = { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } };

const stubOpenCode = ({ session = {}, records = answeredTurn } = {}) => {
  const fetchMock = vi.fn(async (input) => {
    const url = new URL(String(input));
    let body;
    if (url.pathname === '/api/session/ses_1') body = { data: { id: 'ses_1', ...session } };
    else if (url.pathname === '/api/session/ses_1/message') body = { data: records, cursor: {} };
    else throw new Error(`unexpected ${url.pathname}`);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const makeRuntime = ({
  metadata = {},
  answers = {},
  askError = null,
  settings = {},
  endpoint = ENDPOINT,
  lineage = null,
  globalEventHub = null,
} = {}) => {
  const records = new Map([['ses_1', metadata]]);
  const readMetadata = vi.fn(async (id) => records.get(id) ?? {});
  const updateMetadata = vi.fn(async (id, decide) => {
    const current = records.get(id) ?? {};
    const patch = decide(current);
    if (!patch) return { metadata: current, changed: false };
    const merged = mergeMetadataPatch(current, patch);
    records.set(id, merged);
    return { metadata: merged, changed: true };
  });
  const jev = { ask: vi.fn(async () => { if (askError) throw askError; return { answers, ms: 5 }; }) };
  let time = 100;
  const runtime = createSessionWorkRuntime({
    buildOpenCodeUrl: (fetchPath) => `http://opencode.test${fetchPath}`,
    getOpenCodeAuthHeaders: () => ({}),
    getSettings: () => ({ enabled: true, reviewOffer: true, ...settings }),
    classifierEndpoint: async () => endpoint,
    jev,
    readMetadata,
    updateMetadata,
    chatRoots: ['/home/me/.config/openchamber/chats'],
    lineage,
    globalEventHub,
    now: () => time++,
  });
  return { runtime, jev, readMetadata, updateMetadata, records };
};

const sent = (id = 'msg_new', text = 'Now fix the header') => ({
  type: 'message.updated',
  properties: { sessionID: 'ses_1', info: { id, role: 'user', text, time: { created: 50 } } },
});

const settle = async (check) => {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('session work decisions', () => {
  it('keeps an assist field Jev did not answer, and drops only a clear no', () => {
    expect(decideAssist({})).toEqual({ recap: true, suggestion: true });
    expect(decideAssist({ recap: { noul: 0.2 }, agent_continues: { noul: 0.1 }, waits_reader: { noul: 0.1 } })).toEqual({ recap: false, suggestion: false });
    expect(decideAssist({ recap: { noul: 0.6 }, agent_continues: { noul: 0.7 }, waits_reader: { noul: 0.1 } })).toEqual({ recap: true, suggestion: true });
    expect(decideAssist({ recap: { noul: 0.6 }, agent_continues: { noul: 0.7 }, waits_reader: { noul: 0.8 } })).toEqual({ recap: true, suggestion: false });
    expect(decideWrapUp(wrapUpYes)).toBe(true);
    expect(decideWaitingOnYou({ waits_reader: { noul: 0.7 } })).toBe(true);
    expect(decideWaitingOnYou({ waits_reader: { noul: 0.2 } })).toBe(false);
  });
});

describe('session work runtime: a message was sent', () => {
  it('opens the session on a sent message without asking Jev', async () => {
    stubOpenCode();
    const { runtime, jev, records } = makeRuntime();

    runtime.processPayload(sent());
    await settle(() => records.get('ses_1').openchamber);

    expect(jev.ask).not.toHaveBeenCalled();
    expect(records.get('ses_1')).toMatchObject({ openchamber: { work: { state: 'open', openedBy: 'auto' } } });
  });

  it('opens the session on a message with only an attachment or attached context', async () => {
    stubOpenCode();
    const { runtime, records } = makeRuntime();

    runtime.processPayload(sent('msg_files', ''));
    await settle(() => records.get('ses_1').openchamber);

    expect(records.get('ses_1')).toMatchObject({ openchamber: { work: { state: 'open', openedBy: 'auto' } } });
  });

  it('opens the session on a shell command the user ran', async () => {
    stubOpenCode();
    const { runtime, records } = makeRuntime();

    runtime.processPayload({ type: 'session.shell.started', id: 'evt_shell', created: 50, properties: { sessionID: 'ses_1' } });
    await settle(() => records.get('ses_1').openchamber);

    expect(records.get('ses_1')).toMatchObject({ openchamber: { work: { state: 'open', openedBy: 'auto' } } });
  });

  it('reopens a session closed before the message was sent, and keeps one closed after it', async () => {
    stubOpenCode();
    // `sent()` is created at 50.
    const reopened = makeRuntime({ metadata: { openchamber: { work: { state: 'done', doneAt: 40 } } } });
    reopened.runtime.processPayload(sent());
    await settle(() => reopened.records.get('ses_1').openchamber.work.state === 'open');
    expect(reopened.records.get('ses_1').openchamber.work.state).toBe('open');

    const kept = makeRuntime({ metadata: { openchamber: { work: { state: 'done', doneAt: 60 } } } });
    kept.runtime.processPayload(sent());
    await settle(() => kept.updateMetadata.mock.calls.length > 0);
    expect(kept.records.get('ses_1').openchamber.work.state).toBe('done');
  });

  it('reads nothing for a session already in work, and handles a message once', async () => {
    const fetchMock = stubOpenCode();
    const open = makeRuntime({ metadata: { openchamber: { work: { state: 'open' } } } });
    open.runtime.processPayload(sent());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(open.updateMetadata).not.toHaveBeenCalled();

    const fresh = makeRuntime();
    fresh.runtime.processPayload(sent('msg_x'));
    fresh.runtime.processPayload(sent('msg_x'));
    await settle(() => fresh.updateMetadata.mock.calls.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fresh.updateMetadata).toHaveBeenCalledTimes(1);
  });

  it('skips a known subsession without reading it, and learns one it had to read', async () => {
    const lineage = createSessionLineage();
    lineage.remember('ses_1', 'ses_parent');
    const fetchMock = stubOpenCode();
    const known = makeRuntime({ lineage });
    known.runtime.processPayload(sent());
    expect(await known.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: true, suggestion: true } })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(known.jev.ask).not.toHaveBeenCalled();
    vi.unstubAllGlobals();

    const learning = createSessionLineage();
    stubOpenCode({ session: { parentID: 'ses_parent' } });
    const unknown = makeRuntime({ lineage: learning });
    await unknown.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: true, suggestion: true } });
    expect(learning.isChild('ses_1')).toBe(true);
  });

  it('opens nothing with In work off, or in a child, review, /btw, scheduled, or chat session', async () => {
    for (const setup of [
      { runtime: { settings: { enabled: false } } },
      { session: { parentID: 'ses_parent' } },
      { session: { metadata: { openchamber: { kind: 'review', originalSessionID: 'ses_0' } } } },
      { session: { metadata: { openchamber: { kind: 'btw', originalSessionID: 'ses_0' } } } },
      { session: { metadata: { openchamber: { kind: 'scheduled' } } } },
      { session: { location: { directory: '/home/me/.config/openchamber/chats/2026-09-27/hello' } } },
    ]) {
      stubOpenCode({ session: setup.session });
      const { runtime, updateMetadata } = makeRuntime(setup.runtime);
      runtime.processPayload(sent());
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(updateMetadata).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    }
  });
});

describe('session work runtime: a turn ended', () => {
  it('asks only the assist and review questions for a session not in work, and never opens it', async () => {
    stubOpenCode();
    const { runtime, jev, records } = makeRuntime({
      answers: { recap: { noul: 0.9 }, agent_continues: { noul: 0.1 }, waits_reader: { noul: 0.1 } },
    });

    const gate = await runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: true, suggestion: true } });

    expect(jev.ask).toHaveBeenCalledTimes(1);
    expect(Object.keys(jev.ask.mock.calls[0][0].questions).sort()).toEqual(['agent_continues', 'recap', 'review_ready', 'waits_reader']);
    expect(jev.ask.mock.calls[0][0].state).toMatchObject({ request: 'Implement it', answer: 'Done, try it.' });
    expect(gate).toEqual({ recap: true, suggestion: false });
    expect(records.get('ses_1')).toEqual({});
  });

  it('asks only about the end of the work and a review in a session already in work, and a new turn retires the hint', async () => {
    stubOpenCode();
    const { runtime, jev, records, updateMetadata } = makeRuntime({
      metadata: { openchamber: { work: { state: 'open', openedAt: 1 } } },
      answers: wrapUpYes,
    });

    const gate = await runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });

    expect(Object.keys(jev.ask.mock.calls[0][0].questions).sort()).toEqual([
      'agent_continues',
      'offers_agent',
      'report',
      'review_ready',
      'waits_reader',
    ]);
    expect(gate).toBeNull();
    expect(records.get('ses_1').openchamber.work.suggestDoneAt).toBeTypeOf('number');

    runtime.processPayload(busy);
    runtime.processPayload(busy);
    await settle(() => records.get('ses_1').openchamber.work.suggestDoneAt === undefined);
    expect(records.get('ses_1').openchamber.work).not.toHaveProperty('suggestDoneAt');
    // One write for the hint, one to retire it: the second busy found nothing to retire.
    expect(updateMetadata).toHaveBeenCalledTimes(2);
  });

  it('offers a review after a turn that changed the project, and looks done wins over it', async () => {
    stubOpenCode();
    const open = { openchamber: { work: { state: 'open', openedAt: 1 } } };
    const review = makeRuntime({ metadata: open, answers: { report: { noul: 0.2 }, review_ready: { noul: 0.75 } } });
    await review.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
    expect(review.records.get('ses_1').openchamber.reviewOffer.at).toBeTypeOf('number');
    expect(review.records.get('ses_1').openchamber.work).not.toHaveProperty('suggestDoneAt');

    const both = makeRuntime({ metadata: open, answers: { ...wrapUpYes, review_ready: { noul: 0.9 } } });
    await both.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
    expect(both.records.get('ses_1').openchamber.work.suggestDoneAt).toBeTypeOf('number');
    expect(both.records.get('ses_1').openchamber).not.toHaveProperty('reviewOffer');
  });

  it('offers a review without In work, asks nothing about it when it is off, and a new turn retires it', async () => {
    stubOpenCode();
    const solo = makeRuntime({ settings: { enabled: false }, answers: { review_ready: { noul: 0.8 } } });
    await solo.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
    expect(Object.keys(solo.jev.ask.mock.calls[0][0].questions)).toEqual(['review_ready']);
    expect(solo.records.get('ses_1')).toEqual({ openchamber: { reviewOffer: { at: expect.any(Number) } } });
    solo.runtime.processPayload(busy);
    await settle(() => !solo.records.get('ses_1').openchamber?.reviewOffer);
    expect(solo.records.get('ses_1').openchamber).not.toHaveProperty('reviewOffer');

    const off = makeRuntime({ settings: { reviewOffer: false }, answers: { recap: { noul: 0.1 } } });
    await off.runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: true, suggestion: false } });
    expect(Object.keys(off.jev.ask.mock.calls[0][0].questions)).toEqual(['recap']);
  });

  it('drops a late done answer once the next turn started', async () => {
    stubOpenCode();
    const { runtime, jev, records } = makeRuntime({
      metadata: { openchamber: { work: { state: 'open', openedAt: 1 } } },
    });
    let answer;
    jev.ask.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    // The ordinary lifecycle, several turns in a row: every turn starts with a
    // busy, ends, gets checked, and the user moves on before Jev answers.
    for (let turn = 0; turn < 3; turn += 1) {
      answer = undefined;
      runtime.processPayload(busy);
      const pending = runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
      await settle(() => answer !== undefined);
      runtime.processPayload(busy);
      answer({ answers: wrapUpYes, ms: 5 });
      await pending;
      expect(records.get('ses_1').openchamber.work).not.toHaveProperty('suggestDoneAt');
    }

    // A check nobody overtook still writes its hint.
    answer = undefined;
    const current = runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
    await settle(() => answer !== undefined);
    answer({ answers: wrapUpYes, ms: 5 });
    await current;
    expect(records.get('ses_1').openchamber.work.suggestDoneAt).toBeTypeOf('number');
  });

  it('never closes: a closing turn in a session in work only hints', async () => {
    stubOpenCode();
    const { runtime, records } = makeRuntime({
      metadata: { openchamber: { work: { state: 'open', openedAt: 1 } } },
      answers: wrapUpYes,
    });
    await runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } });
    expect(records.get('ses_1').openchamber.work.state).toBe('open');
  });

  it('answers unknown on a Jev failure and changes nothing', async () => {
    stubOpenCode();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { runtime, updateMetadata } = makeRuntime({ askError: new Error('Jev timed out after 4000ms') });

    const gate = await runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: true, suggestion: true } });

    expect(gate).toBeNull();
    expect(updateMetadata).not.toHaveBeenCalled();
  });

  it('makes no call when In work, the review offer and both assist fields are off', async () => {
    const fetchMock = stubOpenCode();
    const { runtime, jev } = makeRuntime({ settings: { enabled: false, reviewOffer: false } });
    expect(await runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist: { recap: false, suggestion: false } })).toBeNull();
    expect(jev.ask).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('session work runtime: a reply that waits for the reader', () => {
  const waits = { waits_reader: { noul: 0.9 }, agent_continues: { noul: 0.1 }, recap: { noul: 0.9 } };
  const nextStepOnly = { recap: false, suggestion: true };
  const quiet = { enabled: false, reviewOffer: false };
  const turnEnd = (runtime, assist = nextStepOnly) => runtime.evaluateTurnEnd({ sessionId: 'ses_1', directory: '/repo', assist });
  const signs = (records) => records.get('ses_1').openchamber?.turnSigns;

  it('keeps a yes with the id of the reply, beside what else the session records, with no extra classifier call', async () => {
    stubOpenCode();
    const other = { work: { state: 'open', openedAt: 1 }, assist: { recap: 'r' }, pinned: { at: 1 }, goal: { id: 'g' } };
    const { runtime, jev, records } = makeRuntime({ metadata: { openchamber: other }, settings: quiet, answers: waits });

    await turnEnd(runtime);

    expect(records.get('ses_1')).toEqual({
      openchamber: { ...other, turnSigns: { forMessageID: 'msg_a2', at: expect.any(Number), waits_reader: true } },
    });
    expect(jev.ask).toHaveBeenCalledTimes(1);
    expect(Object.keys(jev.ask.mock.calls[0][0].questions).sort()).toEqual(['agent_continues', 'waits_reader']);
  });

  it('writes nothing for a no, no answer, or a failed check', async () => {
    stubOpenCode();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const options of [
      { answers: { ...waits, waits_reader: { noul: 0.2 } } },
      { answers: {} },
      { askError: new Error('Jev timed out') },
    ]) {
      const { runtime, updateMetadata } = makeRuntime({ settings: quiet, ...options });
      await turnEnd(runtime);
      expect(updateMetadata).not.toHaveBeenCalled();
    }
  });

  it('writes nothing for an answer that arrives after the next turn started', async () => {
    stubOpenCode();
    const { runtime, jev, records } = makeRuntime({ settings: quiet });
    jev.ask.mockImplementation(async () => {
      runtime.processPayload(busy);
      return { answers: waits, ms: 5 };
    });

    await turnEnd(runtime);

    expect(signs(records)).toBeUndefined();
  });

  it('writes nothing when Done was pressed while the classifier answered, however slow the clock that stamped it', async () => {
    stubOpenCode();
    // The reply completed at 4.
    for (const doneAt of [3, 4, 50]) {
      const { runtime, jev, records } = makeRuntime({ settings: quiet });
      jev.ask.mockImplementation(async () => {
        records.set('ses_1', { openchamber: { work: { state: 'done', doneAt } } });
        return { answers: waits, ms: 5 };
      });
      await turnEnd(runtime);
      expect(signs(records)).toBeUndefined();
    }
  });

  it('writes nothing when Done and then Track were pressed while the classifier answered, and still does after Track alone', async () => {
    for (const [work, written] of [[{ state: 'open', openedAt: 1 }, false], [{ state: 'done', doneAt: 3 }, true], [undefined, true]]) {
      const metadata = work ? { openchamber: { work } } : {};
      stubOpenCode({ session: { metadata } });
      const { runtime, jev, records } = makeRuntime({ metadata, settings: quiet });
      jev.ask.mockImplementation(async () => {
        records.set('ses_1', { openchamber: { work: { state: 'open', openedAt: 60, openedBy: 'user' } } });
        return { answers: waits, ms: 5 };
      });
      await turnEnd(runtime);
      expect(Boolean(signs(records))).toBe(written);
      vi.unstubAllGlobals();
    }
  });

  it('keeps the sign of a reply that came after the work was done, and none for a reply Done already covered', async () => {
    for (const [doneAt, written] of [[3, true], [4, false]]) {
      const metadata = { openchamber: { work: { state: 'done', doneAt } } };
      stubOpenCode({ session: { metadata } });
      const { runtime, records } = makeRuntime({ metadata, settings: quiet, answers: waits });
      await turnEnd(runtime);
      expect(Boolean(signs(records))).toBe(written);
      vi.unstubAllGlobals();
    }
  });

  it('writes nothing when the next turn starts while the write waits in the queue', async () => {
    stubOpenCode();
    const { runtime, records, updateMetadata } = makeRuntime({ settings: quiet, answers: waits });
    updateMetadata.mockImplementation(async (id, decide) => {
      runtime.processPayload(busy);
      const patch = decide(records.get(id));
      if (patch) records.set(id, mergeMetadataPatch(records.get(id), patch));
      return { changed: Boolean(patch) };
    });
    await turnEnd(runtime);
    expect(updateMetadata).toHaveBeenCalledTimes(1);
    expect(signs(records)).toBeUndefined();
  });
});

describe('session work runtime: the sign after a compaction or a committed revert', () => {
  const idle = (id, outcome = 'succeeded') => ({ id, type: 'idle', outcome });
  const compaction = (id) => ({ id, type: 'compaction', status: 'completed' });
  const compacted = [idle('msg_idle2'), compaction('msg_c1'), ...answeredTurn];
  const sign = { forMessageID: 'msg_a2', at: 10, waits_reader: true };
  const signed = (openchamber = {}) => ({ openchamber: { turnSigns: sign, ...openchamber } });
  const signs = (records) => records.get('ses_1').openchamber?.turnSigns;
  const committed = { id: 'evt_revert', type: 'session.revert.committed', created: 500, data: { sessionID: 'ses_1' } };

  it('renews the sign when a compaction turn finishes and the reply is still newest', async () => {
    stubOpenCode({ records: compacted });
    const { runtime, records } = makeRuntime({ metadata: signed() });
    runtime.processPayload({ type: 'session.compacted', properties: { sessionID: 'ses_1', directory: '/repo' } });
    runtime.processPayload({ type: 'session.idle', properties: { sessionID: 'ses_1' } });
    await settle(() => signs(records)?.at > 10);
    expect(signs(records)).toEqual({ forMessageID: 'msg_a2', at: expect.any(Number), waits_reader: true });
    expect(signs(records).at).toBeGreaterThan(10);
  });

  it('drops the sign on a committed revert when its reply is no longer newest, and unsubscribes on stop', async () => {
    stubOpenCode({ records: settledPair });
    const unsubscribe = vi.fn();
    const globalEventHub = { subscribeEvent: vi.fn(() => unsubscribe) };
    const { runtime, records } = makeRuntime({ metadata: signed(), globalEventHub });

    globalEventHub.subscribeEvent.mock.calls[0][0]({ payload: committed, directory: '/repo' });
    await settle(() => !signs(records));
    runtime.stop();

    expect(signs(records)).toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('reads no message after a committed revert without a sign, and keeps a sign for another reply written meanwhile', async () => {
    const fetchMock = stubOpenCode({ records: [{ id: 'msg_u3', type: 'user', text: 'yes' }] });
    const unsigned = makeRuntime();
    await unsigned.runtime.processWirePayload(committed, '/repo');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(unsigned.updateMetadata).not.toHaveBeenCalled();

    const newer = { ...sign, forMessageID: 'msg_a4' };
    const { runtime, records, readMetadata } = makeRuntime({ metadata: signed() });
    readMetadata.mockImplementation(async () => {
      records.set('ses_1', { openchamber: { turnSigns: newer } });
      return signed();
    });
    await runtime.processWirePayload(committed, '/repo');
    expect(signs(records)).toEqual(newer);
  });
});
