import { addAbortSignal, Readable } from "node:stream";
import { z } from "zod";
import { isEnterpriseMode } from "../../enterprise-mode.js";
import { pinnedRelayUrl } from "../../relay/service.js";
import { RelayClientCloseCode, createRelayTunnelClient } from "../../relay/tunnel-client.js";
import { openRelayWire } from "../../relay/relay-wire.js";
import { NodeError, failureMessage } from "../errors.js";
import { nodeRequestSignal } from "../transport.js";
import { openRelayUpstream } from "../upstream-socket.js";
const IDLE_RETIRE_MS = 5 * 60000;
const TERMINAL_HOLD_MS = 60000;
const URL_TOKEN_PATH = "/auth/url-token";
const urlTokenSchema = z.object({ token: z.string().min(1) });
const HOP_HEADERS = new Set(["host", "connection", "keep-alive", "content-length", "transfer-encoding", "upgrade"]);
const sameEndpoint = (a, b) => {
  try {
    return new URL(a).toString() === new URL(b).toString();
  } catch {
    return false;
  }
};
const relayAllowedByPolicy = (relayUrl) => {
  if (!isEnterpriseMode())
    return true;
  const pin = pinnedRelayUrl();
  return pin !== null && sameEndpoint(pin, relayUrl);
};
const refusedByPolicy = () => new NodeError("relay_not_allowed", "The administrator allows the relay only on the organization's own relay");
const keyOf = (route) => JSON.stringify([route.relayUrl, route.serverId, route.hostEncPubJwk.x, route.hostEncPubJwk.y]);
const flatHeaders = (headers) => {
  const flat = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_HEADERS.has(lower))
      continue;
    flat[lower] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return flat;
};
const incomingHeaders = (headers) => {
  const incoming = {};
  headers.forEach((value, name) => {
    if (name !== "set-cookie")
      incoming[name] = value;
  });
  const cookies = headers.getSetCookie();
  if (cookies.length > 0)
    incoming["set-cookie"] = cookies;
  return incoming;
};
async function* bytesOf(readable) {
  for await (const chunk of readable)
    yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}
