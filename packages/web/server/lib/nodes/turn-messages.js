import crypto from "node:crypto";
import { z } from "zod";
import { isJsonObject } from "../event-stream/guards.js";
const MEMORY = 5000;
const ENQUEUE_GRACE_MS = 2000;
const TURN_STAMP_FIELD = "openchamberTurn";
const TERMINAL_TYPES = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);
const sessionEventSchema = z.object({
  id: z.string().min(1).optional().catch(undefined),
  type: z.string(),
  data: z.object({
    sessionID: z.string().min(1),
    inboxID: z.string().min(1).optional(),
    item: z.object({
      type: z.string(),
      payload: z.object({ metadata: z.object({ source: z.string().optional().catch(undefined) }).passthrough().nullish().catch(undefined) }).passthrough().nullish().catch(undefined)
    }).passthrough().optional()
  }).passthrough()
}).passthrough();
const stampSchema = z.object({ messageID: z.string().min(1).nullable(), turnID: z.string().min(1) });
const kindOf = (item) => {
  if (item?.type === "user")
    return "user";
  if (item?.type === "synthetic" && item.payload?.metadata?.source === "subagent")
    return "report";
  return "other";
};
const remember = (map, key, value) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > MEMORY)
    map.delete(map.keys().next().value ?? "");
};
export const turnOfStamp = (stamp) => {
  const parsed = stampSchema.safeParse(stamp);
  return parsed.success ? { messageId: parsed.data.messageID, turnId: parsed.data.turnID } : null;
};
export function createTurnMessages({ graceMs = ENQUEUE_GRACE_MS, setTimer = setTimeout, newTurnId = () => crypto.randomUUID() } = {}) {
  const itemKinds = new Map;
  const executions = new Map;
  const answered = new Map;
  const watches = new Map;
  const admissions = new Map;
  const stamp = (payload) => {
    const parsed = sessionEventSchema.safeParse(payload);
    if (!parsed.success || !isJsonObject(payload) || !isJsonObject(payload.data))
      return payload;
    const { id, type, data: { sessionID, inboxID, item } } = parsed.data;
    if (type === "session.execution.started") {
      remember(executions, sessionID, { users: [], reports: 0 });
      return payload;
    }
    if (type === "session.inbox.enqueued" && inboxID) {
      const kind = kindOf(item);
      remember(itemKinds, inboxID, kind);
      if (kind === "user")
        for (const notify of watches.get(sessionID) ?? [])
          notify(inboxID);
      return payload;
    }
    if (type === "session.inbox.delivered" && inboxID) {
      const execution = executions.get(sessionID);
      const kind = itemKinds.get(inboxID);
      if (execution && (kind === "user" || kind === undefined))
        execution.users.push(inboxID);
      if (execution && kind === "report")
        execution.reports += 1;
      return payload;
    }
    if (!TERMINAL_TYPES.has(type))
      return payload;
    const execution = executions.get(sessionID);
    executions.delete(sessionID);
    if (execution === undefined)
      return payload;
    const own = execution.users.at(-1);
    if (own)
      remember(answered, sessionID, own);
    const messageID = own ?? (execution.reports > 0 ? answered.get(sessionID) ?? null : null);
    const data = { ...payload.data, [TURN_STAMP_FIELD]: { messageID, turnID: id ?? newTurnId() } };
    return { ...payload, data };
  };
  const admit = (sessionId) => {
    let finish = () => {
      return;
    };
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const set = admissions.get(sessionId) ?? new Set;
    set.add(pending);
    admissions.set(sessionId, set);
    return {
      done: () => {
        finish();
        set.delete(pending);
        if (set.size === 0 && admissions.get(sessionId) === set)
          admissions.delete(sessionId);
      }
    };
  };
  const whenAdmitted = async (sessionId) => {
    await Promise.all([...admissions.get(sessionId) ?? []]);
  };
  const watchEnqueued = (sessionId) => {
    const seen = [];
    const notify = (inboxId) => {
      seen.push(inboxId);
    };
    const listeners = watches.get(sessionId) ?? new Set;
    listeners.add(notify);
    watches.set(sessionId, listeners);
    const cancel = () => {
      listeners.delete(notify);
      if (listeners.size === 0 && watches.get(sessionId) === listeners)
        watches.delete(sessionId);
    };
    const settle = async () => {
      await new Promise((resolve) => {
        setTimer(resolve, graceMs);
      });
      cancel();
      return seen.length === 1 ? seen[0] ?? null : null;
    };
    return { settle, cancel };
  };
  return { stamp, watchEnqueued, admit, whenAdmitted };
}
