import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { guardGuestPageLeave } from '@/lib/guests/page-dirty';
import { useI18n } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import { getCurrentSessionAssist } from '@/lib/sessionAssistMetadata';
import { canOpenUnreadSession } from '@/lib/sidebarSessionRows';
import { cn, formatDirectoryName } from '@/lib/utils';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { useUIStore } from '@/stores/useUIStore';
import { useGlobalBlockingRequestsStore } from '@/sync/global-blocking-requests';
import { useSessionTurnActivity } from '@/sync/global-session-status';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { hasManualUnread, isSessionTurnUnread, isSessionUnread, setSessionUnread } from '@/sync/session-unread';
import type { DirectoryOwner } from '../sessions/sessionOwnership';
import { formatDateLabel, formatSessionDateLabel } from '../utils';

function useUnreadSessions(owners?: ReadonlyMap<string, DirectoryOwner>) {
  const sessions = useGlobalSessionsStore((state) => state.activeSessions);
  const projects = useProjectsStore((state) => state.projects);
  const worktreesByProject = useSessionUIStore((state) => state.availableWorktreesByProject);
  const pinnedIds = useSessionPinnedStore((state) => state.ids);
  return React.useMemo(
    () => sessions.filter((session) => (
      isSessionUnread(session)
      && canOpenUnreadSession(session, { projects, worktreesByProject, pinnedIds, owners })
    )),
    [owners, pinnedIds, projects, sessions, worktreesByProject],
  );
}

export function UnreadSessionBell({ open, onToggle, className }: { open: boolean; onToggle: () => void; className: string }) {
  const { t } = useI18n();
  const count = useUnreadSessions().length;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className={`relative shrink-0 ${className}`} aria-pressed={open}
          aria-label={t('sessions.sidebar.unread.count', { count })} onClick={onToggle}>
          <Icon name="notification-3" className="size-4" />
          {count > 0 && <span aria-hidden="true" className="pointer-events-none absolute -end-1 -top-1 min-w-3.5 rounded-full bg-primary px-0.5 text-center typography-micro leading-none text-primary-foreground">{count > 99 ? '99+' : count}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{t('sessions.sidebar.unread.title')}</TooltipContent>
    </Tooltip>
  );
}

type UnreadReason = 'waiting' | 'failed' | 'manual' | 'finished';

const REASON_STYLES = {
  waiting: { labelKey: 'sessions.sidebar.unread.status.waiting', className: 'bg-status-warning/15 text-status-warning' },
  failed: { labelKey: 'sessions.sidebar.unread.status.failed', className: 'bg-status-error/15 text-status-error' },
  manual: { labelKey: 'sessions.sidebar.unread.status.manual', className: 'bg-muted text-muted-foreground' },
  finished: { labelKey: 'sessions.sidebar.unread.status.finished', className: 'bg-primary/10 text-primary' },
} as const satisfies Record<UnreadReason, { labelKey: string; className: string }>;

function resolveUnreadReason(session: Session, isBlocking: boolean): UnreadReason {
  if (isBlocking) return 'waiting';
  if (session.outcome === 'failed') return 'failed';
  if (hasManualUnread(session) && !isSessionTurnUnread(session)) return 'manual';
  return 'finished';
}

function UnreadRow({
  session,
  project,
  directory,
  isBlocking,
  onSelect,
  onOpened,
}: {
  session: Session;
  project: string;
  directory: string | null;
  isBlocking: boolean;
  onSelect?: (id: string) => void;
  onOpened?: () => void;
}) {
  const { t } = useI18n();
  const recapEnabled = useUIStore((state) => state.sessionRecapEnabled);
  const activity = useSessionTurnActivity(session.id);
  const recap = recapEnabled && !activity ? getCurrentSessionAssist(session)?.recap : null;
  const reason = resolveUnreadReason(session, isBlocking);
  const reasonStyle = REASON_STYLES[reason];
  const timestamp = formatSessionDateLabel(session.time.idle ?? session.time.updated);
  return (
    <button type="button" className="block w-full min-w-0 rounded-md px-2 py-1.5 text-start hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => {
        if (!directory) {
          toast.error(t('sessions.sidebar.unread.missingDirectory'));
          return;
        }
        guardGuestPageLeave(() => {
          useUIStore.getState().closeMainSurfaces();
          useSessionUIStore.getState().setCurrentSession(session.id, directory);
          onSelect?.(session.id);
          onOpened?.();
        });
      }}>
      <span className="flex min-w-0 items-baseline gap-2">
        <span dir="auto" className="min-w-0 flex-1 truncate oc-ui-start-align typography-ui-label font-medium">{session.title || t('sessions.sidebar.session.untitled')}</span>
        <span dir="auto" className="max-w-[40%] truncate typography-meta text-muted-foreground">{project}</span>
      </span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 typography-micro">
        <span className={cn('shrink-0 rounded px-1 py-0.5 font-medium leading-none', reasonStyle.className)}>
          {t(reasonStyle.labelKey)}
        </span>
        <span className="truncate text-muted-foreground">{timestamp}</span>
      </span>
      {recap && <span dir="auto" className="mt-0.5 line-clamp-2 oc-ui-start-align typography-meta text-muted-foreground">{recap}</span>}
    </button>
  );
}

