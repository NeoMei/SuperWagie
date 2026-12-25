import { listenTunnel } from "../dev-tunnel/client.js";
import { hasRelayProvenance } from "../relay/provenance.js";
import { isLoopbackHostHeader } from "../security/client-address.js";
import { DEV_TUNNEL_PATH } from "../upstreams/sockets.js";
const PREVIEW_IDLE_MS = 60000;
const FORWARDING_HEADERS = new Set(["forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"]);
const isLoopbackAddress = (value) => {
  const address = (value ?? "").trim().toLowerCase();
  const unmapped = address.startsWith("::ffff:") && address.includes(".") ? address.slice(7) : address;
  return unmapped === "::1" || unmapped.startsWith("127.");
};
const isForwarded = (headers) => Object.keys(headers).some((name) => {
  const header = name.toLowerCase();
  return FORWARDING_HEADERS.has(header) || header.startsWith("x-forwarded-");
});
export const isOnHubComputer = async (req, { isLocalScope, isHubCaller }) => isLoopbackAddress(req.socket?.remoteAddress) && !hasRelayProvenance(req) && isLoopbackHostHeader(req.headers.host) && !isForwarded(req.headers) && isLocalScope(req) && !await isHubCaller(req);
const asError = (error) => error instanceof Error ? error : new Error(String(error));
export function createPreviewListeners({ openSocket, want, idleMs = PREVIEW_IDLE_MS, setTimer = setTimeout, clearTimer = clearTimeout, logger = console }) {
  const entries = new Map;
  const dialMachine = (nodeId, port) => (events) => {
    let upstream = null;
    let closed = false;
    want(nodeId);
    openSocket(nodeId, { pathWithQuery: `${DEV_TUNNEL_PATH}?port=${port}`, protocols: [], sendOrigin: false }).then((socket) => {
      if (closed) {
        socket.close(1000, "The browser closed the connection");
        return;
      }
      upstream = socket;
      socket.onMessage((message) => events.data(Buffer.isBuffer(message.data) ? message.data : Buffer.from(message.data)));
      socket.onClose(events.close);
      events.open();
    }, (error) => events.error(asError(error)));
    return {
      send: (chunk) => upstream?.send({ data: chunk, binary: true }) ?? null,
      close: () => {
        if (closed)
          return;
        closed = true;
        upstream?.close(1000, "The browser closed the connection");
      },
      pause: () => upstream?.pause(),
      resume: () => upstream?.resume()
    };
  };
  const open = (nodeId, port) => {
    const key = `${nodeId}|${port}`;
    const existing = entries.get(key);
    if (existing) {
      existing.renew();
      return existing.opened;
    }
    let listener = null;
    let idle = null;
    let connections = 0;
    let closed = false;
    const disarm = () => {
      if (idle !== null)
        clearTimer(idle);
      idle = null;
    };
    const close = () => {
      closed = true;
      disarm();
      if (entries.get(key)?.close === close)
        entries.delete(key);
      listener?.close();
    };
    const arm = () => {
      disarm();
      if (closed)
        return;
      idle = setTimer(close, idleMs);
      idle.unref?.();
    };
    const opened = listenTunnel({
      remotePort: port,
      dial: dialMachine(nodeId, port),
      logger,
      onConnection: () => {
        connections += 1;
        disarm();
      },
      onConnectionClosed: () => {
        connections -= 1;
        if (connections === 0)
          arm();
      }
    }).then((bound) => {
      listener = bound;
      if (closed)
        bound.close();
      else
        arm();
      return bound.localPort;
    });
    const renew = () => {
      if (listener !== null && connections === 0)
        arm();
    };
    entries.set(key, { opened, close, renew });
    opened.catch(() => {
      if (entries.get(key)?.close === close)
        entries.delete(key);
    });
    return opened;
  };
  const closeAll = () => {
    for (const entry of [...entries.values()])
      entry.close();
  };
  return { open, closeAll };
}
