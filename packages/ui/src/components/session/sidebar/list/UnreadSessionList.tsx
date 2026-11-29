import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import { getCurrentSessionAssist } from '@/lib/sessionAssistMetadata';
import { formatDirectoryName } from '@/lib/utils';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useGlobalBlockingRequestsStore } from '@/sync/global-blocking-requests';
import { useSessionTurnActivity } from '@/sync/global-session-status';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { isSessionUnread } from '@/sync/session-unread';
import type { DirectoryOwner } from '../sessions/sessionOwnership';
import { formatDateLabel } from '../utils';

function useUnreadSessions() {
  const sessions = useGlobalSessionsStore((state) => state.activeSessions);
  return React.useMemo(() => sessions.filter(isSessionUnread), [sessions]);
}

export function UnreadSessionBell({ open, onToggle, className }: { open: boolean; onToggle: () => void; className: string }) {
  const { t } = useI18n();
  const count = useUnreadSessions().length;
  if (!count && !open) return null;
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

function UnreadRow({ session, project, onSelect }: { session: Session; project: string; onSelect?: (id: string) => void }) {
  const { t } = useI18n();
  const recapEnabled = useUIStore((state) => state.sessionRecapEnabled);
  const activity = useSessionTurnActivity(session.id);
  const recap = recapEnabled && !activity ? getCurrentSessionAssist(session)?.recap : null;
  return (
    <button type="button" className="block w-full min-w-0 rounded-md px-2 py-1.5 text-start hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => {
        useUIStore.getState().closeMainSurfaces();
        useSessionUIStore.getState().setCurrentSession(session.id, resolveGlobalSessionDirectory(session));
        onSelect?.(session.id);
      }}>
      <span className="flex min-w-0 items-baseline gap-2">
        <span dir="auto" className="min-w-0 flex-1 truncate oc-ui-start-align typography-ui-label font-medium">{session.title || t('sessions.sidebar.session.untitled')}</span>
        <span dir="auto" className="max-w-[40%] truncate typography-meta text-muted-foreground">{project}</span>
      </span>
      {recap && <span dir="auto" className="mt-0.5 line-clamp-2 oc-ui-start-align typography-meta text-muted-foreground">{recap}</span>}
    </button>
  );
}

type ListProps = {
  projects: readonly { id: string; path: string; label?: string }[];
  owners: ReadonlyMap<string, DirectoryOwner>;
  onSessionSelected?: (id: string) => void;
};

export function UnreadSessionList({ projects, owners, onSessionSelected }: ListProps) {
  const { t } = useI18n();
  const unread = useUnreadSessions();
  const status = useGlobalSessionsStore((state) => state.status);
  const blocking = useGlobalBlockingRequestsStore((state) => state.bySession);
  const projectLabels = new Map(projects.map((p) => [p.id, p.label?.trim() || formatDirectoryName(p.path)]));
  const priority: Session[] = [];
  const dates = new Map<string, Session[]>();
  for (const session of [...unread].sort((a, b) => b.time.updated - a.time.updated)) {
    if (blocking.has(session.id) || session.outcome === 'failed') {
      priority.push(session);
      continue;
    }
    const day = formatDateLabel(session.time.updated);
    const group = dates.get(day);
    if (group) group.push(session);
    else dates.set(day, [session]);
  }
  const groups = [...dates];
  if (priority.length) groups.unshift([t('sessions.sidebar.unread.priority'), priority]);
  return (
    <section aria-label={t('sessions.sidebar.unread.title')} className="min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-border/50 px-2 py-2">
      {groups.map(([label, sessions]) => (
        <div key={label} className="mb-3">
          <h3 className="px-2 pb-1 typography-meta font-medium text-muted-foreground">{label}</h3>
          {sessions.map((session) => {
            const owner = owners.get(session.id);
            const project = (owner && projectLabels.get(owner.projectId)) || formatDirectoryName(resolveGlobalSessionDirectory(session));
            return <UnreadRow key={session.id} session={session} project={project} onSelect={onSessionSelected} />;
          })}
        </div>
      ))}
      {status === 'error' || !unread.length ? <p role="status" className="px-2 typography-meta text-muted-foreground">
        {t(status === 'error' ? 'sessions.sidebar.group.empty.loadFailed' : status === 'ready' ? 'sessions.sidebar.unread.empty' : 'sessions.sidebar.group.empty.loadingSessions')}
      </p> : null}
    </section>
  );
}