type ListProps = {
  projects: readonly { id: string; path: string; label?: string }[];
  owners: ReadonlyMap<string, DirectoryOwner>;
  onSessionSelected?: (id: string) => void;
  onClose?: () => void;
};

export function UnreadSessionList({ projects, owners, onSessionSelected, onClose }: ListProps) {
  const { t } = useI18n();
  const unread = useUnreadSessions(owners);
  const status = useGlobalSessionsStore((state) => state.status);
  const blocking = useGlobalBlockingRequestsStore((state) => state.bySession);
  const [markingAll, setMarkingAll] = React.useState(false);
  const projectLabels = new Map(projects.map((p) => [p.id, p.label?.trim() || formatDirectoryName(p.path)]));
  const priority: Session[] = [];
  const dates = new Map<string, Session[]>();
  for (const session of [...unread].sort((a, b) => (b.time.idle ?? b.time.updated) - (a.time.idle ?? a.time.updated))) {
    if (blocking.has(session.id) || session.outcome === 'failed') {
      priority.push(session);
      continue;
    }
    const day = formatDateLabel(session.time.idle ?? session.time.updated);
    const group = dates.get(day);
    if (group) group.push(session);
    else dates.set(day, [session]);
  }
  const groups = [...dates];
  if (priority.length) groups.unshift([t('sessions.sidebar.unread.priority'), priority]);

  const handleMarkAllRead = React.useCallback(async () => {
    if (markingAll || unread.length === 0) return;
    setMarkingAll(true);
    try {
      const results = await Promise.allSettled(unread.map((session) => setSessionUnread(session.id, false)));
      const failed = results.some((result) => result.status === 'rejected');
      if (failed) toast.error(t('sessions.sidebar.unread.markAllReadFailed'));
      else onClose?.();
    } finally {
      setMarkingAll(false);
    }
  }, [markingAll, onClose, t, unread]);

  return (
    <section aria-label={t('sessions.sidebar.unread.title')} className="min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-border/50 px-2 py-2">
      {unread.length > 0 && (
        <div className="mb-2 flex items-center justify-between gap-2 px-2">
          <span className="typography-meta font-medium text-muted-foreground">
            {t('sessions.sidebar.unread.count', { count: unread.length })}
          </span>
          <button
            type="button"
            disabled={markingAll}
            onClick={() => void handleMarkAllRead()}
            className="rounded px-1.5 py-0.5 typography-meta text-muted-foreground hover:bg-interactive-hover hover:text-foreground disabled:opacity-50"
          >
            {t('sessions.sidebar.unread.markAllRead')}
          </button>
        </div>
      )}
      {groups.map(([label, sessions]) => (
        <div key={label} className="mb-3">
          <h3 className="px-2 pb-1 typography-meta font-medium text-muted-foreground">{label}</h3>
          {sessions.map((session) => {
            const owner = owners.get(session.id);
            const directory = owner?.scopeDirectory ?? resolveGlobalSessionDirectory(session);
            const project = (owner && projectLabels.get(owner.projectId)) || formatDirectoryName(directory);
            return (
              <UnreadRow
                key={session.id}
                session={session}
                project={project}
                directory={directory}
                isBlocking={blocking.has(session.id)}
                onSelect={onSessionSelected}
                onOpened={unread.length <= 1 ? onClose : undefined}
              />
            );
          })}
        </div>
      ))}
      {status === 'error' || !unread.length ? <p role="status" className="px-2 typography-meta text-muted-foreground">
        {t(status === 'error' ? 'sessions.sidebar.group.empty.loadFailed' : status === 'ready' ? 'sessions.sidebar.unread.empty' : 'sessions.sidebar.group.empty.loadingSessions')}
      </p> : null}
    </section>
  );
}
