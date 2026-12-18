// Results of sessions an agent dispatched and asked to hear back from.
//
// An agent that creates, sends to, or forks a session with `returnResult`
// gets its answer at once and goes on. When the dispatched session's turn is
// over, this runtime hands its final answer to the session that dispatched it
// as a synthetic message and wakes that session, so the agent continues on its
// own: background primary sessions, the way OpenCode 2 reports a background
// subagent to its parent (core `session/subagent-completion.ts`).
//
// Event-driven like the message queue: the shared upstream hub delivers
// `session.status`, and an idle transition of a watched session arms a short
// timer. The tick confirms the turn is over against OpenCode itself (not
// running, no running subagent, and the `idle` record OpenCode appends when a
// run ends) before anything is delivered. Pending deliveries are persisted,
// so a restart in between still delivers.

import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { createHubSubscription } from '../event-stream/hub-subscription.js';
import { asNonEmptyString } from '../shared/guards.js';
import { createSessionActivityProbe } from '../opencode/session-activity.js';
import { isAdmissionManagedProvider } from '../session-lead/runtime.js';

const FILE_NAME = 'dispatch-results.json';
const FILE_VERSION = 1;
const MAX_ENTRIES = 200;
// Idle events arrive in bursts around a turn boundary.
const QUIET_MS = 500;
// While a subagent of the dispatched session runs, the turn is not over yet.
const SUBAGENT_RECHECK_MS = 5_000;
// An idle session without the run's `idle` record yet: the record lands with
// the event, so a few short rechecks cover a projection that trails it.
const SETTLE_RECHECK_MS = 2_000;
const SETTLE_RECHECKS = 3;
const RETRY_BASE_DELAY_MS = 2_000;
const RETRY_MAX_DELAY_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const MESSAGE_PAGE_LIMIT = 50;
// The answer travels into the parent's context; a session that wrote a book
// is cut, and the agent can read the rest with session.messages.
const ANSWER_CHAR_LIMIT = 50_000;

const DISPATCH_RESULT_SOURCE = 'openchamber-session';

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Boundary schemas: the only place raw JSON (the file, OpenCode answers, hub
// events) is inspected. Everything below branches on what they return.
const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{4,128}$/);
const messageIdSchema = z.string().regex(/^msg_[A-Za-z0-9]{8,64}$/);
const timeSchema = z.number().finite().nonnegative();

const afterIdleSchema = z.string().min(1).nullable();

const entrySchema = z.object({
  id: z.string().min(1),
  parentSessionId: sessionIdSchema,
  sessionId: sessionIdSchema,
  dispatchedAt: timeSchema,
  // The newest end-of-run record before the dispatch; null when there was
  // none. Entries written before this field compare clock times instead.
  afterIdleId: afterIdleSchema.optional(),
  directory: z.string().min(1).optional(),
  parentDirectory: z.string().min(1).optional(),
  resume: z.boolean().optional(),
  messageId: messageIdSchema.optional(),
  deliveryOutcome: z.object({ state: z.enum(['completed', 'error', 'cancelled']), text: z.string(), errorMessage: z.string().optional() }).optional(),
  deliveryTitle: z.string().optional(),
});

const storedFileSchema = z.object({ entries: z.array(z.unknown()) });

const idleRecordSchema = z.object({
  id: z.string().min(1),
  type: z.literal('idle'),
  outcome: z.enum(['succeeded', 'failed', 'interrupted']),
  time: z.object({ created: timeSchema }),
});

const assistantRecordSchema = z.object({
  type: z.literal('assistant'),
  content: z.array(z.unknown()).default([]),
  error: z.object({ message: z.string().optional() }).nullish(),
  time: z.object({ created: timeSchema }),
});

const textContentSchema = z.object({ type: z.literal('text'), text: z.string() });

const recordTypeSchema = z.object({ type: z.string() });
const recordIdSchema = z.object({ id: z.string() });
const sessionRecordSchema = z.object({ title: z.string().optional() });
const messagePageSchema = z.object({ data: z.array(z.unknown()), cursor: z.object({ next: z.string().nullish() }).nullish() });

