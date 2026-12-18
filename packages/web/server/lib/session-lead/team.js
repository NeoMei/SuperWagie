import { z } from 'zod';
import { isString } from '../shared/guards.js';
import { trackBackground } from './background.js';
import { replySchema } from './journal.js';

const amount = z.number().nonnegative();
const sessionTokenCount = z.object({
  input: amount,
  output: amount,
  reasoning: amount,
  cache: z.object({ read: amount, write: amount }),
}).transform((value) => value.input + value.output + value.reasoning + value.cache.read + value.cache.write);

const inbox = z.object({
  type: z.literal('session.inbox.enqueued'),
  data: z.object({
    sessionID: z.string(),
    inboxID: z.string(),
    item: z.object({
      type: z.string(),
      payload: z.object({ metadata: z.looseObject({}).optional() }).optional(),
    }),
  }),
});

export function createLeadTeam({
  journal, strategy, overview, indexed, ready, isQuiet, live, leads, pendingRequests, roster,
  executing, probe, changedOverview, assignmentsChanged, hasLeads = () => true,
}) {
  const participants = new Map();
  const continuing = new Map();
  const members = new Map();
  const busy = new Map();
  const held = new Map();
  const internal = new Set();
  const poolMembers = new Map();
  const paths = new Map();
  const branches = new Map();
  const untrack = (key) => {
    for (const id of paths.get(key) ?? []) {
      const branch = branches.get(id);
      branch?.delete(key);
      if (!branch?.size) branches.delete(id);
    }
    paths.delete(key);
  };
  let recovery;
  const changed = new Set();
  const ownerOf = (rawId, track) => {
    let id = rawId;
    const visited = new Set();
    if (track) {
      untrack(track);
      paths.set(track, visited);
    }
    const visit = (key) => {
      visited.add(key);
      if (!track) return;
      const branch = branches.get(key) ?? new Set();
      branch.add(track);
      branches.set(key, branch);
    };
    while (id.includes(':')) {
      if (visited.has(id)) return null;
      visit(id);
      const parent = roster?.ancestor(id);
      if (!parent) return null;
      id = parent;
    }
    let first = true;
    while (!visited.has(id)) {
      visit(id);
      const session = indexed(id);
      if (!session || (first && session.archived)) return null;
      first = false;
      if (session.leadDirectory !== null) return session.id;
      if (!session.parentID) break;
      id = session.parentID;
    }
    return null;
  };
  const update = (key, owner) => {
    const previous = participants.get(key);
    if (owner === previous) return;
    if (previous) {
      continuing.delete(key);
      participants.delete(key);
      const team = members.get(previous);
      team?.delete(key);
      if (!team?.size) {
        members.delete(previous);
        strategy.checkpoint(previous);
      }
      roster?.transition(previous, key, false);
    }
    if (!owner) return;
    participants.set(key, owner);
    const team = members.get(owner) ?? new Set();
    members.set(owner, team);
    team.add(key);
    if (team.size === 1) strategy.start(owner);
    roster?.transition(owner, key, true);
  };
  const background = probe && trackBackground({ probe, ownerOf, update, changedOverview, untrack, hasLeads });
  const reconcile = (key) => {
    const session = busy.get(key);
    const owner = session && !held.has(key) && !internal.has(key) && !isQuiet(key) ? ownerOf(session.parent ?? session.id, key) : null;
    update(key, owner);
  };
  const forget = (key) => {
    untrack(key);
    busy.delete(key);
    held.delete(key);
    internal.delete(key);
    update(key, null);
  };
  const poolChanged = (parent, delta) => {
    const owner = ownerOf(parent);
    if (!owner) return null;
    const { pools, changed: poolUpdated } = overview.syncPools(parent, delta);
    const tracked = poolMembers.get(parent) ?? new Map();
    const release = (id, remote) => {
      for (const key of tracked.get(id) ?? []) {
        if (!remote.has(key)) {
          forget(key);
          roster?.finish(owner, key);
        }
      }
      if (!remote.size) tracked.delete(id);
    };
    if (!delta) {
      const ids = new Set(pools.map((pool) => pool.poolId));
      for (const id of tracked.keys()) {
        if (!ids.has(id)) {
          release(id, new Set());
          update(`pool:${id}`, null);
        }
      }
    }
    for (const pool of pools) {
      const remote = new Set();
      const attempts = pool.running ? executing?.(pool.poolId) : [];
      const clock = !attempts || attempts.some(({ sessionId }) => !sessionId);
      for (const { machine, sessionId } of attempts ?? []) {
        if (!sessionId || !machine) continue;
        const key = `${machine.nodeId}:${sessionId}`;
        remote.add(key);
        roster?.record(owner, { nodeId: machine.nodeId, name: machine.name, parentSessionId: parent, sessionId, pool: pool.poolId, settled: false });
      }
      release(pool.poolId, remote);
      if (remote.size || clock) tracked.set(pool.poolId, remote);
      update(`pool:${pool.poolId}`, clock ? owner : null);
    }
    if (tracked.size) poolMembers.set(parent, tracked);
    else poolMembers.delete(parent);
    return poolUpdated ? owner : null;
  };
  const pause = (id) => {
    overview.cancel(id);
    strategy.pause(id);
    roster?.pause(id);
    for (const key of members.get(id) ?? []) {
      participants.delete(key);
      continuing.delete(key);
    }
    members.delete(id);
  };
  const observe = (event, node) => {
    const props = event.properties;
    if (!('sessionID' in props) || !isString(props.sessionID)) return;
    const id = props.sessionID;
    const key = node ? `${node.id}:${id}` : id;
    const parent = node ? node.parent ?? roster?.parent(key) : undefined;
    switch (event.type) {
      case 'session.created': {
        if (!node || !('info' in props)) return;
        const info = z.object({ parentID: z.string().optional(), title: z.string().optional(), time: z.object({ created: z.number() }).optional() }).safeParse(props.info).data;
        const ancestor = parent ?? (info?.parentID ? `${node.id}:${info.parentID}` : null);
        const owner = ancestor && ownerOf(ancestor);
        if (owner && ancestor) roster?.record(owner, { nodeId: node.id, sessionId: id, parentSessionId: ancestor, title: info?.title, born: info?.time?.created, settled: false });
        return;
      }
      case 'session.updated': {
        if (!node || !parent || !('info' in props)) return;
        const usage = z.object({ tokens: sessionTokenCount, cost: z.number().nonnegative() }).safeParse(props.info).data;
        const owner = ownerOf(parent);
        if (owner && usage) roster?.record(owner, { nodeId: node.id, sessionId: id, parentSessionId: parent, settled: false, ...usage });
        return;
      }
      case 'session.status':
        if (recovery) changed.add(key);
        if (node && !parent) return;
        if (node && parent) {
          const owner = ownerOf(parent);
          if (!owner) return forget(key);
          roster?.record(owner, { nodeId: node.id, sessionId: id, parentSessionId: parent, settled: false });
          roster?.observe(key);
        }
        if (!('status' in props) || props.status?.type !== 'busy') return forget(key);
        busy.set(key, { id, parent });
        break;
      case 'session.deleted':
      case 'session.archived':
        if (recovery) changed.add(key);
        forget(key);
        if (node && parent) {
          const owner = ownerOf(parent);
          if (owner) roster?.finish(owner, key);
        }
        if (!node) {
          pause(id);
          if (event.type === 'session.deleted') journal.remove(id);
        }
        return;
      case 'permission.asked':
      case 'form.created': {
        const requests = held.get(key) ?? new Set();
        const request = 'form' in props ? props.form?.id : 'id' in props ? props.id : null;
        if (isString(request)) requests.add(request);
        held.set(key, requests);
        break;
      }
      case 'permission.replied':
      case 'form.settled': {
        const request = 'formID' in props ? props.formID : 'requestID' in props ? props.requestID : null;
        if (isString(request)) held.get(key)?.delete(request);
        if (!held.get(key)?.size) held.delete(key);
        break;
      }
      default:
        return;
    }
    reconcile(key);
  };
  const onInbox = (value, node) => {
    const data = inbox.safeParse(value).data?.data;
    if (!data) return;
    if (data.item.type === 'user') {
      const key = node ? `${node}:${data.sessionID}` : data.sessionID;
      const owner = ownerOf(key);
      if (owner) {
        const sender = z.object({ openchamber: z.object({ promptedBy: z.object({ sessionID: z.string() }) }) })
          .safeParse(data.item.payload?.metadata).data?.openchamber.promptedBy.sessionID;
        const peer = sender && sender !== owner && sender !== key && participants.get(key) === owner
          && !node && ownerOf(sender) === owner;
        const db = journal.database();
        const continued = continuing.has(key);
        if (peer) {
          const job = db.get(`SELECT id FROM lead_assignments WHERE owner=? AND member=? AND superseded IS NULL
            ORDER BY sent DESC,rowid DESC LIMIT 1`, [owner, key]);
          if (job && isString(job.id) && job.id !== data.inboxID) continuing.set(key, job.id);
        } else continuing.delete(key);
        db.run(`UPDATE lead_assignments SET superseded=?
          WHERE member=? AND superseded IS NULL AND id<>?`, [Date.now(), key, data.inboxID]);
        if (peer || continued || db.get('SELECT changes() AS count')?.count) {
          assignmentsChanged?.(owner, key);
          if (!peer) changedOverview?.(owner);
        }
      }
    }
    if (node) return;
    const metadata = data.item.payload?.metadata;
    if (data.item.type === 'synthetic' && metadata?.openchamberLeadAnswer) {
      const reply = replySchema.safeParse(metadata.openchamberLeadAnswer).data;
      if (reply && journal.matches(data.sessionID, data.inboxID, reply)) journal.confirm(data.sessionID, data.inboxID);
    }
    if (metadata?.source === 'openchamber-strategy') {
      if (!busy.has(data.sessionID)) internal.add(data.sessionID);
    } else if (internal.delete(data.sessionID)) reconcile(data.sessionID);
  };
  const indexChanged = (id) => {
    if (id && !indexed(id)?.leadDirectory) pause(id);
    if (id) {
      for (const key of [...(branches.get(id) ?? [])]) {
        if (key.startsWith('job:')) background?.reconcile(key.slice(4));
        else reconcile(key);
      }
    } else {
      background?.reconcile();
      for (const key of busy.keys()) reconcile(key);
    }
    if (id && indexed(id)?.leadDirectory) poolChanged(id);
  };
  const disconnect = () => {
    recovery?.abort();
    recovery = undefined;
    changed.clear();
    overview.stop();
    background?.stop();
    strategy.stop();
    roster?.disconnect();
    busy.clear();
    held.clear();
    internal.clear();
    poolMembers.clear();
    paths.clear();
    branches.clear();
    participants.clear();
    continuing.clear();
    members.clear();
  };
  const recover = async () => {
    recovery?.abort();
    const controller = new AbortController();
    recovery = controller;
    changed.clear();
    try {
      if (!await ready() || controller.signal.aborted) return;
      if (!hasLeads()) return;
      roster?.restore();
      void background?.recover();
      const [ids, owners] = await Promise.all([live(), leads(controller.signal)]);
      if (controller.signal.aborted) return;
      const pending = pendingRequests();
      for (const id of ids) {
        if (!changed.has(id)) busy.set(id, { id });
        const requests = pending[id];
        if (!requests || !busy.has(id)) continue;
        const blocked = [...(requests.permissions ?? []), ...(requests.forms ?? []), ...(requests.pages ?? [])].map((request) => request.id).filter(isString);
        if (blocked.length) held.set(id, new Set(blocked));
      }
      roster?.ready();
      indexChanged();
      for (const { id } of owners) poolChanged(id);
    } finally {
      if (recovery === controller) {
        recovery = undefined;
        changed.clear();
      }
    }
  };
  const dropNode = (node) => {
    background?.drop(node);
    roster?.drop(node);
    for (const key of busy.keys()) if (key.startsWith(`${node}:`)) forget(key);
  };
  const remotePending = (node) => {
    const pending = pendingRequests();
    for (const [key, { id }] of busy) {
      if (!key.startsWith(`${node}:`)) continue;
      const requests = pending[id];
      const blocked = requests ? [...(requests.permissions ?? []), ...(requests.forms ?? [])].map((request) => request.id).filter(isString) : [];
      if (blocked.length) held.set(key, new Set(blocked));
      else held.delete(key);
      reconcile(key);
    }
  };
  const page = ({ sessionId, callId, type }) => {
    if (!isString(sessionId) || !isString(callId)) return;
    const requests = held.get(sessionId) ?? new Set();
    if (type === 'waiting') requests.add(callId);
    if (type === 'settled') requests.delete(callId);
    if (requests.size) held.set(sessionId, requests);
    else held.delete(sessionId);
    reconcile(sessionId);
  };
  const activity = (owner) => ({
    ...background?.snapshot(owner),
    waitingForHuman: [...held.keys()].filter((key) => ownerOf(key) === owner).length,
    executing: [...(members.get(owner) ?? [])].filter((key) => !key.startsWith('job:') && !key.startsWith('pool:')).length,
  });
  return { observe, onInbox, poolChanged, indexChanged, disconnect, recover, dropNode, remotePending, page, ownerOf, forget, background, activity, continuing };
}
