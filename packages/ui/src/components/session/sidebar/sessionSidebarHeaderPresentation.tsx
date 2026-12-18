import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { SessionSidebarActivityKey } from './sessionSidebarRowModel';

type BuiltinActivityKey = 'pinned' | 'work' | 'chats' | 'timeline';

// The list by time holds every project's sessions, so it is titled Projects;
// its clock icon says how it is ordered.
const ACTIVITY_ICON = { pinned: 'pushpin', work: 'eye', chats: 'chat-4', timeline: 'history' } as const;
const ACTIVITY_TITLE_KEY = {
  pinned: 'sessions.sidebar.activity.pinnedTitle',
  work: 'sessions.sidebar.work.title',
  chats: 'sessions.sidebar.activity.chatsTitle',
  timeline: 'sessions.sidebar.activity.projectsTitle',
} as const satisfies Record<BuiltinActivityKey, I18nKey>;

const isBuiltinActivityKey = (key: SessionSidebarActivityKey): key is BuiltinActivityKey => (
  key === 'pinned' || key === 'work' || key === 'chats' || key === 'timeline'
);

export const SessionSidebarActivityHeader: React.FC<{
  activityKey: SessionSidebarActivityKey;
  label?: string;
  preview?: boolean;
  collapsed: boolean;
  forceExpanded: boolean;
  alwaysShowActions: boolean;
  onToggle: () => void;
  onNewChat: () => void;
  onAddProject?: () => void;
}> = ({ activityKey, label, preview = false, collapsed, forceExpanded, alwaysShowActions, onToggle, onNewChat, onAddProject }) => {
  const { t } = useI18n();
  const chats = activityKey === 'chats';
  const projects = activityKey === 'timeline' && onAddProject;
  const iconName = isBuiltinActivityKey(activityKey) ? ACTIVITY_ICON[activityKey] : 'stack';
  const title = label ?? (isBuiltinActivityKey(activityKey) ? t(ACTIVITY_TITLE_KEY[activityKey]) : '');
  // One header in both views, so zones line up with the project headers.
  return <div className="relative group/chats -ms-2.5 -me-2">
    <button
      type="button"
      data-row-drag=""
      onClick={forceExpanded ? undefined : onToggle}
      disabled={forceExpanded}
      className={cn('group flex w-full items-center gap-1.5 py-1 ps-4 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50', chats || projects ? 'pe-10' : 'pe-3.5')}
      aria-expanded={!collapsed}
    >
      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        <Icon name={iconName} className={cn('h-3.5 w-3.5 text-muted-foreground/80', !forceExpanded && 'group-hover:hidden')} />
        {!forceExpanded ? <span className="hidden h-3.5 w-3.5 items-center justify-center text-muted-foreground group-hover:inline-flex">
          <Icon name={collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="h-3.5 w-3.5" />
        </span> : null}
      </span>
      {/* The size of project headers: zones and projects are sections of equal weight. */}
      <span className="min-w-0 truncate typography-ui-header font-semibold text-foreground" dir="auto">
        {title}
      </span>
      {preview ? (
        <span className="ms-1 shrink-0 rounded-full bg-interactive-selection px-1.5 typography-micro text-interactive-selection-foreground">
          {t('sessions.sidebar.sections.previewMark')}
        </span>
      ) : null}
    </button>
    {projects ? <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={onAddProject}
      aria-label={t('creation.new.project')}
      title={t('creation.new.project')}
      className={cn('absolute inset-e-0.5 top-1/2 z-10 w-6 -translate-y-1/2 text-muted-foreground hover:text-foreground', alwaysShowActions ? 'opacity-100' : 'opacity-0 pointer-events-none group-hover/chats:opacity-100 group-hover/chats:pointer-events-auto group-has-[:focus-visible]/chats:opacity-100 group-has-[:focus-visible]/chats:pointer-events-auto')}
    >
      <Icon name="add" className="h-4 w-4" />
    </Button> : null}
    {chats ? <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onNewChat(); }}
      className={cn('absolute inset-e-0.5 top-1/2 z-10 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50', alwaysShowActions ? 'opacity-100' : 'opacity-0 pointer-events-none group-hover/chats:opacity-100 group-hover/chats:pointer-events-auto group-has-[:focus-visible]/chats:opacity-100 group-has-[:focus-visible]/chats:pointer-events-auto')}
      aria-label={t('sessions.sidebar.header.actions.newSession')}
    >
      <Icon name="add" className="h-4 w-4" />
    </button> : null}
  </div>;
};
