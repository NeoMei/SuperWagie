/**
 * "In work": a session goes into work when the user sends a message in it,
 * and Jev says when a turn looks like the end of that work, handed over
 * changes worth a look, or seems to wait for the reader. The user closes; this
 * runtime never does. See DOCUMENTATION.md.
 *
 * - A user message was sent (`message.updated`, role user): the session opens,
 *   or reopens if the user closed it before sending. No Jev. A shell command
 *   the user ran (`session.shell.started`) does the same.
 * - A turn ended: session assist calls `evaluateTurnEnd` before it arms its
 *   quiet window, and one Jev call answers both this runtime's questions and
 *   whether the Small Model is worth waking.
 *
 * Every failure leaves things as they were: nothing opens, no hint appears,
 * and session assist behaves as it did without Jev.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { OpenCode } from '@opencode/client';
import { z } from 'zod';
import { readMergedSettingsSync } from '../opencode/settings-files.js';
import { loadAssistContext, newestContentId } from '../session-assist/context.js';
import { turnsToHistory, excerptHead, excerptHeadTail } from '../routing/history.js';
import { buildTurnEndRequest, decideAssist, decideReviewReady, decideWaitingOnYou, decideWrapUp } from './questions.js';
import {
  clearSuggestionPatch,
  dropWaitingSignPatch,
  offerReviewPatch,
  openPatch,
  readWaitingSign,
  readWork,
  renewWaitingSignPatch,
  suggestDonePatch,
  waitingOnYouPatch,
} from './state.js';

const OPENCHAMBER_SETTINGS_FILE = path.join(
  process.env.OPENCHAMBER_DATA_DIR
    ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'openchamber'),
  'settings.json',
);

/** In work defaults on, the review offer off; read at every use so a change applies without a restart. */
const readSessionWorkSettings = () => {
  const settings = readMergedSettingsSync({ fs, path, settingsFilePath: OPENCHAMBER_SETTINGS_FILE });
  return {
    enabled: settings.sessionWorkEnabled !== false,
    reviewOffer: settings.sessionReviewOfferEnabled === true,
  };
};

const READ_TIMEOUT_MS = 5_000;
const REQUEST_CHARS = 1_500;
/** Head and tail of the turn's answer: what was changed sits early, the outcome late. */
const ANSWER_EDGE_CHARS = 500;
const SEEN_MESSAGES_LIMIT = 500;
const SIGN_PAGE_SIZE = 20;

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

const userMessageSchema = z.object({
  type: z.literal('message.updated'),
  properties: z.object({
    sessionID: z.string().min(1),
    info: z.object({
      id: z.string().min(1),
      role: z.literal('user'),
      time: z.object({ created: z.number() }).partial().optional(),
    }),
  }),
});

/** A shell command the user ran from the composer; only the user starts one. */
const shellSchema = z.object({
  type: z.literal('session.shell.started'),
  id: z.string().min(1),
  created: z.number(),
  properties: z.object({ sessionID: z.string().min(1) }),
});

const busySchema = z.object({
  type: z.literal('session.status'),
  properties: z.object({ sessionID: z.string().min(1), status: z.object({ type: z.literal('busy') }) }),
});

const compactionTurnSchema = z.object({
  type: z.enum(['session.compacted', 'session.idle', 'session.error']),
  properties: z.object({ sessionID: z.string().min(1) }),
});

const wireSchema = z.object({
  type: z.enum(['session.compaction.failed', 'session.revert.committed']),
  data: z.object({ sessionID: z.string().min(1) }),
});

const retiredSchema = z.object({
  type: z.enum(['session.archived', 'session.deleted']),
  properties: z.object({ sessionID: z.string().min(1) }),
});

/**
 * Sessions that are not the user's own work: a review of another session, a
 * `/btw` side question forked off one, a run of a scheduled task.
 */
const notWorkSessionSchema = z.object({ openchamber: z.object({ kind: z.enum(['review', 'btw', 'scheduled']) }) });

