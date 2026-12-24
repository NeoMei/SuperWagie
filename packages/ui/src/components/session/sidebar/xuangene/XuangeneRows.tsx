import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { SessionActivityDuration } from '@/components/session/SessionActivityDuration';
import { SessionActivityIndicator } from '@/components/session/SessionActivityIndicator';
import { toast } from '@/components/ui';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { copyTextToClipboard } from '@/lib/clipboard';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { withXuangeneRunFocus } from '@/lib/guests/xuangene/runLink';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { openXuangenePlatformUrl } from '@/lib/guests/xuangene/workspaceStore';
import { cn, getRevealLabelKey } from '@/lib/utils';
import { PROJECT_ICON_MAP, ProjectIconImage, resolveProjectColor } from '@/lib/projectMeta';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import { useSessionTurnActivity } from '@/sync/global-session-status';
import { useSessionActivityStartedAt } from '@/sync/session-activity-timing';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ProjectDirectoryMenuItems } from '../projects/projectDirectoryMenuItems';
import { sessionTreeTextInset } from '../sessions/sessionTreeGeometry';
import {
  XG_MESSAGE_KEY, xuangeneDirectoryLabel, xuangeneTaskMenuEntries, xuangeneTaskMeta,
  type XgSidebarMessageId, type XgSidebarTask,
} from './xuangeneSidebarModel';
import { XuangeneMark } from './XuangeneMark';

/** A worktree header without a folder: the section opens like the zones do. */
export const XuangeneHeaderRow: React.FC<{
  pending: number;
  collapsed: boolean;
  onToggle: () => void;
  /** Opens the workbench; the badge is the only way to it from the sidebar. */
  onOpenWorkbench: () => void;
}> = ({ pending, collapsed, onToggle, onOpenWorkbench }) => {
  const { t } = useI18n();
  const label = t('sessions.sidebar.xuangene.pendingBadge', { count: pending });
  return <div className="relative group/xuangene -ms-2.5 -me-2 flex items-center">
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="flex items-center gap-1.5 rounded-md py-1 ps-4 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 after:absolute after:inset-x-0 after:inset-y-0 after:content-['']"
    >
      <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <XuangeneMark className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80" />
      <span className="typography-ui-header font-semibold text-foreground">{t('sessions.sidebar.xuangene.title')}</span>
    </button>
    {/* Its own button: a button cannot hold another, and opening the workbench
        must not also fold the section. The 24px box keeps the number 14px tall
        while the whole look stays 24px high; the wider pseudo element makes it
        easier to hit sideways. */}
    {pending > 0 ? <button
      type="button"
      data-xuangene-pending=""
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onOpenWorkbench();
      }}
      className="group/badge relative ms-3 inline-flex h-6 min-w-3.5 cursor-pointer items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 before:absolute before:inset-y-0 before:-inset-x-3 before:content-['']"
    ><span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--oc-brand-signal)] px-0.5 text-center typography-micro leading-none text-white transition-transform group-hover/badge:scale-110">{pending > 99 ? '99+' : pending}</span></button> : null}
  </div>;
};

/**
 * One directory of tasks. Its name, icon and label sit where a 犇马 project's
 * do, so both halves of the sidebar read as one list; the project names on the
 * right are all that separates them. The badge on the section header counts
 * 待办, so a folder never shows a count of its own.
 */
