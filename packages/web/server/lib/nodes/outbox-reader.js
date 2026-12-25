import { z } from "zod";
import { outboxEntrySchema } from "../node-self/outbox.js";
import { failureCode } from "./errors.js";
const OUTBOX_DRAIN_INTERVAL_MS = 60000;
const OUTBOX_TIMEOUT_MS = 15000;
const listSchema = z.object({ entries: z.array(z.unknown()), next: z.string().nullable().optional() });
const ackSchema = z.object({ acknowledged: z.number().int().nonnegative() });
export function createOutboxReader({ host, delegations, pendingWorkflowNodes, callJson, deliver, intervalMs = OUTBOX_DRAIN_INTERVAL_MS, logger = console, setTimer = setInterval, clearTimer = clearInterval }) {
  const running = new Map;
  const again = new Set;
  let closed = false;
  const ack = async (nodeId, ids) => {
    const answer = await callJson(nodeId, { method: "POST", path: "/api/openchamber/node/outbox/ack", body: { ids }, timeoutMs: OUTBOX_TIMEOUT_MS });
    if (!ackSchema.safeParse(answer).success)
      throw new Error("the machine did not confirm the outbox acknowledgement");
  };
  const drainOnce = async (nodeId) => {
    const node = (await host.known()).find((entry) => entry.id === nodeId);
    if (!node || closed)
      return;
    await delegations.load();
    let cursor = null;
    do {
      const path = "/api/openchamber/node/outbox" + (cursor === null ? "" : `?after=${encodeURIComponent(cursor)}`);
      const listed = listSchema.safeParse(await callJson(nodeId, { method: "GET", path, timeoutMs: OUTBOX_TIMEOUT_MS }));
      if (!listed.success)
        throw new Error("the outbox answer is not a list");
      const handled = [];
      const finished = new Set;
      try {
        for (const raw of listed.data.entries) {
          const entry = outboxEntrySchema.safeParse(raw);
          if (!entry.success || closed)
            continue;
          const { id, sessionId, final } = entry.data;
          const delivery = await deliver(entry.data, node).catch((error) => {
            logger.warn?.(`[nodes] could not deliver result ${id}: ${failureCode(error) ?? (error instanceof Error ? error.message : "error")}`);
            return "skipped";
          });
          if (delivery === "skipped")
            continue;
          if (final || delivery === "parent-gone")
            finished.add(sessionId);
          handled.push(id);
        }
      } finally {
        if (handled.length > 0)
          await ack(nodeId, handled);
        for (const sessionId of finished)
          await delegations.close(nodeId, sessionId);
      }
      cursor = listed.data.next ?? null;
    } while (cursor !== null && !closed);
  };
  const drain = (nodeId) => {
    const current = running.get(nodeId);
    if (current) {
      again.add(nodeId);
      return current;
    }
    const run = drainOnce(nodeId).catch((error) => logger.warn?.(`[nodes] the results of machine ${nodeId} could not be collected: ${failureCode(error) ?? (error instanceof Error ? error.message : "error")}`)).finally(() => {
      running.delete(nodeId);
      if (again.delete(nodeId) && !closed)
        drain(nodeId);
    });
    running.set(nodeId, run);
    return run;
  };
  const sweep = async () => {
    await delegations.load();
    const pending = await pendingWorkflowNodes?.();
    const drains = [];
    for (const node of await host.known()) {
      if (!pending?.has(node.id) && delegations.openFor(node.id).length === 0)
        continue;
      host.want(node.id);
      if (host.reachOf(node.id) === "online")
        drains.push(drain(node.id));
    }
    await Promise.all(drains);
  };
  const timer = setTimer(() => {
    sweep().catch(() => {
      return;
    });
  }, intervalMs);
  timer.unref?.();
  return {
    drain,
    sweep,
    close() {
      closed = true;
      clearTimer(timer);
    }
  };
}