export function createSessionWorkRuntime({
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  /** `{ enabled, reviewOffer }` as currently saved. */
  getSettings = readSessionWorkSettings,
  /** The classification provider's endpoint, or null when there is no Jev. */
  classifierEndpoint,
  jev,
  readMetadata,
  /** `(sessionID, decide, { directory }) => { metadata, changed }`, decided against the record at write time. */
  updateMetadata,
  isSessionArchived = async () => false,
  /** Roots of managed Chats: plain conversations, never work. */
  chatRoots = [],
  /** `../session-lineage.js`: known subsessions are skipped without reading them. */
  lineage = null,
  globalEventHub = null,
  now = Date.now,
}) {
  const resolvedChatRoots = chatRoots.filter(Boolean).map((root) => path.resolve(root));
  const isChatDirectory = (directory) => {
    if (!directory) return false;
    const resolved = path.resolve(directory);
    return resolvedChatRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  };
  let stopped = false;
  const seenMessages = new Set();
  // Sessions where this process wrote a hint, so a new turn can retire it
  // without reading every session's metadata at every turn start.
  const suggested = new Map();
  const compacted = new Map();
  // A turn counter per session, moved by every turn start and every new user
  // message. A turn-end check captures it before asking Jev and writes the
  // hint only if no newer turn began in the meantime: a late answer about
  // the previous turn must not land on the next one.
  // Values come from one process-wide counter, so they never repeat: a session
  // evicted from the bounded map reads 0, which no pending check captured
  // after a turn start, and its late answer is dropped rather than accepted.
  const turnGenerations = new Map();
  let lastTurnGeneration = 0;
  const turnGeneration = (sessionId) => turnGenerations.get(sessionId) ?? 0;
  const advanceTurn = (sessionId) => {
    lastTurnGeneration += 1;
    turnGenerations.delete(sessionId);
    turnGenerations.set(sessionId, lastTurnGeneration);
    while (turnGenerations.size > SEEN_MESSAGES_LIMIT) turnGenerations.delete(turnGenerations.keys().next().value);
  };

  const openCodeClient = (directory) => {
    const headers = { ...getOpenCodeAuthHeaders() };
    // v2 scopes by header and rejects non-ASCII header values.
    if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);
    return OpenCode.make({ baseUrl: buildOpenCodeUrl('/', '').replace(/\/$/, ''), headers });
  };

  const readPages = (client, sessionId, signal) => ({ limit, cursor }) => client.message.list(
    { sessionID: sessionId, limit, ...(cursor ? { cursor } : { order: 'desc' }) },
    { signal },
  );

  /**
   * The session record when it is one this feature serves: a top-level,
   * unarchived project session that is not a review, a `/btw` side question
   * or a scheduled task's run. Chats
   * are plain conversations and never in work. Null otherwise.
   */
  const eligibleSession = async (client, sessionId, signal) => {
    const session = await client.session.get({ sessionID: sessionId }, { signal });
    if (session?.id === sessionId) lineage?.remember(sessionId, session.parentID ?? null);
    if (session?.id !== sessionId || session.parentID) return null;
    if (isChatDirectory(session.location?.directory ?? session.directory)) return null;
    if (notWorkSessionSchema.safeParse(session.metadata).success) return null;
    if (await isSessionArchived(sessionId)) return null;
    return session;
  };

  const remember = (directories, sessionId, directory) => {
    directories.delete(sessionId);
    directories.set(sessionId, directory);
    while (directories.size > SEEN_MESSAGES_LIMIT) directories.delete(directories.keys().next().value);
  };

  // Any sent message counts: one with only files or attached context has empty
  // text. A shell command from the composer counts as one too.
  const onUserMessage = async ({ sessionId, directory, messageId, createdAt }) => {
    if (!getSettings().enabled) return;
    if (seenMessages.has(messageId)) return;
    seenMessages.add(messageId);
    while (seenMessages.size > SEEN_MESSAGES_LIMIT) seenMessages.delete(seenMessages.values().next().value);

    // A session already in work costs no read of OpenCode.
    if (readWork(await readMetadata(sessionId, directory))?.state === 'open') return;
    const session = await eligibleSession(openCodeClient(directory), sessionId, AbortSignal.timeout(READ_TIMEOUT_MS));
    if (!session || stopped) return;
    await updateMetadata(sessionId, (metadata) => openPatch(metadata, { requestAt: createdAt, now: now() }), { directory });
  };

  const retireSuggestion = (sessionId) => {
    if (!suggested.has(sessionId)) return;
    const directory = suggested.get(sessionId);
    suggested.delete(sessionId);
    Promise.resolve(updateMetadata(sessionId, clearSuggestionPatch, { directory }))
      .catch((error) => console.warn('[session-work] could not retire a hint:', errorMessage(error)));
  };

  const replyIsNewest = async (sessionId, directory, replyId) => {
    const page = await openCodeClient(directory).message.list(
      { sessionID: sessionId, limit: SIGN_PAGE_SIZE, order: 'desc' },
      { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
    );
    const records = page.data.filter((record) => !record?.type?.endsWith('-switched'));
    return newestContentId(records.filter((record, index) => record.type !== 'compaction'
      && !(record.type === 'idle' && records[index + 1]?.type === 'compaction'))) === replyId;
  };

  const renewWaitingSign = async (sessionId) => {
    const directory = compacted.get(sessionId);
    compacted.delete(sessionId);
    if (directory === undefined || lineage?.isChild(sessionId) === true) return;
    const generation = turnGeneration(sessionId);
    try {
      const sign = readWaitingSign(await readMetadata(sessionId, directory));
      if (!sign || !await replyIsNewest(sessionId, directory, sign.forMessageID)) return;
      await updateMetadata(
        sessionId,
        (metadata) => (turnGeneration(sessionId) === generation ? renewWaitingSignPatch(metadata, sign, { now: now() }) : null),
        { directory },
      );
    } catch (error) {
      console.warn('[session-work] could not renew the waiting sign:', errorMessage(error));
    }
  };

  const dropRevertedSign = async (sessionId, directory) => {
    if (lineage?.isChild(sessionId) === true) return;
    try {
      const sign = readWaitingSign(await readMetadata(sessionId, directory));
      if (!sign || await replyIsNewest(sessionId, directory, sign.forMessageID)) return;
      await updateMetadata(sessionId, (metadata) => dropWaitingSignPatch(metadata, sign), { directory });
    } catch (error) {
      console.warn('[session-work] could not drop the waiting sign:', errorMessage(error));
    }
  };

  const writeWaitingSign = async ({ sessionId, directory, generation, ...answer }) => {
    const { changed } = await updateMetadata(
      sessionId,
      (metadata) => (turnGeneration(sessionId) === generation ? waitingOnYouPatch(metadata, { ...answer, now: now() }) : null),
      { directory },
    );
    if (changed && !stopped && turnGeneration(sessionId) !== generation) await dropRevertedSign(sessionId, directory);
  };

  const processWirePayload = (payload, directory = '') => {
    if (stopped) return;
    const wire = wireSchema.safeParse(payload);
    if (!wire.success) return;
    const { sessionID } = wire.data.data;
    if (wire.data.type === 'session.revert.committed') {
      advanceTurn(sessionID);
      return dropRevertedSign(sessionID, directory);
    }
    remember(compacted, sessionID, directory);
  };

  const processPayload = (payload, directoryHint = '') => {
    if (stopped) return;
    const turn = compactionTurnSchema.safeParse(payload);
    if (turn.success) {
      const { sessionID } = turn.data.properties;
      if (turn.data.type === 'session.compacted') remember(compacted, sessionID, payload.properties?.directory || directoryHint);
      else void renewWaitingSign(sessionID);
      return;
    }
    const busy = busySchema.safeParse(payload);
    if (busy.success) {
      advanceTurn(busy.data.properties.sessionID);
      compacted.delete(busy.data.properties.sessionID);
      retireSuggestion(busy.data.properties.sessionID);
      return;
    }
    if (payload?.type === 'session.archived' || payload?.type === 'session.deleted') {
      const retired = retiredSchema.safeParse(payload);
      if (retired.success) {
        advanceTurn(retired.data.properties.sessionID);
        compacted.delete(retired.data.properties.sessionID);
      }
      return;
    }
    const shell = shellSchema.safeParse(payload);
    if (shell.success) {
      const { sessionID } = shell.data.properties;
      if (lineage?.isChild(sessionID) === true) return;
      void onUserMessage({
        sessionId: sessionID,
        directory: payload.properties?.directory || directoryHint,
        messageId: shell.data.id,
        createdAt: shell.data.created,
      }).catch((error) => console.warn('[session-work] could not check a shell command:', errorMessage(error)));
      return;
    }
    const message = userMessageSchema.safeParse(payload);
    if (!message.success) return;
    const { sessionID, info } = message.data.properties;
    // A subsession is never in work: nothing to read.
    if (lineage?.isChild(sessionID) === true) return;
    if (!seenMessages.has(info.id)) advanceTurn(sessionID);
    const directory = payload.properties?.directory || directoryHint;
    void onUserMessage({
      sessionId: sessionID,
      directory,
      messageId: info.id,
      createdAt: info.time?.created ?? now(),
    }).catch((error) => console.warn('[session-work] could not check a sent message:', errorMessage(error)));
  };

  /**
   * One Jev call when a turn ended. `assist` says which assist fields the user
   * has on. Resolves which of them are worth the Small Model, or null when Jev
   * was not asked about them (no Jev, a failure, an ineligible session): the
   * caller then behaves as it always did.
   */
  const evaluateTurnEnd = async ({ sessionId, directory, assist }) => {
    if (stopped || lineage?.isChild(sessionId) === true) return null;
    const settings = getSettings();
    if (!settings.enabled && !settings.reviewOffer && !assist.recap && !assist.suggestion) return null;
    // Never capture 0: an evicted session also reads 0.
    if (!turnGenerations.has(sessionId)) advanceTurn(sessionId);
    const generation = turnGeneration(sessionId);
    try {
      const endpoint = await classifierEndpoint();
      if (!endpoint) return null;
      const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
      const client = openCodeClient(directory);
      const session = await eligibleSession(client, sessionId, signal);
      if (!session || session.revert?.messageID) return null;
      const currentMetadata = await readMetadata(sessionId, directory);
      const workBefore = readWork(session.metadata) ?? readWork(currentMetadata);
      const work = settings.enabled ? readWork(currentMetadata) : null;
      const ask = {
        wrapUp: settings.enabled && work?.state === 'open',
        reviewReady: settings.reviewOffer,
        recap: assist.recap,
        nextStep: assist.suggestion,
      };
      const context = await loadAssistContext({ readPage: readPages(client, sessionId, signal), signal });
      if (!context) return null;
      const turn = context.turns.at(-1);
      const request = buildTurnEndRequest({
        history: turnsToHistory(context.turns.slice(0, -1)),
        request: excerptHead(turn.user.text, REQUEST_CHARS),
        answer: excerptHeadTail(turn.assistant.text, ANSWER_EDGE_CHARS, ANSWER_EDGE_CHARS),
        ask,
      });
      if (!request) return null;
      const { answers } = await jev.ask(request, endpoint);
      if (stopped) return null;
      if ((ask.wrapUp || ask.nextStep) && decideWaitingOnYou(answers)) {
        await writeWaitingSign({
          sessionId,
          directory,
          generation,
          forMessageID: turn.assistant.id,
          answeredAt: turn.assistant.completed ?? 0,
          workBefore,
        }).catch((error) => console.warn('[session-work] could not keep the waiting sign:', errorMessage(error)));
      }
      // Looks done wins over a review offer from the same turn.
      const suggest = ask.wrapUp && decideWrapUp(answers)
        ? suggestDonePatch
        : ask.reviewReady && decideReviewReady(answers) ? offerReviewPatch : null;
      if (suggest) {
        // Decided at write time: a turn that started while Jev was answering
        // makes this answer about an older turn.
        const { changed } = await updateMetadata(
          sessionId,
          (metadata) => (turnGeneration(sessionId) === generation ? suggest(metadata, { now: now() }) : null),
          { directory },
        );
        if (changed) remember(suggested, sessionId, directory);
      }
      return ask.recap || ask.nextStep ? decideAssist(answers) : null;
    } catch (error) {
      console.warn('[session-work] turn-end check failed:', errorMessage(error));
      return null;
    }
  };

  const unsubscribe = globalEventHub?.subscribeEvent(({ payload, directory }) => {
    void processWirePayload(payload, directory === 'global' ? '' : directory);
  });

  const stop = () => {
    stopped = true;
    unsubscribe?.();
    seenMessages.clear();
    suggested.clear();
    compacted.clear();
    turnGenerations.clear();
  };

  return { processPayload, processWirePayload, evaluateTurnEnd, renewWaitingSign, stop };
}