export const XuangeneFolderRow: React.FC<{
  directory: string;
  /** The Xuangene projects the folder's tasks belong to; null for an untitled project. */
  projectTitles: readonly (string | null)[];
  collapsed: boolean;
  onToggle: () => void;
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
  deleteDisabled?: boolean;
}> = ({
  directory, projectTitles, collapsed, onToggle, projectId, projectLabel, projectIcon, projectColor,
  projectIconImage, projectIconBackground, isRepo, hideDirectoryControls,
  onNewLead, onNewSession, onManageWorktrees, onManageSpaces, onOpenSourceBoard,
  onOpenFolder, onRenameStart, onArchiveAll, onCloseProject, onDelete, deleteDisabled,
}) => {
  const { t } = useI18n();
  const theme = useOptionalThemeSystem();
  const untitled = t('sessions.sidebar.xuangene.untitledProject');
  const label = projectLabel?.trim() || xuangeneDirectoryLabel(directory, t('sessions.sidebar.xuangene.noDirectory'));
  const projectIconName = projectIcon ? PROJECT_ICON_MAP[projectIcon] : null;
  const iconColor = resolveProjectColor(projectColor);
  const iconVisibilityClassName = collapsed ? 'hidden' : 'transition-opacity group-hover/project:opacity-0';
  const projectTitlesLabel = (): string => {
    if (projectTitles.length === 0) return t('sessions.sidebar.xuangene.noProject');
    if (projectTitles.length === 1) return projectTitles[0] ?? untitled;
    return t('sessions.sidebar.xuangene.manyProjects', { count: projectTitles.length });
  };
  const projectNames = projectTitles.map((title) => title ?? untitled).join('、');
  // The band runs edge to edge like a 犇马 project header; the list's own
  // padding is pulled out here, or the name would start 10px to its right.
  const trigger = <div className="-ms-2.5 -me-2"><button
    type="button"
    onClick={onToggle}
    aria-expanded={!collapsed}
    title={directory || undefined}
    className="relative flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 ps-4 pe-3.5 text-start group/project hover:bg-interactive-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
  >
    <span className="relative inline-flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center">
      <Icon
        name={collapsed ? 'arrow-right-s' : 'arrow-down-s'}
        className={cn(
          'absolute inset-0 m-auto h-3.5 w-3.5 text-muted-foreground',
          // A folded folder keeps its chevron out: that is the only hint it can open.
          collapsed ? '' : 'opacity-0 transition-opacity group-hover/project:opacity-100',
        )}
      />
      {projectIconImage ? (
        <span
          className={cn(
            'h-3.5 w-3.5 items-center justify-center overflow-hidden rounded-[3px]',
            collapsed ? 'hidden' : 'inline-flex transition-opacity group-hover/project:opacity-0',
          )}
          style={projectIconBackground ? { backgroundColor: projectIconBackground } : undefined}
        >
          <ProjectIconImage
            project={{ id: projectId ?? directory, iconImage: projectIconImage }}
            options={{
              themeVariant: theme?.currentTheme.metadata.variant,
              iconColor: theme?.currentTheme.colors.surface.foreground,
            }}
            className="h-full w-full object-contain"
            fallback={projectIconName ? (
              <Icon name={projectIconName} className="h-3.5 w-3.5" style={iconColor ? { color: iconColor } : undefined} />
            ) : (
              <Icon name="folder" className="h-3.5 w-3.5 text-muted-foreground/80" style={iconColor ? { color: iconColor } : undefined} />
            )}
          />
        </span>
      ) : projectIconName ? (
        <Icon
          name={projectIconName}
          className={cn('h-3.5 w-3.5', iconVisibilityClassName)}
          style={iconColor ? { color: iconColor } : undefined}
        />
      ) : (
        <Icon
          name="folder"
          className={cn('h-3.5 w-3.5 text-muted-foreground/80', iconVisibilityClassName)}
          style={iconColor ? { color: iconColor } : undefined}
        />
      )}
    </span>
    <span className="min-w-0 truncate typography-ui-header font-semibold text-foreground">{label}</span>
    <span
      title={projectTitles.length > 1 ? projectNames : undefined}
      className={cn(
        'ms-auto max-w-32 shrink-0 truncate text-[11px]',
        projectTitles.length === 0 ? 'text-muted-foreground/70' : 'text-muted-foreground',
      )}
    >{projectTitlesLabel()}</span>
  </button></div>;
  const hasProjectItems = Boolean(
    onNewLead || onNewSession || onManageWorktrees || onManageSpaces || onOpenSourceBoard
    || onOpenFolder || onRenameStart || onArchiveAll || onCloseProject,
  );
  return <ContextMenu>
    <ContextMenuTrigger render={trigger} />
    <ContextMenuContent className="min-w-[180px]">
      {hasProjectItems ? <ProjectDirectoryMenuItems
        Item={ContextMenuItem}
        hideDirectoryControls={hideDirectoryControls}
        isRepo={Boolean(isRepo)}
        onNewLead={onNewLead}
        onNewSession={onNewSession}
        onManageWorktrees={onManageWorktrees}
        onManageSpaces={onManageSpaces}
        onOpenSourceBoard={onOpenSourceBoard}
        onOpenFolder={onOpenFolder}
        onRenameStart={onRenameStart}
        onArchiveAll={onArchiveAll}
        onClose={onCloseProject}
      /> : null}
      {onDelete ? <>
        {hasProjectItems ? <ContextMenuSeparator /> : null}
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          disabled={deleteDisabled}
          title={deleteDisabled ? t('sessions.sidebar.xuangene.directoryMenu.deleteFolderBlocked') : undefined}
          onClick={onDelete}
        >
          {t('sessions.sidebar.xuangene.directoryMenu.deleteFolder')}
        </ContextMenuItem>
      </> : null}
    </ContextMenuContent>
  </ContextMenu>;
};

