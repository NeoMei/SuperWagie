import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import type { XuangeneWorkspaceInvite } from '@/lib/guests/xuangene/workspaceInviteFeed';
import { useI18n } from '@/lib/i18n';

/** A space invite reminder, laid out like the project group invite card. */
export const XuangeneWorkspaceInviteCard: React.FC<{
  invite: XuangeneWorkspaceInvite;
  showNotificationHint: boolean;
  onView(): void;
  onLater(): void;
  onEnableNotifications(): void;
}> = ({ invite, showNotificationHint, onView, onLater, onEnableNotifications }) => {
  const { t } = useI18n();
  const role = invite.role.trim();
  const roleLabel = role === 'owner'
    ? t('sessions.sidebar.xuangene.workspaceInvite.role.owner')
    : role === 'admin'
      ? t('sessions.sidebar.xuangene.workspaceInvite.role.admin')
      : role === 'member'
        ? t('sessions.sidebar.xuangene.workspaceInvite.role.member')
        : role;
  const inviterLabel = invite.inviterName || invite.inviterEmail;
  const meta = [inviterLabel, roleLabel].filter(Boolean).join(' · ');
  const metaTitle = invite.inviterName && invite.inviterEmail && invite.inviterName !== invite.inviterEmail
    ? `${invite.inviterName} (${invite.inviterEmail})`
    : meta;
  const title = invite.workspaceName;
  return <div data-xuangene-workspace-invite="" className="oc-surface-elevated w-[266px] rounded-[10px] border border-border p-[11px_12px]">
    <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
      <Icon name="sparkling" className="h-3.5 w-3.5 shrink-0" />
      <span>{t('sessions.sidebar.xuangene.workspaceInvite.source')}</span>
    </div>
    <div className="mt-[5px] truncate text-[12.5px] font-semibold leading-[1.35] text-foreground" title={title}>
      {title}
    </div>
    <div className="mb-[9px] mt-[3px] truncate text-[10.5px] text-muted-foreground" title={metaTitle}>{meta}</div>
    <div className="flex gap-1.5">
      <Button type="button" variant="neutral" size="sm" className="h-[27px] rounded-[6px] px-2.5 text-[11px]" onClick={onView}>
        {t('sessions.sidebar.xuangene.invite.view')}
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
