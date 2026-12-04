import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { Input } from '@/components/ui/input';
import { SettingsSection, SettingsStackedField, SettingsTwoColumn, SETTINGS_HELPER_CLASS, SETTINGS_SECTION_TITLE_CLASS } from '@/components/sections/shared/SettingsSection';
import { AccountAvatar } from './AccountSummaryCards';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { reportSettingsSaveState } from '@/lib/persistence';
import { platformAccountErrorKey } from './platformAccountErrors';
import { PlatformAccountError } from '@/lib/platformAccount';
import {
  changePlatformPassword,
  notifyProfileUpdated,
  readPlatformAvatar,
  readPlatformProfile,
  updatePlatformAvatar,
  updatePlatformProfile,
  type PlatformProfile,
} from '@/lib/platformProfile';

const MAX_AVATAR_BYTES = 512 * 1024;

const fileBase64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const formatMaskedPhone = (phone?: string): string => {
  if (!phone) return '';
  const hasPlus = phone.trim().startsWith('+');
  const digits = phone.trim().replace(/[\s\-()+]+/g, '');
  if (!/^\d{7,15}$/.test(digits)) return '';
  const cn = /^86(1[3-9]\d{9})$/.exec(digits);
  if (cn) return `${cn[1].slice(0, 3)}****${cn[1].slice(-4)}`;
  if (!hasPlus && /^1[3-9]\d{9}$/.test(digits)) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  if (digits.length >= 11) return `+${digits.slice(0, 4)}****${digits.slice(-4)}`;
  if (digits.length <= 7) return `${digits.slice(0, 2)}****${digits.slice(-2)}`;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
};

