import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';

function avatarMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const first = Array.from(trimmed)[0] ?? '';
  return /[a-z]/i.test(first) ? first.toUpperCase() : first;
}

export function AccountAvatar({
  name,
  avatarURL,
  size = 'md',
  decorative = false,
}: {
  name: string;
  avatarURL?: string | null;
  size?: 'md' | 'lg';
  decorative?: boolean;
}) {
  const { t } = useI18n();
  const initial = avatarMonogram(name);
  const sizeClass = size === 'lg' ? 'size-16 text-xl' : 'size-10 text-sm';
  const iconClass = size === 'lg' ? 'size-7' : 'size-4';
  if (avatarURL) {
    return (
      <img
        src={avatarURL}
        alt={t('platformAccount.avatar')}
        className={`${sizeClass} shrink-0 rounded-full object-cover ring-1 ring-border/60`}
      />
    );
  }
  return (
    <div
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : t('platformAccount.avatar')}
      className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--primary-base,var(--primary))_14%,transparent)] font-semibold text-[var(--primary-text,var(--primary))] ring-1 ring-[color-mix(in_srgb,var(--primary-base,var(--primary))_22%,transparent)]`}
    >
      {initial ? <span aria-hidden>{initial}</span> : <Icon name="user" className={iconClass} />}
    </div>
  );
}

export function AccountIdentityCard({
  name,
  email,
  username,
  avatarURL,
  compact = false,
  footer,
}: {
  name: string;
  email: string;
  username?: string;
  avatarURL?: string | null;
  compact?: boolean;
  footer?: React.ReactNode;
}) {
  const { t } = useI18n();

  if (compact) {
    const secondary = email && email !== name ? email : username && username !== name ? username : undefined;
    return (
      <div
        className="min-w-0 rounded-xl border border-border/55 bg-background/80 p-3 shadow-2xs"
        data-platform-account-identity
        data-settings-item="platform-account.login"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <AccountAvatar name={name} avatarURL={avatarURL} size="md" />
          <div className="min-w-0 flex-1">
            <p dir="auto" title={name} className="truncate typography-ui-label font-semibold leading-tight" data-platform-account-name>
              {name}
            </p>
            {secondary && (
              <p dir="auto" title={secondary} className="mt-0.5 truncate typography-micro text-muted-foreground">
                {secondary}
              </p>
            )}
          </div>
        </div>
        {footer && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-border/45 pt-2">
            {footer}
          </div>
        )}
      </div>
    );
  }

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