const requestBody = (body) => {
  if (body === null || body === undefined)
    return null;
  if (Buffer.isBuffer(body))
    return body;
  return bytesOf(body);
};
const describeFailure = (error, status) => {
  if (status.closeCode === RelayClientCloseCode.LimitExceeded)
    return new NodeError("node_unreachable", "The relay refused more connections to this machine for now", { relayCloseCode: status.closeCode });
  return new NodeError("node_unreachable", `The machine could not be reached through the relay: ${failureMessage(error)}`, { relayCloseCode: status.closeCode ?? null });
};
export function createRelayTunnels({ appVersion, platform, idleMs = IDLE_RETIRE_MS, terminalHoldMs = TERMINAL_HOLD_MS, now = Date.now, createClient = createRelayTunnelClient, allowsRelay = relayAllowedByPolicy, beforeDial = async () => {
  return;
} }) {
  const tunnels = new Map;
  let closed = false;
  const retire = (tunnel) => {
    if (tunnels.get(tunnel.key) !== tunnel)
      return;
    tunnels.delete(tunnel.key);
    if (tunnel.idleTimer)
      clearTimeout(tunnel.idleTimer);
    tunnel.client.close();
  };
  const retireRoute = (route) => {
    const tunnel = tunnels.get(keyOf(route));
    if (tunnel)
      retire(tunnel);
  };
  const tunnelFor = (route) => {
    const key = keyOf(route);
    const existing = tunnels.get(key);
    if (existing)
      return existing;
    const createWireSocket = (url) => {
      if (!allowsRelay(route.relayUrl))
        throw refusedByPolicy();
      return openRelayWire(url);
    };
    const client = createClient({ relayUrl: route.relayUrl, serverId: route.serverId, hostEncPubJwk: route.hostEncPubJwk, appVersion, platform, createWireSocket });
    const tunnel = { key, client, users: 0, idleTimer: null, parkedAt: null };
    client.subscribeStatus((status) => {
      if (status.terminal)
        tunnel.parkedAt ??= now();
      else if (status.state === "connected")
        tunnel.parkedAt = null;
    });
    tunnels.set(key, tunnel);
    return tunnel;
  };
  const acquire = (route) => {
    if (closed)
      throw new NodeError("node_unreachable", "The hub is shutting down");
    if (!allowsRelay(route.relayUrl)) {
      retireRoute(route);
      throw refusedByPolicy();
    }
    const tunnel = tunnelFor(route);
    if (tunnel.parkedAt !== null && now() - tunnel.parkedAt >= terminalHoldMs) {
      tunnel.parkedAt = null;
      tunnel.client.retry();
    }
    tunnel.users += 1;
    if (tunnel.idleTimer)
      clearTimeout(tunnel.idleTimer);
    tunnel.idleTimer = null;
    let released = false;
    const release = () => {
      if (released)
        return;
      released = true;
      tunnel.users -= 1;
      if (tunnel.users > 0 || tunnels.get(tunnel.key) !== tunnel)
        return;
      tunnel.idleTimer = setTimeout(() => retire(tunnel), idleMs);
      tunnel.idleTimer.unref?.();
    };
    return { client: tunnel.client, release };
  };
  const dialIfNew = async (route) => {
    if (!tunnels.has(keyOf(route)))
      await beforeDial(route).catch(() => {
        return;
      });
  };
  const request = (route) => async ({ method = "GET", path, headers = {}, body = null, timeoutMs, signal: parentSignal }) => {
    const signal = nodeRequestSignal(timeoutMs, parentSignal);
    signal?.throwIfAborted();
    await dialIfNew(route);
    const { client, release } = acquire(route);
    try {
      const response = await client.fetch(path, { method, headers: flatHeaders(headers), body: requestBody(body), signal: signal ?? null });
      const answerBody = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
      answerBody.once("close", release);
      if (signal)
        addAbortSignal(signal, answerBody);
      return { status: response.status, headers: incomingHeaders(response.headers), body: answerBody };
    } catch (error) {
      release();
      if (signal?.aborted)
        throw new NodeError("node_unreachable", "The machine did not answer in time through the relay");
      if (error instanceof NodeError)
        throw error;
      throw describeFailure(error, client.getStatus());
    }
  };
  const urlTokenOf = async (client, headers) => {
    const answer = await client.fetch(URL_TOKEN_PATH, { method: "POST", headers: { ...flatHeaders(headers), "content-type": "application/json" }, body: "{}" });
    if (!answer.ok) {
      await answer.body?.cancel();
      return null;
    }
    return urlTokenSchema.safeParse(await answer.json().catch(() => null)).data?.token ?? null;
  };
  const openSocket = (route) => async (target) => {
    await dialIfNew(route);
    const { client, release } = acquire(route);
    try {
      const token = await urlTokenOf(client, target.headers);
      const separator = target.pathWithQuery.includes("?") ? "&" : "?";
      const path = token === null ? target.pathWithQuery : `${target.pathWithQuery}${separator}oc_url_token=${encodeURIComponent(token)}`;
      const socket = await openRelayUpstream(() => client.openWebSocket(path, target.protocols));
      socket.onClose(release);
      return socket;
    } catch (error) {
      release();
      if (error instanceof NodeError)
        throw error;
      throw describeFailure(error, client.getStatus());
    }
  };
  const connection = (route) => ({
    host: new URL(route.relayUrl).host,
    request: request(route),
    openSocket: openSocket(route),
    close: () => {
      return;
    }
  });
  const wake = (route) => {
    const tunnel = tunnels.get(keyOf(route));
    if (!tunnel || tunnel.parkedAt === null)
      return;
    tunnel.parkedAt = null;
    tunnel.client.retry();
  };
  const close = () => {
    closed = true;
    for (const tunnel of [...tunnels.values()])
      retire(tunnel);
  };
  const allows = (route) => allowsRelay(route.relayUrl);
  return { connection, wake, retire: retireRoute, allows, close };
}
