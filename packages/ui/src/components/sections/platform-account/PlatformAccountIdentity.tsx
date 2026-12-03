import React from 'react';
import { AccountIdentityCard } from './AccountSummaryCards';
import { useI18n } from '@/lib/i18n';
import { useAccountPortrait } from './useAccountPortrait';

export const PlatformAccountIdentity: React.FC<{
  user: { id: string; name: string; email: string };
  revision: number;
  compact?: boolean;
  footer?: React.ReactNode;
}> = ({ user, revision, compact = false, footer }) => {
  const { t } = useI18n();
  const portrait = useAccountPortrait(user.id, revision);
  const profile = portrait?.profile;
  const name = profile
    ? profile.displayName || profile.username || profile.email || t('platformAccount.signedIn')
    : user.name || user.email || t('platformAccount.signedIn');
  const email = profile?.email || user.email;
  const username = profile?.username;
  return (
    <AccountIdentityCard
      name={name}
      email={email}
      username={username}
      avatarURL={portrait?.url}
      compact={compact}
      footer={footer}
    />
  );
};
