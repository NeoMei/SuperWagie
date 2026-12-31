import type { Session } from '@/lib/opencode/model';
import type { SessionFolder, SessionFoldersMap } from '@/stores/useSessionFoldersStore';
import { compareSessionsByLifecycleOrder, EMPTY_SESSION_ORDER_RANKS } from '@/sync/session-ordering';
import { isSessionPinned } from '@/lib/sessionPins';
import type { GroupSearchData, SessionGroup, SessionNode } from './types';
import type { ProjectSection } from './projects/sessionProjectRender';
import { buildGroupRenderDescriptors } from './projects/sessionProjectRender';
import { normalizeFolderRoots, selectFolderIdsForProjection, selectFolderRootNodes, type BlockingBadgeSessionScope } from './sessions/sessionNodeItemUtils';
import { getSessionFolderIdentityKey, getSessionFolderOwnerKey, getSessionFolderScopes, isArchivedFolderScope } from './sessions/sessionFolderIdentity';
import type { SessionRowOrderEntry } from './sessions/sessionRowOrder';
import { computeSessionTreeGuides, type SessionTreeGuide } from './sessions/sessionTreeGeometry';
import { countSessionTreeQueryMatches } from './recent/activitySections';
import { EMPTY_MULTI_RUN_INDEX, type MultiRunIndex, type MultiRunSummary } from '@/lib/multirun/runs';
import { categoryOfProjectPath, WORK_CATEGORIES, type WorkCategory, type WorkCategoryHeaderKey } from '@/lib/creation';
import {
  XUANGENE_HEADER_KEY, xuangeneFolderKey, xuangeneFolders,
  type XgSidebarMessageId, type XgSidebarSection, type XgSidebarTask,
} from './xuangene/xuangeneSidebarModel';
import type { VisibleSidebarSection } from './sections/sectionMembership';
import { normalizePath } from './utils';

export type SessionSidebarActivityItem = {
  node: SessionNode;
  blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[];
  projectId: string | null;
  groupDirectory: string | null;
  secondaryMeta: { projectLabel?: string | null; branchLabel?: string | null } | null;
  getSecondaryMeta?: (sessionId: string) => SessionSidebarActivityItem['secondaryMeta'];
  /** Search matches in the session's whole tree, for zone rows whose node drops its children. */
  searchMatchCount?: number;
};

// 'timeline' is the List view's one list of every project's sessions when it
// sorts them by time. 'section:<id>' is a user-defined custom section.
export type SessionSidebarActivityKey = 'pinned' | 'work' | 'chats' | 'timeline' | `section:${string}`;

/** Builtin activity sections; the display menu's Collapse all / Expand all drive them with custom sections and projects. */
export const SIDEBAR_ACTIVITY_KEYS: readonly ('chats' | 'pinned' | 'work' | 'timeline')[] = ['chats', 'pinned', 'work', 'timeline'];

// 'project' is a one-line file tree row of the grouped view. Timeline rows
// have no left gutter and carry their status on the right: 'timeline' is a
// two-line row under its project header; 'timeline-mixed' is the same row in
// Pinned and In work, where sessions of every project mix, so its second line
// opens with the project's icon; 'timeline-by-time' is the row of the List
// view's list by time, three lines with the project's name on the first;
// 'mixed-compact' is the two-line row on one line, the Tree view's default
// for Pinned and In work; 'timeline-chat' is a one-line Chats row in List,
// 'tree-chat' the same row in Tree.
export type SessionSidebarRenderContext = 'project' | 'timeline' | 'timeline-mixed' | 'timeline-by-time' | 'mixed-compact' | 'timeline-chat' | 'tree-chat';

/**
 * Rows that keep the tree's geometry and its slot left of the title, which
 * shows the live state: everything in Tree but the detailed zone rows. List
 * rows are flat and show the state on the right.
 */
export const hasTreeSlotContext = (context: SessionSidebarRenderContext): boolean => (
  context === 'project' || context === 'mixed-compact' || context === 'tree-chat'
);

/** Rows that render through `SessionTimelineRowBody` with two or three lines. */
export const isMultiLineTimelineContext = (context: SessionSidebarRenderContext): boolean => (
  context === 'timeline' || context === 'timeline-mixed' || context === 'timeline-by-time'
);

/** Flat zone and timeline rows never expand: a run row opens its overview instead. */
const isNeverExpandedContext = (context: SessionSidebarRenderContext): boolean => (
  isMultiLineTimelineContext(context) || context === 'mixed-compact'
);

export type SessionSidebarViewMode = 'projects' | 'timeline';

/** How the List view lays out project sessions: under their project, or in one list by time. */
export type SessionSidebarListGrouping = 'project' | 'time';

export type SessionSidebarGroupStatus = {
  state: 'ready' | 'loading' | 'load-failed' | 'initialization-failed' | 'permission-denied';
  directory: string | null;
  canGrantAccess: boolean;
};

export type SessionSidebarOwnerAuthority = {
  scopeKeys: readonly string[];
  complete: boolean;
};

// `treeGuides`: the guide lines a Tree row draws over itself, framing the
// children of an open worktree, folder, session or run.
type RowBase = { key: string; estimateSize: number; treeGuides?: readonly SessionTreeGuide[] };

export type SessionSidebarRow =
  | (RowBase & { kind: 'activity-header'; activityKey: SessionSidebarActivityKey; label?: string; preview?: boolean; collapsed: boolean; forceExpanded: boolean })
  | (RowBase & { kind: 'category-header'; category: WorkCategoryHeaderKey; collapsed: boolean; forceExpanded: boolean })
  | (RowBase & { kind: 'project-header'; section: ProjectSection; collapsed: boolean; forceExpanded: boolean })
  // `empty`: nothing to list under the header, so it offers no chevron.
  | (RowBase & { kind: 'group-header'; group: SessionGroup; groupKey: string; projectId: string | null; collapsed: boolean; forceExpanded: boolean; empty: boolean; allSessions: readonly Session[] })
  | (RowBase & { kind: 'folder-header'; depth: number; group: SessionGroup; folder: SessionFolder; displayName: string; scopeKey: string; scopeDirectory: string | null; ownerKey: string | null; nodes: readonly SessionNode[]; activityNodes: readonly SessionNode[]; projectId: string | null; archived: boolean; collapsed: boolean; forceExpanded: boolean; empty: boolean; deleteSessions: readonly Session[]; subFolderCount: number; dropEnabled: boolean })
  | (RowBase & { kind: 'session'; node: SessionNode; blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[]; depth: number; projectId: string | null; groupDirectory: string | null; ownerKey: string | null; selectionScopeKey: string | null; archived: boolean; renderContext: SessionSidebarRenderContext; secondaryMeta: SessionSidebarActivityItem['secondaryMeta'] })
  // A multi-run: one derived parent row over its member sessions. It is not a
  // session, so it never enters selection, and its lanes render as session
  // rows one level deeper when it is expanded.
  | (RowBase & { kind: 'run'; run: MultiRunSummary; depth: number; laneNodes: readonly SessionNode[]; blockingSessionIds: readonly string[]; projectId: string | null; projectLabel: string | null; groupDirectory: string | null; renderContext: SessionSidebarRenderContext; expansionKey: string; expanded: boolean; forceExpanded: boolean })
  // The rows below line up with the text of the rows they close: `flat` with
  // gutterless timeline-style rows, otherwise with the tree level `depth`.
  | (RowBase & { kind: 'empty'; emptyKind: 'sidebar' | 'search' | 'archived' | 'section'; depth?: number })
  | (RowBase & { kind: 'status'; status: SessionSidebarGroupStatus; group: SessionGroup; groupKey: string; depth?: number; flat?: boolean })
  | (RowBase & { kind: 'show-control'; control: 'more' | 'fewer'; containerKey: string; currentCount: number; increment: number; depth?: number; flat?: boolean })
  // Xuangene's task list: one block between the zones and the projects, listing
  // a folder per directory and the sessions under it. Its folders collapse
  // through the same store as the sidebar's own groups, so the keys come from
  // xuangeneSidebarModel.
  | (RowBase & { kind: 'xuangene-header'; pending: number; collapsed: boolean })
  | (RowBase & { kind: 'xuangene-folder'; collapseKey: string; directory: string; projectTitles: readonly (string | null)[]; count: number; collapsed: boolean; tasks: XgSidebarTask[] })
  | (RowBase & {
    kind: 'xuangene-task';
    task: XgSidebarTask;
    /** Muted workspace suffix; only set when the section lists more than one workspace. */
    workspaceLabel: string | null;
  })
  | (RowBase & { kind: 'xuangene-message'; messageId: XgSidebarMessageId });

export type SessionSidebarStickyHeader = {
  rowIndex: number;
  kind: 'activity' | 'project';
  id: string;
};

export type SessionSidebarFolderTarget = {
  rowKey: string;
  scopeKey: string;
  folderId: string;
  ownerKey: string;
  enabled: boolean;
};

