import { hubServerIdOf, isClientKindAllowed, isPersonAccountDeviceKind } from './hub-clients.js';

const STORE_VERSION = 1;
const TOKEN_PREFIX = 'oc_client_';
const TOKEN_BYTES = 32;
const MAX_LABEL_LENGTH = 80;
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

const isAccountMachineIdentity = (client) => client?.authMethod === 'account-grant'
  && (Boolean(hubServerIdOf({ clientKind: client.clientKind ?? null, dedupeKey: client.dedupeKey ?? null }))
    || !isPersonAccountDeviceKind(client.accountDeviceKind ?? null));

const normalizeLabel = (value) => {
  if (typeof value !== 'string') return 'Remote client';
  const trimmed = value.trim();
  if (!trimmed) return 'Remote client';
  return trimmed.length > MAX_LABEL_LENGTH ? trimmed.slice(0, MAX_LABEL_LENGTH) : trimmed;
};

const normalizeTimestamp = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const time = Date.parse(trimmed);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

const normalizeOptionalString = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeMetadata = (client) => ({
  authMethod: normalizeOptionalString(client.authMethod),
  pairingId: normalizeOptionalString(client.pairingId),
  deviceName: normalizeOptionalString(client.deviceName),
  devicePlatform: normalizeOptionalString(client.devicePlatform),
  deviceModel: normalizeOptionalString(client.deviceModel),
  appVersion: normalizeOptionalString(client.appVersion),
});