/**
 * The live tail of a row whose session exists: the running indicator and the
 * elapsed counter. Both count the same turn, so the counter is handed the
 * activity itself — a session kept busy by a workflow, a subagent or a
 * background command is still in its turn, and the counter must not settle.
 * Idle sessions render nothing: no counter and no state of their own.
 */
const XuangeneTaskActivity: React.FC<{ sessionId: string; title?: string; meta?: string }> = ({
  sessionId,
  title,
  meta,
}) => {
  const activity = useSessionTurnActivity(sessionId);
  const startedAt = useSessionActivityStartedAt(sessionId);
  if (activity === null) return null;
  return <span title={title} className="ms-auto flex shrink-0 items-center gap-1 text-[11px] text-[var(--status-info)]">
    <SessionActivityIndicator state={activity} />
    {startedAt !== undefined
      ? <SessionActivityDuration sessionId={sessionId} running className="typography-micro" />
      : meta ? <span className="shrink-0 text-muted-foreground">{meta}</span> : null}
  </span>;
};

// Clocks between the platform's completion stamp and this device's turn start
// can differ; a turn must begin clearly after completion to count as new work.
const COMPLETED_TURN_START_SLACK_MS = 5_000;

/**
 * A finished row normally shows its end time, even while the session wraps up
 * the turn that finished it. A turn that began after the task completed is a
 * new turn (a delivered collaboration message); that one gets the live counter,
 * with the end time kept in the hover title.
 */
const XuangeneCompletedTaskTail: React.FC<{
  sessionId: string | null;
  completedAt: number;
  meta: string;
}> = ({ sessionId, completedAt, meta }) => {
  const activity = useSessionTurnActivity(sessionId ?? '');
  const startedAt = useSessionActivityStartedAt(sessionId ?? '');
  const newTurn = sessionId !== null
    && activity !== null
    && Number.isFinite(completedAt)
    && startedAt !== undefined
    && startedAt > completedAt + COMPLETED_TURN_START_SLACK_MS;
  if (newTurn) return <XuangeneTaskActivity sessionId={sessionId} title={meta || undefined} />;
  return meta ? <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{meta}</span> : null;
};

