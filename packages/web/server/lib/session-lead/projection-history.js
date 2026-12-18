const sessionKey = (key) => key.replace(/^job:/, '');

export function intervalIndex(journal, owner) {
  const buckets = new Map();
  let size = 0;
  const put = (row) => {
    const span = { member: String(row.member), started: Number(row.started), ended: Number(row.ended) };
    const list = buckets.get(span.member) ?? [];
    list.push(span);
    size += 1;
    buckets.set(span.member, list);
  };
  for (const row of journal.database().all('SELECT member,started,ended FROM lead_intervals WHERE owner=? ORDER BY started', [owner])) put(row);
  const refresh = (member) => {
    const list = buckets.get(member);
    const last = list?.at(-1);
    const rows = journal.database().all(`SELECT member,started,ended FROM lead_intervals
      WHERE owner=? AND member=? AND started>=? ORDER BY started`, [owner, member, last?.started ?? 0]);
    if (last) {
      list?.pop();
      size -= 1;
    }
    for (const row of rows) put(row);
  };
  const snapshot = (live, now) => {
    const timed = {
      has: (key) => Boolean(buckets.get(key)?.length || buckets.get(`job:${key}`)?.length
        || live.has(key) || live.has(`job:${key}`)),
    };
    const intervalsOf = (key) => {
      const result = [];
      for (const member of [key, `job:${key}`]) {
        for (const interval of buckets.get(member) ?? []) result.push(interval);
        const started = live.get(member);
        if (started !== undefined) result.push({ member, started, ended: now, running: true });
      }
      return result;
    };
    return { timed, intervalsOf };
  };
  return { snapshot, refresh, size: () => size };
}

export function directionDependencies() {
  const byMember = new Map();
  const track = (id, members) => {
    for (const key of members) {
      const ids = byMember.get(key) ?? new Set();
      ids.add(id);
      byMember.set(key, ids);
    }
  };
  const invalidate = (dirty, member) => {
    for (const id of byMember.get(sessionKey(member)) ?? []) dirty.add(id);
  };
  return { track, invalidate };
}
