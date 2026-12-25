import { z } from "zod";
import { NODE_SQUAD_CAPABILITY } from "../node-self/status.js";
import { failureCode } from "./errors.js";
import { OpenChamberControlError } from "../openchamber-control/error.js";
import { MACHINE_AGENT_PATH, turnFieldsSchema } from "../workflows/machine-agents.js";
import { autoCandidates, passedOverText } from "./auto.js";
import { nodeKeyOf } from "./paths.js";
const CALL_TIMEOUT_MS = 120000;
const NEW_WORK_ACTIONS = new Set(["workflow-agent.start", "workflow-agent.follow-up", "workflow-agent.pool-reply", "workflow-agent.pool-notice"]);
let port = null;
export const machineAgentPort = () => port;
export const attachMachineAgentPort = (next) => {
  port = next;
};
const deliveredTurnOf = (entry, nodeId) => {
  if (entry.recipient.kind !== "workflow-agent")
    return null;
  const fields = turnFieldsSchema.safeParse(entry.metadata.outcome);
  if (!fields.success)
    return null;
  const { turn, requestId, idleId, errorMessage, answer, usage } = fields.data;
  const outcome = { state: entry.metadata.state, text: entry.text, errorMessage };
  if (answer)
    outcome.answer = answer;
  if (idleId)
    outcome.idleId = idleId;
  return { nodeId, requestId, runId: entry.recipient.runId, agentKey: entry.recipient.agentKey, turn, outcome, usage };
};
const workflowAgentResults = (receive) => async (entry, node) => {
  const delivered = deliveredTurnOf(entry, node.id);
  if (!delivered) {
    console.warn(`[nodes] could not read workflow agent result ${entry.id} from ${node.name}`);
    return "skipped";
  }
  return await receive(delivered) ? "delivered" : "skipped";
};
const freed = (status) => ({ ...status, slots: { ...status.slots, free: Math.max(1, status.slots.free) } });
const withFreeSlots = (sources) => ({
  ...sources,
  local: async () => {
    const local = await sources.local();
    return { ...local, free: Math.max(1, local.free) };
  },
  liveOf: (nodeId) => {
    const live = sources.liveOf(nodeId);
    return live.status ? { ...live, status: freed(live.status) } : live;
  },
  askStatus: async (nodeId, timeoutMs) => {
    const status = await sources.askStatus(nodeId, timeoutMs);
    return status ? freed(status) : null;
  }
});
export function createMachineAgentPort({ host, delegation, autoSources, localName, drain }) {
  const identityOf = async (directory) => {
    const identity = await delegation.callerIdentity(directory);
    if (!identity)
      throw new OpenChamberControlError("This project has no git origin, so no machine can be matched to it", 400);
    return identity;
  };
  const placementOn = async (node, identity) => {
    const folders = delegation.matchingFolders(await delegation.projectsOf(node.id), identity);
    const [only] = folders;
    if (folders.length === 1 && only)
      return { nodeId: node.id, name: node.name, directory: nodeKeyOf(node.id, only.directory) };
    if (folders.length > 1)
      throw new OpenChamberControlError(`${node.name} has this project in several folders, so an agent cannot pick one`, 400);
    throw new OpenChamberControlError(`${node.name} does not have this project`, 400);
  };
  const updateRequired = (node) => new OpenChamberControlError(`Update OpenChamber on ${node.name} before retrying this Squad task. This machine needs support for worker reports and permissions.`, 409, { code: "squad_update_required" });
  const requireSquad = async (node) => {
    const status = await autoSources.askStatus(node.id, 5000).catch(() => null);
    if (!status)
      throw new OpenChamberControlError(`Could not check Squad support on ${node.name}. Reconnect the machine and retry.`, 503, { code: "squad_status_unavailable" });
    if (!status.capabilities.includes(NODE_SQUAD_CAPABILITY))
      throw updateRequired(node);
  };
  return {
    candidates: async ({ target, directory, model, squad }) => {
      if (host.isBlocked())
        throw new OpenChamberControlError("The administrator turned off other machines", 403, { code: "enterprise_mode" });
      if (target.kind === "local")
        return [null];
      if (target.kind === "node") {
        const node = await delegation.resolveNodeForAgents(target.node);
        if (squad)
          await requireSquad(node);
        return [await placementOn(node, await identityOf(directory))];
      }
      const identity = await delegation.callerIdentity(directory).catch(() => null);
      const sources = { ...autoSources, nodes: host.known, liveOf: host.liveOf };
      const query = { identity, model, localName: localName(), caller: "agent", requiredCapability: squad ? NODE_SQUAD_CAPABILITY : undefined };
      const { candidates, passed } = await autoCandidates(sources, query);
      if (candidates.length === 0 && (await autoCandidates(withFreeSlots(sources), query)).candidates.length > 0)
        return [];
      if (candidates.length === 0)
        throw new OpenChamberControlError(`No machine can take this agent now. ${passedOverText(passed) || "No machine is registered and this computer is left out of auto machine selection"}`, 503, { code: "no_machine_free" });
      return Promise.all(candidates.map((candidate) => candidate.kind === "local" ? null : placementOn(candidate.node, identity ?? "")));
    },
    call: async (nodeId, request) => {
      const node = NEW_WORK_ACTIONS.has(request.action) ? await delegation.resolveNodeForAgents(nodeId) : null;
      const squad = node && (request.action === "workflow-agent.start" || request.action === "workflow-agent.follow-up") && request.input.runId.startsWith("pool_");
      if (squad)
        await requireSquad(node);
      const body = squad ? { action: NODE_SQUAD_CAPABILITY, input: request } : request;
      try {
        return z.json().parse(await delegation.callJson(nodeId, { method: "POST", path: MACHINE_AGENT_PATH, body, timeoutMs: CALL_TIMEOUT_MS }));
      } catch (error) {
        if (squad && failureCode(error) === "invalid_request")
          throw updateRequired(node);
        throw error;
      }
    },
    drain
  };
}
