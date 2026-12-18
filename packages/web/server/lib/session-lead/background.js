import { z } from 'zod';
import { isRunningJob } from '../opencode/session-activity.js';

const updateSchema = z.object({
  data: z.object({
    info: z.object({
      id: z.string(),
      sessionID: z.string(),
      status: z.string(),
      kind: z.enum(['shell', 'image', 'video', 'codemode']),
      time: z.object({ started: z.number() }),
    }),
  }),
});

export function trackBackground({ probe, ownerOf, update, changedOverview, untrack, hasLeads = () => true }) {
  const jobs = new Map();
  const bySession = new Map();
  const remove = (job) => {
    jobs.delete(job.id);
    const ids = bySession.get(job.sessionID);
    ids?.delete(job.id);
    if (!ids?.size) {
      bySession.delete(job.sessionID);
      untrack?.(`job:${job.sessionID}`);
    }
  };
  const put = (job) => {
    const ids = bySession.get(job.sessionID) ?? new Set();
    ids.add(job.id);
    bySession.set(job.sessionID, ids);
    jobs.set(job.id, job);
  };
  const running = new Map();
  const unavailable = new Set();
  let recovery;
  let known = false;
  let retry = false;
  let timer;
  const reconcile = (only) => {
    const now = Date.now();
    for (const key of only ? [only] : new Set([...running.keys(), ...bySession.keys()])) {
      for (const id of bySession.get(key) ?? []) {
        const job = jobs.get(id);
        if (job && !isRunningJob({ ...job, status: 'running' }, now)) remove(job);
      }
      const owner = bySession.has(key) ? ownerOf(key, `job:${key}`) : null;
      if (owner === (running.get(key) ?? null)) continue;
      if (owner) running.set(key, owner);
      else running.delete(key);
      update(`job:${key}`, owner);
    }
    if (!running.size && !retry) {
      clearTimeout(timer);
      timer = undefined;
    } else if (!timer) {
      timer = setTimeout(() => { timer = undefined; void recover(); }, 60_000);
      timer.unref?.();
    }
  };
  const recover = async () => {
    if (!hasLeads()) return;
    const changed = new Set();
    recovery = changed;
    const listed = await probe.fetchAllRunningBackgroundJobs().catch(() => null);
    if (recovery !== changed) return;
    recovery = undefined;
    known = Boolean(listed);
    retry = listed === null;
    if (retry) {
      clearTimeout(timer);
      timer = undefined;
    }
    for (const job of jobs.values()) if (!job.id.includes(':') && !changed.has(job.id)) remove(job);
    for (const job of listed ?? []) {
      if (job.kind !== 'subagent' && !changed.has(job.id) && ownerOf(job.sessionID)) put(job);
    }
    reconcile();
  };
  const observe = (payload, node) => {
    if (!hasLeads()) return;
    const job = updateSchema.safeParse(payload).data?.data.info;
    if (!job) return;
    const id = node ? `${node}:${job.id}` : job.id;
    const sessionID = node ? `${node}:${job.sessionID}` : job.sessionID;
    const previous = running.get(sessionID);
    recovery?.add(id);
    const existing = jobs.get(id);
    if (job.status === 'running' && ownerOf(sessionID)) put({ id, sessionID, kind: job.kind, startedAt: job.time.started });
    else if (existing) remove(existing);
    else return;
    reconcile(sessionID);
    if (node && previous && running.get(sessionID) === previous) changedOverview?.(previous);
  };
  const drop = (node) => {
    for (const job of jobs.values()) {
      if (job.id.startsWith(`${node}:`)) {
        const owner = running.get(job.sessionID);
        if (owner) unavailable.add(owner);
        remove(job);
      }
    }
    reconcile();
  };
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    recovery = undefined;
    known = false;
    retry = false;
    jobs.clear();
    for (const key of bySession.keys()) untrack?.(`job:${key}`);
    bySession.clear();
    running.clear();
    unavailable.clear();
  };
  const snapshot = (owner) => ({
    observedBackgroundOwners: [...running.values()].filter((value) => value === owner).length,
    localJobSnapshot: known ? 'known' : 'unknown',
    remoteJobs: unavailable.has(owner) ? 'unknown' : 'observed events only',
  });
  const remoteWait = (keys, since) => {
    let image = false;
    for (const job of jobs.values()) {
      if (!keys.has(job.sessionID) || job.startedAt < since) continue;
      if (job.kind === 'shell') return 'shell';
      if (job.kind === 'image') image = true;
    }
    return image ? 'image' : undefined;
  };
  return { recover, observe, reconcile, drop, stop, snapshot, remoteWait };
}
