import React from 'react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { Button } from '@/components/ui/button';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { PlatformAccountTab } from './platformAccountTabs';

type AccountLayoutProps = React.PropsWithChildren<{
  navigationLayout?: 'top' | 'sidebar';
  sidebar?: {
    identity: React.ReactNode;
    account?: React.ReactNode;
    benefits?: React.ReactNode;
    refresh: React.ReactNode;
    footer?: React.ReactNode;
  };
  tabs: { id: PlatformAccountTab; label: string; icon: IconName }[];
  visibleTab: PlatformAccountTab;
  setTab: (id: PlatformAccountTab) => void;
  showSaveStatus?: boolean;
}>;

export function PlatformAccountLayout({
  navigationLayout = 'top',
  sidebar,
  tabs,
  visibleTab,
  setTab,
  showSaveStatus,
  children,
}: AccountLayoutProps) {
  const { t } = useI18n();
  const contentId = React.useId();
  const scrollRegion = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => { scrollRegion.current?.scrollTo?.({ top: 0 }); }, [visibleTab]);
  const accountTitle = t('sessions.sidebar.footer.accountMenu.userCenter');
  const activeTabLabel = tabs.find(item => item.id === visibleTab)?.label;

  if (navigationLayout === 'sidebar' && sidebar) {
    return (
      <div className="@container/account flex h-full min-h-0 flex-col">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @xl/account:flex-row">
          <aside
            aria-label={t('platformAccount.identity')}
            data-platform-account-sidebar
            className="flex min-w-0 shrink-0 flex-col border-b border-border/60 bg-muted/30 @xl/account:w-60 @xl/account:border-e @xl/account:border-b-0"
          >
            {/* Brand Header + Refresh */}
            <div className="flex min-h-11 items-center justify-between gap-2 ps-4 pe-12 pt-2.5 pb-1 @xl/account:min-h-12 @xl/account:px-4 @xl/account:pt-3.5 @xl/account:pb-2">
              <span className="min-w-0 truncate typography-ui-label font-semibold text-foreground" title={accountTitle}>
                {accountTitle}
              </span>
              {sidebar.refresh}
            </div>

            {/* Identity Card */}
            <div className="px-3 pb-3 pt-1 @xl/account:pb-3.5">
              {sidebar.identity}
              {sidebar.account && (
                <div className="mt-2 min-w-0 px-1" data-settings-item="platform-account.account">
                  {sidebar.account}
                </div>
              )}
            </div>

            {/* Vertical Nav on Desktop / Scrollable Pill Bar on Narrow Screens */}
            <nav
              aria-label={t('settings.page.platform-account.title')}
              className="flex shrink-0 items-center gap-1 overflow-x-auto px-3 pb-2.5 @xl/account:flex-1 @xl/account:flex-col @xl/account:items-stretch @xl/account:gap-0.5 @xl/account:overflow-y-auto @xl/account:overflow-x-visible @xl/account:border-t @xl/account:border-border/45 @xl/account:px-2.5 @xl/account:py-3"
            >
              {tabs.map((item) => {
                const active = visibleTab === item.id;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant="ghost"
                    data-platform-account-tab={item.id}
                    aria-controls={contentId}
                    aria-current={active ? 'page' : undefined}
                    className={`h-8 shrink-0 justify-start gap-2 rounded-lg px-2.5 typography-ui-label whitespace-nowrap transition-colors @xl/account:h-9 @xl/account:w-full @xl/account:px-3 ${
                      active
                        ? 'bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/60 hover:bg-background'
                        : 'font-normal text-muted-foreground hover:bg-interactive-hover/70 hover:text-foreground'
                    }`}
                    onClick={() => setTab(item.id)}
                  >
                    <Icon
                      name={item.icon}
                      className={`size-4 shrink-0 ${active ? 'text-[var(--primary-text,var(--primary))]' : 'opacity-75'}`}
                    />
                    <span className="min-w-0 truncate">{item.label}</span>
                  </Button>
                );
              })}
            </nav>

            {/* Optional Sidebar Footer */}
            {sidebar.footer && (
              <div className="hidden shrink-0 border-t border-border/50 px-2.5 py-2.5 @xl/account:block">
                {sidebar.footer}
              </div>
            )}
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SettingsPageLayout
              scrollRef={scrollRegion}
              outerClassName="min-h-0 min-w-0 flex-1"
              className="max-w-6xl px-4 py-4 @xl:px-7 @3xl:px-8 @3xl:py-6"
              title={activeTabLabel ? <h1 data-settings-page-heading tabIndex={-1} className="pe-10 text-xl font-semibold tracking-tight text-foreground">{activeTabLabel}</h1> : undefined}
              showSaveStatus={showSaveStatus}
            >
              <div id={contentId} className="min-w-0 space-y-5">
                {children}
              </div>
            </SettingsPageLayout>
          </div>
        </div>
      </div>
    );
  }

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
        <SettingsPageLayout scrollRef={scrollRegion} outerClassName="min-h-0 min-w-0 flex-1" className="max-w-4xl px-4 py-4 @xl:px-6 @3xl:px-6 @3xl:py-5" title={sidebar ? activeTabLabel : undefined}
          showSaveStatus={showSaveStatus}>
          <div id={contentId} className="min-w-0 space-y-5">
            {children}
          </div>
        </SettingsPageLayout>
      </div>
    </div>
  </div>;
}