const statusEventSchema = z.object({
  type: z.literal('session.status'),
  properties: z.object({ sessionID: z.string().min(1), status: z.object({ type: z.string().min(1) }) }),
});

const deletedEventSchema = z.object({
  type: z.literal('session.deleted'),
  properties: z.object({ sessionID: z.string().min(1) }),
});

const errorCodeSchema = z.object({ code: z.string() });

const parse = (schema, value) => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const retryDelay = (failures) => Math.min(RETRY_BASE_DELAY_MS * 2 ** Math.max(failures - 1, 0), RETRY_MAX_DELAY_MS);

const httpError = (message, status) => Object.assign(new Error(message), { status });

/**
 * A message id in OpenCode's own ascending format (`msg_` + time + random),
 * minted once per delivery and persisted before the first attempt. OpenCode
 * refuses a second admission of the same id, so a retry after a crash or a
 * lost response can never deliver the answer twice.
 */
export const createMessageId = (now) => {
  const time = (BigInt(now) * 0x1000n + BigInt(Math.floor(Math.random() * 0x1000))).toString(16).padStart(12, '0').slice(-12);
  let random = '';
  for (let index = 0; index < 14; index += 1) random += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return `msg_${time}${random}`;
};

export const escapeAttribute = (value) => value
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const assistantText = (assistant) => assistant.content
  .map((item) => parse(textContentSchema, item)?.text ?? '')
  .join('')
  .trim();

const OUTCOME_STATES = { succeeded: 'completed', failed: 'error', interrupted: 'cancelled' };

/**
 * How the dispatched turn ended, read from the newest page of the session's
 * records (newest first), or null while it has not ended since the dispatch.
 *
 * OpenCode appends an `idle` record with the run's outcome when a run ends,
 * so the outcome is authoritative and survives a restart of either server.
 * The answer is the newest assistant reply of that turn.
 *
 * "Since the dispatch" is decided by record order against `afterIdleId`, the
 * newest idle record before the prompt went out, so OpenChamber's clock never
 * meets OpenCode's: a remote OpenCode whose clock lags would otherwise make a
 * finished turn look older than its own dispatch. Only an entry stored
 * without that baseline (`afterIdleId` undefined) falls back to `dispatchedAt`.
 */
export const readDispatchOutcome = (records, dispatchedAt, afterIdleId) => {
  const idleIndex = records.findIndex((record) => parse(recordTypeSchema, record)?.type === 'idle');
  if (idleIndex === -1) return null;
  // A malformed idle record proves nothing about the turn: keep waiting.
  const idle = parse(idleRecordSchema, records[idleIndex]);
  if (!idle) return null;
  const byOrder = afterIdleId !== undefined;
  if (byOrder ? idle.id === afterIdleId : idle.time.created < dispatchedAt) return null;
  // The turn's records sit between its idle record and the baseline one.
  const baselineIndex = byOrder && afterIdleId !== null
    ? records.findIndex((record) => parse(recordIdSchema, record)?.id === afterIdleId)
    : -1;
  const turnRecords = records.slice(idleIndex + 1, baselineIndex === -1 ? undefined : baselineIndex);
  const reply = turnRecords
    .map((record) => parse(assistantRecordSchema, record))
    .find((assistant) => assistant !== null && (byOrder || assistant.time.created >= dispatchedAt));
  return {
    state: OUTCOME_STATES[idle.outcome],
    text: reply ? assistantText(reply) : '',
    errorMessage: reply?.error?.message?.trim() ?? '',
  };
};

const outcomeBody = ({ state, text, errorMessage }, sessionId) => {
  const answer = text.length > ANSWER_CHAR_LIMIT
    ? `${text.slice(0, ANSWER_CHAR_LIMIT)}\n\n[Cut at ${ANSWER_CHAR_LIMIT} characters; read the rest with session.messages for ${sessionId}.]`
    : text;
  if (state === 'completed') return answer || 'The session finished without a text reply.';
  if (state === 'error') {
    const failure = errorMessage ? `The session failed: ${errorMessage}` : 'The session failed.';
    return answer ? `${failure}\n\nIts last reply:\n${answer}` : failure;
  }
  const stopped = 'The session was stopped before it finished.';
  return answer ? `${stopped}\n\nIts last reply:\n${answer}` : stopped;
};

