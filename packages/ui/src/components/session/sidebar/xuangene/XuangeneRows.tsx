import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { cn, getRevealLabelKey } from '@/lib/utils';
import {
  XG_GROUP_LABEL_KEY, XG_MESSAGE_KEY, xuangeneTaskMenuEntries, xuangeneTaskMeta,
  type XgSidebarGroupId, type XgSidebarMessageId, type XgSidebarTask,
} from './xuangeneSidebarModel';
import { XuangeneMark } from './XuangeneMark';

/** A worktree header without a folder: the section opens like the zones do. */
export const XuangeneHeaderRow: React.FC<{ pending: number; collapsed: boolean; onToggle: () => void }> = ({
  pending, collapsed, onToggle,
}) => {
  const { t } = useI18n();
  return <div className="relative group/xuangene -ms-2.5 -me-2">
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="flex w-full items-center gap-1.5 rounded-md py-1 pe-3.5 ps-4 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
    >
      <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <XuangeneMark className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80" />
      <span className="typography-ui-header font-semibold text-foreground">{t('sessions.sidebar.xuangene.title')}</span>
      {pending > 0 ? <span className="text-[11px] text-muted-foreground">({pending})</span> : null}
    </button>
  </div>;
};

export const XuangeneGroupRow: React.FC<{
  groupId: XgSidebarGroupId;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}> = ({ groupId, count, collapsed, onToggle }) => {
  const { t } = useI18n();
  return <button
    type="button"
    onClick={onToggle}
    aria-expanded={!collapsed}
    className="flex w-full items-center gap-1.5 rounded-md py-1 pe-3.5 ps-8 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
  >
    <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3 w-3 shrink-0 text-muted-foreground" />
    <span className="text-[13px] font-medium text-foreground">{t(XG_GROUP_LABEL_KEY[groupId])}</span>
    <span className="text-[11px] text-muted-foreground">({count})</span>
  </button>;
};

const directoryLabel = (directory: string, fallback: string): string => {
  if (!directory) return fallback;
  const parts = directory.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/') || directory;
};

/** Project rows sit at ps-11; a directory and a task go one step deeper each. */
const indentClass = (depth: number): string => (depth >= 3 ? 'ps-17' : depth === 2 ? 'ps-14' : 'ps-11');

/**
 * A project node inside a Xuangene bucket. The sidebar's own hierarchy already
 * says this is a project, so a named project shows its title alone; only the
 * two nameless states get a label, and they are muted.
 */
export const XuangeneProjectRow: React.FC<{
  projectId: string | null;
  projectTitle: string | null;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}> = ({ projectId, projectTitle, count, collapsed, onToggle }) => {
  const { t } = useI18n();
  const unattached = projectId === null;
  const untitled = projectId !== null && projectTitle === null;
  const label = unattached
    ? t('sessions.sidebar.xuangene.noProject')
    : projectTitle ?? t('sessions.sidebar.xuangene.untitledProject');
  const weak = unattached || untitled;
  return <button
    type="button"
    onClick={onToggle}
    aria-expanded={!collapsed}
    title={label}
    className="flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pe-3.5 ps-11 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
  >
    <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3 w-3 shrink-0 text-muted-foreground" />
    <span className={cn('min-w-0 truncate text-[12.5px] font-semibold', weak ? 'text-muted-foreground' : 'text-foreground')}>{label}</span>
    <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{count}</span>
  </button>;
};

