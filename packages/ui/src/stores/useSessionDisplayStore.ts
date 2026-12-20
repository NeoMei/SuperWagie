import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { getRuntimeKey, isTransientRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import {
  clampSessionBatchSize,
  DEFAULT_SIDEBAR_SECTIONS,
  hiddenSidebarSectionsSchema,
  sidebarPinListsSchema,
  sidebarSectionsSchema,
  type SidebarPinList,
  type SidebarSectionEntry,
} from '@/lib/sidebarSections';

type ProjectSortOrder = 'manual' | 'a-z' | 'z-a' | 'date-added' | 'recent';
// Worktree groups inside a project. 'recent' floats worktrees with the latest
// session activity to the top, so the list moves as sessions run; 'manual'
// and 'a-z' keep positions stable.
type WorktreeSortOrder = 'recent' | 'manual' | 'a-z';

// 'projects' is the grouped sidebar, labelled Tree: project zones with
// worktree sub-headers. 'timeline', labelled List, lists root sessions
// without worktree groups or folders, laid out by `listSessionGrouping`.
export type SidebarViewMode = 'projects' | 'timeline';
// List only: 'project' puts each project's sessions under its header;
// 'time' lists every project's sessions together, newest activity first.
type ListSessionGrouping = 'project' | 'time';
type ProjectDisplayMode = 'all' | 'single';

type SessionDisplayStore = {
  projectDisplayMode: ProjectDisplayMode;
  singleProjectId: string | null;
  setProjectDisplayMode: (mode: ProjectDisplayMode) => void;
  setSingleProjectId: (projectId: string) => void;
  sidebarViewMode: SidebarViewMode;
  setSidebarViewMode: (mode: SidebarViewMode) => void;
  listSessionGrouping: ListSessionGrouping;
  setListSessionGrouping: (grouping: ListSessionGrouping) => void;
  /** Optional grouping override shared by the list and project views. */
  sidebarGrouping: ListSessionGrouping | null;
  setSidebarGrouping: (grouping: ListSessionGrouping | null) => void;
  /** Keep worktree sessions in their project when the Work block is shown. */
  keepWorkInPlace: boolean;
  setKeepWorkInPlace: (keep: boolean) => void;
  /** Keep pinned sessions in their project when the Pinned block is shown. */
  keepPinnedInPlace: boolean;
  setKeepPinnedInPlace: (keep: boolean) => void;
  /** Number of sessions shown per page before "Show more". */
  sessionBatchSize: number | null;
  setSessionBatchSize: (size: number) => void;
  /** Ordered builtin and custom sidebar sections. */
  sections: SidebarSectionEntry[];
  pinLists: SidebarPinList[];
  hiddenSections: string[];
  sectionsOwner: string | null;
  setSections: (sections: SidebarSectionEntry[]) => void;
  setPinLists: (lists: SidebarPinList[]) => void;
  setHiddenSections: (ids: string[]) => void;
  /** Local display preference; motion remains opt-in. */
  animatedActivityIndicators: boolean;
  setAnimatedActivityIndicators: (enabled: boolean) => void;
  /** The managed Chats block in the sidebar (web and desktop). */
  showChatsSection: boolean;
  /** Runtime key when Chats is shown only because a new chat brought it back. */
  chatsSectionFollowsChats: string | null;
  /** The In work block; hidden, its sessions stay in their projects. */
  showWorkSection: boolean;
  /** The Pinned block above In work; off by default. Hidden, pinned sessions stay in their projects. */
  showPinnedSection: boolean;
  /** Pinned and In work rows in the Tree view: one line by default, two with branch, PR and model when set. */
  detailedZoneRows: boolean;
  // VS Code only: the compact webview keeps archived buckets inline because it
  // has no room for the full Archive page. Web/desktop ignore this flag and
  // always route archived sessions to the Archive page instead.
  showArchivedSessions: boolean;
  projectSortOrder: ProjectSortOrder;
  worktreeSortOrder: WorktreeSortOrder;
  setShowChatsSection: (show: boolean) => void;
  setShowWorkSection: (show: boolean) => void;
  setShowPinnedSection: (show: boolean) => void;
  setDetailedZoneRows: (detailed: boolean) => void;
  setShowArchivedSessions: (show: boolean) => void;
  toggleArchivedSessions: () => void;
  setProjectSortOrder: (order: ProjectSortOrder) => void;
  setWorktreeSortOrder: (order: WorktreeSortOrder) => void;
};

export const resolveSidebarGrouping = (state: Pick<SessionDisplayStore, 'sidebarGrouping' | 'sidebarViewMode' | 'listSessionGrouping'>): ListSessionGrouping => (
  state.sidebarGrouping ?? (state.sidebarViewMode === 'projects' ? 'project' : state.listSessionGrouping)
);

export const migrateSessionDisplayState = (
  persisted: unknown,
  version: number,
  surface: 'mobile' | 'desktop' = 'desktop',
): Partial<SessionDisplayStore> => {
  const state = (persisted ?? {}) as Partial<SessionDisplayStore> & {
    displayMode?: string;
    sessionGroupingMode?: string;
    stickyZoneHeaders?: boolean;
    showRecentSection?: boolean;
  };
  if (version < 2) {
    state.projectSortOrder = 'manual';
  }
  if (version < 3 && state.projectSortOrder === 'recent') {
    state.projectSortOrder = 'manual';
  }
  if (version < 4) {
    // v4 removes the default/minimal display mode: the sidebar now has a
    // single row layout. Drop the stale key from persisted state.
    delete state.displayMode;
  }
  if (version < 6) {
    // v6 removes the by-worktree/flat grouping choice: the projects view always
    // groups by worktree, and the flat recency list became the timeline view.
    delete state.sessionGroupingMode;
  }
  if (version < 7) {
    // v7 removes the sticky-headers toggle: zone headers are always pinned.
    delete state.stickyZoneHeaders;
  }
  if (version < 9 && !state.worktreeSortOrder) {
    // v9 adds the worktree sort. Everyone starts on a stable manual order:
    // an activity-sorted list moved rows under the pointer, next to
    // destructive actions like deleting a worktree.
    state.worktreeSortOrder = 'manual';
  }
  if (version < 10) {
    // v10 removes Recent: In work holds the sessions being worked on, and the
    // timeline view answers "what was I doing" across projects.
    delete state.showRecentSection;
  }
  if (version < 11) {
    // v11 keeps active work sessions listed under their projects by default:
    // older persisted v10 snapshots stored keepWorkInPlace: false before it
    // was wired to claim sessions out of project folders.
    state.keepWorkInPlace = true;
  }
  if (version < 12 && surface === 'mobile' && state.sidebarViewMode !== 'projects') {
    state.detailedZoneRows = true;
  }
  return state;
};

export const useSessionDisplayStore = create<SessionDisplayStore>()(
  persist(
    (set) => ({
      animatedActivityIndicators: false,
      setAnimatedActivityIndicators: (enabled) => set({ animatedActivityIndicators: enabled }),
      projectDisplayMode: 'all',
      singleProjectId: null,
      setProjectDisplayMode: (mode) => set({ projectDisplayMode: mode }),
      setSingleProjectId: (projectId) => set({ singleProjectId: projectId }),
      // New installs start on the timeline. Stored state keeps an earlier
      // choice, and VS Code always renders the grouped view.
      sidebarViewMode: 'timeline',
      setSidebarViewMode: (mode) => set({ sidebarViewMode: mode }),
      listSessionGrouping: 'project',
      setListSessionGrouping: (grouping) => set({ listSessionGrouping: grouping }),
      sidebarGrouping: null,
      setSidebarGrouping: (grouping) => set({ sidebarGrouping: grouping }),
      keepWorkInPlace: true,
      setKeepWorkInPlace: (keep) => set({ keepWorkInPlace: keep }),
      keepPinnedInPlace: true,
      setKeepPinnedInPlace: (keep) => set({ keepPinnedInPlace: keep }),
      sessionBatchSize: null,
      setSessionBatchSize: (size) => set({ sessionBatchSize: clampSessionBatchSize(size) }),
      sections: [...DEFAULT_SIDEBAR_SECTIONS],
      pinLists: [],
      hiddenSections: [],
      sectionsOwner: null,
      setSections: (sections) => set({ sections: sidebarSectionsSchema.parse(sections), sectionsOwner: getRuntimeKey() }),
      setPinLists: (lists) => set({ pinLists: sidebarPinListsSchema.parse(lists), sectionsOwner: getRuntimeKey() }),
      setHiddenSections: (ids) => set({ hiddenSections: hiddenSidebarSectionsSchema.parse(ids), sectionsOwner: getRuntimeKey() }),
      showChatsSection: true,
      chatsSectionFollowsChats: null,
      showWorkSection: true,
      showPinnedSection: false,
      detailedZoneRows: false,
      // Default to HIDDEN so the pre-hydration state matches the quiet/safe
      // option: archived sessions must never flash visible on startup and then
      // disappear once the persisted preference rehydrates.
      showArchivedSessions: false,
      projectSortOrder: 'manual',
      worktreeSortOrder: 'manual',
      setShowChatsSection: (show) => set({ showChatsSection: show, chatsSectionFollowsChats: null }),
      setShowWorkSection: (show) => set({ showWorkSection: show }),
      setShowPinnedSection: (show) => set({ showPinnedSection: show }),
      setDetailedZoneRows: (detailed) => set({ detailedZoneRows: detailed }),
      setShowArchivedSessions: (show) => set({ showArchivedSessions: show }),
      toggleArchivedSessions: () => set((state) => ({ showArchivedSessions: !state.showArchivedSessions })),
      setProjectSortOrder: (order) => set({ projectSortOrder: order }),
      setWorktreeSortOrder: (order) => set({ worktreeSortOrder: order }),
    }),
    {
      name: 'session-display-mode',
      version: 11,
      // v1→v2 adds projectSortOrder using the canonical manual ordering.
      // v2→v3 replaces the previously shipped recent default with manual.
      // v3→v4 removes displayMode (single sidebar row layout).
      // v4→v5 adds the independent all-projects/single-project view mode.
      // v5→v6 drops sessionGroupingMode in favour of sidebarViewMode.
      // v6→v7 drops stickyZoneHeaders (derived from the view mode now).
      // v7→v8 turned Recent off by default.
      // v8→v9 adds worktreeSortOrder (manual by default).
      // v9→v10 drops showRecentSection (Recent is gone).
      // v10→v11 restores keepWorkInPlace so work sessions stay under their projects.
      migrate: migrateSessionDisplayState,
      merge: (persisted, current) => {
        // SAFETY: `migrate` has already brought the stored state to this version's shape.
        const state = (persisted ?? {}) as Partial<SessionDisplayStore>;
        const sections = sidebarSectionsSchema.safeParse(state.sections ?? current.sections);
        return { ...current, ...state, sections: sections.success ? sections.data : [...DEFAULT_SIDEBAR_SECTIONS] };
      },
    },
  ),
);

const dropSectionsOfOtherInstance = (runtimeKey: string): void => {
  const state = useSessionDisplayStore.getState();
  if (state.sectionsOwner === null || state.sectionsOwner === runtimeKey || isTransientRuntimeKey(runtimeKey)) return;
  useSessionDisplayStore.setState({ sections: [...DEFAULT_SIDEBAR_SECTIONS], pinLists: [], hiddenSections: [], sectionsOwner: null });
};
subscribeRuntimeEndpointWillChange(({ runtimeKey }) => dropSectionsOfOtherInstance(runtimeKey));
queueMicrotask(() => dropSectionsOfOtherInstance(getRuntimeKey()));

export type {
  ProjectSortOrder,
  WorktreeSortOrder
};
