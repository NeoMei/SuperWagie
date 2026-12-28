import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { findXuangeneTaskForSession } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { getXuangeneTasks, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';
import {
  openXuangenePlatformUrl,
  resolveXuangenePlatformOrigin,
  useXuangeneWorkspaceStore,
} from '@/lib/guests/xuangene/workspaceStore';
import { useI18n } from '@/lib/i18n';

interface XuangeneCollabButtonProps {
  sessionId: string | null;
  directory?: string;
  footerIconButtonClass: string;
  iconSizeClass: string;
  withTooltip?: boolean;
}

/**
 * Footer shortcut to the platform's collab directory for a Xuangene task
 * session. Only sessions the task feed can match (with issueId + workspaceId)
 * get an entry; clicking remembers the origin session so a later mention from
 * the platform page lands back in its composer.
 */
export const XuangeneCollabButton: React.FC<XuangeneCollabButtonProps> = React.memo(({
  sessionId,
  directory,
  footerIconButtonClass,
  iconSizeClass,
  withTooltip = false,
}) => {
  const { t } = useI18n();
  const snapshot = React.useSyncExternalStore(subscribeXuangeneTasks, getXuangeneTasks);
  const task = findXuangeneTaskForSession(snapshot.section, sessionId);
  const issueId = task?.issueId;
  const workspaceId = task?.workspaceId;
  if (!sessionId || !task || !issueId || !workspaceId) return null;

  const label = t('chat.xuangeneCollab.tooltip');
  const handleClick = () => {
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId,
      directory: directory ?? null,
      issueId,
      workspaceId,
      taskId: task.taskId,
    });
    openXuangenePanel(directory ?? null);
    void (async () => {
      try {
        const origin = await resolveXuangenePlatformOrigin();
        const params = new URLSearchParams({ issueId, workspaceId });
        if (task.taskId) params.set('taskId', task.taskId);
        await openXuangenePlatformUrl(`${origin}/kf-collab?${params.toString()}`, origin);
      } catch {
        // Best-effort shortcut: never throw inside the composer.
      }
    })();
  };

  const button = (
    <button
      type="button"
      className={footerIconButtonClass}
      onClick={handleClick}
      aria-label={label}
      {...(withTooltip ? {} : { title: label })}
    >
      <Icon name="team" className={iconSizeClass} aria-hidden="true" />
    </button>
  );

  return withTooltip ? (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  ) : button;
});

XuangeneCollabButton.displayName = 'XuangeneCollabButton';
