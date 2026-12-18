/**
 * Whether a session's turn has really ended.
 *
 * A parent session goes idle while a background subagent keeps working in a
 * child session. When the child finishes, OpenCode delivers its result to the
 * parent, which runs again and goes idle a second time. So the parent's first
 * idle is a pause, not the end of the turn: anything that treats idle as
 * "done" (goal audits, ready notifications) has to check the children too.
 *
 * Every read answers `null` when OpenCode could not be asked: "could not look"
 * must never pass for "nothing is running".
 */

import { unwrapOpenCodeResponse } from './response-envelope.js';
import { z } from 'zod';

const CHILDREN_PAGE_SIZE = 50;
const CHILDREN_MAX_PAGES = 8;
const MAX_SUBAGENT_DEPTH = 8;
const sessionLineageSchema = z.object({ id: z.string().min(1), parentID: z.string().min(1).nullish() });
const runningShellsSchema = z.array(z.object({
  status: z.string(),
  command: z.string(),
  metadata: z.object({ sessionID: z.string().optional() }).nullish(),
  time: z.object({ started: z.number() }),
}));
const IMAGE_JOB_LIFETIME_MS = 31 * 60 * 1000;
const backgroundJobsSchema = z.array(z.object({
  id: z.string().optional(),
  kind: z.string().min(1),
  sessionID: z.string().min(1),
  status: z.enum(['running', 'completed', 'error', 'cancelled']),
  command: z.string().optional(),
  childSessionID: z.string().optional(),
  time: z.object({ started: z.number() }),
}));

export const isRunningJob = (job, now = Date.now()) => job.status === 'running'
  && (job.kind !== 'image' || now - job.startedAt < IMAGE_JOB_LIFETIME_MS);

