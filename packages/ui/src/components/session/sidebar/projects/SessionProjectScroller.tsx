import { createProjectLead, useLeadAvailability } from '@/sync/session-lead';
import React from 'react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Button } from '@/components/ui/button';
import { cn, formatDirectoryName, formatPathForDisplay } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { isVSCodeRuntime, requestDirectoryAccess } from '@/lib/desktop';
import { sessionEvents } from '@/lib/sessionEvents';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { useSessionFoldersStore } from '@/stores/useSessionFoldersStore';
import { refreshGlobalSessions } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { guardGuestPageLeave } from '@/lib/guests/page-dirty';
import { useChildStoreManager } from '@/sync/sync-context';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { ProjectSortOrder, WorktreeSortOrder } from '@/stores/useSessionDisplayStore';
import { streamPerfCount } from '@/stores/utils/streamDebug';
import { Spinner } from '@/components/ui/spinner';
import { SessionSidebarFolderItem } from '../folders/SessionSidebarFolderItem';
import { SessionTreeItem } from '../sessions/SessionTreeItem';
import { RunSidebarRow } from '../sessions/RunSidebarRow';
import { computeNodeStructureKey, nodeContainsSessionId } from '../sessions/sessionNodeItemUtils';
import { DroppableFolderWrapper } from '../folders/sessionFolderDnd';
import { FolderDeleteConfirmDialog, type DeleteFolderConfirmState } from '../shell/ConfirmDialogs';
import type { SessionGroup } from '../types';
import { SessionSidebarRows } from '../SessionSidebarRows';
import { sessionTreeTextInset } from '../sessions/sessionTreeGeometry';
import { SessionSidebarActivityHeader } from '../sessionSidebarHeaderPresentation';
import { WorkCategoryHeader } from '../WorkCategoryHeader';
import type { WorkCategoryHeaderKey } from '@/lib/creation';
import { resolveSessionSidebarStickyHeader, type SessionSidebarRow, type SessionSidebarRowModel } from '../sessionSidebarRowModel';
import { SortableGroupItem, SortableProjectItem } from './sortableItems';
import { SortableSidebarSection } from './SortableSidebarSection';
import { sectionDragId, sectionIdOfRow } from './sectionDrag';
import { removeFolderFromSections, saveSidebarSections } from '../sections/sectionActions';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { SessionGroupSection, type SessionGroupSectionProps } from './SessionGroupSection';
import type { ProjectSection } from './sessionProjectRender';
import { formatProjectLabel, normalizePath } from '../utils';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { createProjectIdFromPath } from '@/lib/projectId';
import { CrossfadeZoneHeader, CrossfadeZoneHeaders } from './CrossfadeZoneHeaders';
import type { ProjectEntry } from '@/lib/api/types';
import { prepareSessionProjectAction } from './sessionProjectActionContext';
import { countArchiveAllOutcome, selectArchiveAllSessionIds, withArchiveAllSubtrees } from './archiveAllSessions';
import { ensureProjectForDirectory, findProjectForDirectory, projectDirectoryPath } from './projectDirectoryMenu';
import { collectSessionSubtreeIds } from '../sessions/sessionSubtreeActions';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui';
import { useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { isSessionPinned } from '@/lib/sessionPins';
import { isSessionBusyNow } from '@/sync/session-actions';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { isSessionInWork } from '@/lib/sessionWorkMetadata';
import { useOpenProjectOnBoard } from '@/components/sourceBoard/openTrackerItem';
import { useProjectsInSidebarOrder } from '../list/useProjectsInSidebarOrder';
import { useOpenCodeTrustPausedDirectory, useReviewOpenCodeFolder } from '@/components/projects/useOpenCodeTrustPause';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { XuangeneFolderRow, XuangeneHeaderRow, XuangeneMessageRow, XuangeneTaskRow } from '../xuangene/XuangeneRows';
import { dismissXuangeneTask, restoreXuangeneTask } from '../xuangene/xuangeneDismissedTasks';
import { xuangeneDirectoryLabel, xuangeneFolderDeletable, type XgSidebarTask } from '../xuangene/xuangeneSidebarModel';

const ProjectStatusContent = ({ directory, children }: { directory?: string | null; children: React.ReactNode }) => {
  const { t } = useI18n();
  const paused = useOpenCodeTrustPausedDirectory([directory]);
  const review = useReviewOpenCodeFolder();
  if (!paused) return <>{children}</>;
  return (
    <>
      {t('projects.openCodeTrust.paused')}
      <Button variant="link" size="xs" className="h-auto p-0 typography-micro" onClick={() => void review(paused)}>
        {t('projects.openCodeTrust.review')}
      </Button>
    </>
  );
};

type SessionProjectScrollerState = Pick<SessionGroupSectionProps,
  | 'editingId'
  | 'openSidebarMenuKey'
  | 'setOpenSidebarMenuKey'
> & {
  visibleSessionCountByGroup: Map<string, number>;
  collapsedActivityKeys: Set<string>;
  setCollapsedActivityKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
  visibleActivityCountByKey: Map<string, number>;
  setVisibleActivityCountByKey: React.Dispatch<React.SetStateAction<Map<string, number>>>;
};

type GroupProps = Pick<SessionGroupSectionProps,
  | 'hasSessionSearchQuery' | 'normalizedSessionSearchQuery' | 'groupSearchDataByGroup'
  | 'collapsedGroups' | 'hideDirectoryControls' | 'mobileVariant' | 'alwaysShowActions'
  | 'activeProjectId' | 'expandedParents' | 'editTitle'
  | 'editingRowKey'
  | 'folderRename' | 'setFolderRenameDraft' | 'clearFolderRename'
  | 'setEditingId' | 'setEditingRowKey' | 'setEditTitle' | 'toggleParent' | 'allowReselect'
  | 'onSessionSelected' | 'resetSessionSearch' | 'deleteSessionConfirm'
  | 'setDeleteSessionConfirm' | 'startFolderRename'
  | 'startSessionWorktreeMenuLoad'
> & { pinnedSessionIds: Set<string>; sessionOrderIndex: Map<string, number> };

type GroupActions = Pick<SessionGroupSectionProps,
  | 'showMoreGroupSessions' | 'resetGroupSessionLimit' | 'setActiveProjectIdOnly'
  | 'setSessionSwitcherOpen' | 'openNewSessionDraft' | 'onToggleCollapsedGroup'
>;

type SessionProjectScrollerModel = {
  rowModel: SessionSidebarRowModel;
  sectionsForRender: ProjectSection[];
  projectSections: ProjectSection[];
  singleProjectMode: boolean;
  emptyState: React.ReactNode;
  searchEmptyState: React.ReactNode;
  projectRepoStatus: Map<string, boolean | null>;
  state: SessionProjectScrollerState;
  groupProps: GroupProps;
  /** The Xuangene row the workbench asked to see. */
  xuangeneReveal: { rowKey: string; token: number } | null;
  /** The Xuangene task row drawn highlighted for a couple of seconds. */
  xuangeneHighlightTaskId: string | null;
  /** The project-group session row under a Xuangene folder drawn highlighted for a couple of seconds. */
  xuangeneHighlightSessionId: string | null;
  /** Groups for a just-registered directory before its project section renders. */
  getProjectGroupsForDirectory: (directory: string, project: ProjectEntry) => SessionGroup[];
};

type View = {
  homeDirectory: string | null;
  hasSessionSearchQuery: boolean;
  hideDirectoryControls: boolean;
  mobileVariant: boolean;
  alwaysShowActions: boolean;
  projectSortOrder: ProjectSortOrder;
  worktreeSortOrder: WorktreeSortOrder;
};

type Actions = {
  group: GroupActions;
  toggleProject: (id: string) => void;
  setActiveProjectIdOnly: (id: string) => void;
  setSessionSwitcherOpen: (open: boolean) => void;
  openNewSessionDraft: (options?: { selectedProjectId?: string | null; directoryOverride?: string | null; preserveDirectoryOverride?: boolean; targetFolderId?: string; target?: 'chat' | 'project' }) => void;
  openNewWorktreeDialog: () => void;
  openWorktreesPage: (id: string) => void;
  openProjectEditDialog: (id: string) => void;
  removeProject: (id: string) => void;
  reorderProjects: (fromIndex: number, toIndex: number) => void;
  setGroupOrderByProject: React.Dispatch<React.SetStateAction<Map<string, string[]>>>;
  renderProjectStatusIndicator?: (projectId: string, groups: SessionGroup[]) => React.ReactNode;
  setSingleProjectId: (id: string) => void;
  toggleCategory: (category: WorkCategoryHeaderKey) => void;
  expandCategory: (category: WorkCategoryHeaderKey) => void;
  toggleXuangene: (key: string) => void;
};

type Props = { model: SessionProjectScrollerModel; view: View; actions: Actions };

const FLAT_TEXT_INSET_PX = 10;

const getProjectLabel = (project: ProjectSection['project'], homeDirectory: string | null): string => formatProjectLabel(
  project.label?.trim() || formatDirectoryName(project.normalizedPath, homeDirectory) || project.normalizedPath,
);

function SessionProjectScrollerComponent({ model, view, actions }: Props): React.ReactNode {
  streamPerfCount('ui.sidebar_projects_list.render');
  const { t } = useI18n();
  const childStores = useChildStoreManager();
  const { files } = useRuntimeAPIs();
  const toggleFolderCollapse = useSessionFoldersStore((state) => state.toggleFolderCollapse);
  const renameFolder = useSessionFoldersStore((state) => state.renameFolder);
  const deleteFolder = useSessionFoldersStore((state) => state.deleteFolder);
  const addSessionToFolder = useSessionFoldersStore((state) => state.addSessionToFolder);
  const showDeletionDialog = useUIStore((state) => state.showDeletionDialog);
  // A project's isolated spaces page: while the feature's switch is on, and never in VS Code (decision 16).
  const leadsAvailable = useLeadAvailability();
  const spacesPageAvailable = useUIStore((state) => state.isolatedSpacesEnabled) && !isVSCodeRuntime();
  const openProjectOnBoard = useOpenProjectOnBoard();
  const registeredProjects = useProjectsStore((state) => state.projects);
  const [folderDeleteConfirm, setFolderDeleteConfirm] = React.useState<DeleteFolderConfirmState>(null);
  const [stickyIdentity, setStickyIdentity] = React.useState<string | null>(null);
  const [focusedRowKey, setFocusedRowKey] = React.useState<string | null>(null);
  const [scrollElement, setScrollElement] = React.useState<HTMLElement | null>(null);
  // What is being dragged decides which headers take part in the sort: a
  // project moves among projects, a worktree among its own project's
  // worktrees. Mixing them shifted worktree headers under a dragged project
  // and let it drop on a worktree, which moved nothing.
  const [activeDrag, setActiveDrag] = React.useState<{ kind: 'project' } | { kind: 'group'; projectId: string | null } | { kind: 'section' } | null>(null);
  const isProjectDragging = activeDrag?.kind === 'project';
  const scrollContainerRef = React.useRef<HTMLElement | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const setScrollContainer = React.useCallback((element: HTMLElement | null) => {
    scrollContainerRef.current = element;
    setScrollElement(element);
  }, []);

  const projectPickerProjects = React.useMemo(() => model.projectSections.map((section) => section.project), [model.projectSections]);
  const orderedPickerProjects = useProjectsInSidebarOrder(projectPickerProjects, model.singleProjectMode);
  const projectPickerOptions = React.useMemo(() => orderedPickerProjects.map((project) => ({
    id: project.id,
    projectLabel: getProjectLabel(project, view.homeDirectory),
    projectDescription: formatPathForDisplay(project.normalizedPath, view.homeDirectory),
    projectIcon: project.icon,
    projectColor: project.color,
    projectIconImage: project.iconImage,
    projectIconBackground: project.iconBackground,
  })), [orderedPickerProjects, view.homeDirectory]);

  const archiveAllConfirm = useConfirmDialog();
  const { confirm: confirmArchiveAll } = archiveAllConfirm;
  const xuangeneDeleteConfirm = useConfirmDialog();
  const { confirm: confirmXuangeneDelete } = xuangeneDeleteConfirm;
  const requestArchiveAll = React.useCallback(async (projectLabel: string, groups: SessionGroup[]) => {
    const pinnedIds = useSessionPinnedStore.getState().ids;
    const targets = withArchiveAllSubtrees(
      selectArchiveAllSessionIds(groups, (session) =>
        isSessionPinned(pinnedIds, session.directory, session.id)
        || isSessionBusyNow(session.id)
        || isSessionInWork(session)),
      (id) => collectSessionSubtreeIds(id, [], false),
      isSessionBusyNow,
    );
    if (targets.length === 0) {
      toast.info(t('sessions.sidebar.project.archiveAll.nothing'));
      return;
    }
    const confirmed = await confirmArchiveAll({
      title: t('sessions.sidebar.project.archiveAll.title', { project: projectLabel }),
      message: targets.length === 1
        ? t('sessions.sidebar.project.archiveAll.descriptionSingle', { count: targets.length })
        : t('sessions.sidebar.project.archiveAll.descriptionPlural', { count: targets.length }),
      action: t('sessions.sidebar.bulkActions.archive'),
    });
    if (!confirmed) return;
    const { failedIds } = await useSessionUIStore.getState().archiveSessions(
      targets.flatMap(({ id, descendantIds }) => [id, ...descendantIds]),
    );
    const outcome = countArchiveAllOutcome(targets, failedIds);
    if (outcome.archived > 0) {
      toast.success(outcome.archived === 1
        ? t('sessions.sidebar.bulkActions.archivedSingle', { count: outcome.archived })
        : t('sessions.sidebar.bulkActions.archivedPlural', { count: outcome.archived }));
    }
    if (outcome.failed > 0) {
      toast.error(outcome.failed === 1
        ? t('sessions.sidebar.bulkActions.failedArchiveSingle', { count: outcome.failed })
        : t('sessions.sidebar.bulkActions.failedArchivePlural', { count: outcome.failed }));
    }
  }, [confirmArchiveAll, t]);

  const openProjectFolder = React.useCallback((projectPath: string) => {
    if (!files.revealPath) return;
    void files.revealPath(projectPath).catch(() => {
      toast.error(t('sidebarFilesTree.toast.revealFailed'));
    });
  }, [files, t]);

  const ensureXuangeneDirectoryProject = React.useCallback((targetDirectory: string) => (
    ensureProjectForDirectory(targetDirectory, xuangeneDirectoryLabel(targetDirectory, targetDirectory))
  ), []);

  const stickyDescriptorIndex = React.useMemo(() => model.rowModel.stickyHeaders.findIndex(
    (descriptor) => `${descriptor.kind}:${descriptor.id}` === stickyIdentity,
  ), [model.rowModel.stickyHeaders, stickyIdentity]);

  const pinnedRowIndexes = React.useMemo(() => {
    const indexes = new Set<number>();
    if (focusedRowKey) {
      const focusedIndex = model.rowModel.rowIndexByKey.get(focusedRowKey);
      if (focusedIndex !== undefined) indexes.add(focusedIndex);
    }
    for (let index = 0; index < model.rowModel.rows.length; index += 1) {
      const row = model.rowModel.rows[index];
      if (row?.kind !== 'session') continue;
      if (model.groupProps.editingRowKey === row.key
        || model.state.openSidebarMenuKey === `session-menu:${row.key}`
        || model.state.openSidebarMenuKey === `session-context:${row.key}`) indexes.add(index);
    }
    if (stickyDescriptorIndex >= 0) {
      const first = Math.max(0, stickyDescriptorIndex - 1);
      const last = Math.min(model.rowModel.stickyHeaders.length - 1, stickyDescriptorIndex + 1);
      for (let index = first; index <= last; index += 1) {
        const descriptor = model.rowModel.stickyHeaders[index];
        if (descriptor) indexes.add(descriptor.rowIndex);
      }
    }
    return indexes;
  }, [focusedRowKey, model.groupProps.editingRowKey, model.rowModel.rowIndexByKey, model.rowModel.rows, model.rowModel.stickyHeaders, model.state.openSidebarMenuKey, stickyDescriptorIndex]);

  const handleFirstVisibleIndexChange = React.useCallback((index: number) => {
    const descriptor = resolveSessionSidebarStickyHeader(model.rowModel.stickyHeaders, index);
    const nextIdentity = descriptor ? `${descriptor.kind}:${descriptor.id}` : null;
    setStickyIdentity((current) => current === nextIdentity ? current : nextIdentity);
  }, [model.rowModel.stickyHeaders]);

  const renderStatus = React.useCallback((row: Extract<SessionSidebarRow, { kind: 'status' }>) => {
    const retry = () => {
      if (!row.status.directory) {
        void refreshGlobalSessions();
        return;
      }
      childStores.requestBootstrap({ directory: row.status.directory, priority: 'expanded', reason: row.group.isMain ? 'project-expanded' : 'worktree-expanded', force: true });
    };
    const grant = async () => {
      if (!row.status.directory) return;
      const result = await requestDirectoryAccess(row.status.directory);
      if (result.success) retry();
    };
    let label: string;
    switch (row.status.state) {
      case 'permission-denied':
        label = t('sessions.sidebar.group.empty.permissionDenied');
        break;
      case 'load-failed':
        label = t('sessions.sidebar.group.empty.loadFailed');
        break;
      case 'initialization-failed':
        label = t('sessions.sidebar.group.empty.initializationFailed');
        break;
      default:
        label = t('sessions.sidebar.group.empty.loadingSessions');
    }
    return <div className="relative py-1 text-start typography-micro text-muted-foreground" style={{ paddingInlineStart: row.flat ? FLAT_TEXT_INSET_PX : sessionTreeTextInset(row.depth ?? 0) }}>
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <ProjectStatusContent directory={row.status.directory ?? row.group.directory}>
          {row.status.state === 'loading' ? <Spinner className="size-3" /> : null}
          {label}
          {row.status.canGrantAccess ? <Button variant="link" size="xs" className="h-auto p-0 typography-micro" onClick={() => void grant()}>{t('sessions.sidebar.group.empty.grantAccess')}</Button> : null}
          {row.status.state !== 'loading' ? <Button variant="link" size="xs" className="h-auto p-0 typography-micro" onClick={retry}>{t('sessions.sidebar.group.empty.retry')}</Button> : null}
        </ProjectStatusContent>
      </span>
    </div>;
  }, [childStores, t]);

  const openXuangeneTask = React.useCallback((task: XgSidebarTask): void => {
    if (task.sessionId) {
      useSessionUIStore.getState().setCurrentSession(task.sessionId, task.directory ?? resolveEffectiveDirectory() ?? null);
      if (view.mobileVariant) actions.setSessionSwitcherOpen(false);
      return;
    }
    openXuangenePanel(task.directory, { preferLocal: true });
  }, [actions, view.mobileVariant]);

  // The badge is the only sidebar way into the workbench once an arrival card
  // is gone. With no project open there is nowhere to put it, so say so.
  const openXuangeneWorkbench = React.useCallback((): void => {
    if (openXuangenePanel(null, { preferLocal: true })) return;
    toast.error(t('sessions.sidebar.xuangene.workbenchNeedsProject'));
  }, [t]);

  const renderRow = React.useCallback((row: SessionSidebarRow): React.ReactNode => {
    if (row.kind === 'category-header') {
      return <WorkCategoryHeader
        category={row.category}
        collapsed={row.collapsed}
        forceExpanded={row.forceExpanded}
        alwaysShowActions={view.alwaysShowActions}
        onToggle={() => actions.toggleCategory(row.category)}
        onAddProject={view.hideDirectoryControls ? undefined : () => {
          model.groupProps.resetSessionSearch();
          actions.expandCategory('projects');
          sessionEvents.requestDirectoryDialog();
        }}
        onNewChat={() => {
          guardGuestPageLeave(() => {
            useUIStore.getState().closeMainSurfaces();
            if (view.mobileVariant) actions.setSessionSwitcherOpen(false);
            actions.openNewSessionDraft({ selectedProjectId: CHAT_DRAFT_PROJECT_ID, directoryOverride: null });
          });
        }}
      />;
    }
    if (row.kind === 'xuangene-header') {
      return <XuangeneHeaderRow
        pending={row.pending}
        collapsed={row.collapsed}
        onToggle={() => actions.toggleXuangene(row.key)}
        onOpenWorkbench={openXuangeneWorkbench}
      />;
    }
    if (row.kind === 'xuangene-folder') {
      const deletable = xuangeneFolderDeletable(row.tasks);
      const directory = row.directory;
      const normalizedDirectory = normalizePath(directory);
      const directoryProject = normalizedDirectory
        ? findProjectForDirectory(registeredProjects, normalizedDirectory)
        : null;
      const tempProject = normalizedDirectory && !directoryProject
        ? { id: createProjectIdFromPath(normalizedDirectory), path: normalizedDirectory }
        : null;
      const prepareDirectoryAction = (projectId: string | null): void => {
        prepareSessionProjectAction({
          projectId,
          mobileVariant: view.mobileVariant,
          closeMobileSwitcher: true,
          setActiveProjectIdOnly: actions.setActiveProjectIdOnly,
          setSessionSwitcherOpen: actions.setSessionSwitcherOpen,
        });
      };
      const isRepo = directoryProject
        ? Boolean(model.projectRepoStatus.get(directoryProject.id))
        : false;
      const resolveDirectoryProject = async (): Promise<ProjectEntry | null> => {
        if (directoryProject) return directoryProject;
        return ensureXuangeneDirectoryProject(directory);
      };
      return <XuangeneFolderRow
        directory={directory}
        projectTitles={row.projectTitles}
        collapsed={row.collapsed}
        onToggle={() => actions.toggleXuangene(row.collapseKey)}
        projectId={directoryProject?.id}
        projectLabel={directoryProject?.label}
        projectIcon={directoryProject?.icon}
        projectColor={directoryProject?.color}
        projectIconImage={directoryProject?.iconImage}
        projectIconBackground={directoryProject?.iconBackground}
        isRepo={isRepo}
        hideDirectoryControls={view.hideDirectoryControls}
        onNewLead={directory && leadsAvailable ? async () => {
          const project = await resolveDirectoryProject();
          if (!project) return;
          prepareDirectoryAction(project.id);
          await createProjectLead(projectDirectoryPath(project));
        } : undefined}
        onNewSession={directory ? async () => {
          const project = await resolveDirectoryProject();
          if (!project) return;
          prepareDirectoryAction(project.id);
          actions.openNewSessionDraft({ selectedProjectId: project.id, directoryOverride: projectDirectoryPath(project) });
        } : undefined}
        onManageWorktrees={directoryProject ? () => actions.openWorktreesPage(directoryProject.id) : undefined}
        onManageSpaces={directoryProject && spacesPageAvailable ? () => useUIStore.getState().setSpacesPageProjectId(directoryProject.id) : undefined}
        onOpenSourceBoard={directoryProject && openProjectOnBoard ? () => openProjectOnBoard(directoryProject.id) : undefined}
        onOpenFolder={directory && files.revealPath ? () => openProjectFolder(directory) : undefined}
        onRenameStart={directory ? async () => {
          const project = await resolveDirectoryProject();
          if (!project) return;
          actions.openProjectEditDialog(project.id);
        } : undefined}
        onArchiveAll={directory ? () => {
          if (directoryProject) {
            const groups = model.projectSections.find((section) => section.project.id === directoryProject.id)?.groups
              ?? model.sectionsForRender.find((section) => section.project.id === directoryProject.id)?.groups
              ?? model.getProjectGroupsForDirectory(directory, directoryProject);
            const label = getProjectLabel({
              id: directoryProject.id,
              label: directoryProject.label,
              normalizedPath: projectDirectoryPath(directoryProject),
            }, view.homeDirectory);
            void requestArchiveAll(label, groups);
            return;
          }
          if (!tempProject) return;
          const groups = model.getProjectGroupsForDirectory(tempProject.path, tempProject);
          const label = getProjectLabel({
            id: tempProject.id,
            normalizedPath: tempProject.path,
          }, view.homeDirectory);
          void requestArchiveAll(label, groups);
        } : undefined}
        onCloseProject={directoryProject ? () => actions.removeProject(directoryProject.id) : undefined}
        deleteDisabled={!deletable}
        onDelete={() => {
          // The row greys this out already; the guard keeps a disabled row
          // from asking a question it could never carry out.
          if (!deletable) return;
          void confirmXuangeneDelete({
            title: t('sessions.sidebar.xuangene.directoryMenu.deleteTitle'),
            message: t('sessions.sidebar.xuangene.directoryMenu.deleteMessage', { count: row.count }),
            action: t('sessions.sidebar.xuangene.taskMenu.delete'),
            destructive: true,
          }).then((confirmed) => {
            if (!confirmed) return;
            const ids = row.tasks.map((task) => task.taskId);
            for (const id of ids) dismissXuangeneTask(id);
            toast.success(t('sessions.sidebar.xuangene.directoryMenu.deleted'), {
              action: { label: t('common.undo'), onClick: () => { for (const id of ids) restoreXuangeneTask(id); } },
            });
          });
        }}
      />;
    }
    if (row.kind === 'xuangene-task') {
      // A task without a session has nothing to open; the row is not drawn as
      // a link.
      const clickable = row.task.sessionId !== null;
      const taskDirectory = row.task.directory;
      return <XuangeneTaskRow
        task={row.task}
        clickable={clickable}
        highlighted={model.xuangeneHighlightTaskId === row.task.taskId}
        onOpen={() => openXuangeneTask(row.task)}
        onOpenFolder={taskDirectory && files.revealPath ? () => openProjectFolder(taskDirectory) : undefined}
        onDelete={row.task.bucket === 'completed' ? () => {
          void confirmXuangeneDelete({
            title: t('sessions.sidebar.xuangene.taskMenu.deleteTitle'),
            message: t('sessions.sidebar.xuangene.taskMenu.deleteMessage'),
            action: t('sessions.sidebar.xuangene.taskMenu.delete'),
            destructive: true,
          }).then((confirmed) => {
            if (!confirmed) return;
            dismissXuangeneTask(row.task.taskId);
            toast.success(t('sessions.sidebar.xuangene.taskMenu.deleted'), {
              action: { label: t('common.undo'), onClick: () => restoreXuangeneTask(row.task.taskId) },
            });
          });
        } : undefined}
        onOpenPanel={() => openXuangenePanel(row.task.directory, { preferLocal: true })}
        workspaceLabel={row.workspaceLabel}
      />;
    }
    if (row.kind === 'xuangene-message') {
      return <XuangeneMessageRow
        messageId={row.messageId}
        onOpen={row.messageId === 'empty' ? undefined : () => openXuangenePanel(null, { preferLocal: true })}
      />;
    }
    if (row.kind === 'activity-header') {
      const sectionId = sectionIdOfRow(row);
      const header = <CrossfadeZoneHeader
        className="sticky top-0 z-20 bg-sidebar"
        data-sidebar-sticky-header="true"
      >
        <SessionSidebarActivityHeader
          activityKey={row.activityKey}
          label={row.label}
          preview={row.preview}
          collapsed={row.collapsed}
          forceExpanded={row.forceExpanded}
          alwaysShowActions={view.alwaysShowActions}
          onAddProject={view.hideDirectoryControls ? undefined : () => {
            model.groupProps.resetSessionSearch();
            model.state.setCollapsedActivityKeys((current) => {
              if (!current.has('timeline')) return current;
              const next = new Set(current);
              next.delete('timeline');
              return next;
            });
            sessionEvents.requestDirectoryDialog();
          }}
          onToggle={() => {
            // Collapsing a zone forgets its Show more state: reopening it
            // starts from the default reveal, like a group or project.
            if (!row.collapsed) {
              const containerKey = `activity:${row.activityKey}`;
              actions.group.resetGroupSessionLimit(containerKey);
              model.state.setVisibleActivityCountByKey((current) => {
                if (!current.has(containerKey)) return current;
                const next = new Map(current);
                next.delete(containerKey);
                return next;
              });
            }
            model.state.setCollapsedActivityKeys((current) => {
              const next = new Set(current);
              if (next.has(row.activityKey)) next.delete(row.activityKey); else next.add(row.activityKey);
              return next;
            });
          }}
          onNewChat={() => {
            guardGuestPageLeave(() => {
              useUIStore.getState().closeMainSurfaces();
              if (view.mobileVariant) actions.setSessionSwitcherOpen(false);
              actions.openNewSessionDraft({ selectedProjectId: CHAT_DRAFT_PROJECT_ID, directoryOverride: null });
            });
          }}
        />
      </CrossfadeZoneHeader>;
      if (!sectionId) return header;
      const sectionDragDisabled = model.singleProjectMode || row.forceExpanded || model.state.editingId !== null || view.hideDirectoryControls || view.mobileVariant;
      return <SortableSidebarSection
        sectionId={sectionId}
        rowKey={row.key}
        disabled={sectionDragDisabled}
        label={t('sessions.sidebar.sections.handle', { name: row.label ?? sectionId })}
      >
        {header}
      </SortableSidebarSection>;
    }
    if (row.kind === 'project-header') {
      const project = row.section.project;
      const label = getProjectLabel(project, view.homeDirectory);
      return <SortableProjectItem
        id={project.id}
        disabled={model.singleProjectMode || row.forceExpanded || model.state.editingId !== null || view.projectSortOrder !== 'manual'}
        projectLabel={label}
        projectDescription={formatPathForDisplay(project.normalizedPath, view.homeDirectory)}
        projectDirectory={project.normalizedPath}
        projectIcon={project.icon} projectColor={project.color} projectIconImage={project.iconImage} projectIconBackground={project.iconBackground}
        isCollapsed={row.collapsed} isRepo={Boolean(model.projectRepoStatus.get(project.id))}
        hideDirectoryControls={view.hideDirectoryControls}
        mobileVariant={view.mobileVariant} alwaysShowActions={view.alwaysShowActions}
        statusIndicator={row.collapsed ? actions.renderProjectStatusIndicator?.(project.id, row.section.groups) : null}
        openSidebarMenuKey={model.state.openSidebarMenuKey} setOpenSidebarMenuKey={model.state.setOpenSidebarMenuKey}
        projectPickerOptions={model.singleProjectMode ? projectPickerOptions : undefined}
        onProjectSelect={model.singleProjectMode ? actions.setSingleProjectId : undefined}
        onToggle={() => { if (!row.forceExpanded && !model.singleProjectMode) actions.toggleProject(project.id); }}
        onNewSession={() => {
          prepareSessionProjectAction({
            projectId: project.id,
            mobileVariant: view.mobileVariant,
            closeMobileSwitcher: true,
            setActiveProjectIdOnly: actions.setActiveProjectIdOnly,
            setSessionSwitcherOpen: actions.setSessionSwitcherOpen,
          });
          actions.openNewSessionDraft({ selectedProjectId: project.id, directoryOverride: project.normalizedPath });
        }}
        onNewLead={leadsAvailable && project.normalizedPath ? async () => {
          const directory = project.normalizedPath;
          prepareSessionProjectAction({
            projectId: project.id,
            mobileVariant: view.mobileVariant,
            closeMobileSwitcher: true,
            setActiveProjectIdOnly: actions.setActiveProjectIdOnly,
            setSessionSwitcherOpen: actions.setSessionSwitcherOpen,
          });
          await createProjectLead(directory);
        } : undefined}
        onNewWorktreeSession={() => {
          prepareSessionProjectAction({
            projectId: project.id,
            mobileVariant: view.mobileVariant,
            closeMobileSwitcher: false,
            setActiveProjectIdOnly: actions.setActiveProjectIdOnly,
            setSessionSwitcherOpen: actions.setSessionSwitcherOpen,
          });
          actions.openNewWorktreeDialog();
        }}
        onManageWorktrees={() => actions.openWorktreesPage(project.id)}
        onManageSpaces={spacesPageAvailable ? () => useUIStore.getState().setSpacesPageProjectId(project.id) : undefined}
        onOpenSourceBoard={openProjectOnBoard ? () => openProjectOnBoard(project.id) : undefined}
        onOpenFolder={project.normalizedPath && files.revealPath ? () => openProjectFolder(project.normalizedPath) : undefined}
        onRenameStart={() => actions.openProjectEditDialog(project.id)}
        onArchiveAll={() => void requestArchiveAll(label, row.section.groups)}
        onClose={() => actions.removeProject(project.id)}
        showCreateButtons
      />;
    }
    if (row.kind === 'group-header') {
      return <SortableGroupItem id={row.groupKey} disabled={row.forceExpanded || model.state.editingId !== null || view.worktreeSortOrder !== 'manual'}>
        {(dragHandleProps) => <SessionGroupSection
          {...model.groupProps} {...actions.group}
          group={row.group} groupKey={row.groupKey} projectId={row.projectId} isEmpty={row.empty}
          visibleSessionCount={model.state.visibleSessionCountByGroup.get(row.groupKey)}
          editingId={model.state.editingId} openSidebarMenuKey={model.state.openSidebarMenuKey}
          setOpenSidebarMenuKey={model.state.setOpenSidebarMenuKey}
          dragHandleProps={dragHandleProps} renderBody={false}
        />}
      </SortableGroupItem>;
    }
    if (row.kind === 'folder-header') {
      const renaming = model.groupProps.folderRename?.folderId === row.folder.id && model.groupProps.folderRename.scopeKey === row.scopeKey;
      return <DroppableFolderWrapper folderId={row.folder.id} scopeKey={row.scopeKey} ownerKey={row.ownerKey} disabled={!row.dropEnabled}>
        {(droppableRef, isDropTarget) => <SessionSidebarFolderItem
          activityNodes={row.activityNodes}
          folder={row.folder} displayName={row.displayName} sessions={row.nodes} depth={row.depth} canExpand={!row.empty}
          isCollapsed={row.collapsed} onToggle={row.forceExpanded ? () => undefined : () => toggleFolderCollapse(row.folder.id)}
          onRename={(name) => renameFolder(row.scopeKey, row.folder.id, name)}
          onDelete={() => {
            if (row.archived) {
              sessionEvents.requestDelete({ sessions: [...row.deleteSessions], mode: 'session' });
            } else if (!showDeletionDialog) {
              deleteFolder(row.scopeKey, row.folder.id);
              removeFolderFromSections(row.folder.id);
            } else {
              setFolderDeleteConfirm({ scopeKey: row.scopeKey, folderId: row.folder.id, folderName: row.folder.name, subFolderCount: row.subFolderCount, sessionCount: row.nodes.length });
            }
          }}
          renderBody={false} groupDirectory={row.scopeDirectory ?? row.group.directory} projectId={row.projectId}
          mobileVariant={view.mobileVariant} alwaysShowActions={view.alwaysShowActions}
          isRenaming={renaming} renameDraft={renaming ? model.groupProps.folderRename?.draft : undefined}
          onRenameDraftChange={model.groupProps.setFolderRenameDraft}
          onRenameSave={() => { const draft = model.groupProps.folderRename?.draft.trim(); if (draft) renameFolder(row.scopeKey, row.folder.id, draft); model.groupProps.clearFolderRename(); }}
          onRenameCancel={model.groupProps.clearFolderRename} droppableRef={droppableRef} isDropTarget={isDropTarget}
          onNewSession={() => {
            prepareSessionProjectAction({
              projectId: row.projectId,
              mobileVariant: view.mobileVariant,
              closeMobileSwitcher: true,
              setActiveProjectIdOnly: actions.setActiveProjectIdOnly,
              setSessionSwitcherOpen: actions.setSessionSwitcherOpen,
            });
            actions.openNewSessionDraft({ selectedProjectId: row.projectId, directoryOverride: row.scopeDirectory ?? row.group.directory, targetFolderId: row.folder.id, target: row.group.draftTarget });
          }}
          archivedBucket={row.archived}
        />}
      </DroppableFolderWrapper>;
    }
    if (row.kind === 'session') {
      const subtreeContainsEditing = new Set<string>();
      if (nodeContainsSessionId(row.node, model.state.editingId)) subtreeContainsEditing.add(row.node.session.id);
      const xuangeneHighlighted = row.key.startsWith('xuangene:folder:')
        && model.xuangeneHighlightSessionId === row.node.session.id;
      return <div
        onFocusCapture={() => setFocusedRowKey(row.key)}
        onBlurCapture={() => setFocusedRowKey((current) => current === row.key ? null : current)}
        className={cn(xuangeneHighlighted && 'bg-[color-mix(in_srgb,var(--status-warning)_16%,transparent)]')}
        data-xuangene-highlight={xuangeneHighlighted ? 'true' : undefined}
      >
        <SessionTreeItem
          {...model.groupProps}
          node={row.node} depth={row.depth} groupDirectory={row.groupDirectory} projectId={row.projectId}
          folderOwnerKey={row.ownerKey} selectionScopeKey={row.selectionScopeKey}
          archivedBucket={row.archived} renderContext={row.renderContext} rowKey={row.key} dragKey={row.key}
          secondaryMeta={row.secondaryMeta} renderChildren={false}
          editingId={model.state.editingId} openSidebarMenuKey={model.state.openSidebarMenuKey}
          setOpenSidebarMenuKey={model.state.setOpenSidebarMenuKey}
          renderExtras={{
            subtreeContainsEditing,
            menuOpenSessionId: model.state.openSidebarMenuKey === `session-menu:${row.key}` || model.state.openSidebarMenuKey === `session-context:${row.key}` ? row.node.session.id : null,
            nodeStructureKey: row.blockingBadgeSessionScopes
              ? `${computeNodeStructureKey(row.node)}:${JSON.stringify(row.blockingBadgeSessionScopes)}`
              : computeNodeStructureKey(row.node),
            blockingBadgeSessionScopes: row.blockingBadgeSessionScopes,
          }}
        />
      </div>;
    }
    if (row.kind === 'run') {
      return <RunSidebarRow
        run={row.run} depth={row.depth} laneNodes={row.laneNodes} blockingSessionIds={row.blockingSessionIds} renderContext={row.renderContext}
        projectId={row.projectId} projectLabel={row.projectLabel}
        expansionKey={row.expansionKey} expanded={row.expanded} forceExpanded={row.forceExpanded}
        toggleParent={model.groupProps.toggleParent}
      />;
    }
    // Show more and the archive's empty line align with the text of the rows
    // they close: 10px in under gutterless timeline-style rows; past the tree
    // level's chevron slot on tree rows.
    const rowTextInset = row.kind === 'show-control' && row.flat === true
      ? FLAT_TEXT_INSET_PX
      : sessionTreeTextInset(row.kind === 'show-control' || row.kind === 'empty' ? row.depth ?? 0 : 0);
    if (row.kind === 'show-control') {
      return <div><button type="button" className="mt-0.5 flex items-center justify-start rounded-md pe-1.5 py-0.5 text-start text-xs text-muted-foreground/70 leading-tight hover:text-foreground hover:underline" style={{ paddingInlineStart: rowTextInset }} onClick={() => {
        if (row.containerKey.startsWith('activity:')) {
          model.state.setVisibleActivityCountByKey((current) => {
            const next = new Map(current);
            if (row.control === 'more') next.set(row.containerKey, row.currentCount + row.increment); else next.delete(row.containerKey);
            return next;
          });
        } else if (row.control === 'more') actions.group.showMoreGroupSessions(row.containerKey, row.currentCount, row.increment);
        else actions.group.resetGroupSessionLimit(row.containerKey);
      }}>{t(row.control === 'more' ? 'sessions.sidebar.group.showMore' : 'sessions.sidebar.group.showFewer')}</button></div>;
    }
    if (row.kind === 'status') return renderStatus(row);
    if (row.emptyKind === 'sidebar') return model.emptyState;
    if (row.emptyKind === 'search') return model.searchEmptyState;
    if (row.emptyKind === 'section') {
      return <div className="py-1 text-start typography-micro text-muted-foreground" style={{ paddingInlineStart: FLAT_TEXT_INSET_PX }}>
        {t('sessions.sidebar.sections.empty')}
      </div>;
    }
    return <div className="py-1 text-start typography-micro text-muted-foreground" style={{ paddingInlineStart: rowTextInset }}>
      {t('sessions.sidebar.group.empty.noArchivedSessions')}
    </div>;
  }, [actions, confirmXuangeneDelete, deleteFolder, ensureXuangeneDirectoryProject, files, leadsAvailable, model, openProjectFolder, openProjectOnBoard, openXuangeneTask, openXuangeneWorkbench, projectPickerOptions, registeredProjects, renameFolder, renderStatus, requestArchiveAll, showDeletionDialog, spacesPageAvailable, t, toggleFolderCollapse, view]);

  const structuralIds = React.useMemo(() => model.rowModel.rows.flatMap((row) => {
    if (activeDrag?.kind === 'section') {
      const sectionId = sectionIdOfRow(row);
      return sectionId ? [sectionDragId(sectionId)] : [];
    }
    if (row.kind === 'activity-header') {
      const sectionId = sectionIdOfRow(row);
      return activeDrag === null && sectionId ? [sectionDragId(sectionId)] : [];
    }
    if (row.kind === 'project-header') return activeDrag?.kind === 'group' ? [] : [row.section.project.id];
    if (row.kind !== 'group-header') return [];
    if (activeDrag?.kind === 'project') return [];
    if (activeDrag?.kind === 'group' && row.projectId !== activeDrag.projectId) return [];
    return [row.groupKey];
  }), [activeDrag, model.rowModel.rows]);
  const projectDragIds = React.useMemo(() => new Set(model.sectionsForRender.map((section) => section.project.id)), [model.sectionsForRender]);
  const zoneLayoutKey = React.useMemo(() => model.rowModel.stickyHeaders
    .map(({ kind, id, rowIndex }) => `${kind}:${id}:${rowIndex}`)
    .join('\u0001'), [model.rowModel.stickyHeaders]);

  return <div className="relative flex min-h-0 flex-1">
    <CrossfadeZoneHeaders
      suspended={isProjectDragging}
      layoutKey={zoneLayoutKey}
      scrollRef={scrollContainerRef}
    >
      <ScrollableOverlay
        // Sticky zone headers replace the top shadow.
        ref={setScrollContainer} useScrollShadow hideTopScrollShadow scrollShadowSize={40}
        outerClassName="flex-1 min-h-0" className="oc-sidebar-scroller pb-1 ps-2.5 pe-2 [overflow-anchor:none]"
      >
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={(event) => {
          const activeId = String(event.active.id);
          if (activeId.startsWith('section-drag:')) {
            setActiveDrag({ kind: 'section' });
            return;
          }
          if (projectDragIds.has(activeId)) {
            setActiveDrag({ kind: 'project' });
            return;
          }
          const groupRow = model.rowModel.rows.find((row): row is Extract<SessionSidebarRow, { kind: 'group-header' }> => row.kind === 'group-header' && row.groupKey === activeId);
          // Session rows drag into folders and take no part in the header sort.
          setActiveDrag(groupRow ? { kind: 'group', projectId: groupRow.projectId } : null);
        }} onDragCancel={() => setActiveDrag(null)} onDragEnd={(event) => {
          setActiveDrag(null);
          if (!event.over) return;
          // SAFETY: session and folder payloads are created by the sidebar's draggable and droppable row components.
          const activeData = event.active.data.current as { type?: string; sessionId?: string; ownerKey?: string | null; archivedBucket?: boolean } | undefined;
          // SAFETY: session and folder payloads are created by the sidebar's draggable and droppable row components.
          const overData = event.over.data.current as { type?: string; folderId?: string; scopeKey?: string; ownerKey?: string | null } | undefined;
          if (activeData?.type === 'session' && activeData.sessionId && activeData.ownerKey && activeData.archivedBucket !== true && overData?.type === 'folder' && overData.folderId && overData.scopeKey && overData.ownerKey === activeData.ownerKey) {
            const dropTarget = model.rowModel.folderDropTargets.find((entry) => entry.folderId === overData.folderId && entry.scopeKey === overData.scopeKey && entry.ownerKey === activeData.ownerKey);
            const authority = model.rowModel.folderAuthorityByOwner.get(activeData.ownerKey);
            if (!dropTarget?.enabled || authority?.complete !== true) return;
            const store = useSessionFoldersStore.getState();
            for (const scopeKey of authority.scopeKeys) {
              if (scopeKey !== overData.scopeKey) store.removeSessionFromFolder(scopeKey, activeData.sessionId);
            }
            addSessionToFolder(overData.scopeKey, overData.folderId, activeData.sessionId);
            return;
          }
          if (view.hasSessionSearchQuery || model.state.editingId !== null || event.active.id === event.over.id) return;
          const activeId = String(event.active.id);
          const overId = String(event.over.id);
          if (activeId.startsWith('section-drag:') && overId.startsWith('section-drag:')) {
            const fromSectionId = activeId.slice('section-drag:'.length);
            const toSectionId = overId.slice('section-drag:'.length);
            const currentSections = useSessionDisplayStore.getState().sections;
            const from = currentSections.findIndex((entry) => entry.id === fromSectionId);
            const to = currentSections.findIndex((entry) => entry.id === toSectionId);
            if (from >= 0 && to >= 0 && from !== to) saveSidebarSections(arrayMove(currentSections, from, to));
            return;
          }
          const projectIds = model.sectionsForRender.map((section) => section.project.id);
          const projectFrom = projectIds.indexOf(activeId);
          const projectTo = projectIds.indexOf(overId);
          if (projectFrom >= 0 && projectTo >= 0 && view.projectSortOrder === 'manual') {
            actions.reorderProjects(projectFrom, projectTo);
            return;
          }
          const activeRow = model.rowModel.rows.find((row): row is Extract<SessionSidebarRow, { kind: 'group-header' }> => row.kind === 'group-header' && row.groupKey === activeId);
          const overRow = model.rowModel.rows.find((row): row is Extract<SessionSidebarRow, { kind: 'group-header' }> => row.kind === 'group-header' && row.groupKey === overId);
          if (!activeRow || !overRow || activeRow.projectId !== overRow.projectId || !activeRow.projectId) return;
          const projectId = activeRow.projectId;
          const section = model.sectionsForRender.find((entry) => entry.project.id === projectId);
          if (!section) return;
          const from = section.groups.findIndex((group) => group.id === activeRow.group.id);
          const to = section.groups.findIndex((group) => group.id === overRow.group.id);
          if (from < 0 || to < 0) return;
          actions.setGroupOrderByProject((current) => new Map(current).set(projectId, arrayMove(section.groups, from, to).map((group) => group.id)));
        }}>
          <SortableContext items={structuralIds} strategy={verticalListSortingStrategy}>
            <SessionSidebarRows model={model.rowModel} scrollElement={scrollElement} pinnedRowIndexes={pinnedRowIndexes} reveal={model.xuangeneReveal} renderRow={renderRow} onFirstVisibleIndexChange={handleFirstVisibleIndexChange} />
          </SortableContext>
        </DndContext>
      </ScrollableOverlay>
    </CrossfadeZoneHeaders>
    <FolderDeleteConfirmDialog value={folderDeleteConfirm} setValue={setFolderDeleteConfirm} onConfirm={() => {
      if (!folderDeleteConfirm) return;
      deleteFolder(folderDeleteConfirm.scopeKey, folderDeleteConfirm.folderId);
      removeFolderFromSections(folderDeleteConfirm.folderId);
      setFolderDeleteConfirm(null);
    }} />
    {archiveAllConfirm.dialog}
    {xuangeneDeleteConfirm.dialog}
  </div>;
}

export const SessionProjectScroller = React.memo(SessionProjectScrollerComponent);
