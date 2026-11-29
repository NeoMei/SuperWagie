import type { GuestProject, GuestSessionRecord, GuestWorktree } from '@openchamber/sdk';

/** The fixed root every creation work lives under; a work is its own project. */
const CREATION_ROOT = '/Documents/SuperWagie/';

export const isCreationProject = (project: GuestProject): boolean =>
  project.directory.replace(/\\/g, '/').includes(CREATION_ROOT);

export const creationProjectIds = (projects: readonly GuestProject[]): string[] =>
  projects.filter(isCreationProject).map((project) => project.id);

/** Ready context supplies the physical directory, including a worktree. */
export const contextProjectId = (
  directory: string | null,
  projects: readonly GuestProject[],
  worktrees: ReadonlyMap<string, readonly GuestWorktree[]>,
): string => {
  const normalized = directory?.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return '';
  let owner = '';
  let matchedLength = -1;
  for (const project of projects) {
    const projectDirectory = project.directory.replace(/\\/g, '/').replace(/\/+$/, '');
    const directories = [projectDirectory, ...(worktrees.get(project.id) ?? []).map((worktree) => worktree.directory.replace(/\\/g, '/').replace(/\/+$/, ''))];
    for (const candidate of directories) {
      if ((normalized === candidate || normalized.startsWith(candidate + '/')) && candidate.length > matchedLength) {
        owner = project.id;
        matchedLength = candidate.length;
      }
    }
  }
  return owner;
};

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
