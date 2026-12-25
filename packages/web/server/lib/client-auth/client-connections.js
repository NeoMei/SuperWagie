const CLIENT_SESSION_PREFIX = "client:";
const ACCOUNT_KEY_PREFIX = "account:";
const BROWSER_KEY_PREFIX = "browser:";
const accountKey = ({ accountId, accessEpoch }) => `${ACCOUNT_KEY_PREFIX}${accountId}:${accessEpoch}`;
const browserKey = (accountId, browserDeviceId) => `${BROWSER_KEY_PREFIX}${accountId}:${browserDeviceId}`;
const connectionKeys = (clientId, account) => {
  if (clientId)
    return [clientId];
  if (!account)
    return [];
  return account.browserDeviceId ? [accountKey(account), browserKey(account.accountId, account.browserDeviceId)] : [accountKey(account)];
};
const createClientConnections = () => {
  const connectionsByClient = new Map;
  const track = (clientId, close) => {
    let connections = connectionsByClient.get(clientId);
    if (!connections) {
      connections = new Set;
      connectionsByClient.set(clientId, connections);
    }
    connections.add(close);
    return () => {
      const current = connectionsByClient.get(clientId);
      if (!current)
        return;
      current.delete(close);
      if (current.size === 0)
        connectionsByClient.delete(clientId);
    };
  };
  const closeClient = (clientId) => {
    const connections = connectionsByClient.get(clientId);
    if (!connections)
      return 0;
    connectionsByClient.delete(clientId);
    for (const close of connections) {
      try {
        close();
      } catch {}
    }
    return connections.size;
  };
  const closeAccount = (accountId, belowEpoch = Number.POSITIVE_INFINITY) => {
    const prefix = `${ACCOUNT_KEY_PREFIX}${accountId}:`;
    let closed = 0;
    for (const key of [...connectionsByClient.keys()]) {
      if (key.startsWith(prefix) && Number(key.slice(prefix.length)) < belowEpoch)
        closed += closeClient(key);
    }
    return closed;
  };
  const closeBrowsersExcept = (accountId, liveDeviceIds) => {
    const prefix = browserKey(accountId, "");
    let closed = 0;
    for (const key of [...connectionsByClient.keys()]) {
      if (key.startsWith(prefix) && !liveDeviceIds.has(key.slice(prefix.length)))
        closed += closeClient(key);
    }
    return closed;
  };
  return { track, closeClient, closeAccount, closeBrowsersExcept };
};
const clientConnections = createClientConnections();
const requestClientIds = new WeakMap;
const requestAccounts = new WeakMap;
const rememberRequestClient = (req, clientSessionToken) => {
  if (!clientSessionToken?.startsWith(CLIENT_SESSION_PREFIX))
    return;
  const clientId = clientSessionToken.slice(CLIENT_SESSION_PREFIX.length);
  if (clientId.length > 0)
    requestClientIds.set(req, clientId);
};
const rememberRequestAccount = (req, account) => {
  const remembered = { accountId: account.accountId, accessEpoch: account.accessEpoch };
  if (account.browserDeviceId)
    remembered.browserDeviceId = account.browserDeviceId;
  requestAccounts.set(req, remembered);
};
const pendingAccess = new WeakSet;
const markAccountAccessPending = (req) => {
  pendingAccess.add(req);
};
const answerPendingAccountAccess = (req, res) => {
  if (!pendingAccess.has(req))
    return false;
  res.setHeader("Retry-After", "2");
  res.status(503).json({ error: "not_ready", code: "account_access_loading", retryable: true });
  return true;
};
const requestAccountOf = (req) => requestAccounts.get(req) ?? null;
export const trackRequestClientConnection = (req, close, connections = clientConnections) => {
  const untrack = connectionKeys(requestClientIds.get(req), requestAccounts.get(req)).map((key) => connections.track(key, close));
  return () => {
    for (const stop of untrack)
      stop();
  };
};
