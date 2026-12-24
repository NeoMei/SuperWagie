import { WebSocketServer } from "ws";
import { directoryHeaderFailure, requestedDirectories, stripCredentialQuery } from "../upstreams/forwarder.js";
import { DEV_TUNNEL_PATH, refuseUpgrade } from "../upstreams/sockets.js";
import { describeNodeFailure } from "./dispatcher.js";
import { failureCode } from "./errors.js";
import { translateQuery } from "./path-fields.js";
import { isUnderNodesRoot, parseNodeKey } from "./paths.js";
import { NODE_ID } from "./registry.js";
import { joinSockets } from "./upstream-socket.js";
const TERMINAL_SOCKET_PATH = "/api/terminal/ws";
const NODE_SOCKET_PATHS = Object.freeze([TERMINAL_SOCKET_PATH, DEV_TUNNEL_PATH]);
const CLAIMED_SOCKET_PATH = "/api/openchamber/nodes/socket";
const WEBSOCKET_KEY = /^[+/0-9A-Za-z]{22}==$/;
const WEBSOCKET_VERSIONS = new Set(["8", "13"]);
const isWebSocketHandshake = (req) => (req.method ?? "GET").toUpperCase() === "GET" && String(req.headers.upgrade ?? "").toLowerCase() === "websocket" && WEBSOCKET_KEY.test(String(req.headers["sec-websocket-key"] ?? "").trim()) && WEBSOCKET_VERSIONS.has(String(req.headers["sec-websocket-version"] ?? ""));
const protocolsOf = (req) => String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((protocol) => protocol.trim()).filter((protocol) => protocol.length > 0);
export const composeSocketAdmission = (admitTerminal, authorizeOther) => async (req, innerPath) => {
  if (innerPath === TERMINAL_SOCKET_PATH) {
    const admission = await admitTerminal(req);
    return admission.ok ? { bind: admission.bind, release: admission.release } : { failure: { status: admission.status, code: admission.status === 401 ? "unauthorized" : "forbidden", message: admission.reason } };
  }
  const denied = await authorizeOther(req, innerPath);
  return denied ? { failure: denied } : { bind: () => true, release: () => {
    return;
  } };
};
export function createNodeSockets({ isBlocked, blockedMessage, isKnown, reachOf, want, openSocket, authorize, logger = console }) {
  const chosenProtocols = new WeakMap;
  const server = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    handleProtocols: (offered, request) => {
      const chosen = chosenProtocols.get(request);
      return chosen !== undefined && offered.has(chosen) ? chosen : false;
    }
  });
  const upstreams = new Set;
  const refuse = (socket, failure) => refuseUpgrade(socket, failure.status, failure.code, failure.message);
  const connect = async (req, socket, head, nodeId, innerPath, url, requestedUrl) => {
    req.url = requestedUrl;
    const admission = await authorize(req, innerPath);
    if ("failure" in admission)
      return refuse(socket, admission.failure);
    socket.once("close", admission.release);
    if (socket.destroyed)
      admission.release();
    if (!NODE_ID.test(nodeId) || !await isKnown(nodeId))
      return refuse(socket, { status: 404, code: "node_not_found", message: "There is no such machine." });
    await want(nodeId);
    const reach = reachOf(nodeId);
    if (reach !== null && reach !== "online" && reach !== "checking")
      return refuse(socket, { status: 503, code: "node_unreachable", message: "The machine cannot be reached right now." });
    if (!translateQuery(nodeId, url.searchParams))
      return refuse(socket, { status: 400, code: "directory_outside_node", message: "A request to a machine may name directories of that machine only." });
    stripCredentialQuery(url);
    const upstream = await openSocket(nodeId, { pathWithQuery: `${innerPath}${url.search}`, protocols: protocolsOf(req), sendOrigin: innerPath === TERMINAL_SOCKET_PATH });
    if (socket.destroyed) {
      upstream.close(1001, "The client left");
      return;
    }
    if (upstream.protocol)
      chosenProtocols.set(req, upstream.protocol);
    upstreams.add(upstream);
    upstream.onClose(() => upstreams.delete(upstream));
    let joined = false;
    socket.once("close", () => {
      if (!joined)
        upstream.close(1001, "The client left");
    });
    server.handleUpgrade(req, socket, head, (client) => {
      joined = true;
      if (!admission.bind(client)) {
        client.terminate();
        upstream.close(1008, "The sign-in that opened this socket ended");
        return;
      }
      joinSockets(client, upstream);
    });
    return;
  };
  const upgradeHandler = (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const directories = requestedDirectories(req, url);
    const named = directories.filter(isUnderNodesRoot);
    if (named.length === 0)
      return false;
    const requestedUrl = req.url;
    req.url = CLAIMED_SOCKET_PATH;
    socket.on("error", () => {
      return;
    });
    const headerFailure = directoryHeaderFailure(req);
    if (headerFailure) {
      refuse(socket, headerFailure);
      return true;
    }
    if (isBlocked()) {
      refuse(socket, { status: 403, code: "enterprise_mode", message: blockedMessage });
      return true;
    }
    const nodeIds = new Set(named.map((directory) => parseNodeKey(directory)?.nodeId ?? ""));
    const [nodeId = ""] = nodeIds;
    if (nodeIds.size !== 1 || !nodeId || named.length !== directories.length) {
      refuse(socket, { status: 400, code: "directory_outside_node", message: "A request to a machine may name directories of that machine only." });
      return true;
    }
    if (!isWebSocketHandshake(req)) {
      refuse(socket, { status: 400, code: "invalid_websocket_handshake", message: "This is not a WebSocket handshake." });
      return true;
    }
    const innerPath = url.pathname.toLowerCase();
    if (!NODE_SOCKET_PATHS.includes(innerPath)) {
      refuse(socket, { status: 404, code: "node_socket_unknown", message: "No socket of a machine answers at this path." });
      return true;
    }
    queueMicrotask(() => connect(req, socket, head, nodeId, innerPath, url, requestedUrl).catch((error) => {
      const failure = failureCode(error) === "node_socket_refused" ? { status: 502, code: "node_socket_refused", message: "The machine refused the socket." } : describeNodeFailure(error);
      logger.warn?.(`[nodes] socket to machine ${nodeId} failed: ${failure.code}`);
      refuse(socket, failure);
    }));
    return true;
  };
  const close = () => {
    for (const upstream of upstreams)
      upstream.close(1001, "The hub is closing");
    upstreams.clear();
    for (const client of server.clients ?? [])
      client.terminate();
    server.close();
  };
  return { upgradeHandler, close };
}
