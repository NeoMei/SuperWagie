import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { xuangeneTimeLabel, type XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { useI18n } from '@/lib/i18n';

const projectName = (directory: string | null): string => {
  if (!directory) return '';
  const parts = directory.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
};

/** The reminder itself: read-only, non-modal, every action through a prop. */
export const XuangeneArrivalCard: React.FC<{
  task: XgSidebarTask;
  showNotificationHint: boolean;
  /** Set on the five-minute reminder: says how long the task has waited. */
  waitingMinutes?: number;
  onPickUp(): void;
  onLater(): void;
  onEnableNotifications(): void;
}> = ({ task, showNotificationHint, waitingMinutes, onPickUp, onLater, onEnableNotifications }) => {
  const { t } = useI18n();
  const when = waitingMinutes === undefined
    ? xuangeneTimeLabel(task.time, t)
    : t('sessions.sidebar.xuangene.arrival.waiting', { count: waitingMinutes });
  const meta = [projectName(task.directory), when].filter(Boolean).join(' · ');
  return <div data-xuangene-arrival="" className="oc-surface-elevated w-[266px] rounded-[10px] border border-border p-[11px_12px]">
    <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
      <Icon name="sparkling" className="h-3.5 w-3.5 shrink-0" />
      <span>{t('sessions.sidebar.xuangene.arrival.source')}</span>
    </div>
    <div className="mt-[5px] truncate text-[12.5px] font-semibold leading-[1.35] text-foreground" title={task.title}>
      {task.title}
    </div>
    <div className="mb-[9px] mt-[3px] text-[10.5px] text-muted-foreground">{meta}</div>
    <div className="flex gap-1.5">
      <Button type="button" variant="neutral" size="sm" className="h-[27px] rounded-[6px] px-2.5 text-[11px]" onClick={onPickUp}>
        {t(task.attempt !== null && task.attempt > 1
          ? 'sessions.sidebar.xuangene.arrival.view'
          : 'sessions.sidebar.xuangene.arrival.pickUp')}
      </Button>
      <Button type="button" variant="outline" size="sm" className="h-[27px] rounded-[6px] px-2.5 text-[11px]" onClick={onLater}>
        {t('sessions.sidebar.xuangene.arrival.later')}
      </Button>
    </div>
    {showNotificationHint ? <button
      type="button"
      onClick={onEnableNotifications}
      className="mt-[7px] text-[10.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
    >
      {t('sessions.sidebar.xuangene.arrival.enableNotifications')}
    </button> : null}
  </div>;
};
