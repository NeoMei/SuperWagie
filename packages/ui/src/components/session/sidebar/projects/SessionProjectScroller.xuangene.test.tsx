import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';
import type { ProjectEntry } from '@/lib/api/types';
import type { Session } from '@/lib/opencode/model';
import type { SessionSidebarRow, SessionSidebarRowModel } from '../sessionSidebarRowModel';
import type { SessionGroup, SessionNode } from '../types';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Node: browser.Node,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  MouseEvent: browser.MouseEvent,
  KeyboardEvent: browser.KeyboardEvent,
  Event: browser.Event,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

type FolderRowProps = {
  directory: string;
  projectId?: string | null;
  projectLabel?: string | null;
  projectIcon?: string | null;
  projectColor?: string | null;
  projectIconImage?: { mime: string; updatedAt: number; source: 'custom' | 'auto' } | null;
  projectIconBackground?: string | null;
  isRepo?: boolean;
  hideDirectoryControls?: boolean;
  onNewLead?: () => Promise<void>;
  onNewSession?: () => void;
  onManageWorktrees?: () => void;
  onManageSpaces?: () => void;
  onOpenSourceBoard?: () => void;
  onOpenFolder?: () => void;
  onRenameStart?: () => void;
  onArchiveAll?: () => void;
  onCloseProject?: () => void;
  onDelete?: () => void;
};

const toasts: { kind: string; text: string }[] = [];
mock.module('@/components/ui', () => ({
  toast: {
    info: (text: string) => { toasts.push({ kind: 'info', text }); },
    error: (text: string) => { toasts.push({ kind: 'error', text }); },
    success: (text: string) => { toasts.push({ kind: 'success', text }); },
  },
}));

type ConfirmRequest = { title: string; message: string; action: string; destructive?: boolean };
const confirmCalls: ConfirmRequest[] = [];
let confirmAnswer = true;
mock.module('@/components/ui/confirm-dialog', () => ({
  useConfirmDialog: () => ({
    confirm: async (request: ConfirmRequest) => {
      confirmCalls.push(request);
      return confirmAnswer;
    },
    dialog: null,
  }),
}));

const leadCalls: string[] = [];
mock.module('@/sync/session-lead', () => ({
  createProjectLead: async (directory: string) => { leadCalls.push(directory); },
  useLeadAvailability: () => true,
  useLeadStrings: () => ({
    'sessions.sidebar.project.actions.newLead': 'New lead',
    'sessions.sidebar.session.lead.failed': "Couldn't change the session",
  }),
}));

const childStores = { requestBootstrap: () => undefined };
mock.module('@/sync/sync-context', () => ({
  setActiveSession: () => undefined,
  useChildStoreManager: () => childStores,
  useDirectoryStore: () => null,
  useGlobalSessionStatus: () => null,
  useSessionPermissions: () => null,
  useSessionBlockingRequests: () => ({ hasPermission: false, hasForm: false }),
  useSyncSDK: () => null,
  useSyncDirectory: () => null,
  useSessionDirectory: () => undefined,
  useLiveSessionsExcluding: () => [],
  buildSessionMessageRecordsSnapshot: () => [],
}));

const revealCalls: string[] = [];
mock.module('@/hooks/useRuntimeAPIs', () => ({
  useRuntimeAPIs: () => ({
    files: {
      revealPath: async (path: string) => { revealCalls.push(path); },
    },
  }),
}));

mock.module('@/components/projects/useOpenCodeTrustPause', () => ({
  useOpenCodeTrustPausedDirectory: () => null,
  useReviewOpenCodeFolder: () => async () => undefined,
}));

const boardOpens: string[] = [];
mock.module('@/components/sourceBoard/openTrackerItem', () => ({
  useOpenProjectOnBoard: () => (projectId: string) => { boardOpens.push(projectId); },
}));

const openPanelCalls: Array<string | null> = [];
mock.module('@/lib/guests/xuangene/openPanel', () => ({
  openXuangenePanel: (directory: string | null) => {
    openPanelCalls.push(directory);
    return null;
  },
}));

mock.module('@/components/ui/ScrollableOverlay', () => ({
  ScrollableOverlay: React.forwardRef<HTMLDivElement, { children?: React.ReactNode }>(
    ({ children }, ref) => React.createElement('div', { ref }, children),
  ),
}));
mock.module('@/components/ui/button', () => ({
  Button: ({ children }: { children?: React.ReactNode }) => React.createElement('button', null, children),
}));