export type SessionSidebarRowModel = {
  rows: readonly SessionSidebarRow[];
  selectionEntries: readonly SessionRowOrderEntry[];
  selectionDescendantIds: readonly string[];
  rowIndexByKey: ReadonlyMap<string, number>;
  stickyHeaders: readonly SessionSidebarStickyHeader[];
  folderDropTargets: readonly SessionSidebarFolderTarget[];
  folderAuthorityByOwner: ReadonlyMap<string, SessionSidebarOwnerAuthority>;
  sessionById: ReadonlyMap<string, Session>;
  searchMatchCount: number;
};

export type SessionSidebarRowModelArgs = {
  mode: 'normal' | 'search';
  /**
   * Projects renders the project/worktree tree. Timeline renders one header
   * per project over a flat, lifecycle-ordered list of its non-archived root
   * sessions, with no worktree groups or folders.
   */
  viewMode?: SessionSidebarViewMode;
  /**
   * Timeline only. `time` replaces the project headers with one list of
   * every project's sessions under a single zone header, in lifecycle order
   * with no reveal limit; sessions listed in Pinned or In work leave it.
   */
  listGrouping?: SessionSidebarListGrouping;
  sections: readonly ProjectSection[];
  authoritativeSections: readonly ProjectSection[];
  chatGroup: SessionGroup | null;
  /** Every non-archived root project session with its project, in lifecycle order. */
  timelineItems?: readonly SessionSidebarActivityItem[];
  /**
   * Pinned sessions and sessions in work, already ordered and
   * search-filtered. Each zone renders as its own block at the top, and its
   * sessions stay under their project too. Search lists each of them once,
   * in its zone.
   */
  pinnedItems?: readonly SessionSidebarActivityItem[];
  workItems?: readonly SessionSidebarActivityItem[];
  /** Every session listed in the Pinned or In work zone. */
  zoneSessionIds?: ReadonlySet<string>;
  /** Pinned and In work rows in the Tree view: two lines when set, one otherwise. */
  detailedZoneRows?: boolean;
  foldersMap: SessionFoldersMap;
  groupSearchDataByGroup: WeakMap<SessionGroup, GroupSearchData>;
  normalizedQuery: string;
  collapsedProjects: ReadonlySet<string>;
  collapsedGroups: ReadonlySet<string>;
  collapsedFolders: ReadonlySet<string>;
  collapsedActivities: ReadonlySet<string>;
  /** Category headers (chat, document, deck, video, page). Search forces them open. */
  collapsedCategories?: ReadonlySet<string>;
  expandedParents: ReadonlySet<string>;
  visibleCountByContainer: ReadonlyMap<string, number>;
  pinnedSessionIds: ReadonlySet<string>;
  sessionOrderIndex: ReadonlyMap<string, number>;
  groupStatusByKey: ReadonlyMap<string, SessionSidebarGroupStatus>;
  folderAuthorityByOwner: ReadonlyMap<string, SessionSidebarOwnerAuthority>;
  activeProjectId: string | null;
  singleProjectMode: boolean;
  singleProjectId: string | null;
  showOnlyMainWorkspace: boolean;
  hideDirectoryControls: boolean;
  sessionBatchSize?: number;
  /** Active multi-runs; their member sessions collapse into one run row per container. */
  runIndex?: MultiRunIndex;
  /** Xuangene's task group; null when the extension is absent or paused. */
  xuangene?: XgSidebarSection | null;
  /** Pending project group invites, counted with the waiting tasks in the header badge. */
  xuangeneGroupInvites?: number;
  /** Pending workspace invites, counted with tasks and group invites in the header badge. */
  xuangeneWorkspaceInvites?: number;
  /** Collapse store keys for the Xuangene headers and directories. */
  collapsedXuangene?: ReadonlySet<string>;
  /**
   * Active root session nodes by `normalizePath(session.directory)`, shown
   * under the Xuangene folder of their directory.
   */
  xuangeneLocalNodesByDirectory?: ReadonlyMap<string, readonly SessionNode[]>;
  /** Ordered builtin and custom sidebar sections with resolved membership. */
  sidebarSections?: {
    visible: readonly VisibleSidebarSection[];
    customItemsById: ReadonlyMap<string, readonly SessionSidebarActivityItem[]>;
    customProjectIdsById: ReadonlyMap<string, readonly string[]>;
    claimedSessionIds: ReadonlySet<string>;
    claimedProjectIds: ReadonlySet<string>;
  };
};

type RunEntry = { run: MultiRunSummary; lanes: SessionNode[] };
type SidebarEntry = SessionNode | RunEntry;

const isRunEntry = (entry: SidebarEntry): entry is RunEntry => 'run' in entry;

export const runExpansionKey = (renderContext: SessionSidebarRenderContext, runKey: string): string => (
  `${renderContext}:active:run:${runKey}`
);

/**
 * Replaces the member sessions of each run with one entry at the position of
 * its first member (entries arrive in display order). Archived lists never
 * collapse: archived sessions are not run members.
 */
const collapseRunEntries = (nodes: readonly SessionNode[], runIndex: MultiRunIndex, archived: boolean): SidebarEntry[] => {
  if (archived || runIndex.runKeyBySessionId.size === 0) return [...nodes];
  const entries: SidebarEntry[] = [];
  const byRun = new Map<string, RunEntry>();
  for (const node of nodes) {
    const runKey = runIndex.runKeyBySessionId.get(node.session.id);
    const run = runKey ? runIndex.runs.get(runKey) : undefined;
    if (!run) {
      entries.push(node);
      continue;
    }
    const existing = byRun.get(run.key);
    if (existing) {
      existing.lanes.push(node);
      continue;
    }
    const entry: RunEntry = { run, lanes: [node] };
    byRun.set(run.key, entry);
    entries.push(entry);
  }
  for (const entry of byRun.values()) {
    const order = new Map(entry.run.memberIds.map((id, index) => [id, index]));
    entry.lanes.sort((left, right) => (order.get(left.session.id) ?? 0) - (order.get(right.session.id) ?? 0));
  }
  return entries;
};

/**
 * How many sessions of search-filtered trees a group reports as matches: for
 * a `ses_` id query the exact id only, otherwise every session the search
 * kept. Group search data and the row model both count with this, so taking
 * trees out of a group takes exactly their share out of its count.
 */
export const countSessionSearchMatches = (nodes: readonly SessionNode[], normalizedQuery: string): number => {
  const idQuery = normalizedQuery.trim().toLowerCase();
  const isIdQuery = idQuery.startsWith('ses_');
  const count = (list: readonly SessionNode[]): number => list.reduce((total, node) => (
    total + (!isIdQuery || node.session.id.toLowerCase() === idQuery ? 1 : 0) + count(node.children)
  ), 0);
  return count(nodes);
};

const EMPTY_FOLDERS: readonly SessionFolder[] = [];
const EMPTY_ZONE_SESSION_IDS: ReadonlySet<string> = new Set();
const SESSION_ESTIMATE = 32;
const TIMELINE_SESSION_ESTIMATE = 52;
const EMPTY_XUANGENE_COLLAPSED: ReadonlySet<string> = new Set();
// A third fixed line: the 20px title line and its 1px gap.
const TIMELINE_THREE_LINE_ESTIMATE = TIMELINE_SESSION_ESTIMATE + 21;
const estimateSessionRow = (context: SessionSidebarRenderContext): number => {
  if (context === 'timeline-by-time') return TIMELINE_THREE_LINE_ESTIMATE;
  return isMultiLineTimelineContext(context) ? TIMELINE_SESSION_ESTIMATE : SESSION_ESTIMATE;
};
// Chats open on a short page in both views, with pinned chats on top of it.
const CHATS_INITIAL_LIMIT = 3;
const CHATS_INCREMENT = 7;
// Project and worktree lists reveal 7 sessions per page in both views.
const SESSIONS_INITIAL_LIMIT = 7;
const SESSIONS_INCREMENT = 7;

/** Show more / Show fewer state of a project's session list in the timeline. */
export const timelineProjectContainerKey = (projectId: string): string => `timeline-project:${projectId}`;
const HEADER_ESTIMATE = 32;
const STATUS_ESTIMATE = 28;

/**
 * A row's level in the drawn tree, or null for a row outside it: headers of
 * projects and zones, Show more and status lines, and the flat List rows.
 * Worktree, space and archive headers open the tree at level 0.
 */
const treeLevelOf = (row: SessionSidebarRow): number | null => {
  switch (row.kind) {
    case 'group-header': return 0;
    case 'folder-header': return row.depth;
    case 'session':
    case 'run': return hasTreeSlotContext(row.renderContext) ? row.depth : null;
    default: return null;
  }
};

const compareNodes = (
  left: SessionNode,
  right: SessionNode,
  pinnedSessionIds: Set<string>,
  sessionOrderIndex: ReadonlyMap<string, number>,
): number => {
  const leftIndex = sessionOrderIndex.get(left.session.id);
  const rightIndex = sessionOrderIndex.get(right.session.id);
  if (leftIndex !== undefined || rightIndex !== undefined) {
    if (leftIndex === undefined) return 1;
    if (rightIndex === undefined) return -1;
    if (leftIndex !== rightIndex) return leftIndex - rightIndex;
  }
  return compareSessionsByLifecycleOrder(left.session, right.session, pinnedSessionIds, EMPTY_SESSION_ORDER_RANKS);
};