/** A task row is navigation, a menu, or both; no destructive action lives here. */
export const XuangeneTaskRow: React.FC<{
  task: XgSidebarTask;
  clickable: boolean;
  onOpen: () => void;
  onOpenFolder?: () => void;
  onDelete?: () => void;
  onOpenPanel: () => void;
  /** Set only when the section lists more than one workspace. */
  workspaceLabel?: string | null;
  /** A row the workbench just revealed; the list clears it after two seconds. */
  highlighted?: boolean;
}> = ({ task, clickable, onOpen, onOpenFolder, onDelete, onOpenPanel, workspaceLabel, highlighted }) => {
  const { t } = useI18n();
  const selected = useSessionUIStore((state) => task.sessionId !== null && state.currentSessionId === task.sessionId);
  const menuEntries = xuangeneTaskMenuEntries(task);
  const deleteEntry = menuEntries.find((entry) => entry.id === 'delete');
  // A finished task reports its own end time unless its session started a new
  // turn after completing (e.g. a delivered collaboration message).
  const renderTail = (): React.ReactNode => {
    if (task.bucket === 'completed') {
      return <XuangeneCompletedTaskTail
        sessionId={task.sessionId}
        completedAt={task.time ? Date.parse(task.time) : Number.NaN}
        meta={xuangeneTaskMeta(task, t)}
      />;
    }
    if (task.sessionId !== null) {
      return <XuangeneTaskActivity sessionId={task.sessionId} meta={xuangeneTaskMeta(task, t)} />;
    }
    return <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{t('sessions.sidebar.xuangene.claiming')}</span>;
  };
  const content = <>
    <span className={cn('min-w-0 truncate text-[13px]', selected ? 'text-interactive-selection-foreground' : clickable ? 'text-foreground' : 'text-muted-foreground')}>{task.title}</span>
    {workspaceLabel ? <span className="max-w-24 shrink-0 truncate text-[10px] text-muted-foreground">{workspaceLabel}</span> : null}
    {renderTail()}
  </>;
  const className = cn(
    'flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pe-2.5 text-start',
    clickable && !selected && 'hover:bg-interactive-hover/60',
    clickable && 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
    selected && 'bg-interactive-selection/70 text-interactive-selection-foreground',
  );
  const copy = (value: string, doneKey: Parameters<typeof t>[0], failedKey: Parameters<typeof t>[0]) => {
    void copyTextToClipboard(value).then((result) => {
      toast[result.ok ? 'success' : 'error'](t(result.ok ? doneKey : failedKey));
    }).catch(() => toast.error(t(failedKey)));
  };
  const openLink = (url: string | null) => {
    if (url === null) return;
    void (async () => {
      try {
        if (!openXuangenePanel(task.directory)) {
          const opened = await openExternalUrl(url);
          if (!opened) toast.error(t('sessions.sidebar.xuangene.taskMenu.openLinkFailed'));
          return;
        }
        if (await openXuangenePlatformUrl(url)) return;
        const opened = await openExternalUrl(url);
        if (!opened) toast.error(t('sessions.sidebar.xuangene.taskMenu.openLinkFailed'));
      } catch {
        toast.error(t('sessions.sidebar.xuangene.taskMenu.openLinkFailed'));
      }
    })();
  };
  const sessionId = task.sessionId;
  const trigger = clickable
    ? <button type="button" onClick={onOpen} aria-current={selected ? 'page' : undefined} className={className} title={task.title} style={{ paddingInlineStart: sessionTreeTextInset(0) }} />
    : <div aria-current={selected ? 'page' : undefined} className={className} title={task.title} style={{ paddingInlineStart: sessionTreeTextInset(0) }} />;
  return <div
    className={cn(
      'group/xg relative min-w-0 rounded-md',
      highlighted && 'bg-[color-mix(in_srgb,var(--status-warning)_16%,transparent)]',
    )}
    data-xuangene-highlight={highlighted ? 'true' : undefined}
  >
    <ContextMenu>
      <ContextMenuTrigger render={trigger}>{content}</ContextMenuTrigger>
      <ContextMenuContent>
      {menuEntries.map((entry) => {
        if (entry.id === 'delete') return null;
        if (entry.id === 'open') {
          return <ContextMenuItem key={entry.id} disabled={entry.disabled} onClick={onOpen}>
            {t('sessions.sidebar.xuangene.taskMenu.openSession')}
          </ContextMenuItem>;
        }
        if (entry.id === 'open-run') {
          return <ContextMenuItem key={entry.id} onClick={() => {
            if (task.runUrl !== null) openLink(withXuangeneRunFocus(task.runUrl));
          }}>
            {t('sessions.sidebar.xuangene.taskMenu.openRun')}
          </ContextMenuItem>;
        }
        if (entry.id === 'open-folder') {
          return onOpenFolder
            ? <ContextMenuItem key={entry.id} onClick={onOpenFolder}>{t(getRevealLabelKey())}</ContextMenuItem>
            : null;
        }
        if (entry.id === 'copy-session') {
          return <ContextMenuItem key={entry.id} onClick={() => {
            if (sessionId !== null) copy(sessionId, 'sessions.sidebar.session.copyId.success', 'sessions.sidebar.session.copyId.error');
          }}>
            {t('sessions.sidebar.session.menu.copyId')}
          </ContextMenuItem>;
        }
        if (entry.id === 'copy-task') {
          return <ContextMenuItem key={entry.id} onClick={() => copy(task.taskId, 'sessions.sidebar.xuangene.taskMenu.copyTaskIdDone', 'sessions.sidebar.xuangene.taskMenu.copyTaskIdFailed')}>
            {t('sessions.sidebar.xuangene.taskMenu.copyTaskId')}
          </ContextMenuItem>;
        }
        return null;
      })}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onOpenPanel}>
        {t('sessions.sidebar.xuangene.taskMenu.openPanel')}
      </ContextMenuItem>
      {deleteEntry && onDelete ? <>
        <ContextMenuSeparator />
        <ContextMenuItem className="text-destructive focus:text-destructive" onClick={onDelete}>
          {t('sessions.sidebar.xuangene.taskMenu.delete')}
        </ContextMenuItem>
      </> : null}
    </ContextMenuContent>
    </ContextMenu>
  </div>;
};

/** Why the list is empty. Only a line that names an action is clickable. */
export const XuangeneMessageRow: React.FC<{
  messageId: XgSidebarMessageId;
  onOpen?: () => void;
}> = ({ messageId, onOpen }) => {
  const { t } = useI18n();
  const text = t(XG_MESSAGE_KEY[messageId]);
  const className = 'flex w-full items-center gap-1.5 rounded-md py-1 pe-3.5 ps-8 text-start text-[12.5px] text-muted-foreground';
  if (!onOpen) return <div className={className}>{text}</div>;
  return <button
    type="button"
    onClick={onOpen}
    className={cn(className, 'hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50')}
  >
    {text}
  </button>;
};
