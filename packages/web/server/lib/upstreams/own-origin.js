const hubRequests = new WeakMap;
const ownOriginClients = new WeakSet;
const OWN_ORIGIN = "own";
let hubIdentifier = null;
export const markHubRequest = (req, hubServerId) => {
  hubRequests.set(req, hubServerId);
};
export const setHubIdentifier = (identify) => {
  hubIdentifier = identify;
};
export const hubServerIdOfRequest = (req) => hubRequests.get(req) ?? null;
export const isHubRequest = (req) => hubRequests.has(req);
const asksOwnOrigin = (req) => {
  try {
    return new URL(req.originalUrl || req.url || "/", "http://localhost").searchParams.get("origin") === OWN_ORIGIN;
  } catch {
    return false;
  }
};
const isOwnOriginRequest = (req) => hubRequests.has(req) || asksOwnOrigin(req);
const markOwnOriginClient = (res) => {
  ownOriginClients.add(res);
};
const isOwnOriginClient = (client) => ownOriginClients.has(Object(client));
const withoutOwnOriginQuery = (requestUrl) => {
  const queryAt = requestUrl.indexOf("?");
  if (queryAt === -1)
    return requestUrl;
  const params = new URLSearchParams(requestUrl.slice(queryAt + 1));
  if (params.get("origin") !== OWN_ORIGIN)
    return requestUrl;
  params.delete("origin");
  const query = params.toString();
  return query ? `${requestUrl.slice(0, queryAt)}?${query}` : requestUrl.slice(0, queryAt);
};
const wantsOwnState = async (req) => {
  if (isOwnOriginRequest(req))
    return true;
  return hubIdentifier === null ? false : hubIdentifier(req).catch(() => false);
};
