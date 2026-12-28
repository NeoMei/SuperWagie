import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { findXuangeneTaskForSession } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { findXuangeneGroupBindingForSession, getXuangeneGroupBindings, subscribeXuangeneGroupBindings } from '@/lib/guests/xuangene/groupFeed';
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
  const groupBindings = React.useSyncExternalStore(subscribeXuangeneGroupBindings, getXuangeneGroupBindings);
  if (!sessionId) return null;
  const task = findXuangeneTaskForSession(snapshot.section, sessionId);
  const taskMatch = task && task.issueId && task.workspaceId
    ? { task, issueId: task.issueId, workspaceId: task.workspaceId }
    : null;
  const groupMatch = taskMatch ? null : findXuangeneGroupBindingForSession(groupBindings, sessionId);
  if (!taskMatch && !groupMatch) return null;

  const label = t('chat.xuangeneCollab.tooltip');
  const handleClick = () => {
    if (taskMatch) {
      useXuangeneWorkspaceStore.getState().setCollabOrigin({
        sessionId,
        directory: directory ?? null,
        issueId: taskMatch.issueId,
        workspaceId: taskMatch.workspaceId,
        taskId: taskMatch.task.taskId,
        projectGroup: null,
      });
      openXuangenePanel(directory ?? null);
      void (async () => {
        try {
          const origin = await resolveXuangenePlatformOrigin();
          const params = new URLSearchParams({ issueId: taskMatch.issueId, workspaceId: taskMatch.workspaceId });
          if (taskMatch.task.taskId) params.set('taskId', taskMatch.task.taskId);
          await openXuangenePlatformUrl(`${origin}/kf-collab?${params.toString()}`, origin);
        } catch {
          // Best-effort shortcut: never throw inside the composer.
        }
      })();
      return;
    }
    if (!groupMatch) return;
    const projectGroup = {
      groupId: groupMatch.groupId,
      memberId: groupMatch.memberId,
      workspaceId: groupMatch.workspaceId,
    };
    useXuangeneWorkspaceStore.getState().setCollabOrigin({
      sessionId,
      directory: directory ?? null,
      issueId: null,
      workspaceId: null,
      taskId: null,
      projectGroup,
    });
    openXuangenePanel(directory ?? null);
    void (async () => {
      try {
        const origin = await resolveXuangenePlatformOrigin();
        const params = new URLSearchParams({ ...projectGroup });
        await openXuangenePlatformUrl(`${origin}/kf-group-collab?${params.toString()}`, origin);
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