let folderProps: FolderRowProps | null = null;
mock.module('../xuangene/XuangeneRows', () => ({
  XuangeneFolderRow: (props: FolderRowProps) => {
    folderProps = props;
    return React.createElement('div', { 'data-testid': 'xg-folder' });
  },
  XuangeneHeaderRow: () => null,
  XuangeneMessageRow: () => null,
  XuangeneTaskRow: () => null,
}));

mock.module('../SessionSidebarRows', () => ({
  SessionSidebarRows: ({ model, renderRow }: {
    model: Pick<SessionSidebarRowModel, 'rows'>;
    renderRow: (row: SessionSidebarRow) => React.ReactNode;
  }) => React.createElement(
    React.Fragment,
    null,
    model.rows.map((row) => React.createElement(React.Fragment, { key: row.key }, renderRow(row))),
  ),
}));
mock.module('../shell/ConfirmDialogs', () => ({
  FolderDeleteConfirmDialog: () => null,
}));
mock.module('./CrossfadeZoneHeaders', () => ({
  CrossfadeZoneHeaders: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
  CrossfadeZoneHeader: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
}));
mock.module('./SortableSidebarSection', () => ({
  SortableSidebarSection: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
}));
mock.module('./SessionGroupSection', () => ({
  SessionGroupSection: () => null,
}));
mock.module('../folders/SessionSidebarFolderItem', () => ({
  SessionSidebarFolderItem: () => null,
}));
mock.module('../sessions/SessionTreeItem', () => ({
  SessionTreeItem: () => null,
}));
mock.module('../sessions/RunSidebarRow', () => ({
  RunSidebarRow: () => null,
}));
mock.module('../folders/sessionFolderDnd', () => ({
  DroppableFolderWrapper: ({ children }: { children: (ref: () => void, isOver: boolean) => React.ReactNode }) => (
    React.createElement(React.Fragment, null, children(() => undefined, false))
  ),
}));

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { SessionProjectScroller } = await import('./SessionProjectScroller');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useSessionPinnedStore } = await import('@/stores/useSessionPinnedStore');
const { useGitStore } = await import('@/stores/useGitStore');
const { createProjectIdFromPath } = await import('@/lib/projectId');
const { getPinnedSessionKey } = await import('@/lib/sessionPins');
const { getRuntimeKey } = await import('@/lib/runtime-switch');

type ScrollerProps = React.ComponentProps<typeof SessionProjectScroller>;
type Model = ScrollerProps['model'];
type View = ScrollerProps['view'];
type Actions = ScrollerProps['actions'];

const session = (id: string): Session => ({
  id,
  projectID: 'proj-reg',
  directory: '/repo',
  title: id,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
});

const node = (value: Session): SessionNode => ({ session: value, children: [], worktree: null });

const group = (id: string, sessions: SessionNode[]): SessionGroup => ({
  id,
  label: id,
  branch: null,
  description: null,
  isMain: id === 'root',
  isArchivedBucket: false,
  worktree: null,
  directory: '/repo',
  sessions,
});

const section = (project: ProjectEntry, groups: SessionGroup[]) => ({
  project: { id: project.id, path: project.path, label: project.label, normalizedPath: project.path },
  groups,
});

const makeFolderRow = (directory = '/repo') => ({
  kind: 'xuangene-folder' as const,
  key: `xg:folder:${directory}`,
  estimateSize: 30,
  collapseKey: `xg:folder:${directory}`,
  directory,
  projectTitles: [],
  count: 1,
  collapsed: false,
  tasks: [{
    taskId: 'task-1',
    issueId: null,
    workspaceId: null,
    workspaceName: null,
    title: 'Task',
    issueNumber: null,
    sessionId: null,
    directory,
    time: null,
    createdAt: null,
    status: null,
    attempt: null,
    projectId: null,
    projectTitle: null,
    runUrl: null,
    bucket: 'completed' as const,
  }],
});

const folderRow = makeFolderRow();

