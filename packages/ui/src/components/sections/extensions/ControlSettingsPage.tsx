import React from 'react';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { Button } from '@/components/ui/button';
import { isGuestActive, guestNeedsApproval } from '@/lib/guests/capabilities';
import { loadGuestCatalog } from '@/lib/guests/load-catalog';
import { useGuestsStore } from '@/lib/guests/store';
import { useI18n } from '@/lib/i18n';
import { settingsPageTitleKey } from '@/lib/settings/pageTitle';
import { CONTROL_SETTINGS_MODES, pluginIdFromMode } from '@/lib/surfaces/modes';
import { useUIStore } from '@/stores/useUIStore';

const PluginPane = React.lazy(() => import('@/components/layout/PluginPane').then((module) => ({ default: module.PluginPane })));

export const ControlSettingsPage: React.FC<{ page: keyof typeof CONTROL_SETTINGS_MODES }> = ({ page }) => {
  const { t } = useI18n();
  const mode = CONTROL_SETTINGS_MODES[page];
  const status = useGuestsStore((state) => state.status);
  const guest = useGuestsStore((state) => state.guests.find((entry) => entry.source === 'bundled' && entry.id === pluginIdFromMode(mode)));

  React.useEffect(() => {
    if (status === 'idle') void loadGuestCatalog();
  }, [status]);

  const loading = <p role="status" className="typography-body text-muted-foreground">{t('common.loading')}</p>;
  const blocked = guest?.enterpriseBlocked?.length;
  return (
    <SettingsPageLayout title={t(settingsPageTitleKey(page))} className="flex h-full flex-col">
      <div data-settings-item={page} className="min-h-0 flex-1 [&:has(iframe)]:-mx-4 [&:has(iframe)]:-mt-4">
        {status === 'loading' || status === 'idle' ? loading : guest?.entry && !blocked && isGuestActive(guest) ? (
          <React.Suspense fallback={loading}>
            <PluginPane mode={mode} />
          </React.Suspense>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="typography-body text-muted-foreground">
              {t(!guest?.entry ? 'contextPanel.plugin.loadFailed'
                : blocked ? 'settings.extensions.enterpriseBlocked'
                  : guestNeedsApproval(guest) ? 'settings.extensions.status.needsApproval'
                    : 'settings.extensions.status.disabled')}
            </p>
            <Button size="sm" variant="outline" onClick={() => useUIStore.getState().setSettingsPage('extensions')}>
              {t('settings.page.extensions.title')}
            </Button>
          </div>
        )}
      </div>
    </SettingsPageLayout>
  );
};
