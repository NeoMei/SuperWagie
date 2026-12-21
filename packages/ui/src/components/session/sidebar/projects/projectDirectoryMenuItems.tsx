import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { getRevealLabelKey } from '@/lib/utils';

export type ProjectDirectoryMenuItemsProps = {
  Item: React.ElementType;
  showCreateButtons?: boolean;
  hideDirectoryControls?: boolean;
  isRepo: boolean;
  onNewLead?: () => Promise<void>;
  onNewSession?: () => void;
  onManageWorktrees?: () => void;
  onManageSpaces?: () => void;
  onOpenSourceBoard?: () => void;
  onOpenFolder?: () => void;
  onRenameStart?: () => void;
  onArchiveAll?: () => void;
  onClose?: () => void;
};

/** One project-directory menu shared by project headers and Xuangene folders. */
export const ProjectDirectoryMenuItems: React.FC<ProjectDirectoryMenuItemsProps> = ({
  Item,
  showCreateButtons = true,
  hideDirectoryControls = false,
  isRepo,
  onNewLead,
  onNewSession,
  onManageWorktrees,
  onManageSpaces,
  onOpenSourceBoard,
  onOpenFolder,
  onRenameStart,
  onArchiveAll,
  onClose,
}) => {
  const { t } = useI18n();

  return (
    <>
      {showCreateButtons && !hideDirectoryControls && onNewLead ? (
        <Item onClick={() => {
          void onNewLead().catch((error: Error) => {
            toast.error(t('sessions.sidebar.session.lead.failed'), { description: error.message });
          });
        }}>
          <Icon name="team" className="me-1 h-4 w-4" />
          {t('sessions.sidebar.project.actions.newLead')}
        </Item>
      ) : null}
      {showCreateButtons && !isRepo && !hideDirectoryControls && onNewSession ? (
        <Item onClick={onNewSession}>
          <Icon name="add" className="me-1.5 h-4 w-4" />
          {t('sessions.sidebar.project.actions.newSession')}
        </Item>
      ) : null}
      {isRepo && !hideDirectoryControls && onManageWorktrees ? (
        <Item onClick={onManageWorktrees}>
          <Icon name="node-tree" className="me-1.5 h-4 w-4" />
          {t('sessions.sidebar.project.actions.manageWorktrees')}
        </Item>
      ) : null}
      {isRepo && !hideDirectoryControls && onManageSpaces ? (
        <Item onClick={onManageSpaces}>
          <Icon name="box-3" className="me-1.5 h-4 w-4" />
          {t('spaces.page.menuItem')}
        </Item>
      ) : null}
      {isRepo && !hideDirectoryControls && onOpenSourceBoard ? (
        <Item onClick={onOpenSourceBoard}>
          <Icon name="git-pull-request" className="me-1.5 h-4 w-4" />
          {t('sourceBoard.title')}
        </Item>
      ) : null}
      {onOpenFolder ? (
        <Item onClick={onOpenFolder}>
          <Icon name="folder-received" className="me-1.5 h-4 w-4" />
          {t(getRevealLabelKey())}
        </Item>
      ) : null}
      {onRenameStart ? (
        <Item onClick={onRenameStart}>
          <Icon name="pencil-ai" className="me-1.5 h-4 w-4" />
          {t('sessions.sidebar.project.actions.edit')}
        </Item>
      ) : null}
      {onArchiveAll ? (
        <Item onClick={onArchiveAll}>
          <Icon name="archive" className="me-1.5 h-4 w-4" />
          {t('sessions.sidebar.project.actions.archiveAll')}
        </Item>
      ) : null}
      {onClose ? (
        <Item onClick={onClose} className="text-destructive focus:text-destructive">
          <Icon name="close" className="me-1.5 h-4 w-4" />
          {t('sessions.sidebar.project.actions.closeProject')}
        </Item>
      ) : null}
    </>
  );
};
