import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import type { XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { useI18n } from '@/lib/i18n';

const projectName = (directory: string | null): string => {
  if (!directory) return '';
  const parts = directory.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
};

// The rows' own wording, kept local so the reviewed row file stays untouched.
const timeLabel = (iso: string | null, t: ReturnType<typeof useI18n>['t']): string => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return t('sessions.sidebar.xuangene.justNow');
  if (minutes < 60) return t('sessions.sidebar.xuangene.minutesAgo', { count: minutes });
  if (minutes < 1_440) return t('sessions.sidebar.xuangene.hoursAgo', { count: Math.floor(minutes / 60) });
  return t('sessions.sidebar.xuangene.daysAgo', { count: Math.floor(minutes / 1_440) });
};

/** The reminder itself: read-only, non-modal, every action through a prop. */
export const XuangeneArrivalCard: React.FC<{
  task: XgSidebarTask;
  showNotificationHint: boolean;
  onPickUp(): void;
  onLater(): void;
  onEnableNotifications(): void;
}> = ({ task, showNotificationHint, onPickUp, onLater, onEnableNotifications }) => {
  const { t } = useI18n();
  const meta = [projectName(task.directory), timeLabel(task.time, t)].filter(Boolean).join(' · ');
  return <div className="oc-surface-elevated w-[266px] rounded-[10px] border border-[var(--border)] p-[11px_12px]">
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
        {t('sessions.sidebar.xuangene.arrival.pickUp')}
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