export const createSessionActivityProbe = ({ buildOpenCodeUrl, getOpenCodeAuthHeaders, timeoutMs = 10_000, fetchImpl = fetch, supportsBackgroundJobs = true }) => {
  const openCodeGet = async (fetchPath, query, signal = AbortSignal.timeout(timeoutMs)) => {
    const base = buildOpenCodeUrl(fetchPath, '');
    const search = new URLSearchParams(query || {}).toString();
    const response = await fetchImpl(search ? `${base}?${search}` : base, {
      method: 'GET',
      headers: { Accept: 'application/json', ...getOpenCodeAuthHeaders() },
      signal,
    });
    if (!response.ok) {
      throw new Error(`OpenCode GET ${fetchPath} failed with ${response.status}`);
    }
    return unwrapOpenCodeResponse(await response.json().catch(() => null));
  };

  /**
   * `/api/session/active` is global and lists only the sessions running right
   * now (`{ data: { [id]: status } }`), so an absent id is idle.
   */
  const fetchActiveSessionStatuses = async () => {
    const statuses = await openCodeGet('/api/session/active').catch(() => null);
    return statuses && typeof statuses === 'object' && !Array.isArray(statuses) ? statuses : null;
  };

  /**
   * v2 has no `/session/{id}/children`; `GET /api/session?parentID=` lists a
   * parent's subagent sessions, newest first, in cursor pages. Later pages
   * carry the filter inside the cursor, so only the cursor and the limit
   * travel. A parent with more subagents than this walks is unknown (`null`).
   */
  const fetchChildSessionIds = async (sessionId) => {
    const ids = [];
    const seenCursors = new Set();
    let cursor;
    for (let pageNumber = 0; pageNumber < CHILDREN_MAX_PAGES; pageNumber += 1) {
      const page = await openCodeGet('/api/session', {
        limit: String(CHILDREN_PAGE_SIZE),
        ...(cursor ? { cursor } : { parentID: sessionId }),
      }).catch(() => null);
      if (!Array.isArray(page?.data)) return null;
      for (const child of page.data) {
        if (typeof child?.id === 'string' && child.id) ids.push(child.id);
      }
      const next = page.cursor?.next;
      if (!next || page.data.length === 0 || seenCursors.has(next)) return ids;
      seenCursors.add(next);
      cursor = next;
    }
    return null;
  };

  /** True when a subagent of the session is still running; null when unknown. */
  const hasWorkingChildren = async (sessionId, statuses) => {
    const children = await fetchChildSessionIds(sessionId);
    if (!children) return null;
    return children.some((id) => Boolean(statuses[id]));
  };

  /**
   * Queue delivery waits for running descendants, including nested subagents.
   * A chain deeper than `MAX_SUBAGENT_DEPTH` counts as unrelated, as in the
   * UI's ancestor walk, so a deep tree elsewhere cannot hold every queue.
   */
  const hasWorkingDescendants = async (sessionId, statuses) => {
    const parents = new Map();
    const signal = AbortSignal.timeout(timeoutMs);
    let unknown = false;
    for (const activeId of Object.keys(statuses)) {
      if (activeId === sessionId) continue;
      let current = activeId;
      const visited = new Set();
      for (let depth = 0; current && depth < MAX_SUBAGENT_DEPTH; depth += 1) {
        if (signal.aborted) return null;
        if (visited.has(current)) {
          unknown = true;
          break;
        }
        visited.add(current);
        if (!parents.has(current)) {
          const body = await openCodeGet(`/api/session/${encodeURIComponent(current)}`, undefined, signal).catch(() => null);
          const parsed = sessionLineageSchema.safeParse(body);
          parents.set(current, parsed.success && parsed.data.id === current ? parsed.data.parentID ?? null : undefined);
        }
        const parentId = parents.get(current);
        if (parentId === undefined) {
          unknown = true;
          break;
        }
        if (parentId === sessionId) return true;
        current = parentId;
      }
    }
    return unknown ? null : false;
  };

  /**
   * Commands still running in a directory, each with the session that started
   * it (`metadata.sessionID`, set by OpenCode's shell tool). `shell.list` is
   * location-scoped, so the directory travels in the header; name only one
   * that is already running. Null when OpenCode could not be asked.
   */
  const fetchRunningShells = async (directory) => {
    const base = buildOpenCodeUrl('/api/shell', '');
    const response = await fetchImpl(base, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-opencode-directory': encodeURIComponent(directory),
        ...getOpenCodeAuthHeaders(),
      },
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
    if (!response?.ok) return null;
    const parsed = runningShellsSchema.safeParse(unwrapOpenCodeResponse(await response.json().catch(() => null)));
    if (!parsed.success) return null;
    return parsed.data.flatMap((shell) => {
      const owner = shell.metadata?.sessionID;
      if (shell.status !== 'running' || !owner) return [];
      return [{ sessionID: owner, command: shell.command, startedAt: shell.time.started }];
    });
  };

  // job.list (2.2.6+) is global and includes the requested session's descendants.
  // Only a bare unsupported-route 404 permits legacy activity reads. A tagged
  // missing session, ambiguous response or transport failure remains unknown.
  const fetchRunningBackgroundJobs = async (sessionId) => {
    if (!supportsBackgroundJobs) return undefined;
    const base = buildOpenCodeUrl('/api/experimental/job', '');
    const query = new URLSearchParams({ sessionID: sessionId, descendants: 'true', status: 'running' });
    const response = await fetchImpl(`${base}?${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...getOpenCodeAuthHeaders() },
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
    if (!response) return null;
    const text = await response.text().catch(() => null);
    if (text === null) return null;
    if (response.status === 404 && (!text.trim() || text.trim() === 'Not Found')) return undefined;
    if (!response.ok) return null;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return null;
    }
    const parsed = backgroundJobsSchema.safeParse(unwrapOpenCodeResponse(body));
    if (!parsed.success) return null;
    return parsed.data.filter((job) => job.status === 'running').map((job) => ({
      id: job.id, kind: job.kind, sessionID: job.sessionID, command: job.command, childSessionID: job.childSessionID, startedAt: job.time.started,
    }));
  };

  const fetchAllRunningBackgroundJobs = async ({ includeSubagents = true } = {}) => {
    if (!supportsBackgroundJobs) return undefined;
    const base = buildOpenCodeUrl('/api/experimental/job', '');
    const query = new URLSearchParams({ status: 'running' });
    const response = await fetchImpl(`${base}?${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...getOpenCodeAuthHeaders() },
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
    if (!response) return null;
    const text = await response.text().catch(() => null);
    if (text === null) return null;
    if (response.status === 404 && (!text.trim() || text.trim() === 'Not Found')) return undefined;
    if (!response.ok) return null;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return null;
    }
    const parsed = backgroundJobsSchema.safeParse(unwrapOpenCodeResponse(body));
    if (!parsed.success) return null;
    const now = Date.now();
    const mapped = parsed.data
      .map((job) => ({
        id: job.id ?? '',
        kind: job.kind,
        status: job.status,
        sessionID: job.sessionID,
        command: job.command,
        childSessionID: job.childSessionID,
        startedAt: job.time.started,
      }))
      .filter((job) => isRunningJob(job, now) && (includeSubagents || job.kind !== 'subagent'));
    return mapped;
  };

  return { fetchActiveSessionStatuses, fetchChildSessionIds, hasWorkingChildren, hasWorkingDescendants, fetchRunningShells, fetchRunningBackgroundJobs, fetchAllRunningBackgroundJobs };
};
