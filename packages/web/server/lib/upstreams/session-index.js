import { z } from "zod";
import { sanitizeSessionListItem } from "../opencode/proxy.js";
const HOST_ID_MEMORY = 50000;
const directorySchema = z.string().min(1);
const idSchema = z.string().min(1);
const recordSchema = z.object({ id: idSchema, location: z.object({ directory: directorySchema }).passthrough() }).passthrough();
const eventSchema = z.object({
  type: z.string(),
  data: z.object({
    sessionID: idSchema.optional(),
    location: z.object({ directory: z.unknown() }).passthrough().optional(),
    info: z.object({
      sessionID: z.string().optional().catch(undefined),
      metadata: z.object({ sessionID: z.string().optional().catch(undefined) }).passthrough().nullish().catch(undefined)
    }).passthrough().nullish().catch(undefined),
    form: z.object({ sessionID: z.string().optional().catch(undefined) }).passthrough().nullish().catch(undefined)
  }).passthrough().optional(),
  location: z.object({ directory: z.unknown() }).passthrough().optional()
}).passthrough();
const isRecord = (value) => z.object({}).passthrough().safeParse(value).success;
const hasSessionFields = (value) => value != null;
const optionalSessionField = (value, key) => hasSessionFields(value) ? value[key] : undefined;
const requiredSessionFields = (value, key) => {
  if (!hasSessionFields(value))
    throw new TypeError(`Cannot read properties of ${value} (reading '${key}')`);
  return value;
};
const isDirectory = (value) => directorySchema.safeParse(value).success;
const namedSessionIds = (data) => [data?.sessionID, data?.info?.sessionID, data?.info?.metadata?.sessionID, data?.form?.sessionID].filter((sessionID) => sessionID !== undefined);
const eventDirectories = (payload) => {
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success)
    return null;
  const { data, location } = parsed.data;
  return [location?.directory, data?.location?.directory].filter((directory) => directory !== undefined && directory !== null);
};
function filterUpstreamSessionRecords({ key, records, ownsDirectory, isHostSessionId, claimedBy, codes, adapt = (record) => record }) {
  const kept = [];
  const dropped = {};
  const seen = new Set;
  const drop = (code) => {
    dropped[code] = (dropped[code] ?? 0) + 1;
  };
  for (const record of records) {
    const parsed = recordSchema.safeParse(record);
    if (!parsed.success) {
      drop(idSchema.safeParse(optionalSessionField(record, "id")).success ? codes.outsideRoot : codes.malformed);
      continue;
    }
    const { id, location } = parsed.data;
    if (!ownsDirectory(location.directory, key)) {
      drop(codes.outsideRoot);
      continue;
    }
    if (isHostSessionId(id)) {
      drop(codes.hostId);
      continue;
    }
    const owner = claimedBy(id);
    if (owner !== null && owner !== key) {
      drop(codes.claimed);
      continue;
    }
    if (seen.has(id))
      continue;
    seen.add(id);
    kept.push(sanitizeSessionListItem(adapt(record)));
  }
  return { records: kept, dropped };
}
function upstreamEventDropCode({ key, payload, ownsDirectory, isHostSessionId, codes }) {
  const parsed = eventSchema.safeParse(payload);
  return parsed.success ? parsedDropCode({ key, ownsDirectory, isHostSessionId, codes }, parsed.data) : codes.malformed;
}
function parsedDropCode({ key, ownsDirectory, isHostSessionId, codes }, { data, location }) {
  for (const directory of [location?.directory, data?.location?.directory]) {
    if (directory === undefined || directory === null)
      continue;
    if (!isDirectory(directory) || !ownsDirectory(directory, key))
      return codes.eventOutsideRoot;
  }
  if (namedSessionIds(data).some(isHostSessionId))
    return codes.eventHostSession;
  return null;
}
export function createUpstreamSessionIndex({ logTag, describe, ownsDirectory, codes, keepClaimsUntilForgotten = false, keepClaimsOnPartialList = false, onClaimsChange = () => {
  return;
}, onDeleted = null, quietDrop = () => false, logger = console }) {
  const hostIds = new Map;
  const lists = new Map;
  const claims = new Map;
  const claim = (id, key) => {
    if (claims.get(id) === key)
      return;
    claims.set(id, key);
    onClaimsChange("added");
  };
  const unclaim = (id) => {
    if (claims.delete(id))
      onClaimsChange("released");
  };
  const dropClaimedRecord = (id) => {
    const owner = claims.get(id);
    if (owner === undefined)
      return;
    unclaim(id);
    const entry = lists.get(owner);
    if (entry)
      entry.records = entry.records.filter((record) => optionalSessionField(record, "id") !== id);
  };
  const rememberHostId = (id) => {
    if (!idSchema.safeParse(id).success)
      return;
    hostIds.delete(id);
    hostIds.set(id, true);
    if (hostIds.size > HOST_ID_MEMORY)
      hostIds.delete(hostIds.keys().next().value);
    dropClaimedRecord(id);
  };
  const isHostSessionId = (id) => hostIds.has(id);
  const claimedBy = (id) => claims.get(id) ?? null;
  const logDropped = (key, dropped) => {
    for (const [code, count] of Object.entries(dropped)) {
      logger.warn?.(`${logTag} dropped ${count} record(s) of ${describe(key)}: ${code}`);
    }
  };
  const entryOf = (key) => {
    let entry = lists.get(key);
    if (!entry) {
      entry = { key, records: [], state: "unknown", conflicts: 0 };
      lists.set(key, entry);
    }
    return entry;
  };
  const releaseClaims = (key) => {
    for (const [id, owner] of claims)
      if (owner === key)
        unclaim(id);
  };
  const claimEntries = () => {
    const entries = [];
    for (const [id, key] of claims) {
      const parsed = idSchema.safeParse(id);
      if (parsed.success)
        entries.push([parsed.data, key]);
    }
    return entries;
  };
  const release = (key, sessionId) => {
    if (claims.get(sessionId) !== key)
      return;
    unclaim(sessionId);
    const entry = lists.get(key);
    if (entry)
      entry.records = entry.records.filter((record) => optionalSessionField(record, "id") !== sessionId);
  };
  const ownership = (key) => ({ key, ownsDirectory, isHostSessionId, codes });
  return {
    isHostSessionId,
    claimedBy,
    observeHostId: rememberHostId,
    observeHostRecords(records) {
      for (const record of records)
        if (isRecord(record))
          rememberHostId(record.id);
    },
    observeHostEvent(payload) {
      const parsed = eventSchema.safeParse(payload);
      if (!parsed.success || parsed.data.type !== "session.created")
        return;
      rememberHostId(parsed.data.data?.sessionID);
    },
    acceptList(key, records, { complete, adapt }) {
      const filtered = filterUpstreamSessionRecords({ ...ownership(key), records, claimedBy, adapt });
      logDropped(key, filtered.dropped);
      if (!keepClaimsUntilForgotten && (complete || !keepClaimsOnPartialList))
        releaseClaims(key);
      for (const record of filtered.records)
        claim(requiredSessionFields(record, "id").id, key);
      const entry = entryOf(key);
      entry.records = filtered.records;
      entry.state = complete ? "complete" : "partial";
      entry.conflicts = filtered.dropped[codes.claimed] ?? 0;
      return entry;
    },
    markUnreachable(key) {
      const entry = entryOf(key);
      if (entry.state !== "unknown")
        entry.state = "stale";
      return entry;
    },
    invalidateRecord(key, sessionId) {
      const entry = lists.get(key);
      if (!entry)
        return;
      entry.state = "stale";
      entry.records = entry.records.filter((record) => optionalSessionField(record, "id") !== sessionId);
    },
    forget(key) {
      lists.delete(key);
      releaseClaims(key);
    },
    acceptEvent(key, payload) {
      const parsed = eventSchema.safeParse(payload);
      const code = parsed.success ? parsedDropCode(ownership(key), parsed.data) : codes.malformed;
      if (!parsed.success || code !== null) {
        if (!quietDrop(code ?? codes.malformed, payload))
          logger.warn?.(`${logTag} dropped an event of ${describe(key)}: ${code}`);
        return false;
      }
      const { type, data } = parsed.data;
      if (namedSessionIds(data).some((id) => (claimedBy(id) ?? key) !== key)) {
        logger.warn?.(`${logTag} dropped an event of ${describe(key)}: ${codes.claimed}`);
        return false;
      }
      const id = data?.sessionID;
      if (id && type === "session.created")
        claim(id, key);
      if (id && type === "session.deleted" && claimedBy(id) === key) {
        if (onDeleted)
          onDeleted(key, id);
        else
          release(key, id);
      }
      return true;
    },
    sessionDropCode(key, sessionId, directory = null) {
      if (directory !== null && (!isDirectory(directory) || !ownsDirectory(directory, key)))
        return codes.eventOutsideRoot;
      if (!idSchema.safeParse(sessionId).success)
        return codes.malformed;
      if (isHostSessionId(sessionId))
        return codes.eventHostSession;
      if ((claimedBy(sessionId) ?? key) !== key)
        return codes.claimed;
      return null;
    },
    claimEntries,
    restoreClaims(entries) {
      for (const [id, key] of entries)
        if (!claims.has(id) && !hostIds.has(id))
          claims.set(id, key);
    },
    claimKeys() {
      return new Set(claims.values());
    },
    claimedIdsOf(key) {
      return claimEntries().filter(([, owner]) => owner === key).map(([id]) => id);
    },
    release,
    snapshot() {
      return Array.from(lists.values(), (entry) => ({ key: entry.key, state: entry.state, records: entry.records, conflicts: entry.conflicts }));
    }
  };
}
