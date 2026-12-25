import { z } from "zod";
import { createNodeEnrollment, readRelayCandidate, revokeOnNode } from "./enroll.js";
import { NodeError, failureCode, failureMessage, isRouteRefusal } from "./errors.js";
import { isHubLinked, mergeRoutes } from "./registry.js";
import { absorbWindows } from "./windows.js";
import { chooseRoute } from "./route-choice.js";
import { INSECURE_FILE_ROUTE, routeCarriesSecrets } from "./route-privacy.js";
import { classifyNodeRoute, isClassifierWrite, isMachineProviderSetup, isMachineSignInRoute, isPluginContentWrite } from "./policy.js";
import { bindingsOf, satelliteStatusSchema, satelliteViewsOf } from "./satellites.js";
import { createRelayTunnels } from "./routes/relay.js";
import { nodeRequestSignal, openRouteConnection, parseJsonAnswer, sendToNode } from "./transport.js";
const PROBE_TIMEOUT_MS = 5000;
const RELAY_PROBE_TIMEOUT_MS = 15000;
export const NODE_SESSION_READ_TIMEOUT_MS = 30000;
const ROUTE_DEADLINE_MS = NODE_SESSION_READ_TIMEOUT_MS - PROBE_TIMEOUT_MS;
const RELAY_RECHECK_MS = 5 * 60000;
const PROJECTS_TIMEOUT_MS = 15000;
const ONLINE_INTERVAL_MS = 1e4;
const HEALTH_INTERVAL_MS = 60000;
const WANT_HOLD_MS = 5 * 60000;
const KNOWN_TTL_MS = 2000;
const RETRY_BASE_MS = 15000;
const RETRY_CAP_MS = 5 * 60000;
const PROJECTS_MAX_AGE_MS = 60000;
const DEMAND_COOLDOWN_MS = 2000;
const healthSchema = z.object({ serverId: z.string().optional() }).passthrough();
const slotsSchema = z.object({ total: z.number(), busy: z.number(), free: z.number() });
const statusSchema = z.object({
  v: z.literal(1),
  serverId: z.string(),
  name: z.string(),
  version: z.string(),
  platform: z.string(),
  capabilities: z.array(z.string()),
  slots: slotsSchema,
  models: z.array(z.string()).optional().catch(undefined),
  satellite: z.array(satelliteStatusSchema).optional().catch(undefined),
  agentsOff: z.array(z.string()).optional().catch(undefined)
});
const projectSchema = z.object({
  projectId: z.string().optional(),
  directory: z.string(),
  name: z.string(),
  icon: z.string().optional(),
  color: z.string().optional(),
  identity: z.string().nullable(),
  identityUnread: z.boolean().optional(),
  prefix: z.string().optional(),
  worktreesUnread: z.boolean().optional(),
  defaultBranch: z.string().nullable(),
  worktrees: z.array(z.object({ directory: z.string(), branch: z.string().nullable(), title: z.string().optional(), pinnedAt: z.number().optional(), pinList: z.string().optional() }))
});
const sidebarSchema = z.object({ sections: z.array(z.unknown()), hiddenSections: z.array(z.string()) });
const projectsSchema = z.object({ projects: z.array(projectSchema), sidebar: sidebarSchema.optional().catch(undefined) });
const routeLabel = (route) => {
  switch (route.kind) {
    case "direct":
      return new URL(route.url).host;
    case "ssh":
      return `${route.destination} → 127.0.0.1:${route.port}`;
    case "forward":
      return "SSH";
    case "relay":
      return `relay ${new URL(route.relayUrl).host}`;
  }
};
const isRelay = (route) => route.kind === "relay";
export const publicKind = (kind) => kind === "forward" ? "ssh" : kind;
const nodeTimedOut = () => new NodeError("node_unreachable", "The machine did not answer in time");
const withinDeadline = async (signal, work) => {
  if (signal.aborted)
    throw nodeTimedOut();
  let abort = () => {};
  const expiry = new Promise((_, reject) => {
    abort = () => reject(nodeTimedOut());
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work(), expiry]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
};
export function createNodesHost({ registry, hubIdentity, controlDirectory, installSpec, relayClient, relay: givenRelay, forward = null, headstart, now = Date.now, logger = console, isBlocked, satelliteView = (node, status) => satelliteViewsOf(bindingsOf(node), status) }) {
  const states = new Map;
  const listeners = new Set;
  let known = { nodes: [], readAt: -1 / 0 };
  let knownRead = null;
  const invalidateKnown = () => {
    known = { nodes: known.nodes, readAt: -1 / 0 };
    knownRead = null;
  };
  const changed = (nodeId, reread = false) => {
    for (const listener of listeners)
      listener(nodeId, reread);
  };
  const readKnown = async () => {
    if (now() - known.readAt < KNOWN_TTL_MS)
      return known.nodes;
    if (!knownRead) {
      const previous = known;
      const read = registry.list().then((nodes) => {
        if (known !== previous)
          return readKnown();
        known = { nodes, readAt: now() };
        return nodes;
      }).finally(() => {
        if (knownRead === read)
          knownRead = null;
      });
      knownRead = read;
    }
    return knownRead;
  };
  const relay = givenRelay ?? createRelayTunnels(relayClient);
  const context = { controlDirectory, relay, forward };
  const linkFailures = new Map;
  const enrollment = createNodeEnrollment({ hubIdentity, context, installSpec });
  let closed = false;
  let changes = Promise.resolve();
  const oneChangeAtATime = (work) => {
    const run = changes.then(work, work);
    changes = run.catch(() => {
      return;
    });
    return run;
  };
  const stateOf = (nodeId) => {
    let state = states.get(nodeId);
    if (!state) {
      state = { reach: "checking", route: null, routeKey: null, status: null, projects: null, sidebar: null, projectsReadAt: -1 / 0, readingProjects: null, error: null, errorCode: null, failures: 0, checkedAt: null, latencyMs: null, timer: null, probing: null, connections: new Map, controlConnected: false, wantedAt: -1 / 0, demandAt: -1 / 0, retryAt: -1 / 0, demandRelay: false };
      states.set(nodeId, state);
    }
    return state;
  };
  const connectionFor = (state, route) => {
    const key = JSON.stringify(route);
    const existing = state.connections.get(key);
    if (existing)
      return existing;
    const value = openRouteConnection(route, context);
    state.connections.set(key, value);
    return value;
  };
  const dropStaleConnections = (state, routes) => {
    const current = new Set(routes.map((route) => JSON.stringify(route)));
    for (const [key, connection] of state.connections) {
      if (current.has(key))
        continue;
      connection.close();
      state.connections.delete(key);
    }
  };
  const forget = (nodeId, routes = []) => {
    const state = states.get(nodeId);
    for (const route of routes)
      if (route.kind === "relay")
        relay.retire(route);
    if (!state)
      return;
    if (state.timer)
      clearTimeout(state.timer);
    for (const connection of state.connections.values())
      connection.close();
    states.delete(nodeId);
    invalidateKnown();
    changed(nodeId);
  };
  const schedule = (nodeId, delayMs) => {
    const state = states.get(nodeId);
    if (!state || closed)
      return;
    if (state.timer)
      clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      probe(nodeId, false);
    }, delayMs);
    state.timer.unref?.();
  };
  const probeRoute = async (node, state, route, token, signal) => {
    const connection = connectionFor(state, route);
    const timeoutMs = isRelay(route) ? RELAY_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS;
    const health = await sendToNode(connection, { path: "/health", timeoutMs, signal });
    const parsed = health.status === 200 ? parseJsonAnswer(health, healthSchema) : null;
    if (!parsed?.serverId)
      throw new NodeError("node_unreachable", "No OpenChamber answered on this route");
    if (parsed.serverId !== node.serverId)
      throw new NodeError("server_mismatch", "A different OpenChamber answers on this route now");
    if (!isLive(node.id, state) || isBlocked())
      throw new NodeError("node_unreachable", "The machine is unavailable");
    if (!token)
      throw new NodeError("node_refused", "The hub holds no token for this machine");
    const answer = await sendToNode(connection, { path: "/api/openchamber/node/status", headers: { authorization: `Bearer ${token}` }, timeoutMs, signal });
    if (answer.status === 404)
      return { connection, status: null, reach: "needs_update" };
    if (answer.status === 401 || answer.status === 403)
      throw new NodeError("node_refused", "The machine no longer accepts the hub's token; add it again");
    const status = answer.status === 200 ? parseJsonAnswer(answer, statusSchema) : null;
    if (!status)
      throw new NodeError("node_unreachable", `The machine answered its status with ${answer.status}`);
    if (status.serverId !== node.serverId)
      throw new NodeError("server_mismatch", "A different OpenChamber answered the status request");
    return { connection, status, reach: "online" };
  };
  const readProjects = async (connection, token, previous) => {
    const answer = await sendToNode(connection, { path: "/api/openchamber/node/projects", headers: { authorization: `Bearer ${token}` }, timeoutMs: PROJECTS_TIMEOUT_MS });
    const report = answer.status === 200 ? parseJsonAnswer(answer, projectsSchema) : null;
    if (!report)
      return null;
    const projects = report.projects.map((project) => {
      if (!project.worktreesUnread)
        return project;
      const last = previous?.find((entry) => entry.directory === project.directory && entry.projectId === project.projectId);
      return { ...project, worktrees: last?.worktrees ?? [] };
    });
    return { projects, sidebar: report.sidebar };
  };
  const isLive = (nodeId, state) => !closed && states.get(nodeId) === state;
  const probeOnce = async (nodeId, state, demand, verified) => {
    const deadline = AbortSignal.timeout(ROUTE_DEADLINE_MS);
    const node = verified?.node ?? (await registry.list()).find((entry) => entry.id === nodeId);
    if (!isLive(nodeId, state))
      return;
    if (!node || closed) {
      forget(nodeId);
      return;
    }
    if (isBlocked()) {
      schedule(nodeId, RETRY_CAP_MS);
      return;
    }
    dropStaleConnections(state, node.routes);
    const hasNonRelay = node.routes.some((route) => !isRelay(route));
    const wasOnRelay = state.route === "relay";
    let includeRelay = demand || state.demandRelay || state.route !== null && !wasOnRelay;
    if (!includeRelay && !hasNonRelay)
      return;
    const token = verified?.token ?? await registry.tokenOf(nodeId);
    const tryRoute = async (route) => {
      if (!isLive(nodeId, state) || isBlocked())
        throw new NodeError("node_removed", "The machine is unavailable");
      const startedAt = now();
      const result = await probeRoute(node, state, route, token, deadline);
      return { ...result, latencyMs: Math.max(0, now() - startedAt) };
    };
    const choice = verified ? { failures: [], winner: { index: 0, route: verified.route, result: {
      connection: connectionFor(state, verified.route),
      ...verified.status ? { status: verified.status, reach: "online" } : { status: null, reach: "needs_update" }
    } } } : await chooseRoute({
      routes: node.routes,
      includeRelay,
      probe: tryRoute,
      headstart
    });
    if (!choice.winner && !includeRelay && state.demandRelay && node.routes.some(isRelay)) {
      includeRelay = true;
      const fallback = await chooseRoute({ routes: node.routes.filter(isRelay), includeRelay, probe: tryRoute });
      choice.winner = fallback.winner;
      choice.failures.push(...fallback.failures);
    }
    if (!isLive(nodeId, state))
      return;
    const { winner } = choice;
    const before = `${state.reach}:${state.route}`;
    if (winner) {
      const { result } = winner;
      state.reach = result.reach;
      state.route = winner.route.kind;
      state.routeKey = JSON.stringify(winner.route);
      state.status = result.status;
      state.latencyMs = Number.isFinite(result.latencyMs) ? result.latencyMs : null;
      state.error = null;
      state.errorCode = null;
      state.failures = 0;
      state.checkedAt = now();
      if (verified || `${state.reach}:${state.route}` !== before)
        changed(nodeId, true);
      if (!state.readingProjects && result.status && token && now() - state.projectsReadAt >= PROJECTS_MAX_AGE_MS) {
        state.readingProjects = readProjects(result.connection, token, state.projects).then((answer) => {
          if (!answer)
            return;
          const { projects, sidebar = null } = answer;
          if (isLive(nodeId, state) && JSON.stringify([state.projects, state.sidebar]) !== JSON.stringify([projects, sidebar])) {
            state.projects = projects;
            state.sidebar = sidebar;
            changed(nodeId, true);
          }
        }).catch(() => {
          return;
        }).finally(() => {
          state.projectsReadAt = now();
          state.readingProjects = null;
        });
      }
      const last = result.status ? { version: result.status.version, platform: result.status.platform, capabilities: result.status.capabilities } : node.last;
      if (!node.lastSeenAt || now() - Date.parse(node.lastSeenAt) >= HEALTH_INTERVAL_MS || JSON.stringify(node.last) !== JSON.stringify(last)) {
        registry.update(nodeId, (entry) => isLive(nodeId, state) && entry.clientId === node.clientId ? { ...entry, lastSeenAt: new Date(now()).toISOString(), last } : entry, true).catch(() => logger.warn?.(`[nodes] could not save the last status of machine ${nodeId}`));
      }
      if (!isLive(nodeId, state))
        return;
      if (!isRelay(winner.route))
        schedule(nodeId, state.controlConnected ? HEALTH_INTERVAL_MS : ONLINE_INTERVAL_MS);
      else if (hasNonRelay)
        schedule(nodeId, RELAY_RECHECK_MS);
      return;
    }
    if (wasOnRelay && !includeRelay) {
      schedule(nodeId, RELAY_RECHECK_MS);
      return;
    }
    const refusal = choice.failures.find(({ error }) => isRouteRefusal(failureCode(error)));
    const last = refusal ?? choice.failures.at(-1) ?? null;
    state.reach = refusal ? "refused" : "unreachable";
    state.route = null;
    state.routeKey = null;
    state.status = null;
    state.latencyMs = null;
    state.error = last ? last.error.message : null;
    state.errorCode = last ? failureCode(last.error) : null;
    state.failures += 1;
    state.checkedAt = now();
    if (hasNonRelay)
      schedule(nodeId, Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (state.failures - 1)));
    if (`${state.reach}:${state.route}` !== before)
      changed(nodeId, true);
  };
  const probe = (nodeId, demand, verified) => {
    const state = stateOf(nodeId);
    if (demand)
      state.demandRelay = true;
    if (!state.probing) {
      state.probing = Promise.resolve().then(() => probeOnce(nodeId, state, demand, verified)).catch((error) => {
        logger.warn?.(`[nodes] probing machine ${nodeId} failed: ${failureCode(error) ?? "error"}`);
      }).finally(() => {
        state.probing = null;
        state.demandRelay = false;
      });
    }
    return state.probing;
  };
  const view = (node) => {
    const state = states.get(node.id);
    const linkFailure = state?.reach === "refused" ? linkFailures.get(node.id) : undefined;
    const accessRevoked = linkFailure?.code === "account_access_revoked" ? linkFailure : undefined;
    return {
      id: node.id,
      linked: true,
      removal: node.removal ?? null,
      name: node.name,
      serverId: node.serverId,
      source: node.source,
      routes: node.routes.map((route) => ({ kind: publicKind(route.kind), label: routeLabel(route), url: route.kind === "direct" ? route.url : null })),
      auto: node.auto,
      agents: node.agents,
      addedAt: node.addedAt,
      lastSeenAt: node.lastSeenAt,
      last: node.last,
      reach: state?.reach ?? "checking",
      route: state?.route ? publicKind(state.route) : null,
      error: accessRevoked?.message ?? state?.error ?? null,
      errorCode: accessRevoked?.code ?? state?.errorCode ?? null,
      slots: state?.status?.slots ?? null,
      latencyMs: state?.latencyMs ?? null,
      models: state?.status?.models ?? null,
      projects: state?.projects ?? null,
      satellite: satelliteView(node, state?.status?.satellite),
      checkedAt: state?.checkedAt ? new Date(state.checkedAt).toISOString() : null
    };
  };
  const pendingView = (node) => {
    const failure = linkFailures.get(node.id);
    return {
      ...view({ ...node, routes: [] }),
      linked: false,
      reach: node.hubLink === "needs_update" ? "needs_update" : failure ? "unreachable" : "checking",
      error: failure?.message ?? null,
      errorCode: failure?.code ?? null
    };
  };
  const needsLink = (node) => Boolean(node.windows?.length) && (!isHubLinked(node) || states.get(node.id)?.reach === "refused");
  const joinTarget = (machines, node, serverId) => machines.find((entry) => entry.id !== node.id && entry.serverId === serverId && isHubLinked(entry) && states.get(entry.id)?.reach !== "refused");
  const saveEnrollment = async (result, recordId) => {
    const saved = await registry.add(result.enrollment, recordId ? { recordId } : {}).catch((error) => {
      result.connection.close();
      throw error;
    });
    const { node } = saved;
    if (closed) {
      result.connection.close();
      return saved;
    }
    const old = states.get(node.id);
    if (old?.timer)
      clearTimeout(old.timer);
    if (old)
      for (const connection of old.connections.values())
        connection.close();
    states.delete(node.id);
    invalidateKnown();
    const state = stateOf(node.id);
    state.connections.set(JSON.stringify(result.route), result.connection);
    state.wantedAt = now();
    const parsed = statusSchema.safeParse(result.status);
    const verified = parsed.success || result.status === null ? { node, route: result.route, token: result.enrollment.token, status: parsed.data ?? null } : undefined;
    await probe(node.id, true, verified);
    if (state.reach !== "online" || state.routeKey !== JSON.stringify(result.route) || isRelay(result.route) || isBlocked() || !isLive(node.id, state))
      return saved;
    const connection = connectionFor(state, result.route);
    readRelayCandidate(connection, result.enrollment.token, node.serverId).then(async (route) => {
      const fallback = route ?? result.enrollment.routes.find((saved) => saved.kind === "relay");
      if (!fallback || !relay.allows(fallback) || isBlocked() || !isLive(node.id, state))
        return;
      const updated = await registry.update(node.id, (entry) => isLive(node.id, state) && entry.clientId === node.clientId && entry.routes.some((saved) => JSON.stringify(saved) === JSON.stringify(result.route)) ? { ...entry, routes: mergeRoutes([fallback], entry.routes) } : entry);
      if (!updated || updated.clientId !== node.clientId || !updated.routes.some((saved) => JSON.stringify(saved) === JSON.stringify(fallback)) || !isLive(node.id, state) || isBlocked())
        return;
      invalidateKnown();
      await probeRoute(node, state, fallback, result.enrollment.token);
    }).catch(() => {
      return;
    });
    return saved;
  };
  const linkOne = async (node) => {
    if (!needsLink(node))
      return null;
    try {
      const secrets = await registry.windowSecretsOf(node.id);
      const machines = await registry.machines();
      const result = await enrollment.link({ name: node.name, serverId: node.serverId, windows: (node.windows ?? []).map((window) => ({ window, secrets: secrets[window.hostId] })) }, (serverId) => joinTarget(machines, node, serverId) !== undefined);
      if ("joins" in result) {
        const target = joinTarget(machines, node, result.joins);
        if (!target)
          return null;
        await registry.mutate((state) => {
          absorbWindows(state, node.id, target.id);
          return { state, result: undefined };
        });
        linkFailures.delete(node.id);
        invalidateKnown();
        changed(target.id);
        return target;
      }
      const { node: linked } = await saveEnrollment(result, node.id);
      linkFailures.delete(node.id);
      return linked;
    } catch (error) {
      const failure = error instanceof NodeError ? error : new NodeError("node_unreachable", failureMessage(error));
      linkFailures.set(node.id, failure);
      if (failure.code === "needs_update" !== (node.hubLink === "needs_update")) {
        await registry.update(node.id, (entry) => {
          const next = { ...entry };
          delete next.hubLink;
          return failure.code === "needs_update" ? { ...next, hubLink: "needs_update" } : next;
        });
      }
      changed(node.id);
      return null;
    }
  };
  const link = (nodeId = null) => oneChangeAtATime(async () => {
    if (isBlocked())
      throw new NodeError("refused_by_policy", "The administrator turned off other machines");
    const pending = (await registry.machines()).filter((node) => (nodeId === null || node.id === nodeId) && needsLink(node));
    for (const node of pending)
      await linkOne(node);
    for (const node of await registry.list())
      if (states.get(node.id)?.errorCode === "ssh_not_connected")
        probe(node.id, true);
    const hostId = pending[0]?.windows?.[0]?.hostId;
    const found = nodeId === null ? undefined : (await registry.machines()).find((node) => node.id === nodeId || hostId !== undefined && node.windows?.some((window) => window.hostId === hostId));
    return found ? isHubLinked(found) ? view(found) : pendingView(found) : null;
  });
  const start = async () => {
    for (const node of await registry.list())
      probe(node.id, node.routes.every(isRelay));
    if (!isBlocked())
      link().catch((error) => logger.warn?.(`[nodes] linking saved machines failed: ${failureCode(error) ?? "error"}`));
  };
  const needsDemandProbe = (node) => {
    if (!node.routes.some(isRelay))
      return false;
    const state = states.get(node.id);
    if (!state)
      return true;
    if (state.probing || state.route !== null && state.route !== "relay")
      return false;
    return state.checkedAt === null || now() - state.checkedAt >= ONLINE_INTERVAL_MS;
  };
  const list = async () => {
    const machines = await registry.machines();
    const nodes = machines.filter(isHubLinked);
    if (!isBlocked()) {
      for (const node of nodes)
        if (needsDemandProbe(node))
          probe(node.id, true);
    }
    return machines.map((node) => isHubLinked(node) ? view(node) : pendingView(node));
  };
  const add = (request) => oneChangeAtATime(async () => {
    if (isBlocked())
      throw new NodeError("refused_by_policy", "The administrator turned off other machines");
    const enrolled = await enrollment.enroll(request);
    const { node, updated } = await saveEnrollment(enrolled);
    linkFailures.delete(node.id);
    return { node: view(node), updated };
  });
  const retry = async (nodeId) => {
    const node = (await registry.list()).find((entry) => entry.id === nodeId);
    if (!node)
      return null;
    const state = stateOf(nodeId);
    state.projectsReadAt = -1 / 0;
    state.wantedAt = now();
    if (now() - state.retryAt >= DEMAND_COOLDOWN_MS) {
      for (const route of node.routes)
        if (route.kind === "relay")
          relay.wake(route);
    }
    await demandRoute(nodeId, AbortSignal.timeout(ROUTE_DEADLINE_MS), true);
    changed(nodeId, true);
    return view(node);
  };
  const updateKnown = async (nodeId, mutate) => {
    const updated = await registry.update(nodeId, mutate);
    if (updated)
      invalidateKnown();
    return updated;
  };
  const rename = (nodeId, name) => updateKnown(nodeId, (node) => ({ ...node, name: name.trim().slice(0, 80) || node.name }));
  const setAuto = (nodeId, auto) => updateKnown(nodeId, (node) => ({ ...node, auto }));
  const setAgents = (nodeId, agents) => updateKnown(nodeId, (node) => ({ ...node, agents }));
  const extensionChatPermissions = async (nodeId) => (await registry.list()).find((node) => node.id === nodeId)?.extensionChatPermissions ?? {};
  const setExtensionChatPermission = (nodeId, guestId, decision) => registry.update(nodeId, (node) => {
    const permissions = { ...node.extensionChatPermissions };
    if (decision === null)
      delete permissions[guestId];
    else
      permissions[guestId] = decision;
    return { ...node, extensionChatPermissions: permissions };
  });
  const revokeOn = async (node, token) => {
    for (const route of node.routes) {
      const connection = openRouteConnection(route, context);
      try {
        const health = await sendToNode(connection, { path: "/health", timeoutMs: isRelay(route) ? RELAY_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS });
        if (parseJsonAnswer(health, healthSchema)?.serverId !== node.serverId)
          continue;
        if (await revokeOnNode(node, connection, token))
          return true;
      } catch {
        continue;
      } finally {
        connection.close();
      }
    }
    return false;
  };
  const remove = (nodeId, { pendingOnly = false } = {}) => oneChangeAtATime(async () => {
    if (isBlocked())
      throw new NodeError("refused_by_policy", "The administrator turned off other machines");
    const node = (await registry.machines()).find((entry) => entry.id === nodeId);
    if (!node)
      return null;
    if (pendingOnly && (node.removal !== "pending" || node.windows?.length))
      return { removed: false, revoked: false };
    const token = await registry.tokenOf(nodeId);
    const revoked = token && isHubLinked(node) ? await revokeOn(node, token) : !isHubLinked(node);
    if (pendingOnly && !revoked)
      return { removed: false, revoked: false };
    forget(nodeId, node.routes);
    linkFailures.delete(nodeId);
    await registry.remove(nodeId);
    return { removed: true, revoked };
  });
  const close = () => {
    closed = true;
    for (const nodeId of [...states.keys()])
      forget(nodeId);
    relay.close();
  };
  const verifiedRoute = (node, state) => node.routes.find((route) => JSON.stringify(route) === state.routeKey);
  const currentConnection = async (nodeId) => {
    const state = states.get(nodeId);
    const node = (await readKnown()).find((entry) => entry.id === nodeId);
    const route = state && node ? verifiedRoute(node, state) : undefined;
    if (state && node && state.routeKey !== null && !route) {
      state.reach = "checking";
      state.route = null;
      state.routeKey = null;
      state.status = null;
      probe(nodeId, true);
      return null;
    }
    if (!state || !route || state.reach !== "online" && state.reach !== "needs_update")
      return null;
    return { connection: connectionFor(state, route), route };
  };
  const request = (nodeId, { headers = {}, timeoutMs, signal: parentSignal, ...rest }, { requireSecureRoute = false } = {}) => {
    const signal = nodeRequestSignal(timeoutMs, parentSignal);
    const send = async () => {
      let selected = await currentConnection(nodeId);
      if (!selected && !signal?.aborted && !isBlocked() && (await readKnown()).some((node) => node.id === nodeId && states.get(nodeId)?.reach !== "refused")) {
        await demandRoute(nodeId, signal ?? AbortSignal.timeout(ROUTE_DEADLINE_MS));
        selected = await currentConnection(nodeId);
      }
      if (signal?.aborted)
        throw nodeTimedOut();
      if (!selected) {
        const state = states.get(nodeId);
        throw new NodeError(state?.errorCode ?? "node_unreachable", state?.error ?? "The machine cannot be reached right now");
      }
      if (requireSecureRoute && !routeCarriesSecrets(selected.route))
        throw new NodeError("insecure_route", INSECURE_FILE_ROUTE);
      const token = await registry.tokenOf(nodeId);
      if (signal?.aborted)
        throw nodeTimedOut();
      if (!token)
        throw new NodeError("node_refused", "The hub holds no token for this machine");
      if (isBlocked())
        throw new NodeError("enterprise_mode", "The administrator turned off other machines");
      const method = rest.method ?? "GET";
      const pathname = rest.path.split("?")[0] ?? "";
      const mcpWrite = /^(?:POST|PATCH|PUT)$/i.test(method) && /^\/api\/config\/mcp(?:\/|$)/i.test(pathname);
      const pluginWrite = isPluginContentWrite(method, pathname);
      if (!routeCarriesSecrets(selected.route) && (pluginWrite || mcpWrite || isMachineSignInRoute(method, pathname) || isClassifierWrite(method, pathname) || isMachineProviderSetup(method, pathname))) {
        const node = (await readKnown()).find((entry) => entry.id === nodeId);
        const state = states.get(nodeId);
        if (!node || !state)
          throw new NodeError("node_unreachable", "The machine is unavailable");
        const choice = await chooseRoute({
          routes: node.routes.filter(routeCarriesSecrets),
          includeRelay: true,
          headstart,
          probe: (route) => probeRoute(node, state, route, token, signal)
        });
        if (!choice.winner)
          throw new NodeError("insecure_route", "Sign-in needs an HTTPS, SSH or relay connection to this machine.");
        if (signal?.aborted)
          throw nodeTimedOut();
        if (!isLive(nodeId, state) || isBlocked() || !(await readKnown()).find((entry) => entry.id === nodeId)?.routes.some((route) => JSON.stringify(route) === JSON.stringify(choice.winner?.route))) {
          throw new NodeError("node_unreachable", "The machine is unavailable");
        }
        selected = { connection: choice.winner.result.connection, route: choice.winner.route };
      }
      const refusal = classifyNodeRoute(method, pathname);
      if (refusal?.code === "enterprise_mode")
        throw new NodeError("enterprise_mode", refusal.message);
      const answer = await selected.connection.request({ ...rest, signal, headers: { ...headers, authorization: `Bearer ${token}` } });
      if (answer.status === 401)
        probe(nodeId, true);
      return answer;
    };
    return signal ? withinDeadline(signal, send) : send();
  };
  const openSocket = async (nodeId, target) => {
    const selected = await currentConnection(nodeId);
    if (!selected)
      throw new NodeError("node_unreachable", "The machine cannot be reached right now");
    const token = await registry.tokenOf(nodeId);
    if (!token)
      throw new NodeError("node_refused", "The hub holds no token for this machine");
    return selected.connection.openSocket({ ...target, headers: { authorization: `Bearer ${token}` } });
  };
  const hostOf = (nodeId) => {
    const state = states.get(nodeId);
    const node = known.nodes.find((entry) => entry.id === nodeId);
    const route = state && node ? verifiedRoute(node, state) : undefined;
    return route ? connectionFor(stateOf(nodeId), route).host : "node";
  };
  const want = (nodeId) => {
    if (isBlocked())
      return;
    const state = stateOf(nodeId);
    const wasWanted = isWanted(nodeId);
    state.wantedAt = now();
    const node = known.nodes.find((entry) => entry.id === nodeId);
    if (node && needsDemandProbe(node))
      probe(nodeId, true);
    if (!wasWanted)
      changed(nodeId);
  };
  const isWanted = (nodeId) => now() - (states.get(nodeId)?.wantedAt ?? -1 / 0) < WANT_HOLD_MS;
  const setControlConnected = (nodeId, connected) => {
    const state = states.get(nodeId);
    if (!state || state.controlConnected === connected)
      return;
    state.controlConnected = connected;
    if (!connected && state.route !== "relay")
      schedule(nodeId, 0);
  };
  const acceptStatus = (nodeId, value) => {
    const state = states.get(nodeId);
    const parsed = statusSchema.safeParse(value);
    if (!state || !parsed.success || state.reach !== "online")
      return false;
    const node = known.nodes.find((entry) => entry.id === nodeId);
    if (node && parsed.data.serverId !== node.serverId)
      return false;
    state.status = parsed.data;
    state.checkedAt = now();
    return true;
  };
  const projectRereads = new Set;
  const rereadProjects = (nodeId) => {
    const state = states.get(nodeId);
    if (!state || state.reach !== "online" || projectRereads.has(nodeId))
      return;
    projectRereads.add(nodeId);
    Promise.resolve(state.probing).then(() => state.readingProjects).then(() => {
      projectRereads.delete(nodeId);
      if (!isLive(nodeId, state) || state.reach !== "online")
        return;
      state.projectsReadAt = -1 / 0;
      return probe(nodeId, state.route === "relay");
    }).catch(() => projectRereads.delete(nodeId));
  };
  const keepRelayProjectsFresh = (nodeId) => {
    const state = states.get(nodeId);
    if (state?.route === "relay" && isWanted(nodeId) && now() - state.projectsReadAt >= PROJECTS_MAX_AGE_MS)
      rereadProjects(nodeId);
  };
  const liveOf = (nodeId) => {
    const state = states.get(nodeId);
    return { reach: state?.reach ?? "checking", route: state?.route ?? null, status: state?.status ?? null, projects: state?.projects ?? null, sidebar: state?.sidebar ?? null, checkedAt: state?.checkedAt ?? null, latencyMs: state?.latencyMs ?? null };
  };
  const demandRoute = async (nodeId, signal, retry = false) => {
    const state = stateOf(nodeId);
    if (isBlocked() || signal.aborted)
      return;
    if (!state.probing && state.reach === "unreachable" && now() - (retry ? state.retryAt : state.demandAt) < DEMAND_COOLDOWN_MS)
      return;
    state.demandAt = now();
    if (retry)
      state.retryAt = now();
    await withinDeadline(signal, () => probe(nodeId, true));
  };
  const open = async (nodeId) => {
    want(nodeId);
    const state = stateOf(nodeId);
    if (state.reach === "unreachable" || state.reach === "checking")
      await demandRoute(nodeId, AbortSignal.timeout(ROUTE_DEADLINE_MS));
  };
  const demandStatus = async (nodeId, timeoutMs) => {
    const signal = AbortSignal.timeout(timeoutMs);
    await withinDeadline(signal, async () => {
      await demandRoute(nodeId, signal);
      await states.get(nodeId)?.readingProjects;
    }).catch(() => {
      return;
    });
    return signal.aborted ? null : liveOf(nodeId).status;
  };
  const onChange = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    start,
    list,
    add,
    link,
    retry,
    rename,
    setAuto,
    setAgents,
    remove,
    close,
    extensionChatPermissions,
    setExtensionChatPermission,
    known: readKnown,
    isKnown: async (nodeId) => (await readKnown()).some((entry) => entry.id === nodeId),
    reachOf: (nodeId) => states.get(nodeId)?.reach ?? null,
    request,
    openSocket,
    hostOf,
    want,
    open,
    isWanted,
    setControlConnected,
    acceptStatus,
    rereadProjects,
    keepRelayProjectsFresh,
    liveOf,
    demandStatus,
    onChange,
    tokenOf: (nodeId) => registry.tokenOf(nodeId),
    nameOf: async (nodeId) => isBlocked() ? "" : (await readKnown()).find((node) => node.id === nodeId)?.name ?? "",
    isBlocked
  };
}