type FolderProjection = {
  folder: SessionFolder;
  scopeKey: string;
  scopeDirectory: string | null;
  ownerKey: string | null;
  nodes: readonly SessionNode[];
};

/** A project-group session carries the group identity the host writes at creation. */
const isXuangeneProjectGroupSession = (session: Session): boolean => {
  // SAFETY: the host writes `openchamber.xuangene.projectGroup` as a truthy
  // object on project-group sessions; reading its presence is all this needs.
  const openchamber = session.metadata?.openchamber as { xuangene?: { projectGroup?: unknown } } | undefined;
  return Boolean(openchamber?.xuangene?.projectGroup);
};

type IndexedSessionNodes = {
  byId: ReadonlyMap<string, SessionNode>;
  sessionsById: ReadonlyMap<string, Session>;
  preorderIds: readonly string[];
  subtreeRangeByNode: WeakMap<SessionNode, readonly [start: number, end: number]>;
};

const indexNodes = (roots: readonly SessionNode[]): IndexedSessionNodes => {
  const byId = new Map<string, SessionNode>();
  const sessionsById = new Map<string, Session>();
  const preorderIds: string[] = [];
  const subtreeRangeByNode = new WeakMap<SessionNode, readonly [start: number, end: number]>();
  const stack: Array<{ node: SessionNode; visited: boolean }> = roots.map((node) => ({ node, visited: false })).reverse();
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    if (!entry.visited) {
      byId.set(entry.node.session.id, entry.node);
      sessionsById.set(entry.node.session.id, entry.node.session);
      const start = preorderIds.length;
      preorderIds.push(entry.node.session.id);
      subtreeRangeByNode.set(entry.node, [start, start + 1]);
      stack.push({ node: entry.node, visited: true });
      for (let index = entry.node.children.length - 1; index >= 0; index -= 1) {
        const child = entry.node.children[index];
        if (child) stack.push({ node: child, visited: false });
      }
      continue;
    }
    const current = subtreeRangeByNode.get(entry.node);
    if (current) subtreeRangeByNode.set(entry.node, Object.freeze([current[0], preorderIds.length]));
  }
  return { byId, sessionsById, preorderIds: Object.freeze(preorderIds), subtreeRangeByNode };
};

const expandedKey = (renderContext: SessionSidebarRenderContext, archived: boolean, id: string): string => (
  `${renderContext}:${archived ? 'archived' : 'active'}:${id}`
);

export const resolveSessionSidebarStickyHeader = (
  stickyHeaders: readonly SessionSidebarStickyHeader[],
  firstVisibleIndex: number,
): SessionSidebarStickyHeader | null => {
  let result: SessionSidebarStickyHeader | null = null;
  for (const descriptor of stickyHeaders) {
    if (descriptor.rowIndex > firstVisibleIndex) break;
    result = descriptor;
  }
  return result;
};

