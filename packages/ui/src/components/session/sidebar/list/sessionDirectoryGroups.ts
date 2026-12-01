import type { Session } from '@/lib/opencode/model';
import { normalizePath } from '@/lib/pathNormalization';
import { isSpaceDirectory } from '@/lib/spaces/space-route';
import { formatDirectoryName } from '@/lib/utils';
import type { DirectoryOwner } from '../sessions/sessionOwnership';
import type { SessionGroup } from '../types';
import { buildActiveSessionNode } from './sessionCollection';

/** Root sessions outside registered projects still have a directory in the sidebar. */
export function groupUnownedSessionDirectories(
  roots: readonly Session[],
  owners: ReadonlyMap<string, DirectoryOwner>,
  children: ReadonlyMap<string, readonly Session[]>,
): Map<string, SessionGroup> {
  const groups = new Map<string, SessionGroup>();
  for (const session of roots) {
    if (session.parentID || session.time.archived || owners.has(session.id)) continue;
    const directory = normalizePath(session.directory);
    if (!directory || isSpaceDirectory(directory)) continue;
    let group = groups.get(directory);
    if (!group) {
      group = {
        id: `session-directory:${directory}`, label: formatDirectoryName(directory),
        directory, branch: null, description: null, worktree: null, isMain: true, sessions: [],
      };
      groups.set(directory, group);
    }
    group.sessions.push(buildActiveSessionNode(children, session));
  }
  return groups;
}
