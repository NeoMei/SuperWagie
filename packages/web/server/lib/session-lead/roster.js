import { isString } from '../shared/guards.js';

export function createRoster(journal, changed, invalidate) {
  const db = journal.database;
  const active = new Map();
  const observed = new Set();
  const parents = new Map();
  let snapshots = new WeakMap();
  const restore = () => {
    for (const row of db().all('SELECT member,parent FROM lead_workers WHERE settled=0')) {
      parents.set(String(row.member), String(row.parent));
    }
  };
  let connected = false;
  const write = (owner, entry) => {
    const key = `${entry.nodeId}:${entry.sessionId}`;
    return db().get(`INSERT INTO lead_workers(owner,member,parent,session,machine,title,pool,settled,tokens,cost,born)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,member) DO UPDATE SET
      born=COALESCE(lead_workers.born,excluded.born),
      parent=excluded.parent, machine=COALESCE(?,lead_workers.machine),title=COALESCE(excluded.title,lead_workers.title),
      pool=COALESCE(excluded.pool,lead_workers.pool), settled=excluded.settled,
      tokens=COALESCE(excluded.tokens,lead_workers.tokens),cost=COALESCE(excluded.cost,lead_workers.cost)
      WHERE parent IS NOT excluded.parent OR settled IS NOT excluded.settled
        OR machine IS NOT COALESCE(?,machine) OR title IS NOT COALESCE(excluded.title,title)
        OR pool IS NOT COALESCE(excluded.pool,pool) OR tokens IS NOT COALESCE(excluded.tokens,tokens)
        OR cost IS NOT COALESCE(excluded.cost,cost) OR born IS NOT COALESCE(born,excluded.born)
      RETURNING member`,
    [
      owner, key, entry.parentSessionId, entry.sessionId, entry.name ?? entry.nodeId, entry.title ?? null,
      entry.pool ?? null, Number(entry.settled), entry.tokens ?? null, entry.cost ?? null, entry.born ?? null, entry.name ?? null, entry.name ?? null,
    ]);
  };
  const release = (key) => {
    parents.delete(key);
    if (observed.delete(key)) invalidate?.activity('', key);
  };
  const applied = (owner, entry, updated) => {
    const key = `${entry.nodeId}:${entry.sessionId}`;
    if (entry.settled) release(key);
    else parents.set(key, entry.parentSessionId);
    if (updated) invalidate?.member(owner, key);
  };
  const record = (owner, entry) => applied(owner, entry, Boolean(write(owner, entry)));
  const workflow = (owner, run, identity = run) => {
    if (!run.parentSessionId) return;
    const previous = snapshots.get(identity);
    const next = new Map();
    const changes = [];
    for (const agent of run.agents) {
      if (!agent.machine || !agent.sessionId) continue;
      const usage = agent.usage;
      const key = `${owner}:${agent.machine.id}:${agent.sessionId}`;
      const entry = {
        sessionId: agent.sessionId,
        nodeId: agent.machine.id,
        name: agent.machine.name,
        parentSessionId: run.parentSessionId,
        title: agent.label,
        settled: Boolean(agent.endedAt),
        born: agent.startedAt ?? undefined,
        tokens: usage ? usage.input + usage.output + usage.reasoning + usage.cacheRead + usage.cacheWrite : undefined,
        cost: usage?.cost,
      };
      next.set(key, entry);
      const old = previous?.get(key);
      if (!old || old.name !== entry.name || old.title !== entry.title || old.parentSessionId !== entry.parentSessionId
        || old.settled !== entry.settled || old.born !== entry.born || old.tokens !== entry.tokens || old.cost !== entry.cost) changes.push(entry);
    }
    if (changes.length) {
      const updated = db().transaction(() => changes.map((entry) => Boolean(write(owner, entry))));
      changes.forEach((entry, i) => applied(owner, entry, Boolean(updated[i])));
      if (updated.some(Boolean)) changed(owner);
    }
    snapshots.set(identity, next);
  };
  const checkpoint = (owner, member, started, ended) => {
    if (ended > started) {
      db().run(`INSERT INTO lead_intervals VALUES(?,?,?,?)
      ON CONFLICT(owner,member,started) DO UPDATE SET ended=MAX(ended,excluded.ended)`, [owner, member, started, ended]);
    }
  };
  const transition = (owner, key, running) => {
    const group = active.get(owner) ?? new Map();
    const since = group.get(key);
    if (running === (since !== undefined)) return;
    if (since === undefined) {
      group.set(key, Date.now());
      active.set(owner, group);
    } else {
      group.delete(key);
      if (!group.size) active.delete(owner);
      checkpoint(owner, key, since, Date.now());
    }
    invalidate?.activity(owner, key);
    if (!key.startsWith('pool:')) changed(owner);
  };
  const flush = (owner) => {
    const now = Date.now();
    for (const [key, since] of active.get(owner) ?? []) checkpoint(owner, key, since, now);
  };
  const pause = (owner) => {
    flush(owner);
    for (const key of active.get(owner)?.keys() ?? []) invalidate?.activity(owner, key);
    if (active.delete(owner)) changed(owner);
  };
  const disconnect = () => {
    connected = false;
    observed.clear();
    parents.clear();
    snapshots = new WeakMap();
    for (const owner of active.keys()) pause(owner);
    invalidate?.reset();
  };
  return {
    record,
    workflow,
    transition,
    flush,
    pause,
    disconnect,
    restore,
    finish: (owner, key) => {
      const updated = db().get('UPDATE lead_workers SET settled=1 WHERE owner=? AND member=? AND settled=0 RETURNING member', [owner, key]);
      release(key);
      if (updated) invalidate?.member(owner, key);
    },
    live: (owner) => active.get(owner) ?? new Map(),
    ready: () => { connected = true; invalidate?.reset(); },
    hasSnapshot: () => connected,
    observe: (key) => {
      if (!key.includes(':') || observed.has(key)) return;
      observed.add(key);
      invalidate?.activity('', key);
    },
    known: (key) => observed.has(key) || (connected && !key.includes(':')),
    parent: (key) => parents.get(key),
    ancestor: (key) => {
      const parent = parents.get(key);
      if (parent || !key.includes(':')) return parent;
      const row = db().get('SELECT parent FROM lead_workers WHERE member=? ORDER BY rowid DESC LIMIT 1', [key]);
      return isString(row?.parent) ? row.parent : undefined;
    },
    drop: (node) => {
      for (const key of observed) {
        if (key.startsWith(`${node}:`)) {
          observed.delete(key);
          invalidate?.activity('', key);
        }
      }
    },
  };
}
