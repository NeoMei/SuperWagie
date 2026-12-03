import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';

export function AccountIdentityCard({ name, email, username, avatarURL }: {
  name: string; email: string; username?: string; avatarURL?: string | null;
}) {
  const { t } = useI18n();
  return <div className="min-w-0 space-y-1 @xl/account:space-y-1.5" data-platform-account-identity data-settings-item="platform-account.login">
    <div className="flex min-w-0 items-center gap-2.5">
      {avatarURL
        ? <img src={avatarURL} alt={t('platformAccount.avatar')} className="size-8 shrink-0 rounded-full object-cover @xl/account:size-11" />
        : <div className="oc-tile-inset flex size-8 shrink-0 items-center justify-center rounded-full @xl/account:size-11" aria-label={t('platformAccount.avatar')}>
          <Icon name="user" className="size-4 text-muted-foreground @xl/account:size-5" />
        </div>}
      <div className="min-w-0">
        <p dir="auto" title={name} className="truncate typography-ui-label font-semibold" data-platform-account-name>{name}</p>
        {username && username !== name && <p dir="auto" title={username} className="truncate typography-meta text-muted-foreground">{username}</p>}
      </div>
    </div>
    {email && email !== name && <p dir="auto" title={email} className="truncate typography-meta text-muted-foreground @xl/account:whitespace-normal @xl/account:wrap-anywhere">{email}</p>}
  </div>;
}

export function AccountBenefitsSummary({ points, membership, status, expiry, date, loading }: {
  points: React.ReactNode; membership: React.ReactNode; status?: string; expiry?: string; date?: string; loading?: boolean;
}) {
  const { t } = useI18n();
  return <dl data-platform-account-summary aria-busy={loading} className="min-w-0 space-y-1.5 border-s border-border/60 ps-3 @xl/account:space-y-5 @xl/account:border-s-0 @xl/account:border-t @xl/account:ps-0 @xl/account:pt-5">
    <div className="min-w-0 space-y-1">
      <dt className={SETTINGS_HELPER_CLASS}>{t('platformAccount.remainingPoints')}</dt>
      <dd className="wrap-anywhere text-xl leading-none font-semibold tracking-tight tabular-nums @xl/account:text-2xl">
        {points}
      </dd>
    </div>
    <div className="min-w-0 space-y-1">
      <dt className={SETTINGS_HELPER_CLASS}>{t('platformAccount.sidebar.membership')}</dt>
      <dd className="wrap-anywhere typography-ui-label font-medium" dir="auto">
        {membership}
      </dd>
      {(date || status) && <dd className={SETTINGS_HELPER_CLASS}>
        {status && <span className="block">{status}</span>}
        {date && <time dateTime={expiry}>{t('platformAccount.paidThrough', { date })}</time>}
      </dd>}
    </div>
  </dl>;
}

export function AccountBalanceCard({ label, value, detail, wide }: {
  label: string; value: string; detail?: string; wide?: boolean;
}) {
  return <div className={`oc-tile flex min-h-24 min-w-0 flex-col rounded-lg p-4 ${wide ? 'col-span-2 @xl:col-span-1' : ''}`}>
    <dt className="typography-ui-label text-muted-foreground">{label}</dt>
    <dd dir="auto" className="mt-1 break-words text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
    {detail && <dd className={`mt-auto pt-2 ${SETTINGS_HELPER_CLASS}`}>{detail}</dd>}
  </div>;
}
