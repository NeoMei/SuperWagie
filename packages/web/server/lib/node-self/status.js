import { createSlotReservations } from "./slots.js";
import { SEALED_PROJECT_FILES_CAPABILITY } from "./file-seal.js";
import { NODE_AGENT_TOOLS_CAPABILITY, NODE_SCHEDULE_APPROVAL_CAPABILITY } from "../nodes/agent-actions.js";
export const NODE_UPDATE_CAPABILITY = "node.update.v1";
export const NODE_QUOTA_CAPABILITY = "node.quota.v1";
export const NODE_QUOTA_LIMIT_RESETS_CAPABILITY = "node.quota-limit-resets.v1";
export const NODE_SECRET_ANSWER_CAPABILITY = "node.secret-answer.v1";
export const NODE_SQUAD_CAPABILITY = "node.squad.v1";
export const NODE_SESSION_MOVE_WORKTREE_CAPABILITY = "node.session-move-worktree.v1";
const NODE_CAPABILITIES = Object.freeze(["node.hub.v1", "node.delegation.v1", "node.satellite.v1", SEALED_PROJECT_FILES_CAPABILITY, NODE_UPDATE_CAPABILITY, NODE_QUOTA_CAPABILITY, NODE_QUOTA_LIMIT_RESETS_CAPABILITY, NODE_AGENT_TOOLS_CAPABILITY, NODE_SCHEDULE_APPROVAL_CAPABILITY, NODE_SECRET_ANSWER_CAPABILITY, NODE_SQUAD_CAPABILITY, NODE_SESSION_MOVE_WORKTREE_CAPABILITY]);
const GIB = 1024 ** 3;
const MAX_SLOTS = 64;
const defaultSlotCount = ({ cores, totalMemoryBytes }) => Math.max(1, Math.min(MAX_SLOTS, Math.floor(cores / 2), Math.floor(totalMemoryBytes / GIB / 4)));
const BUSY_STATES = new Set(["busy", "retry"]);
export function createNodeStatusReader(dependencies) {
  const parents = new Map;
  const parentOf = async (sessionId) => {
    if (parents.has(sessionId))
      return parents.get(sessionId) ?? null;
    try {
      const parent = await dependencies.readSessionParent(sessionId);
      parents.set(sessionId, parent);
      return parent;
    } catch {
      return null;
    }
  };
  const reservations = dependencies.reservations ?? createSlotReservations();
  const busyIds = () => Object.entries(dependencies.readSessionStates()).filter(([, state]) => BUSY_STATES.has(state.status)).map(([sessionId]) => sessionId);
  const readSlots = async () => {
    const total = await dependencies.readSlotSetting() ?? defaultSlotCount(dependencies.machine());
    const resolved = new Map;
    let busySessions = busyIds();
    for (;; ) {
      const unknown = busySessions.filter((id) => !resolved.has(id));
      if (unknown.length === 0)
        break;
      await Promise.all(unknown.map(async (id) => {
        resolved.set(id, await parentOf(id));
      }));
      busySessions = busyIds();
    }
    const roots = new Set(busySessions.filter((id) => resolved.get(id) === null));
    const busy = roots.size + reservations.outstanding(roots);
    return { total, busy, free: Math.max(0, total - busy) };
  };
  const read = async () => ({
    v: 1,
    serverId: await dependencies.readServerId() ?? "",
    name: dependencies.readName(),
    version: dependencies.version,
    platform: dependencies.platform,
    capabilities: [...NODE_CAPABILITIES],
    slots: await readSlots(),
    models: await dependencies.readModels().catch(() => []),
    satellite: dependencies.readSatellite?.() ?? [],
    agentsOff: await dependencies.readAgentsOff?.() ?? []
  });
  return { read, readSlots, reserveSlot: () => reservations.reserve(readSlots) };
}