export const XuangeneDirectoryRow: React.FC<{
  directory: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  onOpenFolder?: () => void;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  /** 1 with no project layer, 2 under a project row. */
  depth?: number;
}> = ({ directory, count, collapsed, onToggle, onOpenFolder, onDelete, deleteDisabled, depth = 1 }) => {
  const { t } = useI18n();
  const label = directoryLabel(directory, t('sessions.sidebar.xuangene.noDirectory'));
  const trigger = <button
    type="button"
    onClick={onToggle}
    aria-expanded={!collapsed}
    title={directory || undefined}
    className={cn('flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pe-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50', indentClass(depth))}
  >
    <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3 w-3 shrink-0 text-muted-foreground" />
    <Icon name="folder" className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80" />
    <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{label}</span>
    <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{count}</span>
  </button>;
  return <ContextMenu>
    <ContextMenuTrigger render={trigger} />
    <ContextMenuContent>
      {onOpenFolder ? <>
        <ContextMenuItem onClick={onOpenFolder}>{t(getRevealLabelKey())}</ContextMenuItem>
        <ContextMenuSeparator />
      </> : null}
      {onDelete ? <ContextMenuItem
        className="text-destructive focus:text-destructive"
        disabled={deleteDisabled}
        title={deleteDisabled ? t('sessions.sidebar.xuangene.directoryMenu.deleteFolderBlocked') : undefined}
        onClick={onDelete}
      >
        {t('sessions.sidebar.xuangene.directoryMenu.deleteFolder')}
      </ContextMenuItem> : null}
    </ContextMenuContent>
  </ContextMenu>;
};

/** A task row is navigation, a menu, or both; no destructive action lives here. */
export const XuangeneTaskRow: React.FC<{
  task: XgSidebarTask;
  running: boolean;
  /** A finished row can report a stopped task; the other buckets never do. */
  completed?: boolean;
  clickable: boolean;
  /** A pending row can be picked up: opens the workbench on this task's handoff. */
  claimable?: boolean;
  onClaim?: () => void;
  onOpen: () => void;
  onOpenFolder?: () => void;
  onDelete?: () => void;
  onOpenPanel: () => void;
  /** Set only when the section lists more than one workspace. */
  workspaceLabel?: string | null;
  /** 2 with no project layer, 3 under a project and directory. */
  depth?: number;
}> = ({ task, running, completed, clickable, claimable, onClaim, onOpen, onOpenFolder, onDelete, onOpenPanel, workspaceLabel, depth = 2 }) => {
  const { t } = useI18n();
  const groupId = running ? 'running' : completed ? 'completed' : 'pending';
  const meta = xuangeneTaskMeta(task, groupId, t);
  const menuEntries = xuangeneTaskMenuEntries(task, groupId);
  const deleteEntry = menuEntries.find((entry) => entry.id === 'delete');
  const content = <>
    <span className={cn('min-w-0 truncate text-[13px]', clickable ? 'text-foreground' : 'text-muted-foreground')}>{task.title}</span>
    {workspaceLabel ? <span className="max-w-24 shrink-0 truncate text-[10px] text-muted-foreground">{workspaceLabel}</span> : null}
    {meta ? <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{meta}</span> : null}
  </>;
  const className = cn(
    'flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pe-2.5 text-start',
    indentClass(depth),
    claimable && 'pe-14',
    clickable && 'hover:bg-interactive-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
  );
  const copy = (value: string, doneKey: Parameters<typeof t>[0], failedKey: Parameters<typeof t>[0]) => {
    void copyTextToClipboard(value).then((result) => {
      toast[result.ok ? 'success' : 'error'](t(result.ok ? doneKey : failedKey));
    }).catch(() => toast.error(t(failedKey)));
  };
  const openLink = (url: string | null) => {
    if (url === null) return;
    void openExternalUrl(url).then((opened) => {
      if (!opened) toast.error(t('sessions.sidebar.xuangene.taskMenu.openLinkFailed'));
    }).catch(() => toast.error(t('sessions.sidebar.xuangene.taskMenu.openLinkFailed')));
  };
  const sessionId = task.sessionId;
  const trigger = clickable
    ? <button type="button" onClick={onOpen} className={className} title={task.title} />
    : <div className={className} title={task.title} />;
  return <div className="group/xg relative min-w-0">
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
          return <ContextMenuItem key={entry.id} onClick={() => openLink(task.runUrl)}>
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
    {claimable && onClaim ? <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onClaim(); }}
      className="absolute inset-e-1.5 top-1/2 z-10 -translate-y-1/2 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:bg-interactive-hover/60 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 group-hover/xg:opacity-100"
    >
      {t('sessions.sidebar.xuangene.claim')}
    </button> : null}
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