export const buildSessionSidebarRowModel = (args: SessionSidebarRowModelArgs): SessionSidebarRowModel => {
  const rows: SessionSidebarRow[] = [];
  const selectionEntries: SessionRowOrderEntry[] = [];
  const selectionDescendantIds: string[] = [];
  const stickyHeaders: SessionSidebarStickyHeader[] = [];
  const folderDropTargets: SessionSidebarFolderTarget[] = [];
  const sessionById = new Map<string, Session>();
  const keyOccurrences = new Map<string, number>();
  const search = args.mode === 'search';
  const pinned = args.pinnedSessionIds instanceof Set ? args.pinnedSessionIds : new Set(args.pinnedSessionIds);
  const inZone = args.zoneSessionIds ?? EMPTY_ZONE_SESSION_IDS;
  const claimedSessionIds = args.sidebarSections?.claimedSessionIds ?? EMPTY_ZONE_SESSION_IDS;
  // A pinned session or one in work also stays in its project unless claimed;
  // search always lists each session once, in its zone, so its count and rows agree.
  const isMovedToZone = (sessionId: string): boolean => (
    search ? inZone.has(sessionId) : claimedSessionIds.has(sessionId)
  );
  let searchMatchCount = 0;

  const authoritativeRoots = [
    ...args.authoritativeSections.flatMap((section) => section.groups.flatMap((group) => group.sessions)),
    ...(args.chatGroup?.sessions ?? []),
  ];
  const authorityStack = [...authoritativeRoots];
  while (authorityStack.length > 0) {
    const node = authorityStack.pop();
    if (!node) continue;
    sessionById.set(node.session.id, node.session);
    authorityStack.push(...node.children);
  }

  const keyFor = (base: string): string => {
    const occurrence = keyOccurrences.get(base) ?? 0;
    keyOccurrences.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}:${occurrence}`;
  };
  const push = (row: SessionSidebarRow): void => {
    rows.push(Object.freeze(row));
  };
  type AppendOptions = {
    nodes: readonly SessionNode[];
    blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[];
    containerKey: string;
    projectId: string | null;
    groupDirectory: string | null;
    ownerKey: string | null;
    selectionScopeKey: string | null;
    archived: boolean;
    renderContext: SessionSidebarRenderContext;
    secondaryMeta?: SessionSidebarActivityItem['secondaryMeta'];
    getSecondaryMeta?: SessionSidebarActivityItem['getSecondaryMeta'];
    // Per-row badge scopes for containers whose top rows come from different
    // activity items, such as the lanes of a multi-run.
    getBlockingBadgeSessionScopes?: (sessionId: string) => readonly BlockingBadgeSessionScope[] | undefined;
    indexedNodes?: IndexedSessionNodes;
    selectionPoolOffset?: number;
    // Nesting level of the container's top rows: 1 inside a folder, so its
    // sessions indent under the folder header like subagent children do.
    baseDepth?: number;
  };
  const runIndex = args.runIndex ?? EMPTY_MULTI_RUN_INDEX;
  const appendRun = (entry: RunEntry, options: AppendOptions): void => {
    const expansionKey = runExpansionKey(options.renderContext, entry.run.key);
    // Timeline rows never expand; the overview lists the lanes.
    const expanded = !isNeverExpandedContext(options.renderContext) && (search || args.expandedParents.has(expansionKey));
    const firstLaneId = entry.lanes[0]?.session.id;
    const meta = firstLaneId && options.getSecondaryMeta ? options.getSecondaryMeta(firstLaneId) : options.secondaryMeta;
    // Activity lanes come without their subagent rows, so the sessions whose
    // requests block a lane (the lane and its hidden subagents) ride along for
    // the run row's badge.
    const blockingSessionIds = Object.freeze([...new Set(entry.lanes.flatMap((lane) => (
      options.getBlockingBadgeSessionScopes?.(lane.session.id) ?? []
    ).flatMap((scope) => scope.sessionIDs)))]);
    push({
      kind: 'run',
      key: keyFor(`${options.containerKey}:run:${entry.run.key}`),
      estimateSize: estimateSessionRow(options.renderContext),
      run: entry.run,
      depth: options.baseDepth ?? 0,
      laneNodes: Object.freeze([...entry.lanes]),
      blockingSessionIds,
      projectId: options.projectId,
      projectLabel: meta?.projectLabel ?? null,
      groupDirectory: options.groupDirectory,
      renderContext: options.renderContext,
      expansionKey,
      expanded,
      forceExpanded: search,
    });
    if (!expanded) return;
    appendTrees(entry.lanes, (options.baseDepth ?? 0) + 1, options);
  };
  const appendSessions = (options: AppendOptions): void => {
    for (const entry of collapseRunEntries(options.nodes, runIndex, options.archived)) {
      if (isRunEntry(entry)) appendRun(entry, options);
      else appendTrees([entry], options.baseDepth ?? 0, options);
    }
  };
  const appendTrees = (nodes: readonly SessionNode[], baseDepth: number, options: AppendOptions): void => {
    const stack = [...nodes].reverse().map((node) => ({ node, depth: baseDepth, directory: options.groupDirectory }));
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      const rowKey = keyFor(`${options.containerKey}:session:${current.node.session.id}`);
      const directory = current.node.session.directory ?? current.directory;
      sessionById.set(current.node.session.id, current.node.session);
      push({
        kind: 'session',
        key: rowKey,
        estimateSize: estimateSessionRow(options.renderContext),
        node: current.node,
        blockingBadgeSessionScopes: current.depth === baseDepth
          ? options.getBlockingBadgeSessionScopes?.(current.node.session.id) ?? options.blockingBadgeSessionScopes
          : undefined,
        depth: current.depth,
        projectId: options.projectId,
        groupDirectory: current.directory,
        ownerKey: options.ownerKey,
        selectionScopeKey: options.selectionScopeKey,
        archived: options.archived,
        renderContext: options.renderContext,
        secondaryMeta: options.getSecondaryMeta
          ? options.getSecondaryMeta(current.node.session.id)
          : options.secondaryMeta ?? null,
      });
      const subtreeRange = options.indexedNodes?.subtreeRangeByNode.get(current.node);
      const descendantRange = subtreeRange && subtreeRange[1] > subtreeRange[0] + 1
        ? Object.freeze([
          (options.selectionPoolOffset ?? 0) + subtreeRange[0] + 1,
          (options.selectionPoolOffset ?? 0) + subtreeRange[1],
        ] as const)
        : undefined;
      selectionEntries.push(Object.freeze({
        id: current.node.session.id,
        rowKey,
        scopeKey: options.selectionScopeKey,
        archived: options.archived,
        descendantRange,
      }));
      if (!search && !args.expandedParents.has(expandedKey(options.renderContext, options.archived, current.node.session.id))) continue;
      for (let index = current.node.children.length - 1; index >= 0; index -= 1) {
        const child = current.node.children[index];
        if (child) stack.push({ node: child, depth: current.depth + 1, directory });
      }
    }
  };

  // A group's search matches once the trees listed in a zone are taken out:
  // those render in Pinned or In work, which counts them. Zero means nothing to show.
  const groupSearchMatches = (group: SessionGroup): number => {
    const searchData = args.groupSearchDataByGroup.get(group);
    if (searchData?.hasMatch !== true) return 0;
    const movedToZone = inZone.size > 0 ? searchData.filteredNodes.filter((node) => isMovedToZone(node.session.id)) : [];
    const sessionMatches = Math.max(0, searchData.matchedSessionCount - countSessionSearchMatches(movedToZone, args.normalizedQuery));
    return sessionMatches + searchData.folderNameMatchCount + (searchData.groupMatches ? 1 : 0);
  };

  const appendGroup = (
    group: SessionGroup,
    groupKey: string,
    projectId: string | null,
    hideHeader: boolean,
    limits?: { initial?: number; increment?: number; pinnedAlwaysVisible?: boolean; renderContext: SessionSidebarRenderContext },
  ): void => {
    const searchData = args.groupSearchDataByGroup.get(group);
    if (search) {
      const matches = groupSearchMatches(group);
      if (matches === 0) return;
      searchMatchCount += matches;
    }
    const sourceNodes = (search ? searchData?.filteredNodes ?? [] : group.sessions)
      .filter((node) => !isMovedToZone(node.session.id))
      .sort((left, right) => compareNodes(left, right, pinned, args.sessionOrderIndex));
    const indexed = indexNodes(sourceNodes);
    const selectionPoolOffset = selectionDescendantIds.length;
    selectionDescendantIds.push(...indexed.preorderIds);
    for (const [id, session] of indexed.sessionsById) sessionById.set(id, session);
    const ownerKey = getSessionFolderOwnerKey(projectId, group.directory);
    const storedCollapsed = !search && args.collapsedGroups.has(groupKey);
    // A worktree, space or archive header is a tree node of its own: its
    // folders and sessions sit one level under it. The project root group has
    // no header, so its contents sit right under the project.
    const contentDepth = hideHeader ? 0 : 1;
    // Chats render gutterless rows in List; in Tree they keep the slot.
    const flat = limits !== undefined && !hasTreeSlotContext(limits.renderContext);
    const status = args.groupStatusByKey.get(groupKey);
    const groupLoaded = !status || status.state === 'ready';
    // Nothing to list: no sessions, no folders, and no loading or failure
    // line to show.
    const empty = sourceNodes.length === 0
      && groupLoaded
      && getSessionFolderScopes(group).every(({ scopeKey }) => (args.foldersMap[scopeKey] ?? EMPTY_FOLDERS).length === 0);
    if (!hideHeader) {
      const allSessions = indexed.preorderIds.flatMap((id) => indexed.sessionsById.get(id) ?? []);
      push({ kind: 'group-header', key: `${groupKey}:header`, estimateSize: HEADER_ESTIMATE, group, groupKey, projectId, collapsed: storedCollapsed && !empty, forceExpanded: search, empty, allSessions: Object.freeze(allSessions) });
    }
    // An empty group is always open, so its first session shows at once.
    if (storedCollapsed && !empty) return;

    const folderEntries = getSessionFolderScopes(group).flatMap(({ scopeKey, directory }) => (
      (args.foldersMap[scopeKey] ?? EMPTY_FOLDERS).map((folder): FolderProjection => ({
        folder,
        scopeKey,
        scopeDirectory: directory,
        ownerKey,
        nodes: selectFolderRootNodes(folder.sessionIds, indexed.byId).sort((left, right) => compareNodes(left, right, pinned, args.sessionOrderIndex)),
      }))
    ));
    const visibleFolderKeys = selectFolderIdsForProjection(folderEntries.map((entry) => ({
      id: entry.folder.id,
      name: entry.folder.name,
      parentId: entry.folder.parentId,
      nodeCount: entry.nodes.length,
    })), { archivedBucket: group.isArchivedBucket === true, searchQuery: search ? args.normalizedQuery : '' });
    const visibleFolders = folderEntries.filter((entry) => visibleFolderKeys.has(entry.folder.id));
    const entryByIdentity = new Map(visibleFolders.map((entry) => [getSessionFolderIdentityKey(entry.scopeKey, entry.folder.id), entry]));
    const childFolders = new Map<string, FolderProjection[]>();
    for (const entry of visibleFolders) {
      if (!entry.folder.parentId) continue;
      const parentKey = getSessionFolderIdentityKey(entry.scopeKey, entry.folder.parentId);
      const list = childFolders.get(parentKey) ?? [];
      list.push(entry);
      childFolders.set(parentKey, list);
    }
    const roots = normalizeFolderRoots(visibleFolders.map((entry) => ({ ...entry.folder, scopeKey: entry.scopeKey })))
      .map((folder) => entryByIdentity.get(getSessionFolderIdentityKey(folder.scopeKey ?? '', folder.id)))
      .filter((entry): entry is FolderProjection => Boolean(entry));
    const sessionsInFolders = new Set(visibleFolders.flatMap((entry) => entry.folder.sessionIds));
    const ungrouped = sourceNodes.filter((node) => !sessionsInFolders.has(node.session.id));

    const folderSessionsByIdentity = new Map<string, readonly Session[]>();
    const folderStack = roots.map((folder) => ({ folder, visited: false }));
    const seenFolderIds = new Set<string>();
    while (folderStack.length > 0) {
      const current = folderStack.pop();
      if (!current) continue;
      const identity = getSessionFolderIdentityKey(current.folder.scopeKey, current.folder.folder.id);
      if (!current.visited) {
        if (seenFolderIds.has(identity)) continue;
        seenFolderIds.add(identity);
        folderStack.push({ folder: current.folder, visited: true });
        for (const child of childFolders.get(identity) ?? []) folderStack.push({ folder: child, visited: false });
        continue;
      }
      const sessions = current.folder.nodes.flatMap((node) => {
        const range = indexed.subtreeRangeByNode.get(node);
        return range ? indexed.preorderIds.slice(range[0], range[1]).flatMap((id) => indexed.sessionsById.get(id) ?? []) : [node.session];
      });
      for (const child of childFolders.get(identity) ?? []) {
        sessions.push(...(folderSessionsByIdentity.get(getSessionFolderIdentityKey(child.scopeKey, child.folder.id)) ?? []));
      }
      folderSessionsByIdentity.set(identity, Object.freeze(sessions));
    }

    const renderedFolders = new Set<string>();
    const appendFolder = (entry: FolderProjection, parentPath: string): void => {
      const identity = getSessionFolderIdentityKey(entry.scopeKey, entry.folder.id);
      if (renderedFolders.has(identity)) return;
      renderedFolders.add(identity);
      const displayName = parentPath ? `${parentPath} / ${entry.folder.name}` : entry.folder.name;
      const folderKey = `${groupKey}:folder:${identity}`;
      // An empty folder is always open, so the first session moved in shows.
      // Until the group's sessions have loaded, a folder only looks empty.
      const folderEmpty = groupLoaded && entry.nodes.length === 0 && (childFolders.get(identity)?.length ?? 0) === 0;
      const folderCollapsed = !search && !folderEmpty && args.collapsedFolders.has(entry.folder.id);
      const deleteSessions = folderSessionsByIdentity.get(identity) ?? [];
      // A collapsed parent hides child folders too. Reuse their indexed session
      // coverage, retaining tree roots so unread-subtask rules remain intact.
      const activityNodes = folderCollapsed && !group.isArchivedBucket
        ? selectFolderRootNodes([...new Set(deleteSessions.map((session) => session.id))], indexed.byId)
        : [];
      const authority = ownerKey ? args.folderAuthorityByOwner.get(ownerKey) : undefined;
      const dropEnabled = Boolean(ownerKey)
        && !group.isArchivedBucket
        && !isArchivedFolderScope(entry.scopeKey)
        && authority?.complete === true
        && authority.scopeKeys.includes(entry.scopeKey);
      push({
        kind: 'folder-header', key: folderKey, estimateSize: HEADER_ESTIMATE, depth: contentDepth, group,
        folder: entry.folder, displayName, scopeKey: entry.scopeKey, scopeDirectory: entry.scopeDirectory,
        ownerKey, nodes: entry.nodes, activityNodes, projectId, archived: group.isArchivedBucket === true,
        collapsed: folderCollapsed, forceExpanded: search, empty: folderEmpty,
        deleteSessions,
        subFolderCount: childFolders.get(identity)?.length ?? 0, dropEnabled,
      });
      if (ownerKey) folderDropTargets.push(Object.freeze({ rowKey: folderKey, scopeKey: entry.scopeKey, folderId: entry.folder.id, ownerKey, enabled: dropEnabled }));
      if (folderCollapsed) return;
      appendSessions({ nodes: entry.nodes, containerKey: folderKey, projectId, groupDirectory: entry.scopeDirectory ?? group.directory, ownerKey, selectionScopeKey: ownerKey, archived: group.isArchivedBucket === true, renderContext: 'project', indexedNodes: indexed, selectionPoolOffset, baseDepth: contentDepth + 1 });
      for (const child of childFolders.get(identity) ?? []) appendFolder(child, displayName);
    };
    for (const folder of roots) appendFolder(folder, '');

    const sessionBatchSize = projectId ? args.sessionBatchSize : undefined;
    const initialLimit = limits?.initial ?? sessionBatchSize ?? (args.hideDirectoryControls ? 10 : SESSIONS_INITIAL_LIMIT);
    const increment = limits?.increment ?? sessionBatchSize ?? SESSIONS_INCREMENT;
    const requested = Math.max(initialLimit, args.visibleCountByContainer.get(groupKey) ?? initialLimit);
    // Pinned sessions are the user's own always-on shortlist: they stay
    // visible whatever the reveal limit is, and they do not spend it.
    const isPinnedNode = (entry: SidebarEntry): boolean => !isRunEntry(entry) && limits?.pinnedAlwaysVisible === true
      && isSessionPinned(pinned, entry.session.directory ?? group.directory, entry.session.id);
    // A run spends one slot of the reveal limit, whatever its lane count.
    const ungroupedEntries = collapseRunEntries(ungrouped, runIndex, group.isArchivedBucket === true);
    const limitedNodes = ungroupedEntries.filter((entry) => !isPinnedNode(entry));
    let budget = requested;
    const visibleEntries = group.isArchivedBucket || search
      ? ungroupedEntries
      : ungroupedEntries.filter((entry) => {
        if (isPinnedNode(entry)) return true;
        if (budget <= 0) return false;
        budget -= 1;
        return true;
      });
    const visibleUngrouped = visibleEntries.flatMap((entry) => isRunEntry(entry) ? entry.lanes : [entry]);
    appendSessions({ nodes: visibleUngrouped, containerKey: groupKey, projectId, groupDirectory: group.directory, ownerKey, selectionScopeKey: ownerKey, archived: group.isArchivedBucket === true, renderContext: limits?.renderContext ?? 'project', indexedNodes: indexed, selectionPoolOffset, baseDepth: contentDepth });
    const remaining = ungroupedEntries.length - visibleEntries.length;
    const limitedVisibleCount = requested - budget;
    if (!search && !group.isArchivedBucket && remaining > 0) {
      push({ kind: 'show-control', key: `${groupKey}:more`, estimateSize: STATUS_ESTIMATE, control: 'more', containerKey: groupKey, currentCount: limitedVisibleCount, increment, depth: contentDepth, flat });
    } else if (!search && !group.isArchivedBucket && limitedNodes.length > initialLimit && remaining === 0) {
      push({ kind: 'show-control', key: `${groupKey}:fewer`, estimateSize: STATUS_ESTIMATE, control: 'fewer', containerKey: groupKey, currentCount: limitedVisibleCount, increment, depth: contentDepth, flat });
    }

    // An empty group lists nothing: its header has no chevron, and new
    // sessions start from the header's own button. Only the archive bucket
    // says it is empty.
    if (sourceNodes.length === 0 && visibleFolders.length === 0) {
      if (status && status.state !== 'ready') push({ kind: 'status', key: `${groupKey}:status`, estimateSize: STATUS_ESTIMATE, status, group, groupKey, depth: contentDepth, flat });
      else if (group.isArchivedBucket) push({ kind: 'empty', key: `${groupKey}:empty`, estimateSize: STATUS_ESTIMATE, emptyKind: 'archived', depth: contentDepth });
    } else if (status && status.state !== 'ready' && status.state !== 'loading') {
      push({ kind: 'status', key: `${groupKey}:status`, estimateSize: STATUS_ESTIMATE, status, group, groupKey, depth: contentDepth, flat });
    }
  };

  const appendActivityHeader = (
    activityKey: SessionSidebarActivityKey,
    options?: { label?: string; preview?: boolean },
  ): boolean => {
    const collapsed = !search && args.collapsedActivities.has(activityKey);
    const rowIndex = rows.length;
    push({
      kind: 'activity-header',
      key: `activity:${activityKey}:header`,
      estimateSize: HEADER_ESTIMATE,
      activityKey,
      label: options?.label,
      preview: options?.preview,
      collapsed,
      forceExpanded: search,
    });
    stickyHeaders.push(Object.freeze({ rowIndex, kind: 'activity', id: activityKey }));
    return collapsed;
  };

  const timelineMode = args.viewMode === 'timeline';
  // The project-list views (grouped, and the timeline's project grouping) file
  // projects under the five work categories. The one list by time cannot, and a
  // single project keeps its own view.
  const timeList = timelineMode && args.listGrouping === 'time';
  const categoryMode = !args.singleProjectMode && !args.showOnlyMainWorkspace && (!timelineMode || !timeList);

  type ActivityRunEntry = { run: MultiRunSummary; items: SessionSidebarActivityItem[] };
  type ActivityEntry = SessionSidebarActivityItem | ActivityRunEntry;
  const isActivityRunEntry = (entry: ActivityEntry): entry is ActivityRunEntry => 'run' in entry;
  const collapseActivityItems = (items: readonly SessionSidebarActivityItem[]): ActivityEntry[] => {
    const entries = collapseRunEntries(items.map((item) => item.node), runIndex, false);
    const itemByNode = new Map(items.map((item) => [item.node, item]));
    return entries.flatMap((entry): ActivityEntry[] => {
      if (!isRunEntry(entry)) {
        const item = itemByNode.get(entry);
        return item ? [item] : [];
      }
      return [{ run: entry.run, items: entry.lanes.flatMap((lane) => itemByNode.get(lane) ?? []) }];
    });
  };
  const appendActivityRun = (
    entry: ActivityRunEntry,
    containerKey: string,
    renderContext: SessionSidebarRenderContext,
  ): void => {
    const first = entry.items[0];
    if (!first) return;
    const lanes = entry.items.map((item) => item.node);
    const indexed = indexNodes(lanes);
    const selectionPoolOffset = selectionDescendantIds.length;
    selectionDescendantIds.push(...indexed.preorderIds);
    const ownerKey = getSessionFolderOwnerKey(first.projectId, first.groupDirectory);
    const metaById = new Map(entry.items.map((item) => [
      item.node.session.id,
      item.getSecondaryMeta ? item.getSecondaryMeta(item.node.session.id) : item.secondaryMeta,
    ]));
    const badgeScopesById = new Map(entry.items.map((item) => [item.node.session.id, item.blockingBadgeSessionScopes]));
    appendRun({ run: entry.run, lanes }, {
      nodes: lanes, containerKey, projectId: first.projectId, groupDirectory: first.groupDirectory,
      ownerKey, selectionScopeKey: null, archived: false, renderContext,
      getSecondaryMeta: (sessionId) => metaById.get(sessionId) ?? null,
      getBlockingBadgeSessionScopes: (sessionId) => badgeScopesById.get(sessionId),
      indexedNodes: indexed, selectionPoolOffset,
    });
  };

  const appendActivityItems = (
    items: readonly SessionSidebarActivityItem[],
    containerKey: string,
    renderContext: SessionSidebarRenderContext,
    countMatches: (item: SessionSidebarActivityItem) => number = () => 1,
  ): void => {
    for (const entry of collapseActivityItems(items)) {
      if (isActivityRunEntry(entry)) {
        appendActivityRun(entry, containerKey, renderContext);
        if (search) searchMatchCount += entry.items.reduce((total, item) => total + countMatches(item), 0);
        continue;
      }
      const item = entry;
      const indexed = indexNodes([item.node]);
      const selectionPoolOffset = selectionDescendantIds.length;
      selectionDescendantIds.push(...indexed.preorderIds);
      const ownerKey = getSessionFolderOwnerKey(item.projectId, item.groupDirectory);
      appendSessions({
        nodes: [item.node], containerKey, projectId: item.projectId, groupDirectory: item.groupDirectory,
        // In work and the timeline lists carry no selection scope.
        ownerKey, selectionScopeKey: null, archived: false, renderContext,
        blockingBadgeSessionScopes: item.blockingBadgeSessionScopes,
        secondaryMeta: item.secondaryMeta, getSecondaryMeta: item.getSecondaryMeta, indexedNodes: indexed, selectionPoolOffset,
      });
      if (search) searchMatchCount += countMatches(item);
    }
  };

  // Pinned, In work, and custom time sections list sessions of every project together.
  const zoneRenderContext: SessionSidebarRenderContext = timeList
    ? 'timeline-by-time'
    : timelineMode || args.detailedZoneRows ? 'timeline-mixed' : 'mixed-compact';

  const appendRevealedItems = (
    items: readonly SessionSidebarActivityItem[],
    containerKey: string,
    renderContext: SessionSidebarRenderContext,
    initialLimit: number,
    increment: number,
  ): void => {
    const requested = Math.max(initialLimit, args.visibleCountByContainer.get(containerKey) ?? initialLimit);
    const entries = collapseActivityItems(items);
    const visibleEntries = search ? entries : entries.slice(0, requested);
    appendActivityItems(visibleEntries.flatMap((entry) => isActivityRunEntry(entry) ? entry.items : [entry]), containerKey, renderContext);
    if (search) return;
    if (entries.length > visibleEntries.length) push({ kind: 'show-control', key: `${containerKey}:more`, estimateSize: STATUS_ESTIMATE, control: 'more', containerKey, currentCount: visibleEntries.length, increment, flat: true });
    else if (entries.length > initialLimit) push({ kind: 'show-control', key: `${containerKey}:fewer`, estimateSize: STATUS_ESTIMATE, control: 'fewer', containerKey, currentCount: visibleEntries.length, increment, flat: true });
  };

  const appendZone = (activityKey: 'pinned' | 'work', items: readonly SessionSidebarActivityItem[]): void => {
    if (items.length === 0) return;
    const collapsed = appendActivityHeader(activityKey);
    if (!collapsed) appendActivityItems(items, `activity:${activityKey}`, zoneRenderContext, (item) => item.searchMatchCount ?? countSessionTreeQueryMatches(item.node, args.normalizedQuery));
  };

  // Keep the selected project's picker even when search has no matches there.
  const selectedSection = args.singleProjectMode
    ? args.sections.find((section) => section.project.id === args.singleProjectId)
      ?? args.authoritativeSections.find((section) => section.project.id === args.singleProjectId)
    : undefined;
  const sections = args.singleProjectMode ? selectedSection ? [selectedSection] : [] : args.sections;
  // A directory with Xuangene tasks lives in the Xuangene block only; its
  // project section is not drawn beside it. Search keeps the project section
  // because the Xuangene block is hidden while searching.
  // The same holds for a directory with a project-group session but no task
  // folder: it gets a synthetic folder of its own there.
  const xuangeneLocalNodesByDirectory = args.xuangeneLocalNodesByDirectory;
  const xuangeneLocalDirectories = xuangeneLocalNodesByDirectory
    ? [...xuangeneLocalNodesByDirectory].flatMap(([directory, nodes]) => (
      directory && nodes.some((node) => !node.session.time?.archived && isXuangeneProjectGroupSession(node.session))
        ? [directory]
        : []
    ))
    : [];
  const xuangeneTaskFolderDirectories = new Set(
    args.xuangene?.kind === 'groups'
      ? xuangeneFolders(args.xuangene)
        .map((folder) => normalizePath(folder.directory))
        .filter((directory): directory is string => Boolean(directory))
      : [],
  );
  const xuangeneSyntheticFolderDirectories = xuangeneLocalDirectories
    .filter((directory) => !xuangeneTaskFolderDirectories.has(directory));
  const xuangeneDedupedDirectories = new Set<string>(
    !search && categoryMode && args.xuangene?.kind === 'groups'
      ? [...xuangeneTaskFolderDirectories, ...xuangeneSyntheticFolderDirectories]
      : [],
  );

  const appendXuangene = (): void => {
    const section = args.xuangene;
    // Task rows live outside the session index; a search that showed them would
    // return a list it never really searched.
    if (search || !section) return;
    const collapsed = args.collapsedXuangene ?? EMPTY_XUANGENE_COLLAPSED;
    const headerCollapsed = collapsed.has(XUANGENE_HEADER_KEY);
    // The header counts what is waiting for a person: pending tasks, project
    // group invites and space invites. Running and completed tasks are not work
    // to pick up.
    const pending = (section.kind === 'groups'
      ? section.groups.find((group) => group.id === 'pending')?.count ?? 0
      : 0) + (args.xuangeneGroupInvites ?? 0) + (args.xuangeneWorkspaceInvites ?? 0);
    push({
      kind: 'xuangene-header', key: XUANGENE_HEADER_KEY, estimateSize: HEADER_ESTIMATE,
      pending, collapsed: headerCollapsed,
    });
    if (headerCollapsed) return;
    if (section.kind === 'message') {
      push({
        kind: 'xuangene-message', key: 'xuangene:message', estimateSize: HEADER_ESTIMATE,
        messageId: section.messageId,
      });
      return;
    }
    // 待办 never lists a directory, so the flattened block only holds the
    // running and completed buckets, one folder per directory.
    const folders = xuangeneFolders(section);
    // Only ambiguous when the section itself holds tasks from more than one
    // workspace; a single-workspace user sees no extra suffix.
    const workspaceIds = new Set<string>();
    for (const folder of folders) {
      for (const task of folder.tasks) workspaceIds.add(task.workspaceId ?? '');
    }
    const labelWorkspace = workspaceIds.size > 1;
    const projectSectionsByDirectory = new Map<string, ProjectSection>();
    for (const projectSection of [...args.authoritativeSections, ...args.sections]) {
      const directory = normalizePath(projectSection.project.normalizedPath);
      if (directory && !projectSectionsByDirectory.has(directory)) {
        projectSectionsByDirectory.set(directory, projectSection);
      }
    }
    const appendLocalSessions = (
      containerKey: string,
      folderDirectory: string,
      normalizedDirectory: string,
      excludedSessionIds: ReadonlySet<string>,
    ): void => {
      const localNodesById = new Map<string, SessionNode>();
      for (const node of xuangeneLocalNodesByDirectory?.get(normalizedDirectory) ?? []) {
        const session = node.session;
        if (session.time?.archived) continue;
        if (normalizePath(session.directory) !== normalizedDirectory) continue;
        if (excludedSessionIds.has(session.id) || isMovedToZone(session.id)) continue;
        if (!localNodesById.has(session.id)) localNodesById.set(session.id, node);
      }
      const localNodes = [...localNodesById.values()]
        .sort((left, right) => compareNodes(left, right, pinned, args.sessionOrderIndex));
      if (localNodes.length === 0) return;
      const indexed = indexNodes(localNodes);
      const selectionPoolOffset = selectionDescendantIds.length;
      selectionDescendantIds.push(...indexed.preorderIds);
      for (const [id, session] of indexed.sessionsById) sessionById.set(id, session);
      const projectId = projectSectionsByDirectory.get(normalizedDirectory)?.project.id ?? null;
      const ownerKey = getSessionFolderOwnerKey(projectId, folderDirectory);
      appendSessions({
        nodes: localNodes,
        containerKey,
        projectId,
        groupDirectory: folderDirectory,
        ownerKey,
        selectionScopeKey: ownerKey,
        archived: false,
        renderContext: 'project',
        indexedNodes: indexed,
        selectionPoolOffset,
        baseDepth: 0,
      });
    };
    const taskFolderDirectories = new Set<string>();
    for (const folder of folders) {
      const normalizedDirectory = normalizePath(folder.directory);
      if (normalizedDirectory) taskFolderDirectories.add(normalizedDirectory);
      const folderCollapsed = collapsed.has(folder.key);
      push({
        kind: 'xuangene-folder', key: keyFor(folder.key), estimateSize: HEADER_ESTIMATE,
        collapseKey: folder.key, directory: folder.directory, projectTitles: folder.projectTitles,
        count: folder.tasks.length, collapsed: folderCollapsed, tasks: folder.tasks,
      });
      if (folderCollapsed) continue;
      if (normalizedDirectory) {
        const taskSessionIds = new Set(folder.tasks.flatMap((task) => (task.sessionId ? [task.sessionId] : [])));
        appendLocalSessions(folder.key, folder.directory, normalizedDirectory, taskSessionIds);
      }
      for (const task of folder.tasks) {
        push({
          kind: 'xuangene-task', key: keyFor(`xuangene:task:${task.taskId}`), estimateSize: SESSION_ESTIMATE,
          task, workspaceLabel: labelWorkspace ? task.workspaceName : null,
        });
      }
    }
    // A directory without a task folder still lists its project-group
    // sessions under a folder of its own, open by default.
    if (xuangeneLocalNodesByDirectory) {
      for (const [normalizedDirectory, nodes] of xuangeneLocalNodesByDirectory) {
        if (!normalizedDirectory || taskFolderDirectories.has(normalizedDirectory)) continue;
        if (!nodes.some((node) => !node.session.time?.archived && isXuangeneProjectGroupSession(node.session))) continue;
        const directory = nodes.find((node) => (
          Boolean(node.session.directory) && normalizePath(node.session.directory) === normalizedDirectory
        ))?.session.directory ?? normalizedDirectory;
        const folderKey = xuangeneFolderKey(directory);
        const folderCollapsed = collapsed.has(folderKey);
        push({
          kind: 'xuangene-folder', key: keyFor(folderKey), estimateSize: HEADER_ESTIMATE,
          collapseKey: folderKey, directory, projectTitles: [], count: 0, collapsed: folderCollapsed, tasks: [],
        });
        if (folderCollapsed) continue;
        appendLocalSessions(folderKey, directory, normalizedDirectory, EMPTY_ZONE_SESSION_IDS);
      }
    }
  };

  const timelineItemsByProject = new Map<string, SessionSidebarActivityItem[]>();
  if (timelineMode && (!timeList || args.singleProjectMode)) {
    const excludedZoneIds = timeList
      ? inZone
      : args.sidebarSections
        ? claimedSessionIds
        : new Set((args.pinnedItems ?? []).map((item) => item.node.session.id));
    for (const item of args.timelineItems ?? []) {
      if (!item.projectId || isMovedToZone(item.node.session.id) || excludedZoneIds.has(item.node.session.id)) continue;
      const list = timelineItemsByProject.get(item.projectId);
      if (list) list.push(item);
      else timelineItemsByProject.set(item.projectId, [item]);
    }
  }

  const timelineInitialLimit = args.sessionBatchSize ?? SESSIONS_INITIAL_LIMIT;
  const timelineIncrement = args.sessionBatchSize ?? SESSIONS_INCREMENT;

  const appendTimelineProject = (section: ProjectSection): void => {
    const projectDirectory = normalizePath(section.project.normalizedPath);
    if (projectDirectory && xuangeneDedupedDirectories.has(projectDirectory)) return;
    const projectId = section.project.id;
    const items = timelineItemsByProject.get(projectId) ?? [];
    if (search && items.length === 0 && !args.singleProjectMode) return;
    const collapsed = !search && !args.singleProjectMode && args.collapsedProjects.has(projectId);
    const rowIndex = rows.length;
    push({ kind: 'project-header', key: `project:${projectId}:header`, estimateSize: HEADER_ESTIMATE, section, collapsed, forceExpanded: search });
    stickyHeaders.push(Object.freeze({ rowIndex, kind: 'project', id: projectId }));
    if (collapsed) return;
    // A space without chats has no row of its own here, so its group header
    // stands in for it, with the space's state, until its first chat
    // (journey step 2: the space shows under its project at once).
    if (!search && !timeList) {
      for (const group of section.groups) {
        if (!group.space || group.sessions.length > 0) continue;
        const groupKey = `${projectId}:${group.id}`;
        // While its chats load the space may well have some; a failed load
        // shows its line, as in the Tree, never an empty space.
        const status = args.groupStatusByKey.get(groupKey);
        if (status?.state === 'loading') continue;
        const empty = (!status || status.state === 'ready')
          && getSessionFolderScopes(group).every(({ scopeKey }) => (args.foldersMap[scopeKey] ?? EMPTY_FOLDERS).length === 0);
        // Forced open: it hides nothing and, like every List row, is not dragged.
        push({ kind: 'group-header', key: `${groupKey}:header`, estimateSize: HEADER_ESTIMATE, group, groupKey, projectId, collapsed: false, forceExpanded: true, empty, allSessions: Object.freeze([]) });
        if (status && status.state !== 'ready') push({ kind: 'status', key: `${groupKey}:status`, estimateSize: STATUS_ESTIMATE, status, group, groupKey, flat: true });
      }
    }
    if (items.length > 0) {
      if (timeList) appendActivityItems(items, timelineProjectContainerKey(projectId), 'timeline-by-time');
      else appendRevealedItems(items, timelineProjectContainerKey(projectId), 'timeline', timelineInitialLimit, timelineIncrement);
      return;
    }
    const mainGroup = section.groups.find((group) => group.isMain);
    if (!mainGroup) return;
    const groupKey = `${projectId}:${mainGroup.id}`;
    const status = args.groupStatusByKey.get(groupKey);
    if (status && status.state !== 'ready') push({ kind: 'status', key: `${groupKey}:status`, estimateSize: STATUS_ESTIMATE, status, group: mainGroup, groupKey, flat: true });
  };

  const appendProjectSection = (section: ProjectSection): void => {
    const projectDirectory = normalizePath(section.project.normalizedPath);
    if (projectDirectory && xuangeneDedupedDirectories.has(projectDirectory)) return;
    const descriptors = buildGroupRenderDescriptors(section, { mainWorkspaceOnly: args.showOnlyMainWorkspace });
    // A project whose only matches moved to a zone shows no empty header.
    if (search && !descriptors.some((descriptor) => groupSearchMatches(descriptor.group) > 0)) return;
    const projectCollapsed = !search && !args.singleProjectMode && !args.showOnlyMainWorkspace && args.collapsedProjects.has(section.project.id);
    if (!args.showOnlyMainWorkspace) {
      const rowIndex = rows.length;
      push({ kind: 'project-header', key: `project:${section.project.id}:header`, estimateSize: HEADER_ESTIMATE, section, collapsed: projectCollapsed, forceExpanded: search });
      stickyHeaders.push(Object.freeze({ rowIndex, kind: 'project', id: section.project.id }));
    }
    if (projectCollapsed) return;
    for (const descriptor of descriptors) appendGroup(descriptor.group, descriptor.groupKey, descriptor.projectId, descriptor.hideGroupLabel);
  };

  const appendProjectEntry = (section: ProjectSection): void => {
    if (timelineMode) appendTimelineProject(section);
    else appendProjectSection(section);
  };

  const appendTimeListProjects = (): void => {
    // One list of every project's root sessions in lifecycle order, pinned
    // first, under one zone header. It is virtualized, so it reveals all of
    // them at once. A session listed in a claiming zone is left out here.
    const excluded = args.sidebarSections ? new Set([...inZone, ...claimedSessionIds]) : inZone;
    const items = (args.timelineItems ?? []).filter((item) => item.projectId && !excluded.has(item.node.session.id));
    if (!search || items.length > 0) {
      const collapsed = appendActivityHeader('timeline');
      if (!collapsed) appendActivityItems(items, 'activity:timeline', 'timeline-by-time');
    }
    if (!search && !(items.length > 0 && args.collapsedActivities.has('timeline'))) {
      const listedProjects = new Set((args.timelineItems ?? []).map((item) => item.projectId));
      const shown = new Set<string>();
      for (const section of args.sections) {
        if (listedProjects.has(section.project.id)) continue;
        const mainGroup = section.groups.find((group) => group.isMain);
        if (!mainGroup) continue;
        const groupKey = `${section.project.id}:${mainGroup.id}`;
        const status = args.groupStatusByKey.get(groupKey);
        if (!status || status.state === 'ready') continue;
        const identity = status.state === 'loading' ? 'loading' : `${status.state}:${status.directory ?? ''}`;
        if (shown.has(identity)) continue;
        shown.add(identity);
        push({ kind: 'status', key: `activity:timeline:status:${groupKey}`, estimateSize: STATUS_ESTIMATE, status, group: mainGroup, groupKey, flat: true });
      }
    }
  };

  const groupProjectsByCategory = (sourceSections: readonly ProjectSection[]): Map<WorkCategory, ProjectSection[]> => {
    const order = new Map(WORK_CATEGORIES.map((category, index) => [category, index]));
    const sorted = [...sourceSections].sort((left, right) => {
      const leftOrder = order.get(categoryOfProjectPath(left.project.normalizedPath)) ?? 0;
      const rightOrder = order.get(categoryOfProjectPath(right.project.normalizedPath)) ?? 0;
      return leftOrder - rightOrder;
    });
    const byCategory = new Map<WorkCategory, ProjectSection[]>();
    for (const section of sorted) {
      const category = categoryOfProjectPath(section.project.normalizedPath);
      const list = byCategory.get(category);
      if (list) list.push(section);
      else byCategory.set(category, [section]);
    }
    return byCategory;
  };

  const appendChatsCategory = (): void => {
    const categoryCollapsed = !search && (args.collapsedCategories?.has('chat') ?? false);
    const chatGroup = args.chatGroup && (!search || groupSearchMatches(args.chatGroup) > 0) ? args.chatGroup : null;
    push({ kind: 'category-header', key: 'category:chat', estimateSize: HEADER_ESTIMATE, category: 'chat', collapsed: categoryCollapsed, forceExpanded: search });
    if (!categoryCollapsed && chatGroup) {
      appendGroup(chatGroup, 'activity:chats', null, true, {
        initial: CHATS_INITIAL_LIMIT, increment: CHATS_INCREMENT, pinnedAlwaysVisible: true,
        renderContext: timelineMode ? 'timeline-chat' : 'tree-chat',
      });
    }
  };

  if (args.sidebarSections) {
    const customConfig = args.sidebarSections;
    const projectSectionById = new Map(sections.map((section) => [section.project.id, section]));
    let unclaimedSections = sections.filter((section) => !customConfig.claimedProjectIds.has(section.project.id));
    if (!timelineMode && args.showOnlyMainWorkspace) {
      const active = unclaimedSections.find((section) => section.project.id === args.activeProjectId) ?? unclaimedSections[0];
      unclaimedSections = active ? [active] : [];
    }
    const unclaimedByCategory = categoryMode ? groupProjectsByCategory(unclaimedSections) : null;
    let renderedCreationAndXuangene = false;
    const appendCreationAndXuangeneOnce = (): void => {
      if (!categoryMode || renderedCreationAndXuangene) return;
      renderedCreationAndXuangene = true;
      for (const category of WORK_CATEGORIES) {
        if (category === 'chat') continue;
        const categoryCollapsed = !search && (args.collapsedCategories?.has(category) ?? false);
        push({ kind: 'category-header', key: `category:${category}`, estimateSize: HEADER_ESTIMATE, category, collapsed: categoryCollapsed, forceExpanded: search });
        if (categoryCollapsed) continue;
        for (const section of unclaimedByCategory?.get(category) ?? []) appendProjectEntry(section);
      }
      appendXuangene();
    };
    const projectHasSearchMatch = (section: ProjectSection): boolean => (
      timelineMode
        ? (timelineItemsByProject.get(section.project.id)?.length ?? 0) > 0
        : buildGroupRenderDescriptors(section, { mainWorkspaceOnly: args.showOnlyMainWorkspace })
          .some((descriptor) => groupSearchMatches(descriptor.group) > 0)
    );

    for (const entry of customConfig.visible) {
      if (entry.kind === 'chats') {
        if (categoryMode) {
          appendChatsCategory();
        } else if (args.chatGroup && (!search || groupSearchMatches(args.chatGroup) > 0)) {
          const collapsed = appendActivityHeader('chats');
          if (!collapsed) {
            appendGroup(args.chatGroup, 'activity:chats', null, true, {
              initial: CHATS_INITIAL_LIMIT, increment: CHATS_INCREMENT, pinnedAlwaysVisible: true,
              renderContext: timelineMode ? 'timeline-chat' : 'tree-chat',
            });
          }
        }
        continue;
      }
      if (entry.kind === 'pinned') {
        appendZone('pinned', args.pinnedItems ?? []);
        continue;
      }
      if (entry.kind === 'work') {
        appendCreationAndXuangeneOnce();
        appendZone('work', args.workItems ?? []);
        continue;
      }
      if (entry.kind === 'custom') {
        const { section: def, preview } = entry;
        const activityKey: SessionSidebarActivityKey = `section:${def.id}`;
        if (def.grouping === 'project') {
          const ids = customConfig.customProjectIdsById.get(def.id) ?? [];
          const matched = ids.flatMap((id) => {
            const found = projectSectionById.get(id);
            return found && (!search || projectHasSearchMatch(found)) ? [found] : [];
          });
          if (matched.length === 0) {
            if (!search && (!def.hideWhenEmpty || preview)) {
              const collapsed = appendActivityHeader(activityKey, { label: def.name, preview });
              if (!collapsed) push({ kind: 'empty', key: `activity:${activityKey}:empty`, estimateSize: STATUS_ESTIMATE, emptyKind: 'section' });
            }
            continue;
          }
          const collapsed = appendActivityHeader(activityKey, { label: def.name, preview });
          if (!collapsed) {
            for (const section of matched) appendProjectEntry(section);
          }
          continue;
        }
        const items = customConfig.customItemsById.get(def.id) ?? [];
        if (items.length === 0) {
          if (!search && (!def.hideWhenEmpty || preview)) {
            const collapsed = appendActivityHeader(activityKey, { label: def.name, preview });
            if (!collapsed) push({ kind: 'empty', key: `activity:${activityKey}:empty`, estimateSize: STATUS_ESTIMATE, emptyKind: 'section' });
          }
          continue;
        }
        const collapsed = appendActivityHeader(activityKey, { label: def.name, preview });
        if (!collapsed) {
          appendActivityItems(items, `activity:${activityKey}`, zoneRenderContext, (item) => item.searchMatchCount ?? countSessionTreeQueryMatches(item.node, args.normalizedQuery));
        }
        continue;
      }
      // entry.kind === 'projects'
      if (timeList && !args.singleProjectMode) {
        appendTimeListProjects();
      } else if (categoryMode) {
        appendCreationAndXuangeneOnce();
        const generalProjects = unclaimedByCategory?.get('chat') ?? [];
        const projectsCollapsed = !search && (args.collapsedCategories?.has('projects') ?? false);
        push({ kind: 'category-header', key: 'category:projects', estimateSize: HEADER_ESTIMATE, category: 'projects', collapsed: projectsCollapsed, forceExpanded: search });
        if (!projectsCollapsed) for (const section of generalProjects) appendProjectEntry(section);
      } else {
        for (const section of unclaimedSections) appendProjectEntry(section);
      }
    }
    appendCreationAndXuangeneOnce();
  } else {
    if (!categoryMode && args.chatGroup) {
      if (!search || groupSearchMatches(args.chatGroup) > 0) {
        const collapsed = appendActivityHeader('chats');
        if (!collapsed) {
          appendGroup(args.chatGroup, 'activity:chats', null, true, {
            initial: CHATS_INITIAL_LIMIT, increment: CHATS_INCREMENT, pinnedAlwaysVisible: true,
            renderContext: timelineMode ? 'timeline-chat' : 'tree-chat',
          });
        }
      }
    }
    appendZone('pinned', args.pinnedItems ?? []);
    if (timelineMode && !categoryMode) appendZone('work', args.workItems ?? []);

    if (timeList && !args.singleProjectMode) {
      appendTimeListProjects();
    } else if (timelineMode) {
      if (categoryMode) {
        const byCategory = groupProjectsByCategory(args.sections);
        for (const category of WORK_CATEGORIES) {
          if (category === 'chat') {
            appendChatsCategory();
            continue;
          }
          const categoryCollapsed = !search && (args.collapsedCategories?.has(category) ?? false);
          push({ kind: 'category-header', key: `category:${category}`, estimateSize: HEADER_ESTIMATE, category, collapsed: categoryCollapsed, forceExpanded: search });
          if (categoryCollapsed) continue;
          for (const section of byCategory.get(category) ?? []) appendTimelineProject(section);
        }
        appendXuangene();
        appendZone('work', args.workItems ?? []);
        const generalProjects = byCategory.get('chat') ?? [];
        const projectsCollapsed = !search && (args.collapsedCategories?.has('projects') ?? false);
        push({ kind: 'category-header', key: 'category:projects', estimateSize: HEADER_ESTIMATE, category: 'projects', collapsed: projectsCollapsed, forceExpanded: search });
        if (!projectsCollapsed) for (const section of generalProjects) appendTimelineProject(section);
      } else {
        for (const section of sections) appendTimelineProject(section);
      }
    }

    let projectSections = timelineMode ? [] : [...sections];
    if (args.showOnlyMainWorkspace) {
      const active = projectSections.find((section) => section.project.id === args.activeProjectId) ?? projectSections[0];
      projectSections = active ? [active] : [];
    }
    if (categoryMode && !timelineMode) {
      const byCategory = groupProjectsByCategory(projectSections);
      for (const category of WORK_CATEGORIES) {
        if (category === 'chat') {
          appendChatsCategory();
          continue;
        }
        const categoryCollapsed = !search && (args.collapsedCategories?.has(category) ?? false);
        push({ kind: 'category-header', key: `category:${category}`, estimateSize: HEADER_ESTIMATE, category, collapsed: categoryCollapsed, forceExpanded: search });
        if (categoryCollapsed) continue;
        for (const section of byCategory.get(category) ?? []) appendProjectSection(section);
      }
      appendXuangene();
      appendZone('work', args.workItems ?? []);
      const generalProjects = byCategory.get('chat') ?? [];
      const projectsCollapsed = !search && (args.collapsedCategories?.has('projects') ?? false);
      push({ kind: 'category-header', key: 'category:projects', estimateSize: HEADER_ESTIMATE, category: 'projects', collapsed: projectsCollapsed, forceExpanded: search });
      if (!projectsCollapsed) for (const section of generalProjects) appendProjectSection(section);
    } else if (!timelineMode) {
      for (const section of projectSections) appendProjectSection(section);
    }
  }

  if (rows.length === 0 || (search && args.singleProjectMode && searchMatchCount === 0)) {
    push({ kind: 'empty', key: search ? 'sidebar:search-empty' : 'sidebar:empty', estimateSize: 72, emptyKind: search ? 'search' : 'sidebar' });
  }
  const guides = computeSessionTreeGuides(rows.map(treeLevelOf));
  guides.forEach((treeGuides, index) => {
    const row = rows[index];
    if (treeGuides && row) rows[index] = Object.freeze({ ...row, treeGuides });
  });
  const rowIndexByKey = new Map<string, number>();
  rows.forEach((row, index) => rowIndexByKey.set(row.key, index));
  return Object.freeze({
    rows: Object.freeze(rows),
    selectionEntries: Object.freeze(selectionEntries),
    selectionDescendantIds: Object.freeze(selectionDescendantIds),
    rowIndexByKey,
    stickyHeaders: Object.freeze(stickyHeaders),
    folderDropTargets: Object.freeze(folderDropTargets),
    folderAuthorityByOwner: args.folderAuthorityByOwner,
    sessionById,
    searchMatchCount: search ? searchMatchCount : 0,
  });
};
