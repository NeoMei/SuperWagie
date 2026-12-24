import { SERVICE_EVENT_DATA_MAX, SERVICE_EVENT_RATE_MAX, SERVICE_EVENT_TOPIC_MAX } from "@openchamber/sdk";
import { z } from "zod";
import { isJsonObject, isString } from "../event-stream/guards.js";
import { UPSTREAM_STALL_TIMEOUT_CONCURRENT_MS } from "../event-stream/upstream-reader.js";
import { SERVICE_EVENT_CHARS_PER_SECOND, createEventRate } from "../guests/event-rate.js";
import { autoReviewUpdateSchema, queueUpdateSchema } from "../spaces/space-events.js";
import { createUpstreamEventSources } from "../upstreams/event-sources.js";
import { createNoticePacer } from "../upstreams/notice-pacer.js";
import { failureCode } from "./errors.js";
import { changesNodeSidebar } from "../node-self/sidebar.js";
import { GUEST_ID } from "./guests.js";
import { adaptEventPayload, eventDirectoryOf, nodeKeyOf } from "./paths.js";
import { TURN_END_EVENT } from "./push-rule.js";
import { upstreamKeyOfNode } from "./sessions.js";
const NODE_EVENT_PATH = "/api/event?origin=own";
const NODE_CONTROL_PATH = "/api/openchamber/events?origin=own";
const STATUS_PATH = "/api/sessions/status?origin=own";
const NODE_STATUS_EVENT = "openchamber:node.status";
const DISPATCH_OUTBOX_EVENT = "openchamber:dispatch.outbox";
const QUEUE_UPDATED = "openchamber:message-queue.updated";
const AUTO_REVIEW_UPDATED = "openchamber:auto-review.updated";
const WORKTREE_CHANGED = "openchamber:worktree-changed";
const GUESTS_CHANGED = "openchamber:guests-changed";
const SETTINGS_CHANGED = "openchamber:settings-changed";
const PROJECT_CONTEXT_CHANGED = "openchamber:project-context-changed";
const GUEST_SERVICE_EVENT = "openchamber:guest-service-event";
const TERMINAL_SESSIONS_CHANGED = "openchamber:terminal-sessions-changed";
const LEAD_OVERVIEW_CHANGED = "openchamber:lead-overview-changed";
const LEAD_BRIEF_CHANGED = "openchamber:lead-brief-changed";
const SYNC_INTERVAL_MS = 15000;
const BUSY_EXTENSIONS_PER_MACHINE = 4;
const EVENT_DEPTH_MAX = 64;
const isShallow = (value, levels = EVENT_DEPTH_MAX) => !(value instanceof Object) || levels > 0 && Object.values(value).every((entry) => isShallow(entry, levels - 1));
const typeOf = (payload) => isJsonObject(payload) && isString(payload.type) ? payload.type : null;
const statusEventSchema = z.object({ type: z.literal(NODE_STATUS_EVENT), properties: z.unknown() });
const settingsEventSchema = z.object({ properties: z.object({ changedKeys: z.array(z.string()) }) });
const projectContextEventSchema = z.object({ properties: z.object({ projectId: z.string().min(1), nodeId: z.never().optional() }) });
const leadChangeEventSchema = z.object({ properties: z.object({ sessionId: z.string().min(1) }) });
const turnEndEventSchema = z.object({
  type: z.literal(TURN_END_EVENT),
  properties: z.object({ sessionID: z.string().min(1), messageID: z.string().min(1), turnID: z.string().min(1), kind: z.enum(["ready", "error"]), hub: z.string().min(1), replyID: z.string().min(1).nullish().catch(null), announcedAt: z.number().nullish().catch(null) })
});
const guestServiceEventSchema = z.object({
  properties: z.object({ guestId: z.string().regex(GUEST_ID), topic: z.string().min(1).max(SERVICE_EVENT_TOPIC_MAX), data: z.custom((value) => value !== undefined) })
});
const sessionChangeSchema = z.object({ data: z.object({ sessionID: z.string().min(1) }) });
const listChanges = new Set([
  "session.created",
  "session.updated",
  "session.deleted",
  "session.renamed",
  "session.moved",
  "session.forked",
  "session.archived",
  "session.unarchived",
  "session.metadata.updated",
  "session.agent.selected",
  "session.model.selected",
  "session.permissions",
  "session.viewed",
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.execution.failed",
  "session.usage.updated",
  "session.revert.staged",
  "session.revert.cleared",
  "session.revert.committed"
]);
export function createNodeEventSources({ host, sessions, hub, broadcastUiEvent, project = (_nodeId, payload) => payload, publishedStatus, seedPending = () => {
  return;
}, onOutbox = () => {
  return;
}, onTurnEnd = () => {
  return;
}, logger = console, now = Date.now, stallTimeoutMs, stateStallTimeoutMs = UPSTREAM_STALL_TIMEOUT_CONCURRENT_MS, setTimer = setInterval, clearTimer = clearInterval }) {
  const { index } = sessions;
  const keyOf = upstreamKeyOfNode;
  const inject = (nodeId, payload, directory) => hub.injectEvent({ payload, directory, nodeId });
  const terminalNotices = createNoticePacer((nodeId) => broadcastUiEvent({ type: TERMINAL_SESSIONS_CHANGED, properties: { nodeId } }));
  const announce = (nodeId, state, wasReady) => {
    inject(nodeId, { type: "openchamber:node-stream", properties: { nodeId, state, wasReady, timestamp: now() } }, "global");
  };
  const directoryKeyOf = (nodeId, machinePath) => {
    if (!machinePath)
      return "";
    try {
      return nodeKeyOf(nodeId, machinePath);
    } catch {
      return "";
    }
  };
  const speaksFor = (nodeId, what, sessionId, directory) => {
    const code = index.sessionDropCode(keyOf(nodeId), sessionId, directory);
    if (code !== null)
      logger.warn?.(`[nodes] dropped ${what} of machine ${nodeId}: ${code}`);
    return code === null;
  };
  const forwardQueueUpdate = (nodeId, payload) => {
    const parsed = queueUpdateSchema.safeParse(payload);
    if (!parsed.success)
      return;
    const { revision, session } = parsed.data.properties;
    if (!speaksFor(nodeId, "a queue update", session.sessionId, session.directory))
      return;
    const items = JSON.parse(JSON.stringify(session.items));
    broadcastUiEvent({ type: QUEUE_UPDATED, properties: { revision, nodeId, session: { ...session, items, directory: directoryKeyOf(nodeId, session.directory) } } });
  };
  const forwardAutoReviewUpdate = (nodeId, payload) => {
    const parsed = autoReviewUpdateSchema.safeParse(payload);
    if (!parsed.success)
      return;
    const { revision, originalSessionID, directory, run } = parsed.data.properties;
    if (!speaksFor(nodeId, "an auto-review update", originalSessionID, directory))
      return;
    if (run) {
      if (run.originalSessionID !== originalSessionID || run.directory !== directory)
        return;
      if (!speaksFor(nodeId, "an auto-review update", run.reviewSessionID, directory))
        return;
    }
    const key = directoryKeyOf(nodeId, directory);
    const keyedRun = run ? JSON.parse(JSON.stringify({ ...run, directory: key })) : null;
    broadcastUiEvent({ type: AUTO_REVIEW_UPDATED, properties: { revision, originalSessionID, directory: key, run: keyedRun, nodeId } });
  };
  const forwardTurnEnd = (nodeId, payload) => {
    const parsed = turnEndEventSchema.safeParse(payload);
    if (!parsed.success)
      return;
    const { sessionID, messageID, turnID, kind, hub: hubServerId, replyID, announcedAt } = parsed.data.properties;
    if (!speaksFor(nodeId, "a turn end", sessionID, null))
      return;
    Promise.resolve(onTurnEnd(nodeId, { sessionId: sessionID, messageId: messageID, turnId: turnID, kind, hub: hubServerId, replyId: replyID ?? null, announcedAt: announcedAt ?? null })).catch((error) => logger.warn?.(`[nodes] a turn end of machine ${nodeId} was not handled: ${failureCode(error) ?? "error"}`));
  };
  const underGuestEventCount = createEventRate({ events: BUSY_EXTENSIONS_PER_MACHINE * SERVICE_EVENT_RATE_MAX, chars: 1 / 0 }, now);
  const underGuestEventChars = createEventRate({ events: 1 / 0, chars: BUSY_EXTENSIONS_PER_MACHINE * SERVICE_EVENT_CHARS_PER_SECOND }, now);
  const forwardGuestServiceEvent = (nodeId, payload) => {
    if (!underGuestEventCount(nodeId, 0))
      return;
    const parsed = guestServiceEventSchema.safeParse(payload);
    if (!parsed.success)
      return;
    const { guestId, topic, data } = parsed.data.properties;
    if (!isShallow(data))
      return;
    const chars = JSON.stringify(data).length;
    if (chars > SERVICE_EVENT_DATA_MAX || !underGuestEventChars(nodeId, chars))
      return;
    broadcastUiEvent({ type: "openchamber:node-guest-service-event", properties: { nodeId, guestId, topic, data } });
  };
  const connectedBefore = new Set;
  const sources = createUpstreamEventSources({
    logTag: "[nodes]",
    describe: (nodeId) => `machine ${nodeId}`,
    request: async (nodeId, request) => {
      const answer = await host.request(nodeId, request);
      return { statusCode: answer.status, headers: answer.headers, body: answer.body };
    },
    eventPath: NODE_EVENT_PATH,
    statusPath: STATUS_PATH,
    errorCodeOf: (error) => failureCode(error),
    logger,
    stallTimeoutMs,
    stateStallTimeoutMs,
    onConnect(nodeId, wasReady) {
      announce(nodeId, "connected", wasReady || connectedBefore.has(nodeId));
      connectedBefore.add(nodeId);
    },
    onDisconnect: (nodeId) => announce(nodeId, "disconnected", true),
    onEvent(nodeId, payload) {
      if (!index.acceptEvent(keyOf(nodeId), payload))
        return;
      const type = typeOf(payload);
      if (type && listChanges.has(type)) {
        const mutation = sessionChangeSchema.safeParse(payload);
        if (mutation.success)
          sessions.invalidate(nodeId, mutation.data.data.sessionID);
      }
      inject(nodeId, project(nodeId, adaptEventPayload(nodeId, payload)), directoryKeyOf(nodeId, eventDirectoryOf(payload)));
    },
    onStatus(nodeId, payload, sessionId, status, readStartedAt) {
      if (!index.acceptEvent(keyOf(nodeId), payload))
        return;
      if (!publishedStatus?.(nodeId, sessionId, status, readStartedAt))
        inject(nodeId, payload, "");
    },
    onPending(nodeId, pending, readStartedAt) {
      const changed = seedPending(nodeId, Object.fromEntries(Object.entries(pending).filter(([sessionId]) => index.sessionDropCode(keyOf(nodeId), sessionId) === null)), readStartedAt);
      if (changed !== false)
        broadcastUiEvent({ type: "openchamber:session-statuses-ready", properties: { nodeId } });
    },
    control: {
      path: NODE_CONTROL_PATH,
      onConnect(nodeId) {
        host.setControlConnected(nodeId, true);
        broadcastUiEvent({ type: "openchamber:node-queue-stream", properties: { nodeId, status: "connected" } });
        terminalNotices.note(nodeId);
        onOutbox(nodeId);
      },
      onDisconnect(nodeId) {
        host.setControlConnected(nodeId, false);
      },
      onEvent(nodeId, payload) {
        const type = typeOf(payload);
        if (type === QUEUE_UPDATED)
          forwardQueueUpdate(nodeId, payload);
        else if (type === AUTO_REVIEW_UPDATED)
          forwardAutoReviewUpdate(nodeId, payload);
        else if (type === TERMINAL_SESSIONS_CHANGED)
          terminalNotices.note(nodeId);
        else if (type === NODE_STATUS_EVENT) {
          const parsed = statusEventSchema.safeParse(payload);
          if (parsed.success)
            host.acceptStatus(nodeId, parsed.data.properties);
        } else if (type === DISPATCH_OUTBOX_EVENT)
          onOutbox(nodeId);
        else if (type === WORKTREE_CHANGED)
          host.rereadProjects(nodeId);
        else if (type === GUESTS_CHANGED)
          broadcastUiEvent({ type: "openchamber:node-guests-changed", properties: { nodeId } });
        else if (type === GUEST_SERVICE_EVENT)
          forwardGuestServiceEvent(nodeId, payload);
        else if (type === PROJECT_CONTEXT_CHANGED) {
          const parsed = projectContextEventSchema.safeParse(payload);
          if (parsed.success)
            broadcastUiEvent({ type: PROJECT_CONTEXT_CHANGED, properties: { nodeId, projectId: parsed.data.properties.projectId } });
        } else if (type === SETTINGS_CHANGED) {
          const parsed = settingsEventSchema.safeParse(payload);
          if (parsed.success && changesNodeSidebar(parsed.data.properties.changedKeys))
            host.rereadProjects(nodeId);
        } else if (type === TURN_END_EVENT)
          forwardTurnEnd(nodeId, payload);
        else if (type === LEAD_OVERVIEW_CHANGED || type === LEAD_BRIEF_CHANGED) {
          const sessionId = leadChangeEventSchema.safeParse(payload).data?.properties.sessionId;
          if (sessionId && index.claimedBy(sessionId) === keyOf(nodeId))
            broadcastUiEvent({ type, properties: { sessionId } });
        }
      }
    }
  });
  const wantsEvents = (node) => {
    const live = host.liveOf(node.id);
    if (live.reach !== "online")
      return false;
    return live.route !== "relay" || host.isWanted(node.id);
  };
  const followed = new Set;
  let syncing = null;
  let followAgain = false;
  let closed = false;
  const sync = async () => {
    if (host.isBlocked()) {
      for (const nodeId of sources.keys()) {
        sources.stop(nodeId);
        host.setControlConnected(nodeId, false);
      }
      return;
    }
    const nodes = await host.known();
    if (closed)
      return;
    const registered = new Set(nodes.map((node) => node.id));
    for (const nodeId of [...followed]) {
      if (registered.has(nodeId))
        continue;
      sources.stop(nodeId);
      sessions.forget(nodeId);
      connectedBefore.delete(nodeId);
      followed.delete(nodeId);
    }
    for (const node of nodes) {
      followed.add(node.id);
      if (wantsEvents(node)) {
        sources.start(node.id);
        host.keepRelayProjectsFresh(node.id);
      } else if (sources.stop(node.id))
        host.setControlConnected(node.id, false);
    }
  };
  const follow = () => {
    if (syncing) {
      followAgain = true;
      return syncing;
    }
    const drain = async () => {
      do {
        followAgain = false;
        await sync();
      } while (followAgain && !closed);
    };
    syncing = drain().catch((error) => logger.warn?.(`[nodes] could not follow the machines: ${failureCode(error) ?? "error"}`)).finally(() => {
      syncing = null;
    });
    return syncing;
  };
  const unsubscribeHost = host.onChange((nodeId, reread) => {
    if (reread)
      inject(nodeId, { type: "openchamber:node-stream", properties: { nodeId, state: "list" } }, "global");
    follow();
  });
  const unsubscribeHostEvents = hub.subscribeEvent((event) => {
    index.observeHostEvent(event.payload);
  });
  const timer = setTimer(() => {
    follow();
  }, SYNC_INTERVAL_MS);
  timer.unref?.();
  return {
    follow,
    has: (nodeId) => sources.has(nodeId),
    reread: (nodeId) => inject(nodeId, { type: "openchamber:node-stream", properties: { nodeId, state: "list" } }, "global"),
    close() {
      closed = true;
      clearTimer(timer);
      unsubscribeHost();
      unsubscribeHostEvents();
      sources.close();
      terminalNotices.close();
    }
  };
}
