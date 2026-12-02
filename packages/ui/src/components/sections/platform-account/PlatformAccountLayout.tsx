import React from 'react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { Button } from '@/components/ui/button';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { PlatformAccountTab } from './platformAccountTabs';

type AccountLayoutProps = React.PropsWithChildren<{
  sidebar?: { identity: React.ReactNode; account: React.ReactNode; benefits: React.ReactNode; refresh: React.ReactNode };
  tabs: { id: PlatformAccountTab; label: string; icon: IconName }[];
  visibleTab: PlatformAccountTab;
  setTab: (id: PlatformAccountTab) => void;
  showSaveStatus?: boolean;
}>;

export function PlatformAccountLayout({ sidebar, tabs, visibleTab, setTab, showSaveStatus, children }: AccountLayoutProps) {
  const { t } = useI18n();
  const contentId = React.useId();
  const scrollRegion = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => { scrollRegion.current?.scrollTo?.({ top: 0 }); }, [visibleTab]);
  const accountTitle = t('sessions.sidebar.footer.accountMenu.userCenter');
  return <div className="@container/account flex h-full min-h-0 flex-col">
    <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${sidebar ? '@xl/account:flex-row' : ''}`}>
      {sidebar ? <aside aria-label={t('platformAccount.identity')} data-platform-account-sidebar className="max-h-[min(48dvh,15rem)] min-w-0 shrink-0 overflow-y-auto border-b border-border/60 bg-muted/35 @xl/account:max-h-none @xl/account:w-46 @xl/account:border-e @xl/account:border-b-0 @4xl/account:w-56">
        <div className="flex min-h-9 items-center justify-between gap-2 ps-4 pe-12 @xl/account:min-h-14 @xl/account:px-5">
          <span className="min-w-0 truncate typography-ui-label font-semibold" title={accountTitle}>{accountTitle}</span>
          {sidebar.refresh}
        </div>
        <div className="grid grid-cols-2 gap-3 px-4 pb-2.5 @xl/account:grid-cols-1 @xl/account:gap-5 @xl/account:px-5 @xl/account:pb-6 @xl/account:pt-4">
          <div className="min-w-0 space-y-1.5 @xl/account:space-y-5">
            {sidebar.identity}
            {sidebar.account && <div className="min-w-0 space-y-0.5 @xl/account:space-y-1.5" data-settings-item="platform-account.account">
              <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.account')}</p>
              {sidebar.account}
            </div>}
          </div>
          {sidebar.benefits}
        </div>
      </aside> : <div className="flex min-h-12 shrink-0 items-center border-b border-border/60 ps-4 pe-12 @2xl/account:ps-6">
        <span className="min-w-0 truncate typography-ui-label font-semibold">{accountTitle}</span>
      </div>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {sidebar && <nav aria-label={t('settings.page.platform-account.title')} className="grid shrink-0 grid-cols-3 gap-1 border-b border-border/60 px-3 py-1 @xl/account:py-1.5 @xl/account:ps-5 @xl/account:pe-12 @4xl/account:grid-flow-col @4xl/account:auto-cols-fr @4xl/account:grid-cols-none">
          {tabs.map((item) => <Button key={item.id} type="button" variant="ghost" data-platform-account-tab={item.id} aria-controls={contentId} aria-current={visibleTab === item.id ? 'page' : undefined}
            className={`h-auto min-h-9 min-w-0 gap-1.5 whitespace-normal px-1.5 text-center leading-tight @xl/account:min-h-10 @4xl/account:min-h-11 @4xl/account:px-2 ${visibleTab === item.id ? 'bg-interactive-selection text-interactive-selection-foreground hover:bg-interactive-selection' : 'text-muted-foreground'}`}
            onClick={() => setTab(item.id)}>
            <Icon name={item.icon} className="hidden size-4 shrink-0 @4xl/account:block" />
            <span className="min-w-0 break-words">{item.label}</span>
          </Button>)}
        </nav>}
        <SettingsPageLayout scrollRef={scrollRegion} outerClassName="min-h-0 min-w-0 flex-1" className="max-w-4xl px-4 py-4 @xl:px-6 @3xl:px-6 @3xl:py-5" title={sidebar ? tabs.find(item => item.id === visibleTab)?.label : undefined}
          showSaveStatus={showSaveStatus}>
          <div id={contentId} className="min-w-0 space-y-5">
            {children}
          </div>
        </SettingsPageLayout>
      </div>
    </div>
  </div>;
}
