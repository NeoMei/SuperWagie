import { z } from "zod";
import { failureCode } from "../nodes/errors.js";
import { parseNodeKey } from "../nodes/paths.js";
import { OpenChamberControlError } from "../openchamber-control/error.js";
import { reply, workerNotice } from "../pools/mailbox.js";
import { WORKFLOW_PARKED, WorkflowAgentStopped } from "./agent-session.js";
import { isWorkflowSchema } from "./contracts.js";
export const MACHINE_AGENT_PATH = "/api/openchamber/node/workflow-agent";
const REARM_MS = 60000;
const SLOT_RETRY_MS = 1e4;
const idSchema = z.string().min(1).max(200);
const addressSchema = z.object({ runId: idSchema, agentKey: idSchema, directory: z.string().min(1), schema: z.custom(isWorkflowSchema).optional() });
const sessionTargetSchema = z.object({ directory: z.string().min(1), sessionId: idSchema });
const admissionSchema = addressSchema.extend({ requestId: idSchema });
export const machineAgentRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("workflow-agent.pool-reply"), input: reply }),
  z.object({ action: z.literal("workflow-agent.pool-notice"), input: workerNotice }),
  z.object({
    action: z.literal("workflow-agent.start"),
    input: admissionSchema.extend({
      title: z.string().max(200),
      agent: z.string().optional(),
      model: z.string().optional(),
      allowTools: z.array(z.string()).max(20).default([]),
      readOnly: z.boolean().default(false),
      text: z.string(),
      forkFromSessionId: idSchema.nullable().default(null),
      requireSlot: z.boolean().default(false)
    })
  }),
  z.object({ action: z.literal("workflow-agent.follow-up"), input: admissionSchema.extend({ sessionId: idSchema, text: z.string() }) }),
  z.object({ action: z.literal("workflow-agent.attach"), input: addressSchema.extend({ requestId: idSchema.optional(), sessionId: idSchema, afterIdleId: z.string().nullable() }) }),
  z.object({ action: z.literal("workflow-agent.interrupt"), input: sessionTargetSchema }),
  z.object({ action: z.literal("workflow-agent.cancel-admission"), input: z.object({ directory: z.string().min(1), requestId: idSchema }) }),
  z.object({ action: z.literal("workflow-agent.usage"), input: sessionTargetSchema })
]);
const turnUsageSchema = z.object({
  model: z.string().nullable(),
  usage: z.object({ cost: z.number(), input: z.number(), output: z.number(), reasoning: z.number(), cacheRead: z.number(), cacheWrite: z.number() })
}).nullable();
export const turnFieldsSchema = z.object({
  turn: z.string().min(1),
  idleId: idSchema.optional(),
  requestId: idSchema.optional(),
  errorMessage: z.string(),
  answer: z.object({ value: z.unknown() }).optional(),
  usage: turnUsageSchema
});
export const agentTurnKey = (sessionId, afterIdleId) => `${sessionId}:${afterIdleId ?? ""}`;
const startedSchema = z.object({ sessionId: z.string().min(1), afterIdleId: z.string().nullable() });
const promptedSchema = z.object({ afterIdleId: z.string().nullable() });
const usageAnswerSchema = z.object({ gone: z.boolean(), read: turnUsageSchema });
const ADMISSION_REFUSALS = new Set([
  "squad_update_required",
  "squad_status_unavailable",
  "no_free_slot",
  "workflow_schema_unavailable",
  "invalid_workflow_model",
  "invalid_request",
  "no_transit",
  "hub_only",
  "node_refused",
  "node_removed",
  "refused_by_policy",
  "enterprise_mode",
  "agents_off",
  "workflow_session_gone"
]);
const addressOf = ({ runId, agentKey, schema }, directory) => {
  if (!runId || !agentKey)
    throw new Error("An agent on another machine needs its run and key");
  return schema ? { runId, agentKey, directory, schema } : { runId, agentKey, directory };
};
const admissionIdOf = (input) => {
  if (!input.requestId)
    throw new Error("A prompt on another machine needs a request ID");
  return input.requestId;
};
const pause = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted)
    return resolve();
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  timer.unref?.();
  signal.addEventListener("abort", done, { once: true });
});
function createWorkflowAgentRouter({ local, machines, rearmMs = REARM_MS, slotRetryMs = SLOT_RETRY_MS }) {
  const waiters = new Map;
  const portOf = () => {
    const port = machines();
    if (!port)
      throw new Error("Other machines are not available on this server");
    return port;
  };
  const callUntilAbort = async (nodeId, request, signal) => {
    const port = portOf();
    let abort = () => {};
    const stopped = new Promise((_resolve, reject) => {
      abort = () => reject(new WorkflowAgentStopped);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([port.call(nodeId, request), stopped]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
  const cancelAdmission = (nodeId, { directory, requestId }) => {
    portOf().call(nodeId, { action: "workflow-agent.cancel-admission", input: { directory, requestId } }).catch((error) => {
      console.warn(`[workflows] could not cancel workflow request ${requestId} on machine ${nodeId}:`, error.message);
    });
  };
  const admit = async (nodeId, request, signal, schema) => {
    const stopped = () => {
      if (signal.reason !== WORKFLOW_PARKED)
        cancelAdmission(nodeId, request.input);
      return new WorkflowAgentStopped;
    };
    for (;; ) {
      if (signal.aborted)
        throw stopped();
      try {
        const result = schema.safeParse(await callUntilAbort(nodeId, request, signal));
        if (result.success)
          return result.data;
      } catch (error) {
        if (signal.aborted)
          throw stopped();
        const code = failureCode(error);
        const waitingForSlot = code === "no_free_slot" && request.action === "workflow-agent.follow-up" && request.input.runId.startsWith("pool_");
        if (!waitingForSlot && error instanceof OpenChamberControlError && code && ADMISSION_REFUSALS.has(code))
          throw error;
      }
      await pause(slotRetryMs, signal);
    }
  };
  const takeTurn = (nodeId, turn) => {
    for (const wake of waiters.get(`${nodeId}:${turn}`) ?? [])
      wake();
  };
  const nextWake = (turn, signal) => new Promise((resolve) => {
    const set = waiters.get(turn) ?? new Set;
    const finish = (woke) => () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      set.delete(onWake);
      if (set.size === 0)
        waiters.delete(turn);
      resolve(woke);
    };
    const onWake = finish(true);
    const onAbort = finish(false);
    const timer = setTimeout(finish(false), rearmMs);
    timer.unref?.();
    set.add(onWake);
    waiters.set(turn, set);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const waitTurn = async (nodeId, turn, rearm, signal, readDelivered) => {
    const key = `${nodeId}:${turn}`;
    for (;; ) {
      if (signal.aborted)
        throw new WorkflowAgentStopped;
      const ready = readDelivered();
      if (ready)
        return ready;
      if (await nextWake(key, signal) || signal.aborted)
        continue;
      await rearm().catch(() => {
        return;
      });
      machines()?.drain(nodeId);
    }
  };
  const onMachine = (directory) => {
    const key = parseNodeKey(directory);
    return key ? { nodeId: key.nodeId, path: key.path } : null;
  };
  const startOn = async (nodeId, path, input) => {
    const address = addressOf(input, path);
    const requestId = admissionIdOf(input);
    const request = {
      ...address,
      requestId,
      title: input.title,
      allowTools: input.allowTools ?? [],
      readOnly: input.readOnly === true,
      text: input.text,
      forkFromSessionId: input.forkFromSessionId ?? null,
      requireSlot: true
    };
    if (input.agent)
      request.agent = input.agent;
    if (input.model)
      request.model = input.model;
    const started = await admit(nodeId, { action: "workflow-agent.start", input: request }, input.signal, startedSchema);
    await input.onSession(started.sessionId);
    await input.onPrompt?.(started.afterIdleId);
    machines()?.drain(nodeId);
    const rearm = () => portOf().call(nodeId, { action: "workflow-agent.attach", input: { ...address, requestId, sessionId: started.sessionId, afterIdleId: started.afterIdleId } });
    const { sessionId, afterIdleId } = started;
    return { sessionId, outcome: await waitTurn(nodeId, agentTurnKey(sessionId, afterIdleId), rearm, input.signal, () => input.readDelivered?.(sessionId, afterIdleId)) };
  };
  const withPermit = async (input, nodeId, start) => {
    const release = await input.acquireTarget?.(nodeId);
    try {
      return await start();
    } finally {
      release?.();
    }
  };
  const placeAndStart = async (target, input) => {
    let previous = input.placement;
    let hasPlacement = previous !== undefined;
    for (;; ) {
      if (input.signal.aborted)
        throw new WorkflowAgentStopped;
      const candidates = previous ? [previous] : await portOf().candidates({
        target,
        directory: input.directory,
        model: input.model ?? null,
        squad: input.runId?.startsWith("pool_") === true
      });
      const retryPlacement = previous !== undefined;
      previous = undefined;
      let incompatible;
      let busy = false;
      for (const placement of candidates) {
        if (!placement)
          return withPermit(input, null, async () => {
            if (hasPlacement)
              await input.onPlaced?.(undefined);
            return local.start(input);
          });
        const machine = onMachine(placement.directory);
        if (!machine)
          continue;
        try {
          return await withPermit(input, machine.nodeId, async () => {
            await input.onPlaced?.(placement);
            hasPlacement = true;
            return startOn(machine.nodeId, machine.path, input);
          });
        } catch (error) {
          if (!retryPlacement && target.kind === "auto" && error instanceof OpenChamberControlError && (error.code === "squad_update_required" || error.code === "squad_status_unavailable")) {
            incompatible = error;
            continue;
          }
          if (failureCode(error) !== "no_free_slot")
            throw error;
          busy = true;
        }
      }
      if (incompatible && !busy)
        throw incompatible;
      if (!retryPlacement)
        await pause(slotRetryMs, input.signal);
    }
  };
  const start = async (input) => {
    const machine = onMachine(input.directory);
    if (machine) {
      for (;; ) {
        try {
          return await withPermit(input, machine.nodeId, () => startOn(machine.nodeId, machine.path, input));
        } catch (error) {
          if (failureCode(error) !== "no_free_slot" || input.signal.aborted)
            throw error;
          await pause(slotRetryMs, input.signal);
        }
      }
    }
    if (!input.target || input.target.kind === "local")
      return local.start(input);
    return placeAndStart(input.target, input);
  };
  const followUp = async (input) => {
    const machine = onMachine(input.directory);
    if (!machine)
      return local.followUp(input);
    const address = { ...addressOf(input, machine.path), requestId: admissionIdOf(input), sessionId: input.sessionId };
    const prompted = await admit(machine.nodeId, { action: "workflow-agent.follow-up", input: { ...address, text: input.text } }, input.signal, promptedSchema);
    await input.onPrompt?.(prompted.afterIdleId);
    machines()?.drain(machine.nodeId);
    const rearm = () => portOf().call(machine.nodeId, { action: "workflow-agent.attach", input: { ...address, afterIdleId: prompted.afterIdleId } });
    return waitTurn(machine.nodeId, agentTurnKey(input.sessionId, prompted.afterIdleId), rearm, input.signal, () => input.readDelivered?.(input.sessionId, prompted.afterIdleId));
  };
  const attach = async (input) => {
    const machine = onMachine(input.directory);
    if (!machine)
      return local.attach(input);
    const address = addressOf(input, machine.path);
    const rearm = () => portOf().call(machine.nodeId, { action: "workflow-agent.attach", input: { ...address, requestId: input.requestId, sessionId: input.sessionId, afterIdleId: input.afterIdleId } });
    await rearm().catch(() => {
      return;
    });
    machines()?.drain(machine.nodeId);
    return waitTurn(machine.nodeId, agentTurnKey(input.sessionId, input.afterIdleId), rearm, input.signal, () => input.readDelivered?.(input.sessionId, input.afterIdleId));
  };
  const interrupt = async (directory, sessionId) => {
    const machine = onMachine(directory);
    if (!machine)
      return local.interrupt(directory, sessionId);
    try {
      await portOf().call(machine.nodeId, { action: "workflow-agent.interrupt", input: { directory: machine.path, sessionId } });
    } catch (error) {
      console.warn(`[workflows] could not interrupt agent session ${sessionId} on machine ${machine.nodeId}:`, error instanceof Error ? error.message : error);
    }
  };
  const askUsage = async (directory, sessionId) => {
    const machine = onMachine(directory);
    if (!machine)
      return null;
    return usageAnswerSchema.parse(await portOf().call(machine.nodeId, { action: "workflow-agent.usage", input: { directory: machine.path, sessionId } }));
  };
  const readUsage = async (input) => {
    if (!onMachine(input.directory))
      return local.readUsage(input);
    return (await askUsage(input.directory, input.sessionId))?.read ?? null;
  };
  const sessionGone = async (input) => {
    if (!onMachine(input.directory))
      return local.sessionGone(input);
    return (await askUsage(input.directory, input.sessionId).catch(() => null))?.gone === true;
  };
  return { ...local, start, followUp, attach, interrupt, readUsage, sessionGone, takeTurn };
}
