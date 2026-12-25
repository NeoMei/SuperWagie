import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { openCommandStream } from "../spaces/run-command.js";
import { NodeError, failureCode, failureMessage } from "./errors.js";
import { openWsUpstream } from "./upstream-socket.js";
const MAX_SOCKETS_PER_NODE = 8;
const FREE_SOCKET_TIMEOUT_MS = 4000;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const SSH_CONNECT_TIMEOUT_SECONDS = 10;
const socketHeaders = (target, origin) => target.sendOrigin ? { ...target.headers, origin } : target.headers;
const SSH_DESTINATION = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/;
const parseSshDestination = (destination) => {
  const match = SSH_DESTINATION.exec(destination.trim());
  if (!match?.[2] || match[2].startsWith("-"))
    return null;
  const port = match[3] === undefined ? null : Number(match[3]);
  if (port !== null && (port < 1 || port > 65535))
    return null;
  return { user: match[1] ?? null, host: match[2].replace(/^\[|\]$/g, ""), port };
};
const SOCKET_PATH_BYTES = 100;
const CONTROL_HASH_CHARACTERS = 40;
const usableControlDirectory = (directory) => {
  if (!directory || process.platform === "win32")
    return null;
  if (Buffer.byteLength(path.join(directory, "x".repeat(CONTROL_HASH_CHARACTERS))) > SOCKET_PATH_BYTES)
    return null;
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 448 });
    return directory;
  } catch {
    return null;
  }
};
export const sshArgs = (destination, controlDirectory, options, remoteCommand) => {
  const parsed = parseSshDestination(destination);
  if (!parsed)
    throw new NodeError("invalid_destination", "Use user@host or host, with an optional :port");
  const directory = usableControlDirectory(controlDirectory);
  const control = directory ? ["-o", "ControlMaster=auto", "-o", `ControlPath=${path.join(directory, "%C")}`, "-o", "ControlPersist=60"] : [];
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    `ConnectTimeout=${SSH_CONNECT_TIMEOUT_SECONDS}`,
    "-o",
    "ServerAliveInterval=15",
    ...control,
    ...parsed.user ? ["-l", parsed.user] : [],
    ...parsed.port ? ["-p", String(parsed.port)] : [],
    ...options,
    "--",
    parsed.host,
    ...remoteCommand === null ? [] : [remoteCommand]
  ];
};
export const isPrivateAddress = (address) => {
  if (net.isIPv4(address)) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return a === 127 || a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254;
  }
  const lower = address.toLowerCase();
  return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:") || lower.startsWith("::ffff:127.");
};
const privateOnlyLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }
    if (addresses.length === 0 || !addresses.every((entry) => isPrivateAddress(entry.address))) {
      callback(new NodeError("https_required", "Over plain http the hub talks only to an address on your own network"), []);
      return;
    }
    if (options.all)
      callback(null, addresses);
    else
      callback(null, addresses[0]?.address ?? "", addresses[0]?.family);
  });
};
const agentRequest = ({ agent, host, hostname, port, secure, privateOnly, routeHeaders = {} }) => ({ method = "GET", path: requestPath, headers = {}, body = null, timeoutMs, signal }) => new Promise((resolve, reject) => {
  const transport = secure ? https : http;
  const requestHeaders = { ...routeHeaders, ...headers, host, "accept-encoding": "identity" };
  if (Buffer.isBuffer(body))
    requestHeaders["content-length"] = String(body.length);
  const options = { agent, hostname, port, method, path: requestPath, headers: requestHeaders, signal: nodeRequestSignal(timeoutMs, signal) };
  if (privateOnly)
    options.lookup = privateOnlyLookup;
  const request = transport.request(options, (response) => {
    resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response });
  });
  request.setTimeout(0);
  request.on("error", (error) => reject(error instanceof NodeError ? error : new NodeError("node_unreachable", `The machine could not be reached: ${failureMessage(error)}`, { cause: failureCode(error) })));
  if (body instanceof Readable) {
    body.pipe(request);
    body.on("error", (error) => request.destroy(error));
  } else {
    request.end(body ?? undefined);
  }
});
export const nodeRequestSignal = (timeoutMs, signal) => {
  if (!timeoutMs || timeoutMs < 0)
    return signal;
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
};
const directConnection = ({ url, headers: routeHeaders = {} }) => {
  const parsed = new URL(url);
  const secure = parsed.protocol === "https:";
  const Agent = secure ? https.Agent : http.Agent;
  const literal = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!secure && net.isIP(literal) && !isPrivateAddress(literal))
    throw new NodeError("https_required", "Over plain http the hub talks only to an address on your own network");
  const agent = new Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_NODE, timeout: FREE_SOCKET_TIMEOUT_MS });
  const port = parsed.port ? Number(parsed.port) : secure ? 443 : 80;
  const origin = `${parsed.protocol}//${parsed.host}`;
  const openSocket = (target) => openWsUpstream({
    url: `${secure ? "wss" : "ws"}://${parsed.host}${target.pathWithQuery}`,
    protocols: target.protocols,
    headers: { ...routeHeaders, ...socketHeaders(target, origin) },
    lookup: secure ? undefined : privateOnlyLookup
  });
  return { host: parsed.host, request: agentRequest({ agent, host: parsed.host, hostname: literal, port, secure, privateOnly: !secure, routeHeaders }), openSocket, close: () => agent.destroy() };
};
const forwardConnection = (route, open) => {
  const portOf = async () => {
    const port = open ? await open(route.hostId) : null;
    if (port === null)
      throw new NodeError("ssh_not_connected", "Connect this machine over SSH in the desktop app to see its sessions here");
    return port;
  };
  const agent = new http.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_NODE, timeout: FREE_SOCKET_TIMEOUT_MS });
  Object.assign(agent, {
    createConnection(_options, callback) {
      portOf().then((port) => callback(null, net.connect(port, "127.0.0.1")), (error) => callback(error));
    }
  });
  const host = "openchamber-ssh-forward";
  const openSocket = async (target) => {
    const port = await portOf();
    return openWsUpstream({ url: `ws://127.0.0.1:${port}${target.pathWithQuery}`, protocols: target.protocols, headers: socketHeaders(target, `http://127.0.0.1:${port}`) });
  };
  const request = agentRequest({ agent, host: "127.0.0.1", hostname: "127.0.0.1", port: 0, secure: false, privateOnly: false });
  return { host, request, openSocket, close: () => agent.destroy() };
};
const sshConnection = (route, controlDirectory) => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_NODE, timeout: FREE_SOCKET_TIMEOUT_MS });
  const args = sshArgs(route.destination, controlDirectory, ["-W", `127.0.0.1:${route.port}`], null);
  Object.assign(agent, {
    createConnection(_options, callback) {
      try {
        callback(null, openCommandStream("ssh", args));
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
  const host = `127.0.0.1:${route.port}`;
  const openSocket = (target) => openWsUpstream({
    url: `ws://${host}${target.pathWithQuery}`,
    protocols: target.protocols,
    headers: socketHeaders(target, `http://${host}`),
    createConnection: () => openCommandStream("ssh", args)
  });
  return { host, request: agentRequest({ agent, host, hostname: "127.0.0.1", port: route.port, secure: false, privateOnly: false }), openSocket, close: () => agent.destroy() };
};
export const openRouteConnection = (route, context) => {
  switch (route.kind) {
    case "direct":
      return directConnection(route);
    case "ssh":
      return sshConnection(route, context.controlDirectory);
    case "forward":
      return forwardConnection(route, context.forward ?? null);
    case "relay":
      return context.relay.connection(route);
  }
};
export const readAnswerBytes = async (body, limit = MAX_ANSWER_BYTES) => {
  const chunks = [];
  let received = 0;
  for await (const chunk of body) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += bytes.length;
    if (received > limit)
      throw new NodeError("node_answer_too_large", "The machine sent more than the hub reads");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
};
export const readAnswerText = async (body, limit = MAX_ANSWER_BYTES) => (await readAnswerBytes(body, limit)).toString("utf8");
export const sendToNode = async (connection, { method = "GET", path: requestPath, headers = {}, body = null, timeoutMs, signal }) => {
  const payload = body === null ? null : Buffer.from(body, "utf8");
  const requestHeaders = { ...headers };
  if (payload)
    requestHeaders["content-type"] = "application/json";
  const answer = await connection.request({ method, path: requestPath, headers: requestHeaders, body: payload, timeoutMs, signal });
  return { status: answer.status, headers: answer.headers, text: await readAnswerText(answer.body) };
};
export const parseJsonAnswer = (answer, schema) => {
  try {
    const parsed = schema.safeParse(JSON.parse(answer.text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
