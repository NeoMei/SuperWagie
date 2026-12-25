const AUTO_STATUS_MAX_AGE_MS = 1e4;
const AUTO_STATUS_ASK_MS = 5000;
const ROUTE_ORDER = { local: 0, direct: 1, ssh: 2, forward: 2, relay: 3 };
export const refusesAgentsOf = (status, hub) => Boolean(hub && status?.agentsOff?.includes(hub));
const hasModel = (models, model) => model === null || models == null || models.includes(model);
export async function autoCandidates(sources, { identity, model, localName, caller, requiredCapability }) {
  const now = sources.now ?? Date.now;
  const hub = await sources.agentsOf?.();
  const candidates = [];
  const passed = [];
  const judge = async (node) => {
    if (!node.auto)
      return { name: node.name, reason: "excluded from auto machine selection" };
    if (!identity)
      return { name: node.name, reason: "this project has no git origin to find it by" };
    const live = sources.liveOf(node.id);
    const online = live.reach === "online" && live.route !== null;
    if (!online && (live.reach === "refused" || live.reach === "needs_update" || !node.routes.some((route) => route.kind === "relay"))) {
      return { name: node.name, reason: "not reachable now" };
    }
    const fresh = !requiredCapability && live.projects && live.status && live.checkedAt !== null && now() - live.checkedAt < AUTO_STATUS_MAX_AGE_MS ? live.status : null;
    const status = fresh ?? await sources.askStatus(node.id, AUTO_STATUS_ASK_MS).catch(() => null);
    if (!status)
      return { name: node.name, reason: `did not answer within ${AUTO_STATUS_ASK_MS / 1000} seconds` };
    if (refusesAgentsOf(status, hub))
      return { name: node.name, reason: "its owner turned off agents from this computer" };
    if (requiredCapability && !status.capabilities.includes(requiredCapability))
      return { name: node.name, reason: "update SuperWagie on this machine to run Squad tasks" };
    const current = sources.liveOf(node.id);
    if (current.reach !== "online" || current.route === null)
      return { name: node.name, reason: "not reachable now" };
    const folders = (current.projects ?? []).filter((project) => project.identity === identity);
    if (folders.length === 0)
      return { name: node.name, reason: "does not have this project" };
    const satellite = sources.satelliteStateOf?.(node.id, identity) ?? null;
    if (satellite !== null && satellite !== "ready")
      return { name: node.name, reason: "its copy of this project is not ready yet" };
    if (folders.length > 1)
      return { name: node.name, reason: "has this project in several folders" };
    if (!hasModel(status.models, model))
      return { name: node.name, reason: `does not offer ${model}` };
    if (status.slots.free <= 0)
      return { name: node.name, reason: `all ${status.slots.total} slots are taken` };
    const busy = Number.isFinite(status.slots.busy) ? status.slots.busy : Math.max(0, status.slots.total - status.slots.free);
    const latencyMs = Number.isFinite(current.latencyMs) ? current.latencyMs : Number.MAX_SAFE_INTEGER;
    return { kind: "node", node, free: status.slots.free, busy, latencyMs, route: current.route };
  };
  const [local, remote] = await Promise.all([sources.local(), sources.nodes().then((nodes) => Promise.all(nodes.filter((node) => caller === "person" || node.agents).map(judge)))]);
  if (!local.included)
    passed.push({ name: localName, reason: "excluded from auto machine selection in Settings" });
  else if (!hasModel(local.models, model))
    passed.push({ name: localName, reason: `does not offer ${model}` });
  else if (local.free <= 0)
    passed.push({ name: localName, reason: `all ${local.total} slots are taken` });
  else {
    const localBusy = Number.isFinite(local.busy) ? local.busy : Math.max(0, local.total - local.free);
    candidates.push({ kind: "local", free: local.free, busy: localBusy, latencyMs: 0 });
  }
  for (const verdict of remote) {
    if ("kind" in verdict)
      candidates.push(verdict);
    else
      passed.push(verdict);
  }
  const routeRank = (candidate) => ROUTE_ORDER[candidate.kind === "local" ? "local" : candidate.route];
  candidates.sort((left, right) => left.busy - right.busy || left.latencyMs - right.latencyMs || routeRank(left) - routeRank(right));
  return { candidates, passed };
}
export const passedOverText = (passed) => passed.map(({ name, reason }) => `${name}: ${reason}`).join("; ");
