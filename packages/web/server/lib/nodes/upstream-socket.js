import WebSocket from "ws";
import { NodeError } from "./errors.js";
const OPEN_TIMEOUT_MS = 15000;
const NORMAL_CLOSE = 1000;
const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);
const RELAY_HIGH_WATER_BYTES = 1024 * 1024;
const SEND_STALL_MS = 30000;
const MAX_QUEUED_BYTES = 8 * 1024 * 1024;
const DRAIN_POLL_MS = 20;
const sendableCloseCode = (code) => code >= 1000 && code <= 1014 && !RESERVED_CLOSE_CODES.has(code) || code >= 3000 && code <= 4999 ? code : NORMAL_CLOSE;
const asMessage = (data, binary) => {
  const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
  return binary ? { data: bytes, binary } : { data: bytes.toString("utf8"), binary };
};
const sizeOf = (message) => Buffer.isBuffer(message.data) ? message.data.length : Buffer.byteLength(message.data);
const createInbox = () => {
  const early = [];
  let listener = null;
  const closeListeners = new Set;
  let closed = null;
  return {
    message(message) {
      if (listener)
        listener(message);
      else
        early.push(message);
    },
    close(code, reason) {
      if (closed)
        return;
      closed = { code, reason };
      for (const each of closeListeners)
        each(code, reason);
    },
    onMessage(next) {
      listener = next;
      for (const message of early.splice(0))
        next(message);
    },
    onClose(next) {
      closeListeners.add(next);
      if (closed)
        next(closed.code, closed.reason);
    }
  };
};
export const openWsUpstream = ({ url, protocols, headers, createConnection, lookup }) => new Promise((resolve, reject) => {
  const options = { headers, handshakeTimeout: OPEN_TIMEOUT_MS, perMessageDeflate: false, followRedirects: false };
  if (createConnection)
    options.createConnection = createConnection;
  if (lookup)
    options.lookup = lookup;
  const ws = new WebSocket(url, protocols, options);
  const inbox = createInbox();
  ws.on("message", (data, binary) => inbox.message(asMessage(data, binary)));
  ws.on("close", (code, reason) => inbox.close(code, reason.toString("utf8")));
  const failed = (error) => reject(new NodeError("node_unreachable", `The machine refused the socket: ${error.message}`));
  ws.once("unexpected-response", (_request, response) => {
    response.resume();
    reject(new NodeError("node_socket_refused", `The machine refused the socket with status ${response.statusCode ?? 0}`, { status: response.statusCode ?? 502 }));
    ws.terminate();
  });
  ws.once("error", failed);
  ws.once("open", () => {
    ws.off("error", failed);
    ws.on("error", () => {
      return;
    });
    resolve({
      get protocol() {
        return ws.protocol;
      },
      send: (message) => new Promise((done, fail) => {
        if (ws.readyState !== WebSocket.OPEN) {
          fail(new Error("The machine's socket is closed"));
          return;
        }
        ws.send(message.data, { binary: message.binary }, (error) => error ? fail(error) : done());
      }),
      close: (code, reason) => ws.close(sendableCloseCode(code), reason),
      terminate: () => ws.terminate(),
      onMessage: inbox.onMessage,
      onClose: inbox.onClose,
      pause: () => ws.pause(),
      resume: () => ws.resume()
    });
  });
});
const relayMessage = (data) => data instanceof ArrayBuffer ? { data: Buffer.from(new Uint8Array(data)), binary: true } : { data, binary: false };
const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms).unref?.();
});
const RELAY_OPEN = 1;
const drained = async (socket, highWater, stallMs) => {
  const deadline = Date.now() + stallMs;
  while (socket.bufferedAmount > highWater) {
    if (socket.readyState !== RELAY_OPEN)
      throw new Error("The relay socket is closed");
    if (Date.now() >= deadline)
      throw new Error("The relay tunnel stopped taking data");
    await sleep(DRAIN_POLL_MS);
  }
};
export const openRelayUpstream = (open, { highWater = RELAY_HIGH_WATER_BYTES, stallMs = SEND_STALL_MS } = {}) => new Promise((resolve, reject) => {
  const socket = open();
  const inbox = createInbox();
  let opened = false;
  socket.onmessage = (event) => inbox.message(relayMessage(event.data));
  socket.onerror = () => {
    return;
  };
  socket.onclose = (event) => {
    if (!opened) {
      reject(new NodeError("node_socket_refused", `The machine refused the socket through the relay (${event.code})`, { status: 502 }));
      return;
    }
    inbox.close(event.code, event.reason);
  };
  socket.onopen = () => {
    opened = true;
    resolve({
      get protocol() {
        return socket.protocol;
      },
      send: async (message) => {
        socket.send(message.data);
        await drained(socket, highWater, stallMs);
      },
      close: (code, reason) => socket.close(sendableCloseCode(code), reason),
      terminate: () => socket.abort("The hub dropped the socket"),
      onMessage: inbox.onMessage,
      onClose: inbox.onClose,
      pause: () => {
        return;
      },
      resume: () => {
        return;
      }
    });
  };
});
export const joinSockets = (client, upstream, { maxQueuedBytes = MAX_QUEUED_BYTES, highWaterBytes = Math.min(RELAY_HIGH_WATER_BYTES, maxQueuedBytes), stallMs = SEND_STALL_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) => {
  const arm = (callback) => {
    const timer = setTimer(callback, stallMs);
    timer.unref?.();
    return timer;
  };
  const disarm = (timer) => {
    if (timer !== null)
      clearTimer(timer);
    return null;
  };
  const endpointOf = (side, socket) => ({
    side,
    state: "open",
    paused: false,
    deadline: null,
    failure: null,
    close: (code, reason) => socket.close(code, reason),
    terminate: () => socket.terminate(),
    pause() {
      if (this.paused || this.state === "closed")
        return;
      this.paused = true;
      socket.pause();
    },
    resume() {
      if (!this.paused || this.state === "closed")
        return;
      this.paused = false;
      socket.resume();
    }
  });
  const clientEnd = endpointOf("client", client);
  const machineEnd = endpointOf("machine", upstream);
  const directionOf = (from, to, deliver) => ({
    from,
    to,
    state: "open",
    queue: [],
    queuedBytes: 0,
    pumping: false,
    stall: null,
    ending: null,
    deliver
  });
  const toMachine = directionOf(clientEnd, machineEnd, (message) => upstream.send(message));
  const toClient = directionOf(machineEnd, clientEnd, (message) => new Promise((done, fail) => {
    client.send(message.data, { binary: message.binary }, (error) => error ? fail(error) : done());
  }));
  const toward = (endpoint) => endpoint === machineEnd ? toMachine : toClient;
  const from = (endpoint) => endpoint === machineEnd ? toClient : toMachine;
  const isStopped = (direction) => direction.state === "closed";
  const stop = (direction) => {
    if (direction.state === "closed")
      return;
    direction.state = "closed";
    direction.queue = [];
    direction.queuedBytes = 0;
    direction.stall = disarm(direction.stall);
    direction.from.resume();
  };
  const ended = (endpoint, code, reason) => {
    if (endpoint.state === "closed")
      return;
    endpoint.state = "closed";
    endpoint.deadline = disarm(endpoint.deadline);
    stop(toward(endpoint));
    drain(from(endpoint), endpoint.failure ?? { code, reason });
  };
  const drop = (endpoint, failure) => {
    if (endpoint.state === "closed")
      return;
    endpoint.failure ??= failure;
    endpoint.deadline = disarm(endpoint.deadline);
    endpoint.terminate();
    ended(endpoint, failure.code, failure.reason);
  };
  const requestClose = (endpoint, { code, reason }) => {
    if (endpoint.state !== "open")
      return;
    endpoint.state = "closing";
    endpoint.resume();
    endpoint.close(sendableCloseCode(code), reason);
    if (endpoint.state === "closing")
      endpoint.deadline = arm(() => drop(endpoint, { code: 1011, reason: `The ${endpoint.side} did not finish closing` }));
  };
  const finish = (direction) => {
    const ending = direction.ending ?? { code: NORMAL_CLOSE, reason: "" };
    stop(direction);
    requestClose(direction.to, ending);
  };
  const drain = (direction, ending) => {
    if (direction.state !== "open")
      return;
    direction.state = "draining";
    direction.ending = ending;
    if (!direction.pumping)
      finish(direction);
  };
  const pump = async (direction) => {
    if (direction.pumping)
      return;
    direction.pumping = true;
    while (direction.state !== "closed" && direction.queue.length > 0) {
      const [message] = direction.queue;
      if (message === undefined)
        break;
      direction.stall = arm(() => drop(direction.to, { code: 1011, reason: `The ${direction.to.side} stopped taking messages` }));
      const delivered = await direction.deliver(message).then(() => true, () => false);
      direction.stall = disarm(direction.stall);
      if (isStopped(direction))
        break;
      if (!delivered) {
        stop(direction);
        requestClose(direction.to, { code: 1011, reason: `The ${direction.to.side} stopped taking messages` });
        break;
      }
      direction.queue.shift();
      direction.queuedBytes -= sizeOf(message);
    }
    direction.pumping = false;
    if (isStopped(direction))
      return;
    direction.from.resume();
    if (direction.state === "draining")
      finish(direction);
  };
  const push = (direction, message) => {
    if (direction.state !== "open")
      return;
    direction.queuedBytes += sizeOf(message);
    if (direction.queuedBytes > maxQueuedBytes) {
      drop(direction.to, { code: 1011, reason: `The ${direction.to.side} fell too far behind` });
      return;
    }
    direction.queue.push(message);
    if (direction.queuedBytes >= highWaterBytes)
      direction.from.pause();
    pump(direction);
  };
  client.on("message", (data, binary) => push(toMachine, asMessage(data, binary)));
  upstream.onMessage((message) => push(toClient, message));
  client.once("close", (code, reason) => ended(clientEnd, code, reason.toString("utf8")));
  upstream.onClose((code, reason) => ended(machineEnd, code, reason));
  return {
    state: () => ({
      endpoints: { client: clientEnd.state, machine: machineEnd.state },
      directions: { toMachine: toMachine.state, toClient: toClient.state }
    })
  };
};
