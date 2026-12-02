import React from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { SettingsCheckboxRow, SettingsChipGroup, SettingsStackedField, SETTINGS_HELPER_CLASS, SETTINGS_SELECT_TRIGGER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { openExternalUrl } from '@/lib/url';
import { authorizePlatformAccount, completePlatformAccountMfa, loginPlatformAccount, passwordLoginPlatformAccount, readPlatformAuthMethods, readPlatformLoginUsername, registerPlatformAccount, PlatformAccountError, type PlatformIdentitySession, type PlatformNativeAuthorization, type PlatformNativeMfa, type PlatformPasswordIssue } from '@/lib/platformAccount';
import { DeviceAccountAuth } from './DeviceAccountAuth';
import { platformAccountErrorKey } from './platformAccountErrors';

const recoverySchema = z.object({
  idempotencyKey: z.string().uuid(), username: z.string().min(1), email: z.string().optional(), displayName: z.string().optional(),
}).strict();
type RegistrationRecovery = z.infer<typeof recoverySchema>;
type RecoveryState = { status: 'ready'; pending: RegistrationRecovery | null } | { status: 'unavailable' };
const storageKey = (runtimeKey: string) => `superwagie.unihub.registration.v1:${encodeURIComponent(runtimeKey)}`;
const registrationDisplayName = (value: string) => Array.from(value).slice(0, 80).join('');
const registrationPasswordIssues = (value: string): PlatformPasswordIssue[] => {
  const issues: PlatformPasswordIssue[] = [];
  const length = Array.from(value).length;
  if (length < 8) issues.push('too_short');
  if (length > 128) issues.push('too_long');
  if (new TextEncoder().encode(value).byteLength > 72) issues.push('too_many_bytes');
  if (/\p{Cc}/u.test(value)) issues.push('control_character');
  return issues;
};
const passwordIssueKeys = {
  too_short: 'platformAccount.passwordIssue.tooShort',
  too_long: 'platformAccount.passwordIssue.tooLong',
  too_many_bytes: 'platformAccount.passwordIssue.tooManyBytes',
  control_character: 'platformAccount.passwordIssue.controlCharacter',
  special_character_required: 'platformAccount.passwordIssue.specialCharacter',
  repeated_character: 'platformAccount.passwordIssue.repeatedCharacter',
  letter_case_and_digit_required: 'platformAccount.passwordIssue.letterCaseAndDigit',
} satisfies Record<PlatformPasswordIssue, I18nKey>;
const readRecovery = (runtimeKey: string): RecoveryState => {
  try {
    const stored = localStorage.getItem(storageKey(runtimeKey));
    return { status: 'ready', pending: stored ? recoverySchema.parse(JSON.parse(stored)) : null };
  } catch { return { status: 'unavailable' }; }
};
const definitiveRegistrationError = (error: PlatformAccountError) => ['invalid_request', 'platform_request_invalid', 'registration_conflict', 'invalid_password', 'forbidden', 'rate_limited', 'interaction_required', 'platform_headless_unconfigured', 'client_not_enabled'].includes(error.code);

const RateLimitNotice: React.FC<{ retryAt: number }> = ({ retryAt }) => {
  const { t } = useI18n();
  const now = useDurationTickerNow(retryAt > Date.now());
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  return <span role="timer" aria-live="off">{seconds > 0
    ? t('platformAccount.error.rateLimitedWait', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
    : t('platformAccount.error.rateLimitedReady')}</span>;
};

export const PlatformAccountAuth: React.FC<{ onSignedIn: (state: PlatformIdentitySession) => void }> = ({ onSignedIn }) => {
  const { t } = useI18n();
  const runtimeKey = getRuntimeKey();
  const [recovery, setRecovery] = React.useState(() => readRecovery(runtimeKey));
  const pending = recovery.status === 'ready' ? recovery.pending : null;
  const [mode, setMode] = React.useState<'login' | 'register'>(pending ? 'register' : 'login');
  const [methods, setMethods] = React.useState<Awaited<ReturnType<typeof readPlatformAuthMethods>> | null>(null);
  const [username, setUsername] = React.useState(() => pending?.username ?? readPlatformLoginUsername(runtimeKey));
  const [password, setPassword] = React.useState('');
  const [passwordVisible, setPasswordVisible] = React.useState(false);
  const [passwordIssues, setPasswordIssues] = React.useState<PlatformPasswordIssue[]>([]);
  const [passwordRequired, setPasswordRequired] = React.useState(false);
  const [email, setEmail] = React.useState(pending?.email ?? '');
  const [displayName, setDisplayName] = React.useState(pending?.displayName ?? '');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<I18nKey | null>(null);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const [retryAt, setRetryAt] = React.useState<number | null>(null);
  const [nativeAuthorization, setNativeAuthorization] = React.useState<PlatformNativeAuthorization | null>(null);
  const [nativeAccountId, setNativeAccountId] = React.useState('');
  const [shareProfile, setShareProfile] = React.useState(true);
  const [nativeMfa, setNativeMfa] = React.useState<PlatformNativeMfa | null>(null);
  const [nativeFactor, setNativeFactor] = React.useState<'Totp' | 'BackupCode'>('Totp');
  const [nativeCode, setNativeCode] = React.useState('');
  const generation = React.useRef(0);
  const submissionActive = React.useRef(false);
  const current = (version: number) => generation.current === version && runtimeKey === getRuntimeKey();
  const clearRecovery = () => {
    try { localStorage.removeItem(storageKey(runtimeKey)); setRecovery({ status: 'ready', pending: null }); setPasswordRequired(false); }
    catch { setRecovery({ status: 'unavailable' }); }
  };
  React.useEffect(() => {
    const requestGeneration = generation;
    const version = ++requestGeneration.current;
    void readPlatformAuthMethods().then((value) => { if (requestGeneration.current === version && runtimeKey === getRuntimeKey()) { setMethods(value); if (!value.passwordLogin && value.registration) setMode('register'); } })
      .catch((cause) => { if (requestGeneration.current === version && runtimeKey === getRuntimeKey()) setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.methods')); });
    return () => { ++requestGeneration.current; };
  }, [runtimeKey]);

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (submissionActive.current) return;
    if (mode === 'register' && (!pending || passwordRequired)) {
      const issues = registrationPasswordIssues(password);
      setPasswordIssues(issues);
      if (issues.length) return;
    }
    submissionActive.current = true;
    const submittedPassword = password;
    setNativeAuthorization(null); setNativeMfa(null); setNativeCode('');
    setPassword(''); setPasswordVisible(false); setPasswordIssues([]); setError(null); setRetryAt(null); setMessage(null);
    const version = ++generation.current;
    setBusy(true);
    try {
      if (mode === 'login') {
        const state = await passwordLoginPlatformAccount({ username: username.trim(), password: submittedPassword });
        if (!current(version)) return;
        if (state.status === 'account_required') {
          setNativeAuthorization(state); setNativeAccountId(state.accounts[0].id);
          return;
        }
        if (state.status === 'mfa_required') {
          setNativeMfa(state); setNativeFactor(state.factors[0]);
          return;
        }
        if (state.status === 'signed-in' && pending?.username === username.trim()) clearRecovery();
        onSignedIn(state);
      } else {
        if (recovery.status !== 'ready') { setError('platformAccount.error.recoveryStorage'); return; }
        const intent: RegistrationRecovery = pending ?? { idempotencyKey: crypto.randomUUID(), username: username.trim() };
        if (!pending && email.trim()) intent.email = email.trim();
        if (!pending && displayName.trim()) intent.displayName = displayName.trim();
        // Persist safe intent before the request so a lost response cannot start another registration.
        try { localStorage.setItem(storageKey(runtimeKey), JSON.stringify(intent)); }
        catch { setError('platformAccount.error.recoveryStorage'); return; }
        setRecovery({ status: 'ready', pending: intent });
        const registration: RegistrationRecovery & { password?: string } = { ...intent };
        if (!pending || passwordRequired) registration.password = submittedPassword;
        const result = await registerPlatformAccount(registration);
        if (!current(version)) return;
        if (result.status === 'CREATED') {
          clearRecovery(); setMode('login'); setMessage('platformAccount.registrationCreated');
        } else setMessage('platformAccount.registrationUnknown');
      }
    } catch (cause) {
      if (!current(version)) return;
      if (cause instanceof PlatformAccountError && cause.code === 'rate_limited' && cause.retryAfter !== undefined) setRetryAt(Date.now() + cause.retryAfter * 1000);
      if (mode === 'register' && !pending && cause instanceof PlatformAccountError && definitiveRegistrationError(cause)) {
        clearRecovery();
      }
      if (mode === 'register' && cause instanceof PlatformAccountError && cause.code === 'platform_registration_password_required') {
        setPasswordRequired(true);
        setError('platformAccount.registrationPasswordRequired');
      } else {
        if (mode === 'register' && cause instanceof PlatformAccountError && cause.code === 'invalid_password' && cause.passwordIssues.length) {
          setPasswordIssues(cause.passwordIssues);
        } else {
          setError(mode === 'register' && cause instanceof PlatformAccountError && cause.code === 'invalid_password'
            ? 'platformAccount.error.registrationPassword'
            : platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, mode === 'register' ? 'platformAccount.registrationUnknown' : 'platformAccount.error.login'));
        }
      }
    } finally { submissionActive.current = false; if (current(version)) setBusy(false); }
  };
  const authorizeNative = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!nativeAuthorization || submissionActive.current) return;
    submissionActive.current = true;
    const version = ++generation.current;
    setBusy(true); setError(null);
    try {
      const state = await authorizePlatformAccount({ authorizationId: nativeAuthorization.authorizationId, accountId: nativeAccountId, shareProfile });
      if (!current(version)) return;
      if (state.status === 'mfa_required') {
        setNativeAuthorization(null); setNativeMfa(state); setNativeFactor(state.factors[0]);
        return;
      }
      if (state.status === 'account_required') {
        setNativeAuthorization(state); setNativeAccountId(state.accounts[0].id);
        return;
      }
      setNativeAuthorization(null);
      onSignedIn(state);
    } catch (cause) {
      if (current(version)) {
        if (cause instanceof PlatformAccountError && cause.code === 'platform_login_expired') setNativeAuthorization(null);
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login'));
      }
    } finally { submissionActive.current = false; if (current(version)) setBusy(false); }
  };
  const completeNativeMfa = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!nativeMfa || !nativeCode.trim() || submissionActive.current) return;
    submissionActive.current = true;
    const version = ++generation.current;
    setBusy(true); setError(null);
    try {
      const state = await completePlatformAccountMfa({ authorizationId: nativeMfa.authorizationId, factor: nativeFactor, code: nativeCode.trim() });
      if (!current(version)) return;
      setNativeCode('');
      if (state.status === 'account_required') {
        setNativeMfa(null); setNativeAuthorization(state); setNativeAccountId(state.accounts[0].id);
        return;
      }
      if (state.status === 'mfa_required') {
        setNativeMfa(state); setNativeFactor(state.factors[0]);
        return;
      }
      setNativeMfa(null);
      onSignedIn(state);
    } catch (cause) {
      if (current(version)) {
        if (cause instanceof PlatformAccountError && cause.code === 'platform_login_expired') {
          setNativeMfa(null); setNativeCode('');
        }
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login'));
      }
    } finally { submissionActive.current = false; if (current(version)) setBusy(false); }
  };
  const browserLogin = async () => {
    if (submissionActive.current) return;
    submissionActive.current = true;
    setPassword(''); setError(null); setRetryAt(null); setMessage(null); setBusy(true);
    const version = ++generation.current;
    try {
      const result = await loginPlatformAccount();
      if (!current(version)) return;
      if (!await openExternalUrl(result.authorizationUrl)) throw new Error('browser');
      if (current(version)) setMessage('platformAccount.pending');
    } catch (cause) { if (current(version)) { setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login')); if (cause instanceof PlatformAccountError && cause.code === 'rate_limited' && cause.retryAfter !== undefined) setRetryAt(Date.now() + cause.retryAfter * 1000); } }
    finally { submissionActive.current = false; if (current(version)) setBusy(false); }
  };
  if (methods?.deviceLogin) return <DeviceAccountAuth onSignedIn={onSignedIn} />;
  const selectedNativeAccount = nativeAuthorization?.accounts.find(account => account.id === nativeAccountId);
  const selectedNativeAccountLabel = selectedNativeAccount
    ? t('platformAccount.accountName', { kind: t(selectedNativeAccount.kind === 'personal' ? 'platformAccount.personal' : 'platformAccount.team'), name: selectedNativeAccount.name })
    : undefined;
  if (nativeAuthorization) return <div className="w-full max-w-[24rem] space-y-4 text-start">
    <form onSubmit={(event) => void authorizeNative(event)} className="space-y-4">
      <SettingsStackedField label={t('platformAccount.chooseAccount')}>
        <Select value={nativeAccountId} onValueChange={setNativeAccountId} disabled={busy}>
          <SelectTrigger className={SETTINGS_SELECT_TRIGGER_CLASS} aria-label={t('platformAccount.chooseAccount')}><SelectValue>{selectedNativeAccountLabel}</SelectValue></SelectTrigger>
          <SelectContent>{nativeAuthorization.accounts.map((account) => <SelectItem key={account.id} value={account.id}>{t('platformAccount.accountName', { kind: t(account.kind === 'personal' ? 'platformAccount.personal' : 'platformAccount.team'), name: account.name })}</SelectItem>)}</SelectContent>
        </Select>
      </SettingsStackedField>
      <SettingsCheckboxRow checked={shareProfile} onChange={setShareProfile} disabled={busy}
        label={t('platformAccount.shareProfile')} description={t('platformAccount.shareProfileHint')} ariaLabel={t('platformAccount.shareProfile')} />
      <Button type="submit" className="w-full" disabled={busy || !nativeAccountId}>{t('platformAccount.confirmAuthorization')}</Button>
      {error && <p role="alert" className="min-h-5 text-sm text-[var(--status-error-text)]">{t(error)}</p>}
    </form>
  </div>;
  if (nativeMfa) return <div className="w-full max-w-[24rem] space-y-4 text-start">
    <form onSubmit={(event) => void completeNativeMfa(event)} className="space-y-4">
      {nativeMfa.factors.length > 1 && <SettingsChipGroup value={nativeFactor} onChange={setNativeFactor} aria-label={t('platformAccount.mfaCode')} options={[
        { value: 'Totp', label: t('platformAccount.mfaAuthenticator'), disabled: busy },
        { value: 'BackupCode', label: t('platformAccount.mfaBackupCode'), disabled: busy },
      ]} />}
      <SettingsStackedField label={<label htmlFor="unihub-mfa-code">{t('platformAccount.mfaCode')}</label>} description={t('platformAccount.mfaHint')}>
        <Input id="unihub-mfa-code" inputMode="numeric" autoComplete="one-time-code" value={nativeCode} onChange={(event) => setNativeCode(event.target.value)} disabled={busy} required maxLength={32} />
      </SettingsStackedField>
      <Button type="submit" className="w-full" disabled={busy || !nativeCode.trim()}>{t('platformAccount.signIn')}</Button>
      {error && <p role="alert" className="min-h-5 text-sm text-[var(--status-error-text)]">{t(error)}</p>}
    </form>
  </div>;
  const passwordForm = methods && (mode === 'login' ? methods.passwordLogin : methods.registration);
  return <div className="w-full max-w-[24rem] space-y-4 text-start">
    {methods?.passwordLogin && methods.registration && <div className="flex justify-center"><SettingsChipGroup value={mode} onChange={(value) => { setMode(value); setPassword(''); setPasswordVisible(false); setPasswordIssues([]); setPasswordRequired(false); setError(null); setRetryAt(null); setMessage(null); }} aria-label={t('platformAccount.authMode')} options={[
      { value: 'login', label: t('platformAccount.signIn'), disabled: busy }, { value: 'register', label: t('platformAccount.register'), disabled: busy },
    ]} /></div>}
    {passwordForm && <form onSubmit={(event) => void submit(event)} className="space-y-4">
      <SettingsStackedField label={<label htmlFor="unihub-username">{t('platformAccount.username')}</label>} description={mode === 'register' ? t('platformAccount.usernameHint') : undefined}>
        <Input id="unihub-username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} disabled={busy || (mode === 'register' && !!pending)} required minLength={mode === 'register' ? 2 : undefined} maxLength={64} pattern={mode === 'register' ? '[a-z][a-z0-9_\\-]{1,63}' : undefined} />
      </SettingsStackedField>
      {mode === 'register' && <>
        <SettingsStackedField label={<label htmlFor="unihub-display-name">{t('platformAccount.displayName')}</label>}>
          <Input id="unihub-display-name" autoComplete="nickname" value={displayName} onChange={(event) => setDisplayName(registrationDisplayName(event.target.value))} disabled={busy || !!pending} maxLength={160} />
        </SettingsStackedField>
        <SettingsStackedField label={<label htmlFor="unihub-email">{t('platformAccount.email')}</label>}>
          <Input id="unihub-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy || !!pending} maxLength={254} />
        </SettingsStackedField>
      </>}
      <SettingsStackedField label={<label htmlFor="unihub-password">{t('platformAccount.password')}</label>} description={mode === 'register' ? t('platformAccount.passwordHint') : undefined} controlClassName="flex-col items-stretch">
        <div className="relative w-full">
          <Input id="unihub-password" type={passwordVisible ? 'text' : 'password'} className={mode === 'register' ? 'pe-10' : undefined} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={(event) => { setPassword(event.target.value); if (mode === 'register') { setPasswordIssues(registrationPasswordIssues(event.target.value)); setError((currentError) => currentError === 'platformAccount.error.rateLimited' ? currentError : null); } }} aria-invalid={mode === 'register' && passwordIssues.length > 0} aria-describedby={mode === 'register' ? 'unihub-password-feedback' : undefined} disabled={busy || (mode === 'register' && !!pending && !passwordRequired)} required={mode === 'login' || !pending || passwordRequired} minLength={mode === 'register' ? 8 : undefined} maxLength={128} />
          {mode === 'register' && <Button type="button" variant="ghost" size="icon" className="absolute inset-e-0 top-0 h-full text-muted-foreground" aria-label={t(passwordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy || (!!pending && !passwordRequired)} onClick={() => setPasswordVisible((visible) => !visible)}>
            <Icon name={passwordVisible ? 'eye-off' : 'eye'} className="size-4" />
          </Button>}
        </div>
        {mode === 'register' && <p id="unihub-password-feedback" className="min-h-5 truncate text-sm text-[var(--status-error-text)]" title={passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : undefined} role="status">{passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : null}</p>}
      </SettingsStackedField>
      {mode === 'register' && pending && !busy && <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.registrationUnknown')}</p>}
      <Button type="submit" className="w-full" disabled={busy || (mode === 'register' && recovery.status !== 'ready')}>{t(mode === 'login' ? 'platformAccount.signIn' : pending && !passwordRequired ? 'platformAccount.checkRegistration' : 'platformAccount.register')}</Button>
    </form>}
    {mode === 'login' && methods?.passwordRecoveryUrl && <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto p-0"
      disabled={busy}
      onClick={() => void openExternalUrl(methods.passwordRecoveryUrl ?? '')}
    >{t('platformAccount.forgotPassword')}</Button>}
    {methods?.browserLogin && <Button className="w-full" variant="outline" disabled={busy} onClick={() => void browserLogin()}>{t('platformAccount.browserSignIn')}</Button>}
    <p className={`min-h-5 ${error || recovery.status === 'unavailable' ? 'text-[var(--status-error-text)]' : SETTINGS_HELPER_CLASS}`} role={error || recovery.status === 'unavailable' ? 'alert' : 'status'}>
      {error ? error === 'platformAccount.error.rateLimited' && retryAt !== null ? <RateLimitNotice key={retryAt} retryAt={retryAt} /> : t(error) : recovery.status === 'unavailable' ? t('platformAccount.error.recoveryStorage') : busy || !methods ? t('platformAccount.loading') : message ? t(message) : null}
    </p>
  </div>;
};