const safeJsonParse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const constantTimeEqual = (left, right, crypto) => {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const leftBuffer = Buffer.from(left, 'hex');
  const rightBuffer = Buffer.from(right, 'hex');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

export const createRemoteClientAuthRuntime = ({ fsPromises, path, crypto, storePath, refusesClientKind = () => false }) => {
  const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
  const nowIso = () => new Date().toISOString();
  const generateId = () => crypto.randomBytes(12).toString('hex');
  const generateToken = () => `${TOKEN_PREFIX}${crypto.randomBytes(TOKEN_BYTES).toString('base64url')}`;
  const agentsOffListeners = new Set();
  const isActiveClient = (client) => !client.revokedAt && (!client.expiresAt || Date.parse(client.expiresAt) > Date.now());
  let storeMutationQueue = Promise.resolve();

  const withStoreMutation = async (fn) => {
    const previous = storeMutationQueue;
    let release;
    storeMutationQueue = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const normalizeStore = (payload) => ({
    version: STORE_VERSION,
    clients: Array.isArray(payload?.clients)
      ? payload.clients
        .filter((client) => client && typeof client === 'object')
        .map((client) => ({
          id: typeof client.id === 'string' ? client.id : generateId(),
          label: normalizeLabel(client.label),
          tokenHash: typeof client.tokenHash === 'string' ? client.tokenHash : '',
          createdAt: typeof client.createdAt === 'string' ? client.createdAt : nowIso(),
          lastUsedAt: typeof client.lastUsedAt === 'string' ? client.lastUsedAt : null,
          revokedAt: typeof client.revokedAt === 'string' ? client.revokedAt : null,
          expiresAt: normalizeTimestamp(client.expiresAt),
          clientKind: normalizeOptionalString(client.clientKind),
          dedupeKey: normalizeOptionalString(client.dedupeKey),
          issuedBy: normalizeOptionalString(client.issuedBy),
          agentsOff: client.agentsOff === true,
          denyHubAccess: client.denyHubAccess === true,
          usesRelay: client.usesRelay === true,
          lastTransport: client.lastTransport === 'relay' || client.lastTransport === 'direct' ? client.lastTransport : null,
          ...normalizeMetadata(client),
        }))
        .filter((client) => client.tokenHash.length > 0)
      : [],
  });

  const readStore = async () => {
    try {
      const raw = await fsPromises.readFile(storePath, 'utf8');
      return normalizeStore(safeJsonParse(raw));
    } catch (error) {
      if (error?.code === 'ENOENT') return normalizeStore(null);
      throw error;
    }
  };

  // Replace, never rewrite in place: this file holds every paired device's
  // only credential, and an interrupted in-place write leaves it truncated.
  // A zero-length store reads as "no clients", so the desktop's saved bearer
  // is refused until someone mints a new one.
  const writeStore = async (store) => {
    await fsPromises.mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
    const tmp = `${storePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      await fsPromises.writeFile(tmp, JSON.stringify(normalizeStore(store), null, 2), { mode: 0o600 });
      await fsPromises.chmod(tmp, 0o600).catch(() => {});
      await fsPromises.rename(tmp, storePath);
    } catch (error) {
      await fsPromises.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
    if (typeof fsPromises.chmod === 'function') {
      await fsPromises.chmod(storePath, 0o600).catch(() => {});
    }
  };

  const publicClient = (client) => {
    const record = {
      id: client.id,
      label: client.label,
      createdAt: client.createdAt,
      lastUsedAt: client.lastUsedAt,
      revokedAt: client.revokedAt,
      expiresAt: client.expiresAt,
      clientKind: client.clientKind,
      issuedBy: client.issuedBy ?? null,
      authMethod: client.authMethod,
      pairingId: client.pairingId,
      deviceName: client.deviceName,
      devicePlatform: client.devicePlatform,
      deviceModel: client.deviceModel,
      appVersion: client.appVersion,
      usesRelay: client.usesRelay === true,
      lastTransport: client.lastTransport ?? null,
    };
    if (hubServerIdOf(client)) record.agentsOff = client.agentsOff === true;
    return record;
  };

  const listClients = async () => {
    return withStoreMutation(async () => {
      const store = await readStore();
      return store.clients.map(publicClient);
    });
  };

  // Relay-transport demand from paired devices: any non-revoked, non-expired
  // client that was paired over the relay OR was actually observed connecting
  // through the relay tunnel (lastTransport). The observed transport is the
  // authoritative signal — it covers records written before usesRelay existed
  // and devices re-paired via a QR that carried no relay candidate.
  const hasActiveRelayClients = async () => {
    return withStoreMutation(async () => {
      const store = await readStore();
      const now = Date.now();
      return store.clients.some((client) => {
        if (client.usesRelay !== true && client.lastTransport !== 'relay') return false;
        if (client.revokedAt) return false;
        const expires = Date.parse(client.expiresAt || '');
        return !Number.isFinite(expires) || expires > now;
      });
    });
  };

  const createClient = async ({
    label,
    fallbackLabel,
    expiresAt,
    clientKind,
    dedupeKey,
    issuedBy,
    authMethod,
    pairingId,
    deviceName,
    devicePlatform,
    deviceModel,
    appVersion,
    usesRelay,
  } = {}) => {
    return withStoreMutation(async () => {
      const store = await readStore();
      const normalizedKind = normalizeOptionalString(clientKind);
      const normalizedDedupeKey = normalizeOptionalString(dedupeKey);
      const issuer = normalizeOptionalString(issuedBy);
      if (!isClientKindAllowed(normalizedKind, normalizedDedupeKey, refusesClientKind)) {
        const error = new Error('Client kind is not allowed');
        error.statusCode = 403;
        throw error;
      }
      const token = generateToken();
      // A dedupe-keyed mint REPLACES the previous record for the same device,
      // so an operator-visible name must survive the replacement: an explicit
      // label wins, otherwise the replaced record's label is kept, and only a
      // first-ever mint falls back to the client-reported default.
      const existing = normalizedDedupeKey
        ? store.clients.find((entry) => entry.dedupeKey === normalizedDedupeKey && !entry.revokedAt)
        : null;
      if (issuer && existing && isActiveClient(existing) && existing.issuedBy && existing.issuedBy !== issuer) {
        const error = new Error('Another device already connected this hub');
        error.statusCode = 403;
        throw error;
      }
      const client = {
        id: generateId(),
        label: normalizeLabel(normalizeOptionalString(label) || existing?.label || fallbackLabel),
        tokenHash: hashToken(token),
        createdAt: nowIso(),
        lastUsedAt: null,
        revokedAt: null,
        expiresAt: normalizeTimestamp(expiresAt),
        clientKind: normalizedKind,
        dedupeKey: normalizedDedupeKey,
        issuedBy: issuer,
        agentsOff: normalizedDedupeKey !== null && store.clients.some((entry) => entry.agentsOff && entry.dedupeKey === normalizedDedupeKey),
        denyHubAccess: false,
        authMethod: normalizeOptionalString(authMethod),
        pairingId: normalizeOptionalString(pairingId),
        deviceName: normalizeOptionalString(deviceName),
        devicePlatform: normalizeOptionalString(devicePlatform),
        deviceModel: normalizeOptionalString(deviceModel),
        appVersion: normalizeOptionalString(appVersion),
        usesRelay: usesRelay === true,
      };
      const replacedClientIds = normalizedDedupeKey
        ? store.clients.filter((entry) => entry.dedupeKey === normalizedDedupeKey).map((entry) => entry.id)
        : [];
      if (normalizedDedupeKey) {
        store.clients = store.clients.filter((entry) => entry.dedupeKey !== normalizedDedupeKey);
        if (client.clientKind) {
          store.clients = store.clients.filter((entry) =>
            !(entry.label === client.label && !entry.clientKind && !entry.dedupeKey));
        }
      }
      if (replacedClientIds.length > 0) {
        const revokedAt = nowIso();
        for (const entry of store.clients) {
          if (entry.issuedBy && replacedClientIds.includes(entry.issuedBy) && !entry.revokedAt) {
            entry.revokedAt = revokedAt;
          }
        }
      }
      store.clients.push(client);
      await writeStore(store);
      return { client: publicClient(client), token };
    });
  };

  const revokeClient = async (id, { denyAccess = false } = {}) => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return { revoked: false };
    }
    return withStoreMutation(async () => {
      const store = await readStore();
      const client = store.clients.find((entry) => entry.id === id);
      if (!client) return { revoked: false };
      const revokedAt = nowIso();
      if (!client.revokedAt) client.revokedAt = revokedAt;
      if (denyAccess && hubServerIdOf(client)) client.denyHubAccess = true;
      for (const entry of store.clients) {
        if (entry.issuedBy === id && !entry.revokedAt) entry.revokedAt = revokedAt;
      }
      await writeStore(store);
      return { revoked: true, client: publicClient(client) };
    });
  };

  const purgeRevokedClients = async () => {
    return withStoreMutation(async () => {
      const store = await readStore();
      const before = store.clients.length;
      store.clients = store.clients.filter((entry) => !entry.revokedAt);
      const purged = before - store.clients.length;
      if (purged > 0) {
        await writeStore(store);
      }
      return { purged };
    });
  };

  const authenticateBearerToken = async (token, req) => {
    if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) {
      return null;
    }
    // Which transport carried this request: the relay tunnel proxy stamps every
    // forwarded request with x-openchamber-relay-connection; anything else is a
    // direct (local/LAN/tunnel-URL) request. Feeds device display AND relay
    // demand (hasActiveRelayClients), so a relay request must never be
    // misclassified as direct.
    const transport = req?.headers?.['x-openchamber-relay-connection'] ? 'relay' : 'direct';
    return withStoreMutation(async () => {
      const tokenHash = hashToken(token);
      const store = await readStore();
      const client = store.clients.find((entry) => !entry.revokedAt && constantTimeEqual(entry.tokenHash, tokenHash, crypto));
      if (!client) return null;
      if (client.expiresAt && Date.parse(client.expiresAt) <= Date.now()) return null;
      if (client.clientKind && refusesClientKind(client.clientKind)) return null;
      if (client.issuedBy) {
        const issuer = store.clients.find((entry) => entry.id === client.issuedBy);
        if (!issuer || !isActiveClient(issuer)) return null;
      }
      const now = Date.now();
      const lastUsedAt = Date.parse(client.lastUsedAt || '');
      // Self-heal the paired-over-relay flag from the authoritative signal: a
      // request that arrived through the tunnel proves this device uses the
      // relay, regardless of what the pairing-time snapshot recorded. Sticky on
      // purpose — a later LAN request must not turn the relay host off again.
      const healUsesRelay = transport === 'relay' && client.usesRelay !== true;
      if (healUsesRelay) client.usesRelay = true;
      // Write on the throttle interval — or immediately when the transport
      // changed, so a LAN⇄relay switch is visible right away, not a minute late.
      if (healUsesRelay || !Number.isFinite(lastUsedAt) || now - lastUsedAt >= LAST_USED_WRITE_INTERVAL_MS || client.lastTransport !== transport) {
        client.lastUsedAt = new Date(now).toISOString();
        client.lastTransport = transport;
        await writeStore(store);
      }
      return { ok: true, clientId: client.id, sessionToken: client.id, client: publicClient(client), hubServerId: hubServerIdOf(client) };
    });
  };

  const setAgentsOff = async (id, agentsOff) => {
    const client = await withStoreMutation(async () => {
      const store = await readStore();
      const hub = store.clients.find((entry) => entry.id === id);
      if (!hub || !hubServerIdOf(hub)) return null;
      for (const entry of store.clients) {
        if (entry.dedupeKey === hub.dedupeKey) entry.agentsOff = agentsOff === true;
      }
      await writeStore(store);
      return publicClient(hub);
    });
    if (client) {
      for (const listener of agentsOffListeners) listener();
    }
    return client;
  };

  const listAgentsOffHubs = async () => {
    const store = await withStoreMutation(async () => readStore());
    return [...new Set(store.clients.flatMap((client) => (
      client.agentsOff && isActiveClient(client) ? (hubServerIdOf(client) ?? []) : []
    )))];
  };

  const subscribeAgentsOff = (listener) => {
    agentsOffListeners.add(listener);
    return () => {
      agentsOffListeners.delete(listener);
    };
  };

  return {
    authenticateBearerToken,
    createClient,
    listClients,
    hasActiveRelayClients,
    purgeRevokedClients,
    revokeClient,
    setAgentsOff,
    listAgentsOffHubs,
    subscribeAgentsOff,
  };
};
