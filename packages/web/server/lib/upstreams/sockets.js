import { isOpaqueOriginRequest, isPasswordlessSocketOriginAllowed, needsSocketAuth } from "../security/request-security.js";
export const DEV_TUNNEL_PATH = "/api/dev-tunnel";
const STATUS_TEXT = Object.fromEntries([
  [400, "Bad Request"],
  [401, "Unauthorized"],
  [403, "Forbidden"],
  [404, "Not Found"],
  [500, "Internal Server Error"],
  [502, "Bad Gateway"],
  [503, "Service Unavailable"]
]);
export const refuseUpgrade = (socket, status, code, message) => {
  if (socket.destroyed)
    return;
  const body = Buffer.from(JSON.stringify({ error: message, code }), "utf8");
  try {
    socket.write(`HTTP/1.1 ${status} ${STATUS_TEXT[String(status)] ?? "Bad Request"}\r
Connection: close\r
Content-Type: application/json; charset=utf-8\r
Content-Length: ${body.length}\r
\r
`);
    socket.end(body);
  } catch {
    socket.destroy();
  }
};
export function createUpgradeAuthorizer({ uiAuthController, isRequestOriginAllowed }) {
  return async (req, innerPath) => {
    if (isOpaqueOriginRequest(req))
      return { status: 403, code: "invalid_origin", message: "Invalid origin" };
    if (!needsSocketAuth(uiAuthController?.enabled, req)) {
      return await isPasswordlessSocketOriginAllowed(req, isRequestOriginAllowed) ? null : { status: 403, code: "invalid_origin", message: "Invalid origin" };
    }
    if (!uiAuthController)
      return { status: 401, code: "unauthorized", message: "UI authentication required" };
    if (innerPath === DEV_TUNNEL_PATH) {
      const auth = await uiAuthController.resolveAuthContext(req, null, { allowUrlToken: true });
      if (!auth)
        return { status: 401, code: "unauthorized", message: "UI authentication required" };
      const hasOrigin = String(req.headers.origin ?? "").trim() !== "";
      if (hasOrigin && !await isRequestOriginAllowed(req))
        return { status: 403, code: "invalid_origin", message: "Invalid origin" };
      if (!hasOrigin && auth.type !== "client")
        return { status: 403, code: "client_auth_required", message: "Client authentication required" };
      return null;
    }
    if (!await uiAuthController.ensureSessionToken(req, null))
      return { status: 401, code: "unauthorized", message: "UI authentication required" };
    if (!await isRequestOriginAllowed(req))
      return { status: 403, code: "invalid_origin", message: "Invalid origin" };
    return null;
  };
}
function createSocketTracker() {
  const open = new Map;
  const count = (id) => open.get(id)?.size ?? 0;
  return {
    count,
    track(id, entry) {
      let entries = open.get(id);
      if (!entries) {
        entries = new Set;
        open.set(id, entries);
      }
      entries.add(entry);
    },
    untrack(id, entry) {
      open.get(id)?.delete(entry);
      if (count(id) === 0)
        open.delete(id);
    },
    all: () => [...open.values()].flatMap((entries) => [...entries]),
    clear: () => open.clear()
  };
}
