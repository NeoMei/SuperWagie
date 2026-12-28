// "Show this session's row in the sidebar" travels through one module: the panel
// asks, the project list answers. The request keeps a number so asking twice for
// one session is two requests, not a repeated state.
import {
  xuangeneFolderKey, xuangeneFolders, xuangeneGroupTasks, type XgParsedTasks,
} from './xuangeneSidebarModel';

type XuangeneRevealRequest = {
  sessionId: string;
  /** Bumped per request; two asks scroll and highlight twice. */
  seq: number;
};

type XuangeneRevealTarget =
  | {
    taskId: string;
    /** The virtual list's row key. */
    rowKey: string;
    /** The collapse key of the task's directory. */
    folderKey: string;
  }
  | {
    sessionId: string;
    /** Matches appendTrees' key for a local session row: `${folderKey}:session:${sessionId}`. */
    rowKey: string;
    folderKey: string;
  };

type XuangeneRevealSession = {
  directory: string | null;
  /** Session metadata carries `openchamber.xuangene.projectGroup`; its directory gets a synthetic folder. */
  projectGroup?: boolean;
};

let current: XuangeneRevealRequest | null = null;
const listeners = new Set<() => void>();

export const revealXuangeneSession = (sessionId: string): void => {
  current = { sessionId, seq: (current?.seq ?? 0) + 1 };
  for (const listener of [...listeners]) listener();
};

export const getXuangeneReveal = (): XuangeneRevealRequest | null => current;

export const subscribeXuangeneReveal = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * The task this session belongs to, if the sidebar can show it. The section is
 * already filtered by the locally deleted ids, so a deleted task reads as
 * "not found" here.
 */
export const xuangeneRevealTarget = (
  section: XgParsedTasks | null,
  sessionId: string,
  session?: XuangeneRevealSession | null,
): XuangeneRevealTarget | null => {
  if (!section || section.kind !== 'groups') return null;
  const task = section.groups
    .filter((group) => group.id !== 'pending')
    .flatMap((group) => xuangeneGroupTasks(group))
    .find((entry) => entry.sessionId === sessionId);
  if (task) {
    return {
      taskId: task.taskId,
      rowKey: `xuangene:task:${task.taskId}`,
      folderKey: xuangeneFolderKey(task.directory ?? ''),
    };
  }
  const directory = session?.directory?.trim();
  if (!directory) return null;
  const folderKey = xuangeneFolderKey(directory);
  const inTaskFolder = xuangeneFolders(section).some((folder) => folder.key === folderKey);
  if (!inTaskFolder && !session?.projectGroup) return null;
  return {
    sessionId,
    rowKey: `${folderKey}:session:${sessionId}`,
    folderKey,
  };
};
