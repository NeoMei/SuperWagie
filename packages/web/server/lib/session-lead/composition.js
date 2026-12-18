import { z } from 'zod';
import { createSessionLeadServer } from './server.js';
import { readLead } from './metadata.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { isRecord, isString } from '../shared/guards.js';

const timeValue = z.number().catch(0);
const amount = z.number().nonnegative();
const sessionTokensSchema = z.object({
  input: amount,
  output: amount,
  reasoning: amount,
  cache: z.object({ read: amount, write: amount }),
});
const recordSchema = z.object({
  id: z.string().min(1),
  parentID: z.string().nullish().catch(null),
  title: z.string().catch(''),
  directory: z.string().optional().catch(undefined),
  location: z.object({ directory: z.string() }).partial().nullish().catch(null),
  time: z.object({ created: timeValue, updated: timeValue, idle: timeValue, archived: timeValue }).partial().nullish().catch(null),
  tokens: sessionTokensSchema.optional().catch(undefined),
  cost: amount.optional().catch(undefined),
  metadata: z.object({
    hidden: z.unknown().optional(),
    openchamber: z.object({
      kind: z.string().nullish().catch(null),
      poolId: z.string().optional().catch(undefined),
      parentID: z.string().optional().catch(undefined),
      leadParentID: z.string().optional().catch(undefined),
      lead: z.object({ at: z.number().finite() }).nullish().catch(null),
    }).nullish().catch(null),
  }).nullish().catch(null),
});

const toEntry = (raw, overlay) => {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const record = parsed.data;
  const oc = record.metadata?.openchamber;
  const directory = record.location?.directory || record.directory || '';
  const parentID = record.parentID || oc?.parentID || oc?.leadParentID || null;
  const rawArchived = record.time?.archived ?? null;
  const archived = overlay && Object.hasOwn(overlay, record.id) ? overlay[record.id] : rawArchived;
  const lead = readLead(record.metadata);
  const tokens = record.tokens
    ? record.tokens.input + record.tokens.output + record.tokens.reasoning + record.tokens.cache.read + record.tokens.cache.write
    : undefined;
  return {
    id: record.id,
    parentID,
    kind: oc?.kind ?? null,
    directory,
    title: record.title,
    created: record.time?.created ?? 0,
    updated: record.time?.updated ?? 0,
    idle: record.time?.idle ?? 0,
    archived: archived ?? null,
    leadDirectory: lead && !archived && directory ? directory : null,
    tokens,
    cacheReadTokens: record.tokens?.cache.read,
    cost: record.cost,
    poolId: oc?.poolId,
  };
};