/** The synthetic message that carries a dispatched session's result to its parent. */
export const buildDispatchResultMessage = ({ sessionId, title, outcome }) => {
  const label = title || 'Dispatched session';
  const attributes = `sessionID="${escapeAttribute(sessionId)}" state="${outcome.state}" title="${escapeAttribute(label)}"`;
  const metadata = { source: DISPATCH_RESULT_SOURCE, sessionID: sessionId, state: outcome.state };
  if (title) metadata.title = title;
  return {
    text: `<openchamber-session ${attributes}>\n${outcomeBody(outcome, sessionId)}\n</openchamber-session>`,
    description: label,
    metadata,
  };
};

// Resolve the first completion following this dispatch's baseline, even when
// several runs completed before the first successful delivery read.
const completionForEntry = (records, entry, complete = true) => {
  if (entry.afterIdleId == null && !complete) return null;
  const baseline = entry.afterIdleId;
  const end = baseline == null ? records.length : records.findIndex((record) => parse(recordIdSchema, record)?.id === baseline);
  if (end < 0) return null; // Missing history cannot establish this run.
  const candidates = records.slice(0, end);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const idle = parse(idleRecordSchema, candidates[index]);
    if (!idle || (baseline === undefined && idle.time.created < entry.dispatchedAt)) continue;
    let completionIndex = index;
    for (let newer = index - 1; newer >= 0; newer -= 1) {
      if (parse(recordTypeSchema, candidates[newer])?.type === 'user') break;
      if (parse(idleRecordSchema, candidates[newer])) completionIndex = newer;
    }
    const completion = parse(idleRecordSchema, candidates[completionIndex]);
    const outcome = readDispatchOutcome(records.slice(completionIndex), entry.dispatchedAt, baseline);
    if (outcome) return { outcome, runId: completion.id };
  }
  return null;
};

const DELETED_OUTCOME = { state: 'cancelled', text: '', errorMessage: '' };