const makeModel = (overrides: Partial<Model> = {}): Model => {
  const rowModel = {
    rows: [folderRow],
    selectionEntries: [],
    selectionDescendantIds: [],
    rowIndexByKey: new Map([[folderRow.key, 0]]),
    stickyHeaders: [],
    folderDropTargets: [],
    folderAuthorityByOwner: new Map(),
    sessionById: new Map(),
    searchMatchCount: 0,
  } satisfies SessionSidebarRowModel;
  // SAFETY: the test drives only the xuangene-folder branch of the scroller; the remaining group props and actions are read only by rows this test does not render.
  return {
    rowModel,
    sectionsForRender: [],
    projectSections: [],
    singleProjectMode: false,
    emptyState: null,
    searchEmptyState: null,
    projectRepoStatus: new Map(),
    state: {
      editingId: null,
      openSidebarMenuKey: null,
      setOpenSidebarMenuKey: () => undefined,
      visibleSessionCountByGroup: new Map(),
      collapsedActivityKeys: new Set(),
      setCollapsedActivityKeys: () => undefined,
      visibleActivityCountByKey: new Map(),
      setVisibleActivityCountByKey: () => undefined,
    },
    groupProps: {
      hasSessionSearchQuery: false,
      normalizedSessionSearchQuery: '',
      groupSearchDataByGroup: new WeakMap(),
      collapsedGroups: new Set(),
      hideDirectoryControls: false,
      mobileVariant: false,
      alwaysShowActions: false,
      activeProjectId: null,
      setActiveProjectIdOnly: () => undefined,
      setSessionSwitcherOpen: () => undefined,
      openNewSessionDraft: () => undefined,
      editingId: null,
      editingRowKey: null,
      editTitle: '',
      openSidebarMenuKey: null,
      setEditingId: () => undefined,
      setEditingRowKey: () => undefined,
      setEditTitle: () => undefined,
      toggleParent: () => undefined,
      setOpenSidebarMenuKey: () => undefined,
      startFolderRename: () => undefined,
      allowReselect: false,
      onSessionSelected: () => undefined,
      resetSessionSearch: () => undefined,
      deleteSessionConfirm: null,
      setDeleteSessionConfirm: () => undefined,
      startSessionWorktreeMenuLoad: () => ({ cachedTargets: [], refreshTargets: Promise.resolve([]) }),
      expandedParents: new Set(),
      pinnedSessionIds: new Set(),
      sessionOrderIndex: new Map(),
      folderRename: null,
      setFolderRenameDraft: () => undefined,
      clearFolderRename: () => undefined,
      toggleCollapsedGroup: () => undefined,
      showMoreGroupSessions: () => undefined,
      resetGroupSessionLimit: () => undefined,
      onToggleCollapsedGroup: () => undefined,
    },
    xuangeneReveal: null,
    xuangeneHighlightTaskId: null,
    xuangeneHighlightSessionId: null,
    getProjectGroupsForDirectory: () => [],
    ...overrides,
  } as Model;
};

const makeView = (): View => ({
  homeDirectory: '/home/test',
  hasSessionSearchQuery: false,
  hideDirectoryControls: false,
  mobileVariant: false,
  alwaysShowActions: false,
  projectSortOrder: 'manual',
  worktreeSortOrder: 'manual',
});

const actionCalls: Record<string, unknown[]> = {};
const record = (name: string, ...args: unknown[]) => {
  (actionCalls[name] ??= []).push(args);
};

const makeActions = (): Actions => ({
  group: {
    showMoreGroupSessions: () => undefined,
    resetGroupSessionLimit: () => undefined,
    setActiveProjectIdOnly: (id: string) => record('group.setActiveProjectIdOnly', id),
    setSessionSwitcherOpen: (open: boolean) => record('group.setSessionSwitcherOpen', open),
    openNewSessionDraft: (options) => record('group.openNewSessionDraft', options),
    onToggleCollapsedGroup: () => undefined,
  },
  toggleProject: () => undefined,
  setActiveProjectIdOnly: (id: string) => record('setActiveProjectIdOnly', id),
  setSessionSwitcherOpen: (open: boolean) => record('setSessionSwitcherOpen', open),
  openNewSessionDraft: (options) => record('openNewSessionDraft', options),
  openNewWorktreeDialog: () => undefined,
  openWorktreesPage: (id: string) => record('openWorktreesPage', id),
  openProjectEditDialog: (id: string) => record('openProjectEditDialog', id),
  removeProject: (id: string) => record('removeProject', id),
  reorderProjects: () => undefined,
  setGroupOrderByProject: () => undefined,
  setSingleProjectId: () => undefined,
  toggleCategory: () => undefined,
  expandCategory: () => undefined,
  toggleXuangene: () => undefined,
});

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