export const PlatformAccountProfile: React.FC<{ userId: string; allowPasswordChange?: boolean; refreshRevision?: number }> = ({ userId, allowPasswordChange = true, refreshRevision = 0 }) => {
  const { t } = useI18n();
  const runtimeKey = getRuntimeKey();
  const [profile, setProfile] = React.useState<PlatformProfile | null>(null);
  const [displayName, setDisplayName] = React.useState('');
  const [avatarURL, setAvatarURL] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const [passwordError, setPasswordError] = React.useState<I18nKey | null>(null);
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const avatarURLRef = React.useRef<string | null>(null);
  const avatarInputRef = React.useRef<HTMLInputElement>(null);
  const pending = React.useRef<AbortController | null>(null);
  const begin = React.useCallback(() => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const runtimeCurrent = captureRuntimeInstance();
    return { signal: request.signal, current: () => !request.signal.aborted && runtimeCurrent() };
  }, []);

  const replaceAvatarURL = React.useCallback((next: string | null) => {
    if (avatarURLRef.current) URL.revokeObjectURL(avatarURLRef.current);
    avatarURLRef.current = next;
    setAvatarURL(next);
  }, []);
  React.useEffect(() => () => { if (avatarURLRef.current) URL.revokeObjectURL(avatarURLRef.current); }, []);

  const refresh = React.useCallback(async () => {
    const request = begin();
    setLoading(true); setBusy(false); setError(null);
    try {
      const next = await readPlatformProfile(request.signal);
      if (!request.current()) return;
      if (next.id !== userId) { setProfile(null); setError('platformAccount.profileFailed'); replaceAvatarURL(null); return; }
      setProfile(next); setDisplayName(next.displayName);
      replaceAvatarURL(null);
      if (next.avatarAvailable) {
        try {
          const avatar = await readPlatformAvatar(request.signal);
          if (request.current()) replaceAvatarURL(URL.createObjectURL(avatar));
        } catch { if (request.current()) setError('platformAccount.profileAvatarFailed'); }
      }
    } catch (cause) {
      if (request.current()) { setProfile(null); replaceAvatarURL(null); setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.profileFailed')); }
    } finally { if (request.current()) setLoading(false); }
  }, [begin, replaceAvatarURL, userId]);
  React.useLayoutEffect(() => { void refresh(); return () => pending.current?.abort(); }, [refresh, runtimeKey, refreshRevision]);

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profile || busy) return;
    const request = begin();
    setBusy(true); setError(null); reportSettingsSaveState('saving');
    try {
      const next = await updatePlatformProfile({ displayName: displayName.trim() }, request.signal);
      if (!request.current()) return;
      if (next.id !== userId) throw new PlatformAccountError('platform_session_changed');
      setProfile(next); setDisplayName(next.displayName); reportSettingsSaveState('saved'); notifyProfileUpdated(userId);
    } catch (cause) { if (request.current()) { setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.profileFailed')); reportSettingsSaveState('error'); } }
    finally { if (request.current()) setBusy(false); }
  };

  const uploadAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    if ((file.type !== 'image/png' && file.type !== 'image/jpeg') || file.size > MAX_AVATAR_BYTES) { setError('platformAccount.profileAvatarInvalid'); return; }
    const contentType = file.type;
    const request = begin();
    setBusy(true); setError(null); reportSettingsSaveState('saving');
    try {
      const dataBase64 = await fileBase64(file);
      if (!request.current()) return;
      const next = await updatePlatformAvatar({ contentType, dataBase64 }, request.signal);
      if (!request.current()) return;
      if (next.id !== userId) throw new PlatformAccountError('platform_session_changed');
      setProfile(next); replaceAvatarURL(null); notifyProfileUpdated(userId);
      const avatar = await readPlatformAvatar(request.signal);
      if (!request.current()) return;
      replaceAvatarURL(URL.createObjectURL(avatar)); reportSettingsSaveState('saved');
    } catch (cause) { if (request.current()) { setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.profileAvatarFailed')); reportSettingsSaveState('error'); } }
    finally { if (request.current()) setBusy(false); }
  };

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setPasswordError(null);
    const old = currentPassword; const next = newPassword; const confirm = confirmPassword;
    setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
    if (next !== confirm) { setPasswordError('platformAccount.profilePasswordMismatch'); return; }
    const request = begin();
    setBusy(true);
    try { await changePlatformPassword({ currentPassword: old, newPassword: next }); }
    catch (cause) { if (request.current()) setPasswordError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.profilePasswordFailed')); }
    finally { if (request.current()) setBusy(false); }
  };

  if (loading && !profile) return <SettingsSection divider={false}><p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.loading')}</p></SettingsSection>;
  if (!profile) return <SettingsSection divider={false} contentClassName="space-y-3"><p className="text-[var(--status-error-text)]" role="alert">{error ? t(error) : t('platformAccount.profileFailed')}</p><Button variant="outline" onClick={() => void refresh()}>{t('platformAccount.refresh')}</Button></SettingsSection>;

  const username = profile.username.trim();
  const email = profile.email.trim();
  const maskedPhone = formatMaskedPhone(profile.phone);
  const profileHeadline = profile.displayName || username || email || maskedPhone || t('platformAccount.signedIn');
  const hasMultipleContactFields = Boolean(username || profile.phone);
  const nameDirty = displayName.trim() !== profile.displayName;

  return <div className="space-y-5">
    {/* Unified Profile Avatar Header Card */}
    <div
      className="oc-tile flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/60 p-5"
      data-settings-item="platform-account.avatar"
    >
      <div className="flex min-w-0 items-center gap-4">
        <AccountAvatar name={profileHeadline} avatarURL={avatarURL} size="lg" decorative />
        <div className="min-w-0 space-y-1">
          <p dir="auto" className="truncate text-lg font-semibold leading-tight text-foreground">
            {profileHeadline}
          </p>
          {email && email !== profileHeadline && (
            <p dir="auto" className="truncate typography-meta text-muted-foreground">
              {email}
            </p>
          )}
          <p id="unihub-profile-avatar-hint" className={SETTINGS_HELPER_CLASS}>
            {t('platformAccount.avatarHint')}
          </p>
        </div>
      </div>

      <div className="shrink-0">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1.5 border border-border/70 bg-background"
          disabled={busy}
          aria-describedby="unihub-profile-avatar-hint"
          onClick={() => avatarInputRef.current?.click()}
        >
          <Icon name="upload-2" className="size-3.5" />
          {t('platformAccount.avatarUpload')}
        </Button>
        <input
          ref={avatarInputRef}
          id="unihub-profile-avatar"
          type="file"
          accept="image/png,image/jpeg"
          aria-label={t('platformAccount.avatarUpload')}
          onChange={(event) => void uploadAvatar(event)}
          disabled={busy}
          hidden
        />
      </div>
    </div>

    {/* Structured Account Info & Display Name Form Card */}
    <section className="rounded-xl border border-border/60 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={SETTINGS_SECTION_TITLE_CLASS}>{t('platformAccount.deviceProfileBasicInfo')}</h2>
      </div>

      <form onSubmit={(event) => void saveProfile(event)} className="space-y-4">
        <SettingsStackedField
          label={<label htmlFor="unihub-profile-display-name" className="typography-meta font-medium text-foreground">{t('platformAccount.profileName')}</label>}
          settingsItem="platform-account.profile"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Input
              id="unihub-profile-display-name"
              value={displayName}
              maxLength={160}
              className="h-9 max-w-md flex-1 border border-border/70 bg-background"
              onChange={(event) => setDisplayName(Array.from(event.target.value).slice(0, 80).join(''))}
              disabled={busy}
            />
            <Button
              type="submit"
              size="sm"
              className={nameDirty && !busy && !loading ? '!border-transparent !bg-[var(--primary-base,var(--primary))] font-medium !text-[var(--primary-foreground)] hover:opacity-90' : ''}
              disabled={busy || loading || !nameDirty}
            >
              {t('platformAccount.saveProfile')}
            </Button>
          </div>
        </SettingsStackedField>
      </form>

      <div className={hasMultipleContactFields ? 'grid grid-cols-1 gap-3 border-t border-border/50 pt-4 @lg:grid-cols-2' : 'grid grid-cols-1 gap-3 border-t border-border/50 pt-4'}>
        {username && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon name="user" className="size-3.5 shrink-0" />
              <span>{t('platformAccount.username')}</span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/35 px-3 py-2">
              <p id="unihub-profile-username" dir="auto" className="min-w-0 truncate typography-ui-label text-foreground">
                {username}
              </p>
              <span title={t('platformAccount.usernameFixed')} className="shrink-0 text-muted-foreground/75">
                <Icon name="lock" className="size-3.5" />
              </span>
            </div>
            <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.usernameFixed')}</p>
          </div>
        )}

        <div className={hasMultipleContactFields ? 'space-y-1.5' : 'max-w-md space-y-1.5'}>
          <div className="flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
            <Icon name="mail" className="size-3.5 shrink-0" />
            <span>{t('platformAccount.profileEmail')}</span>
          </div>
          <div className="flex items-center rounded-lg border border-border/50 bg-muted/35 px-3 py-2">
            <p id="unihub-profile-email" dir="auto" className="min-w-0 break-all typography-ui-label text-foreground">
              {email || '—'}
            </p>
          </div>
        </div>

        {profile.phone && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon name="smartphone" className="size-3.5 shrink-0" />
              <span>{t('platformAccount.profilePhone')}</span>
            </div>
            <div className="flex items-center rounded-lg border border-border/50 bg-muted/35 px-3 py-2">
              <p id="unihub-profile-phone" dir="auto" className="min-w-0 break-all typography-ui-label text-foreground">
                {formatMaskedPhone(profile.phone) || '—'}
              </p>
            </div>
          </div>
        )}
      </div>

      {error && <p className="typography-meta text-[var(--status-error-text)]" role="alert">{t(error)}</p>}
    </section>

    {allowPasswordChange && <SettingsSection title={t('platformAccount.security')} className="py-4" contentClassName="space-y-4" settingsItem="platform-account.password">
      <form onSubmit={(event) => void changePassword(event)} className="max-w-[36rem] space-y-4">
        <SettingsStackedField label={<label htmlFor="unihub-current-password">{t('platformAccount.currentPassword')}</label>}>
          <Input id="unihub-current-password" type="password" autoComplete="current-password" className="h-9 border border-border/70 bg-background" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={busy} required />
        </SettingsStackedField>
        <SettingsTwoColumn className="gap-4 @xl:grid-cols-2">
          <SettingsStackedField label={<label htmlFor="unihub-new-password">{t('platformAccount.newPassword')}</label>}>
            <Input id="unihub-new-password" type="password" autoComplete="new-password" className="h-9 border border-border/70 bg-background" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} disabled={busy} minLength={8} maxLength={128} required />
          </SettingsStackedField>
          <SettingsStackedField label={<label htmlFor="unihub-confirm-password">{t('platformAccount.confirmPassword')}</label>}>
            <Input id="unihub-confirm-password" type="password" autoComplete="new-password" className="h-9 border border-border/70 bg-background" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} disabled={busy} minLength={8} maxLength={128} required />
          </SettingsStackedField>
        </SettingsTwoColumn>
        {passwordError && <p className="typography-meta text-[var(--status-error-text)]" role="alert">{t(passwordError)}</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" disabled={busy}>{t('platformAccount.changePassword')}</Button>
          <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.passwordChangeHint')}</p>
        </div>
      </form>
    </SettingsSection>}
  </div>;
};