export function createDispatchResultsRuntime({
  globalEventHub,
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  dataDir,
  // Archive is OpenChamber's: an archived parent records the answer but is not woken.
  isSessionArchived = async () => false,
  fetchImpl = fetch,
  now = Date.now,
  quietMs = QUIET_MS,
  retryDelayMs = retryDelay,
  subagentRecheckMs = SUBAGENT_RECHECK_MS,
  settleRecheckMs = SETTLE_RECHECK_MS,
}) {
  const filePath = path.join(dataDir, FILE_NAME);

  /** entry id → { id, parentSessionId, sessionId, dispatchedAt, messageId? } */
  const entries = new Map();
  let loadPromise = null;
  let writePromise = Promise.resolve();
  let stopped = false;
  const hub = createHubSubscription();
  const isOpenCodeConnected = () => globalEventHub.isConnected?.() ?? true;

  // In memory only: a restart starts every watched session from a fresh tick.
  const timers = new Map(); // watched sessionId → timeout
  const failures = new Map(); // watched sessionId → consecutive failed ticks
  const settleChecks = new Map(); // watched sessionId → rechecks spent waiting for the idle record
  const ticking = new Set(); // watched sessionIds with a tick in flight

  // --- persistence ---------------------------------------------------------

  const readFile = async () => {
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (error) {
      if (parse(errorCodeSchema, error)?.code === 'ENOENT') return [];
      throw error;
    }
    let stored = null;
    let reason = 'not a dispatch results file';
    try {
      stored = parse(storedFileSchema, JSON.parse(raw));
    } catch (error) {
      reason = error?.message ?? String(error);
    }
    if (!stored) {
      // Malformed is a failure, not "nothing pending": keep the bytes and
      // start over rather than overwrite them on the next write.
      const backup = `${filePath}.corrupt-${now()}`;
      await fs.promises.rename(filePath, backup).catch(() => undefined);
      console.warn(`[dispatch-results] file was unreadable and moved to ${backup}: ${reason}`);
      return [];
    }
    // One unreadable entry is dropped alone; the rest still deliver.
    return stored.entries.map((entry) => parse(entrySchema, entry)).filter(Boolean);
  };

  const load = () => {
    if (!loadPromise) {
      loadPromise = readFile()
        .then((stored) => {
          for (const entry of stored) if (!entries.has(entry.id)) entries.set(entry.id, entry);
        })
        .catch((error) => {
          // A failed read must not pass for "nothing pending": the next write
          // would clobber the file, so writes wait for a load that succeeds.
          loadPromise = null;
          throw error;
        });
    }
    return loadPromise;
  };

  const persist = () => {
    const payload = JSON.stringify({ version: FILE_VERSION, entries: Array.from(entries.values()) });
    const write = writePromise.then(async () => {
      await fs.promises.mkdir(dataDir, { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      await fs.promises.rename(tmpPath, filePath);
    });
    // The chain survives a failed write so later writes still run; the caller
    // still sees this one fail, since "on disk" is what it waits for.
    writePromise = write.catch((error) => {
      console.warn('[dispatch-results] failed to persist pending results:', error?.message ?? error);
    });
    return write;
  };

  // --- OpenCode access -----------------------------------------------------

  const openCodeRequest = async (fetchPath, { method = 'GET', body, query, directory } = {}) => {
    const base = buildOpenCodeUrl(fetchPath, '');
    const search = new URLSearchParams(query || {}).toString();
    const headers = { Accept: 'application/json', ...getOpenCodeAuthHeaders() };
    if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);
    const init = { method, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) };
    if (body) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(search ? `${base}?${search}` : base, init);
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw httpError(`Kernel ${method} ${fetchPath} failed with ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`, response.status);
    }
    return unwrapOpenCodeResponse(await response.json().catch(() => null));
  };

  const activityProbe = createSessionActivityProbe({ buildOpenCodeUrl, getOpenCodeAuthHeaders, timeoutMs: FETCH_TIMEOUT_MS, fetchImpl });

  /**
   * Where the watched session stands: `running`, `ended` with its record page
   * and title, `deleted`, or null when OpenCode could not be asked. Unknown is
   * never "ended": a failed read retries instead of reporting a guess.
   */
  const readWatchedSession = async (sessionId) => {
    const statuses = await activityProbe.fetchActiveSessionStatuses();
    if (!statuses) return null;
    if (statuses[sessionId]) return { kind: 'running' };
    // A turn is over only when its subagents are done too: the session idles
    // while a background subagent works and runs again on its result.
    const jobs = await activityProbe.fetchRunningBackgroundJobs(sessionId);
    const subagentsWorking = jobs === undefined
      ? await activityProbe.hasWorkingChildren(sessionId, statuses)
      : jobs === null ? null : jobs.some((job) => job.kind !== 'shell')
        || await activityProbe.hasWorkingDescendants(sessionId, statuses);
    if (subagentsWorking === null) return null;
    if (subagentsWorking) return { kind: 'subagents' };
    const encoded = encodeURIComponent(sessionId);
    const records = [];
    let title = '';
    let sessionRead = false;
    const partial = () => records.length > 0 ? { kind: 'ended', title, records, complete: false, historyUnavailable: true } : null;
    try {
      const scope = pendingFor(sessionId).find((entry) => entry.directory)?.directory;
      const record = await openCodeRequest(`/api/session/${encoded}`);
      const session = parse(sessionRecordSchema, record);
      const directory = scope ? record?.location?.directory || scope : undefined;
      sessionRead = true;
      title = session?.title?.trim() ?? '';
      const seen = new Set();
      let cursor;
      // Bounded recovery: an incomplete or cyclic history is unknown.
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const query = { limit: String(MESSAGE_PAGE_LIMIT), order: 'desc' };
        if (cursor) query.cursor = cursor;
        const page = parse(messagePageSchema, await openCodeRequest(`/api/session/${encoded}/message`, {
          query, directory,
        }));
        if (!page) return partial();
        records.push(...page.data);
        const next = page.cursor?.next;
        if (!next) return { kind: 'ended', title: session?.title?.trim() ?? '', records, complete: true };
        const unresolved = pendingFor(sessionId).filter((entry) => !entry.deliveryOutcome);
        if (unresolved.every((entry) => entry.afterIdleId != null && records.some((record) => parse(recordIdSchema, record)?.id === entry.afterIdleId))) {
          return { kind: 'ended', title: session?.title?.trim() ?? '', records, complete: false };
        }
        if (seen.has(next)) return partial();
        seen.add(next);
        cursor = next;
      }
      return partial();
    } catch (error) {
      if (!sessionRead && error?.status === 404) return { kind: 'deleted' };
      return partial();
    }
  };

  /** Admits the result into the parent. Resolves true when it is there (now or before). */
  const deliver = async (entry, message) => {
    // The archive store answers asynchronously; reading its Promise as a
    // value made every parent look archived, so none was ever woken. A failed
    // lookup wakes: the agent asked for this result.
    const archived = await Promise.resolve(isSessionArchived(entry.parentSessionId)).catch(() => false);
    let resume = archived !== true && entry.resume !== false;
    const target = `/api/session/${encodeURIComponent(entry.parentSessionId)}`;
    let directory = entry.parentDirectory;
    try {
      if (entry.resume !== undefined) {
        // Provider selection and location may have changed after dispatch.
        // Persist the result even if a new managed prompt cannot be admitted.
        const parent = await openCodeRequest(target);
        directory = parent?.location?.directory || directory;
        const provider = asNonEmptyString(parent?.model?.providerID);
        resume = resume && Boolean(provider) && !isAdmissionManagedProvider(provider);
      }
      await openCodeRequest(`${target}/synthetic`, {
        method: 'POST', directory,
        body: { id: entry.messageId, ...message, delivery: 'steer', resume },
      });
      return true;
    } catch (error) {
      // The id is ours and was admitted before: an earlier attempt landed.
      if (error?.status === 409) return true;
      // The parent is gone; nobody is left to tell.
      if (error?.status === 404) {
        console.log(`[dispatch-results] dropping the result of ${entry.sessionId}: session ${entry.parentSessionId} no longer exists`);
        return true;
      }
      throw error;
    }
  };

  // --- delivery loop -------------------------------------------------------

  const pendingFor = (sessionId) => Array.from(entries.values()).filter((entry) => entry.sessionId === sessionId);

  const clearTimer = (sessionId) => {
    const existing = timers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      timers.delete(sessionId);
    }
  };

  const arm = (sessionId, delayMs = quietMs) => {
    if (stopped || pendingFor(sessionId).length === 0 || !isOpenCodeConnected()) return;
    clearTimer(sessionId);
    const timer = setTimeout(() => {
      timers.delete(sessionId);
      tick(sessionId).catch((error) => {
        console.warn('[dispatch-results] tick failed:', error?.message ?? error);
      });
    }, Math.max(0, delayMs));
    timer.unref?.();
    timers.set(sessionId, timer);
  };

  const retryLater = (sessionId) => {
    const count = (failures.get(sessionId) ?? 0) + 1;
    failures.set(sessionId, count);
    arm(sessionId, retryDelayMs(count));
  };

  async function tick(sessionId) {
    if (stopped || !isOpenCodeConnected() || pendingFor(sessionId).length === 0) return;
    // An idle event that lands while a tick is still reading must not be
    // lost: that tick may have seen the session running a moment earlier.
    if (ticking.has(sessionId)) return arm(sessionId);
    ticking.add(sessionId);
    try {
      const saved = pendingFor(sessionId).filter((entry) => entry.deliveryOutcome && entry.messageId);
      const delivered = new Set();
      for (const entry of saved) {
        if (!delivered.has(entry.messageId)) {
          const deliveryEntry = saved.find((item) => item.messageId === entry.messageId && item.resume !== undefined) ?? entry;
          await deliver(deliveryEntry, buildDispatchResultMessage({ sessionId, title: entry.deliveryTitle ?? '', outcome: entry.deliveryOutcome }));
          delivered.add(entry.messageId);
        }
        entries.delete(entry.id);
      }
      if (saved.length > 0) await persist();
      if (pendingFor(sessionId).length === 0) return;
      const watched = await readWatchedSession(sessionId);
      if (watched === null) return retryLater(sessionId);
      // Running: its next idle event re-arms the tick.
      if (watched.kind === 'running') return;
      if (watched.kind === 'subagents') return arm(sessionId, subagentRecheckMs);

      let waiting = false;
      const ready = [];
      for (const entry of pendingFor(sessionId)) {
        const completion = entry.deliveryOutcome
          ? { outcome: entry.deliveryOutcome, runId: entry.messageId }
          : watched.kind === 'deleted'
            ? { outcome: DELETED_OUTCOME, runId: 'deleted' }
            : completionForEntry(watched.records, entry, watched.complete);
        if (completion) ready.push({ entry, ...completion });
        else waiting = true;
      }

      // Prompts from the same completed run and parent share one delivery.
      // An assigned id may already be admitted and remains independent.
      const unsent = ready.filter(({ entry }) => !entry.messageId);
      if (unsent.length > 0) {
        const minted = new Map(); // parent/run key → message id
        for (const { entry, runId } of unsent) {
          const groupKey = JSON.stringify([entry.parentSessionId, runId]);
          if (!minted.has(groupKey)) minted.set(groupKey, createMessageId(now()));
          entry.messageId = minted.get(groupKey);
          const shared = unsent.find((item) => item.entry.parentSessionId === entry.parentSessionId && item.runId === runId && item.outcome.text);
          entry.deliveryOutcome = shared?.outcome ?? ready.find((item) => item.entry === entry).outcome;
          entry.deliveryTitle = watched.kind === 'ended' ? watched.title : '';
        }
        // Persisted before the first attempt, so a retry reuses it.
        try {
          await persist();
        } catch (error) {
          // Unsaved, it could be minted again after a crash and deliver twice.
          for (const { entry } of unsent) {
            delete entry.messageId;
            delete entry.deliveryOutcome;
            delete entry.deliveryTitle;
          }
          throw error;
        }
      }

      const deliveries = new Map(); // message id → ready entries
      for (const item of ready) deliveries.set(item.entry.messageId, [...(deliveries.get(item.entry.messageId) ?? []), item]);
      for (const group of deliveries.values()) {
        // An entry without a baseline compares clocks and can miss a reply
        // that began before its send; another entry of the run may have it.
        const { entry, outcome } = group.find((item) => item.outcome.text) ?? group[0];
        const message = buildDispatchResultMessage({
          sessionId,
          title: entry.deliveryTitle ?? (watched.kind === 'ended' ? watched.title : ''),
          outcome: entry.deliveryOutcome ?? outcome,
        });
        const deliveryEntry = group.find((item) => item.entry.resume === false)?.entry
          ?? group.find((item) => item.entry.resume === true)?.entry ?? entry;
        await deliver(deliveryEntry, message);
        for (const item of group) entries.delete(item.entry.id);
        await persist();
        console.log(`[dispatch-results] delivered the ${outcome.state} result of ${sessionId} to ${entry.parentSessionId}`);
      }
      if (waiting && watched.historyUnavailable) return retryLater(sessionId);
      failures.delete(sessionId);

      if (!waiting) {
        settleChecks.delete(sessionId);
        return;
      }
      // Idle, yet the run's idle record is not there: either the record trails
      // the event briefly, or the dispatched prompt has not started. A few
      // short rechecks cover the first; the next idle event covers the second.
      const spent = settleChecks.get(sessionId) ?? 0;
      if (spent < SETTLE_RECHECKS) {
        settleChecks.set(sessionId, spent + 1);
        arm(sessionId, settleRecheckMs);
      }
    } catch (error) {
      console.warn(`[dispatch-results] delivering the result of ${sessionId} failed:`, error?.message ?? error);
      retryLater(sessionId);
    } finally {
      ticking.delete(sessionId);
    }
  }

  const reconcileAll = ({ resetRetries = false } = {}) => {
    if (stopped || !isOpenCodeConnected()) return;
    for (const sessionId of new Set(Array.from(entries.values(), (entry) => entry.sessionId))) {
      const hadFailure = resetRetries && failures.delete(sessionId);
      if (hadFailure || !timers.has(sessionId)) arm(sessionId);
    }
  };

  // --- public --------------------------------------------------------------

  /**
   * Watches `sessionId` for the end of the turn dispatched at `dispatchedAt`
   * and delivers its result to `parentSessionId`. Resolves once the entry is
   * on disk, so a restart right after the tool answers still delivers.
   */
  const register = async ({ parentSessionId, sessionId, dispatchedAt, afterIdleId, directory, parentDirectory, resume }) => {
    const parent = parse(sessionIdSchema, parentSessionId);
    const watched = parse(sessionIdSchema, sessionId);
    if (!parent || !watched) throw new TypeError('parentSessionId and sessionId must be session ids');
    if (parent === watched) throw new TypeError('a session cannot return its result to itself');
    const at = parse(timeSchema, dispatchedAt);
    if (at === null) throw new TypeError('dispatchedAt must be a timestamp');
    await load();
    const entry = { id: `dispatch-${now()}-${Math.random().toString(36).slice(2, 9)}`, parentSessionId: parent, sessionId: watched, dispatchedAt: at };
    // Kept only when it is a real baseline (an id, or null for "none yet").
    const baseline = afterIdleSchema.safeParse(afterIdleId);
    if (afterIdleId !== undefined && baseline.success) entry.afterIdleId = baseline.data;
    if (directory) entry.directory = directory;
    if (parentDirectory) entry.parentDirectory = parentDirectory;
    if (resume === true || resume === false) entry.resume = resume;
    entries.set(entry.id, entry);
    if (entries.size > MAX_ENTRIES) {
      const oldest = Array.from(entries.values())
        .filter((candidate) => candidate.id !== entry.id)
        .sort((left, right) => left.dispatchedAt - right.dispatchedAt)
        .slice(0, entries.size - MAX_ENTRIES);
      for (const stale of oldest) {
        entries.delete(stale.id);
        console.warn(`[dispatch-results] too many pending results; no longer waiting on ${stale.sessionId} for ${stale.parentSessionId}`);
      }
    }
    try {
      await persist();
    } catch (error) {
      // The caller tells the agent no result is coming; delivering one anyway
      // would contradict it.
      entries.delete(entry.id);
      throw error;
    }
    // The session may already be done: a short turn can end before this
    // entry existed, and its idle event would then have found nothing to arm.
    arm(watched);
    return { id: entry.id };
  };

  const processPayload = (payload) => {
    if (stopped) return;

    const deleted = parse(deletedEventSchema, payload);
    if (deleted) {
      const deletedSessionId = deleted.properties.sessionID;
      // A deleted parent has nobody left to tell; a deleted dispatched session
      // still reports, as stopped, so the agent is not left waiting.
      let changed = false;
      for (const entry of entries.values()) {
        if (entry.parentSessionId === deletedSessionId) {
          entries.delete(entry.id);
          changed = true;
        }
      }
      // Logged by persist; the next write saves the same state again.
      if (changed) persist().catch(() => undefined);
      arm(deletedSessionId);
      return;
    }

    const status = parse(statusEventSchema, payload);
    if (!status) return;
    const sessionId = status.properties.sessionID;
    if (pendingFor(sessionId).length === 0) return;
    if (status.properties.status.type === 'idle') {
      settleChecks.delete(sessionId);
      arm(sessionId);
    } else {
      clearTimer(sessionId);
    }
  };

  const start = () => {
    const unsubscribe = hub.attach(globalEventHub, {
      onPayload: processPayload,
      onConnect: () => reconcileAll({ resetRetries: true }),
    });
    void load()
      .then(() => {
        if (entries.size > 0) console.log(`[dispatch-results] restored ${entries.size} pending result(s)`);
        reconcileAll();
      })
      .catch((error) => {
        console.warn('[dispatch-results] failed to load pending results:', error?.message ?? error);
      });
    return unsubscribe;
  };

  const stop = () => {
    stopped = true;
    hub.stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };

  return {
    load,
    register,
    processPayload,
    start,
    stop,
    /** Pending entries, oldest first; tests and diagnostics read it. */
    pending: () => Array.from(entries.values()).sort((left, right) => left.dispatchedAt - right.dispatchedAt),
    /** Drains the pending write; tests and shutdown use it. */
    flush: () => writePromise,
  };
}