describe('SessionProjectScroller xuangene folder wiring', () => {
  const originalProjects = useProjectsStore.getState();
  const originalArchiveSessions = useSessionUIStore.getState().archiveSessions;
  const originalPinned = useSessionPinnedStore.getState().ids;
  const originalGitDirectories = useGitStore.getState().directories;
  let addProjectCalls: Array<[string, { label?: string } | undefined]> = [];
  let addProjectResult: (directory: string, options?: { label?: string }) => Promise<ProjectEntry | null>;
  let root: ReturnType<typeof createRoot> | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    folderProps = null;
    toasts.length = 0;
    confirmCalls.length = 0;
    confirmAnswer = true;
    leadCalls.length = 0;
    revealCalls.length = 0;
    boardOpens.length = 0;
    openPanelCalls.length = 0;
    for (const key of Object.keys(actionCalls)) delete actionCalls[key];
    addProjectCalls = [];
    addProjectResult = async (directory, options) => ({ id: 'proj-new', path: directory, label: options?.label });
    useProjectsStore.setState({
      projects: [],
      addProject: async (directory: string, options?: { label?: string }) => {
        addProjectCalls.push([directory, options]);
        return addProjectResult(directory, options);
      },
    });
    useSessionPinnedStore.setState({ ids: new Set() });
    useGitStore.setState({ directories: new Map() });
    useSessionUIStore.setState({
      archiveSessions: async (ids: string[]) => ({ archivedIds: ids, failedIds: [] }),
    });
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    folderProps = null;
    useProjectsStore.setState({
      projects: originalProjects.projects,
      addProject: originalProjects.addProject,
    });
    useSessionUIStore.setState({ archiveSessions: originalArchiveSessions });
    useSessionPinnedStore.setState({ ids: originalPinned });
    useGitStore.setState({ directories: originalGitDirectories });
  });

  const renderScroller = async (model: Model) => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <I18nProvider>
          <SessionProjectScroller model={model} view={makeView()} actions={makeActions()} />
        </I18nProvider>,
      );
    });
    await act(async () => { await wait(); });
    if (!folderProps) throw new Error('expected the xuangene folder row to render');
    return folderProps;
  };

  test('an unregistered directory archives by directory without registering a project', async () => {
    const directoryGroups: Array<[string, { id: string; path: string }]> = [];
    const archivedCalls: string[][] = [];
    useSessionUIStore.setState({
      archiveSessions: async (ids: string[]) => {
        archivedCalls.push(ids);
        return { archivedIds: ids, failedIds: [] };
      },
    });
    const props = await renderScroller(makeModel({
      getProjectGroupsForDirectory: (directory, target) => {
        directoryGroups.push([directory, { id: target.id, path: target.path }]);
        return [group('root', [node(session('dir-session'))])];
      },
    }));
    expect(props.isRepo).toBe(false);
    expect(props.onCloseProject).toBeUndefined();
    expect(props.onRenameStart).toBeDefined();
    expect(props.onManageWorktrees).toBeUndefined();
    expect(props.onManageSpaces).toBeUndefined();
    expect(props.onOpenSourceBoard).toBeUndefined();
    expect(addProjectCalls).toEqual([]);

    await act(async () => {
      props.onArchiveAll?.();
      await wait();
    });
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]?.title).toContain('repo');
    expect(directoryGroups).toEqual([['/repo', { id: createProjectIdFromPath('/repo'), path: '/repo' }]]);
    expect(archivedCalls).toEqual([['dir-session']]);
    expect(addProjectCalls).toEqual([]);
    expect(useProjectsStore.getState().projects).toEqual([]);
  });

  test('an unregistered directory ensures its project for Edit, New session, and New lead only when clicked', async () => {
    const props = await renderScroller(makeModel({
      rowModel: {
        ...makeModel().rowModel,
        rows: [makeFolderRow('/repo/t4')],
        rowIndexByKey: new Map([[`xg:folder:/repo/t4`, 0]]),
      },
    }));
    expect(addProjectCalls).toEqual([]);

    await act(async () => {
      props.onRenameStart?.();
      await wait();
    });
    expect(addProjectCalls).toEqual([['/repo/t4', { label: 'repo/t4' }]]);
    expect(actionCalls.openProjectEditDialog).toEqual([['proj-new']]);

    addProjectCalls = [];
    for (const key of Object.keys(actionCalls)) delete actionCalls[key];
    await act(async () => {
      props.onNewSession?.();
      await wait();
    });
    expect(addProjectCalls).toEqual([['/repo/t4', { label: 'repo/t4' }]]);
    expect(actionCalls.setActiveProjectIdOnly).toEqual([['proj-new']]);
    expect(actionCalls.openNewSessionDraft).toEqual([[{ selectedProjectId: 'proj-new', directoryOverride: '/repo/t4' }]]);

    addProjectCalls = [];
    for (const key of Object.keys(actionCalls)) delete actionCalls[key];
    await act(async () => {
      await props.onNewLead?.();
      await wait();
    });
    expect(addProjectCalls).toEqual([['/repo/t4', { label: 'repo/t4' }]]);
    expect(leadCalls).toEqual(['/repo/t4']);
    expect(actionCalls.setActiveProjectIdOnly).toEqual([['proj-new']]);
    expect(toasts).toEqual([]);
  });

  test('a failed ensure skips the directory action without a toast', async () => {
    addProjectResult = async () => null;
    const props = await renderScroller(makeModel({
      rowModel: {
        ...makeModel().rowModel,
        rows: [makeFolderRow('/repo/t4')],
        rowIndexByKey: new Map([[`xg:folder:/repo/t4`, 0]]),
      },
    }));

    await act(async () => {
      props.onRenameStart?.();
      props.onNewSession?.();
      await props.onNewLead?.();
      await wait();
    });
    expect(addProjectCalls).toEqual([
      ['/repo/t4', { label: 'repo/t4' }],
      ['/repo/t4', { label: 'repo/t4' }],
      ['/repo/t4', { label: 'repo/t4' }],
    ]);
    expect(actionCalls.openProjectEditDialog).toBeUndefined();
    expect(actionCalls.openNewSessionDraft).toBeUndefined();
    expect(leadCalls).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test('a saved project identity shows on the folder row and closing restores the directory default', async () => {
    const props = await renderScroller(makeModel({
      rowModel: {
        ...makeModel().rowModel,
        rows: [makeFolderRow('/repo/t4')],
        rowIndexByKey: new Map([[`xg:folder:/repo/t4`, 0]]),
      },
    }));
    expect(props.projectLabel).toBeUndefined();
    expect(props.onCloseProject).toBeUndefined();

    await act(async () => {
      useProjectsStore.setState({
        projects: [{
          id: 'proj-new',
          path: '/repo/t4',
          label: 'Renamed',
          icon: 'rocket',
          color: '#ff0000',
          iconBackground: '#112233',
        }],
      });
      await wait();
    });
    expect(folderProps?.projectId).toBe('proj-new');
    expect(folderProps?.projectLabel).toBe('Renamed');
    expect(folderProps?.projectIcon).toBe('rocket');
    expect(folderProps?.projectColor).toBe('#ff0000');
    expect(folderProps?.projectIconBackground).toBe('#112233');
    expect(folderProps?.onCloseProject).toBeDefined();

    await act(async () => {
      folderProps?.onCloseProject?.();
      await wait();
    });
    expect(actionCalls.removeProject).toEqual([['proj-new']]);

    await act(async () => {
      useProjectsStore.setState({ projects: [] });
      await wait();
    });
    expect(folderProps?.projectLabel).toBeUndefined();
    expect(folderProps?.onCloseProject).toBeUndefined();
  });

  test('a registered git directory edits, closes, and opens repo actions without addProject', async () => {
    const project: ProjectEntry = { id: 'proj-reg', path: '/repo', label: 'Repo' };
    useProjectsStore.setState({ projects: [project] });
    const props = await renderScroller(makeModel({
      projectRepoStatus: new Map([['proj-reg', true]]),
    }));
    expect(props.isRepo).toBe(true);
    expect(props.onCloseProject).toBeDefined();

    await act(async () => {
      props.onRenameStart?.();
      props.onManageWorktrees?.();
      props.onOpenSourceBoard?.();
      props.onCloseProject?.();
      await wait();
    });
    expect(addProjectCalls).toEqual([]);
    expect(actionCalls.openProjectEditDialog).toEqual([['proj-reg']]);
    expect(actionCalls.openWorktreesPage).toEqual([['proj-reg']]);
    expect(boardOpens).toEqual(['proj-reg']);
    expect(actionCalls.removeProject).toEqual([['proj-reg']]);
  });

  test('archive all reuses the project header strategy with the project section groups', async () => {
    const project: ProjectEntry = { id: 'proj-reg', path: '/repo', label: 'Repo' };
    useProjectsStore.setState({ projects: [project] });
    const pinnedKey = getPinnedSessionKey(getRuntimeKey(), '/repo', 'pinned');
    useSessionPinnedStore.setState({ ids: new Set(pinnedKey ? [pinnedKey] : []) });
    const archivedCalls: string[][] = [];
    useSessionUIStore.setState({
      archiveSessions: async (ids: string[]) => {
        archivedCalls.push(ids);
        return { archivedIds: ids, failedIds: [] };
      },
    });
    const props = await renderScroller(makeModel({
      projectSections: [section(project, [group('root', [node(session('active')), node(session('pinned'))])])],
    }));

    await act(async () => {
      props.onArchiveAll?.();
      await wait();
    });
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]?.title).toContain('Repo');
    expect(confirmCalls[0]?.message).toContain('1 session');
    expect(archivedCalls).toEqual([['active']]);
  });

  test('a revealed session row in a Xuangene folder gets the warning highlight marker', async () => {
    const folder = makeFolderRow();
    const sessionRow = {
      kind: 'session' as const,
      key: 'xuangene:folder:/repo:session:ses_pg',
      estimateSize: 30,
      node: node(session('ses_pg')),
      depth: 0,
      projectId: null,
      groupDirectory: '/repo',
      ownerKey: null,
      selectionScopeKey: null,
      archived: false,
      renderContext: 'project' as const,
      secondaryMeta: null,
    };
    await renderScroller(makeModel({
      rowModel: {
        ...makeModel().rowModel,
        rows: [folder, sessionRow],
        rowIndexByKey: new Map([[folder.key, 0], [sessionRow.key, 1]]),
        sessionById: new Map([['ses_pg', session('ses_pg')]]),
      },
      xuangeneHighlightSessionId: 'ses_pg',
    }));
    const highlighted = container?.querySelector<HTMLElement>('[data-xuangene-highlight="true"]');
    expect(highlighted).not.toBeNull();
    expect(highlighted?.className).toContain('--status-warning');
  });

  test('a session row outside Xuangene folders is not highlighted for a Xuangene session reveal', async () => {
    const folder = makeFolderRow();
    const sessionRow = {
      kind: 'session' as const,
      key: 'project:proj-reg:session:ses_pg',
      estimateSize: 30,
      node: node(session('ses_pg')),
      depth: 0,
      projectId: 'proj-reg',
      groupDirectory: '/repo',
      ownerKey: null,
      selectionScopeKey: null,
      archived: false,
      renderContext: 'project' as const,
      secondaryMeta: null,
    };
    await renderScroller(makeModel({
      rowModel: {
        ...makeModel().rowModel,
        rows: [folder, sessionRow],
        rowIndexByKey: new Map([[folder.key, 0], [sessionRow.key, 1]]),
        sessionById: new Map([['ses_pg', session('ses_pg')]]),
      },
      xuangeneHighlightSessionId: 'ses_pg',
    }));
    expect(container?.querySelector('[data-xuangene-highlight="true"]')).toBeNull();
  });

  test('archive all falls back to groups built by directory when the section is not rendered yet', async () => {
    const project: ProjectEntry = { id: 'proj-reg', path: '/repo', label: 'Repo' };
    useProjectsStore.setState({ projects: [project] });
    const fallbackCalls: Array<[string, string]> = [];
    const archivedCalls: string[][] = [];
    useSessionUIStore.setState({
      archiveSessions: async (ids: string[]) => {
        archivedCalls.push(ids);
        return { archivedIds: ids, failedIds: [] };
      },
    });
    const props = await renderScroller(makeModel({
      getProjectGroupsForDirectory: (directory, target) => {
        fallbackCalls.push([directory, target.id]);
        return [group('root', [node(session('fallback'))])];
      },
    }));

    await act(async () => {
      props.onArchiveAll?.();
      await wait();
    });
    expect(fallbackCalls).toEqual([['/repo', 'proj-reg']]);
    expect(archivedCalls).toEqual([['fallback']]);
  });
});
