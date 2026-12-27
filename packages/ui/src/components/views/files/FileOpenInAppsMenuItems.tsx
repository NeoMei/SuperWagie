import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { useFileOpenInApps } from './useFileOpenInApps';

const OpenInAppListIcon = ({ label, iconDataUrl, className = 'size-4' }: { label: string; iconDataUrl?: string; className?: string }) => {
  const [failed, setFailed] = React.useState(false);
  const initial = label.trim().slice(0, 1).toUpperCase() || '?';

  if (iconDataUrl && !failed) {
    return (
      <img
        src={iconDataUrl}
        alt=""
        className={cn('rounded-sm', className)}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span
      className={cn(
        'rounded-sm flex items-center justify-center',
        'oc-tile-inset text-[0.5625rem] font-medium text-muted-foreground',
        className,
      )}
    >
      {initial}
    </span>
  );
};

export const FileOpenInAppsMenuItems: React.FC<{
  Item: React.ElementType;
  Separator: React.ElementType;
  path: string | undefined;
  iconClassName?: string;
}> = ({ Item, Separator, path, iconClassName = 'size-4' }) => {
  const { t } = useI18n();
  const { openInApps, openInCacheStale, loadOpenInApps, openInDefaultApp, openInApp } = useFileOpenInApps();
  const itemClass = 'flex items-center gap-2';
  return (
    <>
      <Item className={itemClass} onClick={() => { if (path) openInDefaultApp(path); }}>
        <Icon name="external-link" className={iconClassName} />
        <span className="typography-ui-label text-foreground">{t('sidebarFilesTree.menu.openInDefaultApp')}</span>
      </Item>
      {openInApps.length > 0 ? <Separator /> : null}
      {openInApps.map((app) => (
        <Item key={app.id} className={itemClass} onClick={() => { if (path) void openInApp(app, path); }}>
          <OpenInAppListIcon label={app.label} iconDataUrl={app.iconDataUrl} className={iconClassName} />
          <span className="typography-ui-label text-foreground">{app.label}</span>
        </Item>
      ))}
      {openInCacheStale ? (
        <Item className={itemClass} onClick={() => void loadOpenInApps(true)}>
          <Icon name="refresh" className={iconClassName} />
          <span className="typography-ui-label text-foreground">{t('filesView.editor.refreshApps')}</span>
        </Item>
      ) : null}
    </>
  );
};
