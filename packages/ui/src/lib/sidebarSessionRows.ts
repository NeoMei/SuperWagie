import { CHAT_DRAFT_PROJECT_ID, isChatDirectoryPath } from '@/lib/chatDirectories';
import type { Session } from '@/lib/opencode/model';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { isBtwSession } from '@/lib/sessionBtwMetadata';
import { isSessionPinned } from '@/lib/sessionPins';
import { isSessionInWork } from '@/lib/sessionWorkMetadata';
import { isSpaceDirectory } from '@/lib/spaces/space-route';
import { resolveGlobalSessionDirectory } from '@/stores/globalSessionStructure';
import type { WorktreeMetadata } from '@/types/worktree';

/**
 * Whether the sidebar places `session` under a configured project, worktree,
 * managed chat, or isolated space.
 */
export const isSessionPlacedBySidebar = (
  session: Session,
  projects: readonly { id: string; path: string }[],
  worktreesByProject: ReadonlyMap<string, WorktreeMetadata[]>,
): boolean => {
  const directory = resolveGlobalSessionDirectory(session);
  // A managed chat keeps its identity when its directory no longer sits under
  // the chats root, so the project id admits it too.
  if (isChatDirectoryPath(directory) || session.projectID === CHAT_DRAFT_PROJECT_ID) return true;
  if (isSpaceDirectory(directory)) return true;
  return resolveProjectForSessionDirectory(
    projects as { id: string; path: string }[],
    worktreesByProject as Map<string, WorktreeMetadata[]>,
    directory,
  ) !== null;
};

/**
 * Whether a top-level session has a row in the sidebar, by the rules that hold
 * in every sidebar layout: a /btw fork never does (`partitionSidebarSessions`),
 * a session the sidebar can place under a project, worktree, chat or space
 * does, and so does a pinned or in-work session, which the Pinned and In work
 * zones list whether or not its project still exists. Surfaces that list
 * sessions outside the sidebar (the desktop tray, unread bell, Dock badge) use
 * this, so they all agree.
 */
export const sessionHasSidebarRow = (
  session: Session,
  { isPlaced, isPinned }: { isPlaced: boolean; isPinned: boolean },
): boolean => {
  if (session.parentID || session.time?.archived || isBtwSession(session)) return false;
  return isPlaced || isPinned || isSessionInWork(session);
};

export const canOpenUnreadSession = (
  session: Session,
  options: {
    projects: readonly { id: string; path: string }[];
    worktreesByProject: ReadonlyMap<string, WorktreeMetadata[]>;
    pinnedIds: ReadonlySet<string>;
    owners?: ReadonlyMap<string, { scopeDirectory: string }>;
  },
): boolean => {
  const directory = options.owners?.get(session.id)?.scopeDirectory ?? resolveGlobalSessionDirectory(session);
  if (!directory) return false;
  const isPlaced = Boolean(options.owners?.has(session.id))
    || isSessionPlacedBySidebar(session, options.projects, options.worktreesByProject);
  return sessionHasSidebarRow(session, {
    isPlaced,
    isPinned: isSessionPinned(options.pinnedIds as Set<string>, session.directory, session.id),
  });
};