const createLeadSessionIndex = ({ buildOpenCodeUrl, getOpenCodeAuthHeaders, readArchiveOverlay, onChange, onUsage, onHidden }) => {
  const entries = new Map();
  let state = 'empty';
  let readyResolvers = [];
  let loadController = null;

  const notifyReady = (ok) => {
    const waiters = readyResolvers;
    readyResolvers = [];
    for (const resolve of waiters) resolve(ok);
  };

  const applyRecord = (raw, overlay) => {
    if (isRecord(raw) && isRecord(raw.metadata) && raw.metadata.hidden === true) {
      onHidden?.(raw);
      return;
    }
    const next = toEntry(raw, overlay);
    if (!next) return;
    const before = entries.get(next.id) ?? null;
    entries.set(next.id, next);
    const structural = !before || before.parentID !== next.parentID || before.archived !== next.archived
      || before.leadDirectory !== next.leadDirectory || before.directory !== next.directory || before.title !== next.title;
    if (structural) onChange?.({ before, after: next });
    else if (before.tokens !== next.tokens || before.cost !== next.cost || before.idle !== next.idle || before.cacheReadTokens !== next.cacheReadTokens) {
      onUsage?.(next);
    }
  };

  const refresh = async () => {
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    state = 'building';
    try {
      const overlay = await readArchiveOverlay().catch(() => null);
      const nextMap = new Map();
      let cursor;
      const seen = new Set();
      for (let pageIndex = 0; pageIndex < 40; pageIndex += 1) {
        if (controller.signal.aborted) return;
        const base = buildOpenCodeUrl('/api/session', '');
        const query = new URLSearchParams(cursor ? { limit: '100', cursor } : { limit: '100' });
        const response = await fetch(`${base}?${query}`, {
          headers: { Accept: 'application/json', ...getOpenCodeAuthHeaders() },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error(`OpenCode GET /api/session failed with ${response.status}`);
        const payload = unwrapOpenCodeResponse(await response.json());
        const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
        for (const raw of list) {
          if (isRecord(raw) && isRecord(raw.metadata) && raw.metadata.hidden === true) {
            onHidden?.(raw);
            continue;
          }
          const entry = toEntry(raw, overlay);
          if (entry) nextMap.set(entry.id, entry);
        }
        const nextCursor = payload?.cursor?.next;
        if (!nextCursor || list.length === 0 || seen.has(nextCursor)) break;
        seen.add(nextCursor);
        cursor = nextCursor;
      }
      if (controller.signal.aborted) return;
      entries.clear();
      for (const [id, entry] of nextMap) entries.set(id, entry);
      state = 'ready';
      notifyReady(true);
      onChange?.();
    } catch {
      if (controller.signal.aborted) return;
      state = 'stale';
      notifyReady(false);
    }
  };

  const observePayload = (payload) => {
    if (!isRecord(payload)) return;
    if (payload.type === 'session.deleted' && isRecord(payload.properties) && isString(payload.properties.sessionID)) {
      const before = entries.get(payload.properties.sessionID) ?? null;
      if (before) {
        entries.delete(before.id);
        onChange?.({ before, after: null });
      }
      return;
    }
    if ((payload.type === 'session.created' || payload.type === 'session.updated' || payload.type === 'session.archived')
      && isRecord(payload.properties) && isRecord(payload.properties.info)) {
      applyRecord(payload.properties.info, null);
    }
  };

  const tree = (owner) => {
    const byParent = new Map();
    for (const entry of entries.values()) {
      if (!entry.parentID) continue;
      const list = byParent.get(entry.parentID) ?? [];
      list.push(entry);
      byParent.set(entry.parentID, list);
    }
    const result = [];
    const root = entries.get(owner);
    if (root) result.push(root);
    const queue = [owner];
    const visited = new Set([owner]);
    while (queue.length > 0) {
      const current = queue.shift();
      for (const child of byParent.get(current) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        result.push(child);
        queue.push(child.id);
      }
    }
    return result;
  };

  const leads = () => {
    const list = [];
    for (const entry of entries.values()) {
      if (entry.leadDirectory) list.push({ id: entry.id, directory: entry.leadDirectory });
    }
    return list;
  };

  return {
    get: (id) => entries.get(id) ?? null,
    tree,
    hasLeads: () => state !== 'ready' || leads().length > 0,
    complete: () => state === 'ready',
    whenReady: () => (state === 'ready' ? Promise.resolve(true) : new Promise((resolve) => { readyResolvers.push(resolve); })),
    listLeads: async () => leads(),
    refresh,
    disconnect: () => {
      loadController?.abort();
      if (state === 'ready') state = 'stale';
    },
    observePayload,
  };
};

export const createSessionLeadContext = ({
  dataDir,
  broadcast,
  readStoredSessionMetadata,
  updateSessionMetadataWith,
  pendingRequests,
  listPools,
  readPool,
  executing,
  readWatch,
  resolveSessionDirectory,
  executeControl,
  readArchiveOverlay,
  runInArchiveQueue,
  readWorkflowSettings,
  readInstanceSettings,
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  registerResult,
  syncKnowledge,
  syncBriefEntry,
  isSessionWarm,
  hide = () => {},
}) => {
  let sessionLead;
  const index = createLeadSessionIndex({
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    readArchiveOverlay,
    onHidden: (raw) => sessionLead?.observeReview(raw),
    onUsage: (entry) => sessionLead?.usageChanged(entry),
    onChange: (change) => {
      sessionLead?.inventoryChanged(change);
      sessionLead?.indexChanged(change?.after?.id ?? change?.before?.id, change?.before?.parentID ?? null);
    },
  });

  sessionLead = createSessionLeadServer({
    hide,
    dataDir,
    broadcast,
    indexed: (id) => index.get(id),
    entries: (owner) => index.tree(owner),
    hasLeads: () => index.hasLeads(),
    complete: () => index.complete(),
    ready: () => index.whenReady(),
    isQuiet: () => false,
    listLeads: (signal) => index.listLeads(signal),
    listPools,
    readPool,
    executing,
    readWatch,
    pendingRequests,
    resolveSessionDirectory,
    executeControl,
    readArchiveOverlay,
    runInArchiveQueue,
    readWorkflowSettings,
    readInstanceSettings,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    registerResult,
    syncKnowledge,
    syncBriefEntry,
    readSessionMetadata: readStoredSessionMetadata,
    updateMetadata: (id, decide, directory) => updateSessionMetadataWith(id, decide, { directory }),
    createError: (message, status) => new OpenChamberControlError(message, status),
    isSessionWarm,
  });

  const observeTeam = (hub) => hub.subscribeEvent((event) => {
    if (event?.spaceId) return;
    const payload = event?.payload;
    if (!isRecord(payload) || !isString(payload.type)) return;
    if (payload.type === 'session.inbox.enqueued') sessionLead.onInbox(payload);
    if (payload.type === 'job.updated') sessionLead.job(payload);
  });

  const onStreamStatus = (status) => {
    if (status?.type === 'connect') void index.refresh();
    else if (status?.type === 'disconnect' || status?.type === 'error') index.disconnect();
    sessionLead.onStreamStatus(status);
  };

  const processPayload = (payload, directory) => {
    index.observePayload(payload);
    sessionLead.processPayload(payload, directory);
  };

  return { sessionLead, observeTeam, onStreamStatus, processPayload };
};
