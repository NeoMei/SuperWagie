import type { GuestProject, GuestSessionRecord } from '@openchamber/sdk';

/** The fixed category folders every creation work lives under; a work is its own project. */
const CREATION_CATEGORY_PATH = /\/Documents\/SuperWagie\/(?:文档|PPT|视频|网页)\//;

export const isCreationProject = (project: GuestProject): boolean =>
  CREATION_CATEGORY_PATH.test(project.directory.replace(/\\/g, '/'));

export const creationProjectIds = (projects: readonly GuestProject[]): string[] =>
  projects.filter(isCreationProject).map((project) => project.id);

/** Live sessions of the open project plus the creation works' sessions, newest
 *  first and deduplicated by id. */
export const mergeSessions = (
  live: readonly GuestSessionRecord[],
  creation: readonly GuestSessionRecord[],
): GuestSessionRecord[] => {
  const byId = new Map<string, GuestSessionRecord>();
  for (const session of creation) byId.set(session.id, session);
  // The live subscription is authoritative for the open project: its copy wins
  // over a snapshot fetched at the same time.
  for (const session of live) byId.set(session.id, session);
  return [...byId.values()].sort((left, right) => right.updatedAt - left.updatedAt);
};

export type SessionStatusKey = 'session.running' | 'session.retrying' | 'session.waitingReply' | 'session.unread' | 'session.idle' | 'session.unknown';
export const sessionStatusKey = (session: GuestSessionRecord): SessionStatusKey => {
  if (session.pendingReply || session.activity === 'waiting-permission' || session.activity === 'waiting-question') return 'session.waitingReply';
  if (session.activity === 'running') return 'session.running';
  if (session.activity === 'retrying') return 'session.retrying';
  if (session.unread) return 'session.unread';
  return session.activity === 'idle' ? 'session.idle' : 'session.unknown';
};
