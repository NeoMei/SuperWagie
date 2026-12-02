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
import { evaluatePasswordPolicy, type PasswordRuleId, type PlatformPasswordPolicy } from '@/lib/passwordPolicy';
import {
  authorizePlatformAccount,
  completePlatformAccountMfa,
  loginPlatformAccount,
  passwordLoginPlatformAccount,
  readPlatformAuthMethods,
  readPlatformLoginUsername,
  registerPlatformAccount,
  resendPlatformVerificationCode,
  sendPlatformVerificationCode,
  verifyPlatformVerificationCode,
  PlatformAccountError,
  type PlatformAuthMethods,
  type PlatformIdentifierType,
  type PlatformIdentitySession,
  type PlatformNativeAuthorization,
  type PlatformNativeMfa,
  type PlatformNativeVerification,
  type PlatformPasswordIssue,
} from '@/lib/platformAccount';
import { DeviceAccountAuth } from './DeviceAccountAuth';
import { platformAccountErrorKey } from './platformAccountErrors';

const recoverySchema = z.object({
  idempotencyKey: z.string().uuid(), username: z.string().min(1), email: z.string().optional(), displayName: z.string().optional(),
}).strict();
type RegistrationRecovery = z.infer<typeof recoverySchema>;
type RecoveryState = { status: 'ready'; pending: RegistrationRecovery | null } | { status: 'unavailable' };
const storageKey = (runtimeKey: string) => `superwagie.unihub.registration.v1:${encodeURIComponent(runtimeKey)}`;
const registrationDisplayName = (value: string) => Array.from(value).slice(0, 80).join('');
const legacyRegistrationPasswordIssues = (value: string): PlatformPasswordIssue[] => {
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
  sequential_character: 'platformAccount.passwordIssue.sequentialCharacter',
  pwned: 'platformAccount.passwordIssue.pwned',
  contains_user_info: 'platformAccount.passwordIssue.containsUserInfo',
  restricted_word: 'platformAccount.passwordIssue.restrictedWord',
} satisfies Record<PlatformPasswordIssue, I18nKey>;
const identifierLabels = {
  email: 'platformAccount.identifier.email',
  username: 'platformAccount.identifier.username',
  phone: 'platformAccount.identifier.phone',
} satisfies Record<PlatformIdentifierType, I18nKey>;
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

const ResendCodeButton: React.FC<{
  resendAt: number | null;
  disabled: boolean;
  onResend: () => void;
}> = ({ resendAt, disabled, onResend }) => {
  const { t } = useI18n();
  const active = resendAt !== null && resendAt > Date.now();
  const now = useDurationTickerNow(active);
  const seconds = resendAt !== null ? Math.max(0, Math.ceil((resendAt - now) / 1000)) : 0;
  return (
    <Button type="button" variant="outline" className="w-full" disabled={disabled || seconds > 0} onClick={onResend}>
      {seconds > 0 ? t('platformAccount.resendCodeWait', { seconds }) : t('platformAccount.resendCode')}
    </Button>
  );
};

const PasswordPolicyChecklist: React.FC<{
  password: string;
  policy: PlatformPasswordPolicy;
  identifier?: string;
}> = ({ password, policy, identifier }) => {
  const { t } = useI18n();
  const { rules } = evaluatePasswordPolicy(password, policy, identifier);
  const ruleLabel = (id: PasswordRuleId): string => {
    switch (id) {
      case 'length': return t('platformAccount.passwordRules.length', { min: policy.minLength, max: policy.maxLength });
      case 'ascii': return t('platformAccount.passwordRules.ascii');
      case 'charTypes': return t('platformAccount.passwordRules.charTypes', { count: policy.characterTypesMin });
      case 'sequence': return t('platformAccount.passwordRules.sequence');
      case 'userInfo': return t('platformAccount.passwordRules.userInfo');
      case 'pwned': return t('platformAccount.passwordRules.pwned');
    }
  };
  const stateClasses = (state: 'idle' | 'pass' | 'fail' | 'info'): string => {
    switch (state) {
      case 'pass': return 'text-emerald-700 dark:text-emerald-400';
      case 'fail': return 'text-[var(--status-error-text)]';
      default: return 'text-muted-foreground';
    }
  };
  const marker = (state: 'idle' | 'pass' | 'fail' | 'info'): string => {
    switch (state) {
      case 'pass': return '✓';
      case 'fail': return '✕';
      case 'info': return '·';
      default: return '○';
    }
  };
  return (
    <div id="unihub-password-rules" className="mt-2 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs">
      <p className="mb-1.5 font-medium text-foreground">{t('platformAccount.passwordRules.title')}</p>
      <ul className="space-y-1">
        {rules.map((rule) => (
          <li key={rule.id} data-rule={rule.id} data-state={rule.state} className={`flex items-start gap-1.5 ${stateClasses(rule.state)}`}>
            <span aria-hidden="true" className="inline-block w-3.5 shrink-0 text-center font-semibold">{marker(rule.state)}</span>
            <span>{ruleLabel(rule.id)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export const PlatformAccountAuth: React.FC<{ onSignedIn: (state: PlatformIdentitySession) => void }> = ({ onSignedIn }) => {
  const { t } = useI18n();
  const runtimeKey = getRuntimeKey();
  const [recovery, setRecovery] = React.useState(() => readRecovery(runtimeKey));
  const pending = recovery.status === 'ready' ? recovery.pending : null;
  const [mode, setMode] = React.useState<'login' | 'register'>(pending ? 'register' : 'login');
  const [methods, setMethods] = React.useState<PlatformAuthMethods | null>(null);
  const [username, setUsername] = React.useState(() => pending?.username ?? readPlatformLoginUsername(runtimeKey));
  const [loginIdentifierType, setLoginIdentifierType] = React.useState<PlatformIdentifierType>('username');
  const [loginAuthMode, setLoginAuthMode] = React.useState<'password' | 'code'>('password');
  const [registerIdentifierType, setRegisterIdentifierType] = React.useState<PlatformIdentifierType>('username');
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [passwordVisible, setPasswordVisible] = React.useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = React.useState(false);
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
  const [nativeVerification, setNativeVerification] = React.useState<PlatformNativeVerification | null>(null);
  const [verificationCode, setVerificationCode] = React.useState('');
  const [verificationCodeVerified, setVerificationCodeVerified] = React.useState(false);
  const [verificationResendAt, setVerificationResendAt] = React.useState<number | null>(null);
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
    void readPlatformAuthMethods().then((value) => {
      if (requestGeneration.current !== version || runtimeKey !== getRuntimeKey()) return;
      setMethods(value);
      if (!value.passwordLogin && value.registration) setMode('register');
      if (value.signInMethods?.length) {
        const saved = readPlatformLoginUsername(runtimeKey);
        const preferred = saved.includes('@') && value.signInMethods.some((m) => m.identifier === 'email')
          ? 'email'
          : (saved && !saved.includes('@') && value.signInMethods.some((m) => m.identifier === 'username'))
            ? 'username'
            : value.signInMethods[0].identifier;
        setLoginIdentifierType(preferred);
        const method = value.signInMethods.find((m) => m.identifier === preferred) ?? value.signInMethods[0];
        setLoginAuthMode(method.password ? 'password' : 'code');
      }
      if (value.signUp?.identifiers.length) {
        setRegisterIdentifierType(value.signUp.identifiers[0]);
      }
    }).catch((cause) => {
      if (requestGeneration.current === version && runtimeKey === getRuntimeKey()) {
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.methods'));
      }
    });
    return () => { ++requestGeneration.current; };
  }, [runtimeKey]);

  const signInMethods = React.useMemo(() => {
    if (methods?.signInMethods?.length) return methods.signInMethods;
    return [{ identifier: 'username' as const, password: Boolean(methods?.passwordLogin), verificationCode: false }];
  }, [methods]);

  const activeSignInMethod = signInMethods.find((m) => m.identifier === loginIdentifierType) ?? signInMethods[0];
  const signUpConfig = methods?.signUp ?? null;
  const activePasswordPolicy = methods?.passwordPolicy ?? null;
  const useRegisterCodeFlow = mode === 'register'
    && Boolean(signUpConfig?.verify)
    && (registerIdentifierType === 'email' || registerIdentifierType === 'phone');
  const useLoginCodeFlow = mode === 'login'
    && loginAuthMode === 'code'
    && Boolean(activeSignInMethod?.verificationCode)
    && (activeSignInMethod.identifier === 'email' || activeSignInMethod.identifier === 'phone');
  const canSwitchLoginAuthMode = mode === 'login'
    && Boolean(activeSignInMethod?.password && activeSignInMethod?.verificationCode)
    && (activeSignInMethod.identifier === 'email' || activeSignInMethod.identifier === 'phone');

  const handleNativeAuthResult = (state: Awaited<ReturnType<typeof passwordLoginPlatformAccount>>, identifier?: string) => {
    if (state.status === 'account_required') {
      setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false);
      setNativeMfa(null); setNativeCode('');
      setNativeAuthorization(state); setNativeAccountId(state.accounts[0].id);
      return;
    }
    if (state.status === 'mfa_required') {
      setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false);
      setNativeAuthorization(null);
      setNativeMfa(state); setNativeFactor(state.factors[0]);
      return;
    }
    if (state.status === 'signed-in' && pending?.username && pending.username === identifier) clearRecovery();
    setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false);
    setNativeAuthorization(null); setNativeMfa(null);
    onSignedIn(state);
  };

  const resetTransient = () => {
    setPassword(''); setConfirmPassword(''); setPasswordVisible(false); setConfirmPasswordVisible(false);
    setPasswordIssues([]); setPasswordRequired(false);
    setError(null); setRetryAt(null); setMessage(null);
    setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false); setVerificationResendAt(null);
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (submissionActive.current) return;

    if (useRegisterCodeFlow || useLoginCodeFlow) {
      const targetType = (useRegisterCodeFlow ? registerIdentifierType : activeSignInMethod.identifier) as 'email' | 'phone';
      const targetIdentifier = username.trim();
      if (!targetIdentifier) return;
      submissionActive.current = true;
      setError(null); setRetryAt(null); setMessage(null); setPasswordIssues([]);
      const version = ++generation.current;
      setBusy(true);
      try {
        const challenge = await sendPlatformVerificationCode({
          intent: mode,
          identifierType: targetType,
          identifier: targetIdentifier,
        });
        if (!current(version)) return;
        setNativeVerification(challenge);
        setVerificationCode('');
        setVerificationCodeVerified(false);
        setPassword('');
        setConfirmPassword('');
        setVerificationResendAt(Date.now() + challenge.resendAfter * 1000);
      } catch (cause) {
        if (!current(version)) return;
        if (cause instanceof PlatformAccountError && cause.code === 'rate_limited' && cause.retryAfter !== undefined) {
          setRetryAt(Date.now() + cause.retryAfter * 1000);
        }
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login'));
      } finally {
        submissionActive.current = false;
        if (current(version)) setBusy(false);
      }
      return;
    }

    if (mode === 'register' && (!pending || passwordRequired)) {
      if (activePasswordPolicy) {
        const evaluated = evaluatePasswordPolicy(password, activePasswordPolicy, username.trim());
        if (!evaluated.valid) return;
        if (confirmPassword && confirmPassword !== password) return;
      } else {
        const issues = legacyRegistrationPasswordIssues(password);
        setPasswordIssues(issues);
        if (issues.length) return;
      }
    }
    submissionActive.current = true;
    const submittedPassword = password;
    setNativeAuthorization(null); setNativeMfa(null); setNativeCode('');
    setPassword(''); setConfirmPassword(''); setPasswordVisible(false); setConfirmPasswordVisible(false);
    setPasswordIssues([]); setError(null); setRetryAt(null); setMessage(null);
    const version = ++generation.current;
    setBusy(true);
    try {
      if (mode === 'login') {
        const trimmed = username.trim();
        const payload = methods?.signInMethods?.length
          ? { identifierType: activeSignInMethod.identifier, identifier: trimmed, password: submittedPassword }
          : { username: trimmed, password: submittedPassword };
        const state = await passwordLoginPlatformAccount(payload);
        if (!current(version)) return;
        handleNativeAuthResult(state, trimmed);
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

  const submitVerificationCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!nativeVerification || submissionActive.current) return;
    if (!verificationCodeVerified && !verificationCode.trim()) return;
    if (nativeVerification.requirePassword) {
      if (activePasswordPolicy && !evaluatePasswordPolicy(password, activePasswordPolicy, nativeVerification.identifier).valid) return;
      if (confirmPassword !== password) return;
    }
    submissionActive.current = true;
    const submittedPassword = password;
    setError(null); setRetryAt(null); setMessage(null); setPasswordIssues([]);
    const version = ++generation.current;
    setBusy(true);
    try {
      const state = await verifyPlatformVerificationCode({
        verificationId: nativeVerification.verificationId,
        code: verificationCodeVerified ? undefined : verificationCode.trim(),
        password: nativeVerification.requirePassword ? submittedPassword : undefined,
        identifier: nativeVerification.identifier,
      });
      if (!current(version)) return;
      setPassword(''); setConfirmPassword('');
      handleNativeAuthResult(state, nativeVerification.identifier);
    } catch (cause) {
      if (!current(version)) return;
      if (cause instanceof PlatformAccountError && cause.code === 'rate_limited' && cause.retryAfter !== undefined) {
        setRetryAt(Date.now() + cause.retryAfter * 1000);
      }
      if (cause instanceof PlatformAccountError && cause.code === 'platform_login_expired') {
        setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false);
      }
      if (cause instanceof PlatformAccountError && cause.code === 'invalid_password') {
        if (cause.codeVerified) {
          setVerificationCodeVerified(true);
          setVerificationCode('');
        }
        if (cause.passwordIssues.length) {
          setPasswordIssues(cause.passwordIssues);
        } else {
          setError('platformAccount.error.registrationPassword');
        }
      } else {
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login'));
      }
    } finally {
      submissionActive.current = false;
      if (current(version)) setBusy(false);
    }
  };

  const resendVerification = async () => {
    if (!nativeVerification || verificationCodeVerified || submissionActive.current) return;
    submissionActive.current = true;
    setError(null); setRetryAt(null); setMessage(null);
    const version = ++generation.current;
    setBusy(true);
    try {
      const challenge = await resendPlatformVerificationCode({ verificationId: nativeVerification.verificationId });
      if (!current(version)) return;
      setNativeVerification(challenge);
      setVerificationResendAt(Date.now() + challenge.resendAfter * 1000);
    } catch (cause) {
      if (!current(version)) return;
      if (cause instanceof PlatformAccountError && cause.code === 'rate_limited' && cause.retryAfter !== undefined) {
        setRetryAt(Date.now() + cause.retryAfter * 1000);
        setVerificationResendAt(Date.now() + cause.retryAfter * 1000);
      }
      if (cause instanceof PlatformAccountError && cause.code === 'platform_login_expired') {
        setNativeVerification(null); setVerificationCode(''); setVerificationCodeVerified(false);
      }
      setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.login'));
    } finally {
      submissionActive.current = false;
      if (current(version)) setBusy(false);
    }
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
      handleNativeAuthResult(state);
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
      handleNativeAuthResult(state);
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

  if (nativeVerification) {
    const policy = activePasswordPolicy;
    const passwordCheck = policy ? evaluatePasswordPolicy(password, policy, nativeVerification.identifier) : null;
    const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== password;
    const confirmMatches = confirmPassword.length > 0 && confirmPassword === password;
    const canSubmitVerification = !busy
      && (verificationCodeVerified || verificationCode.trim().length > 0)
      && (!nativeVerification.requirePassword || (password.length > 0 && confirmPassword === password && (passwordCheck ? passwordCheck.valid : true)));
    return <div className="w-full max-w-[24rem] space-y-4 text-start">
      <p className="rounded-md bg-muted/50 px-3 py-2 text-sm text-foreground" role="status">
        {t(verificationCodeVerified ? 'platformAccount.verificationCodeVerified' : 'platformAccount.verificationCodeSent', { target: nativeVerification.identifier })}
      </p>
      <form onSubmit={(event) => void submitVerificationCode(event)} className="space-y-4">
        {!verificationCodeVerified && (
          <SettingsStackedField label={<label htmlFor="unihub-verify-code">{t('platformAccount.verificationCode')}</label>}>
            <Input
              id="unihub-verify-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={verificationCode}
              onChange={(event) => { setVerificationCode(event.target.value); setError(null); }}
              disabled={busy}
              required
              maxLength={32}
            />
          </SettingsStackedField>
        )}
        {nativeVerification.requirePassword && <>
          <SettingsStackedField label={<label htmlFor="unihub-password">{t('platformAccount.password')}</label>} controlClassName="flex-col items-stretch">
            <div className="relative w-full">
              <Input
                id="unihub-password"
                type={passwordVisible ? 'text' : 'password'}
                className="pe-10"
                autoComplete="new-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setPasswordIssues([]);
                  setError((currentError) => currentError === 'platformAccount.error.rateLimited' ? currentError : null);
                }}
                aria-invalid={password.length > 0 && (passwordIssues.length > 0 || (passwordCheck !== null && !passwordCheck.valid))}
                aria-describedby={policy ? 'unihub-password-rules unihub-password-feedback' : 'unihub-password-feedback'}
                disabled={busy}
                required
                minLength={policy?.minLength ?? 8}
                maxLength={policy?.maxLength ?? 256}
              />
              <Button type="button" variant="ghost" size="icon" className="absolute inset-e-0 top-0 h-full text-muted-foreground" aria-label={t(passwordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setPasswordVisible((visible) => !visible)}>
                <Icon name={passwordVisible ? 'eye-off' : 'eye'} className="size-4" />
              </Button>
            </div>
            {policy && <PasswordPolicyChecklist password={password} policy={policy} identifier={nativeVerification.identifier} />}
            <p id="unihub-password-feedback" className="min-h-5 text-sm text-[var(--status-error-text)]" role="status">
              {passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : null}
            </p>
          </SettingsStackedField>
          <SettingsStackedField label={<label htmlFor="unihub-confirm-password">{t('platformAccount.confirmPassword')}</label>} controlClassName="flex-col items-stretch">
            <div className="relative w-full">
              <Input
                id="unihub-confirm-password"
                type={confirmPasswordVisible ? 'text' : 'password'}
                className="pe-10"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                aria-invalid={confirmMismatch}
                disabled={busy}
                required
                minLength={policy?.minLength ?? 8}
                maxLength={policy?.maxLength ?? 256}
              />
              <Button type="button" variant="ghost" size="icon" className="absolute inset-e-0 top-0 h-full text-muted-foreground" aria-label={t(confirmPasswordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setConfirmPasswordVisible((visible) => !visible)}>
                <Icon name={confirmPasswordVisible ? 'eye-off' : 'eye'} className="size-4" />
              </Button>
            </div>
            <p className={`min-h-5 text-xs ${confirmMismatch ? 'text-[var(--status-error-text)]' : confirmMatches ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`} aria-live="polite">
              {confirmMismatch ? t('platformAccount.passwordMatch.mismatch') : confirmMatches ? t('platformAccount.passwordMatch.ok') : null}
            </p>
          </SettingsStackedField>
        </>}
        <Button type="submit" className="w-full" disabled={!canSubmitVerification}>
          {t(nativeVerification.intent === 'register' ? 'platformAccount.completeRegistration' : 'platformAccount.verifyAndSignIn')}
        </Button>
      </form>
      {!verificationCodeVerified && (
        <ResendCodeButton resendAt={verificationResendAt} disabled={busy} onResend={() => void resendVerification()} />
      )}
      <Button type="button" variant="link" size="sm" className="h-auto p-0" disabled={busy} onClick={() => resetTransient()}>
        {t('platformAccount.changeAccount')}
      </Button>
      <p className={`min-h-5 ${error ? 'text-[var(--status-error-text)]' : SETTINGS_HELPER_CLASS}`} role={error ? 'alert' : 'status'}>
        {error ? error === 'platformAccount.error.rateLimited' && retryAt !== null ? <RateLimitNotice key={retryAt} retryAt={retryAt} /> : t(error) : busy ? t('platformAccount.loading') : null}
      </p>
    </div>;
  }

  const passwordForm = methods && (mode === 'login' ? methods.passwordLogin : methods.registration);
  const currentIdentifierType: PlatformIdentifierType = mode === 'login' ? activeSignInMethod.identifier : registerIdentifierType;
  const identifierFieldLabel = currentIdentifierType === 'email'
    ? t('platformAccount.emailRequired')
    : currentIdentifierType === 'phone'
      ? t('platformAccount.phoneRequired')
      : t('platformAccount.username');
  const identifierPlaceholder = currentIdentifierType === 'email'
    ? t('platformAccount.emailPlaceholder')
    : currentIdentifierType === 'phone'
      ? t('platformAccount.phonePlaceholder')
      : undefined;
  const identifierDescription = mode === 'register'
    ? (currentIdentifierType === 'email'
      ? t('platformAccount.emailHint')
      : currentIdentifierType === 'username'
        ? t('platformAccount.usernameHint')
        : undefined)
    : undefined;
  const isCodeEntryStep = useRegisterCodeFlow || useLoginCodeFlow;
  const registerPasswordCheck = mode === 'register' && !isCodeEntryStep && activePasswordPolicy
    ? evaluatePasswordPolicy(password, activePasswordPolicy, username.trim())
    : null;
  const registerConfirmMismatch = mode === 'register' && !isCodeEntryStep && Boolean(activePasswordPolicy) && confirmPassword.length > 0 && confirmPassword !== password;
  const registerConfirmMatch = mode === 'register' && !isCodeEntryStep && Boolean(activePasswordPolicy) && confirmPassword.length > 0 && confirmPassword === password;
  const availableRegisterIdentifiers = signUpConfig?.identifiers ?? [];

  return <div className="w-full max-w-[24rem] space-y-4 text-start">
    {methods?.passwordLogin && methods.registration && <div className="flex justify-center"><SettingsChipGroup value={mode} onChange={(value) => { setMode(value); resetTransient(); }} aria-label={t('platformAccount.authMode')} options={[
      { value: 'login', label: t('platformAccount.signIn'), disabled: busy }, { value: 'register', label: t('platformAccount.register'), disabled: busy },
    ]} /></div>}
    {mode === 'login' && signInMethods.length > 1 && <div className="flex justify-center"><SettingsChipGroup value={activeSignInMethod.identifier} onChange={(value) => {
      const next = signInMethods.find((m) => m.identifier === value);
      setLoginIdentifierType(value);
      setLoginAuthMode(next?.password ? 'password' : 'code');
      setError(null); setRetryAt(null); setMessage(null); setPassword('');
    }} aria-label={t('platformAccount.identifierMethod')} options={signInMethods.map((method) => ({
      value: method.identifier, label: t(identifierLabels[method.identifier]), disabled: busy,
    }))} /></div>}
    {mode === 'register' && availableRegisterIdentifiers.length > 1 && <div className="flex justify-center"><SettingsChipGroup value={registerIdentifierType} onChange={(value) => {
      setRegisterIdentifierType(value);
      resetTransient();
    }} aria-label={t('platformAccount.identifierMethod')} options={availableRegisterIdentifiers.map((id) => ({
      value: id, label: t(identifierLabels[id]), disabled: busy,
    }))} /></div>}
    {passwordForm && <form onSubmit={(event) => void submit(event)} className="space-y-4">
      <SettingsStackedField label={<label htmlFor="unihub-username">{identifierFieldLabel}</label>} description={identifierDescription}>
        <Input
          id="unihub-username"
          type={currentIdentifierType === 'email' ? 'email' : currentIdentifierType === 'phone' ? 'tel' : 'text'}
          placeholder={identifierPlaceholder}
          autoComplete={currentIdentifierType === 'email' ? 'email' : currentIdentifierType === 'phone' ? 'tel' : 'username'}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          disabled={busy || (mode === 'register' && !useRegisterCodeFlow && !!pending)}
          required
          minLength={mode === 'register' && currentIdentifierType === 'username' ? 2 : undefined}
          maxLength={currentIdentifierType === 'username' ? 64 : 254}
          pattern={mode === 'register' && currentIdentifierType === 'username' ? '[a-z][a-z0-9_\\-]{1,63}' : undefined}
        />
      </SettingsStackedField>
      {mode === 'register' && !useRegisterCodeFlow && currentIdentifierType === 'username' && <>
        <SettingsStackedField label={<label htmlFor="unihub-display-name">{t('platformAccount.displayName')}</label>}>
          <Input id="unihub-display-name" autoComplete="nickname" value={displayName} onChange={(event) => setDisplayName(registrationDisplayName(event.target.value))} disabled={busy || !!pending} maxLength={160} />
        </SettingsStackedField>
        <SettingsStackedField label={<label htmlFor="unihub-email">{t('platformAccount.email')}</label>}>
          <Input id="unihub-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy || !!pending} maxLength={254} />
        </SettingsStackedField>
      </>}
      {!isCodeEntryStep && <SettingsStackedField label={<label htmlFor="unihub-password">{t('platformAccount.password')}</label>} description={mode === 'register' && !activePasswordPolicy ? t('platformAccount.passwordHint') : undefined} controlClassName="flex-col items-stretch">
        <div className="relative w-full">
          <Input
            id="unihub-password"
            type={passwordVisible ? 'text' : 'password'}
            className="pe-10"
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (mode === 'register') {
                setPasswordIssues(activePasswordPolicy ? [] : legacyRegistrationPasswordIssues(event.target.value));
                setError((currentError) => currentError === 'platformAccount.error.rateLimited' ? currentError : null);
              }
            }}
            aria-invalid={mode === 'register' && (passwordIssues.length > 0 || (password.length > 0 && registerPasswordCheck !== null && !registerPasswordCheck.valid))}
            aria-describedby={mode === 'register' ? (activePasswordPolicy ? 'unihub-password-rules unihub-password-feedback' : 'unihub-password-feedback') : undefined}
            disabled={busy || (mode === 'register' && !!pending && !passwordRequired)}
            required={mode === 'login' || !pending || passwordRequired}
            minLength={mode === 'register' ? (activePasswordPolicy?.minLength ?? 8) : undefined}
            maxLength={mode === 'register' ? (activePasswordPolicy?.maxLength ?? 128) : 512}
          />
          <Button type="button" variant="ghost" size="icon" className="absolute inset-e-0 top-0 h-full text-muted-foreground" aria-label={t(passwordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy || (mode === 'register' && !!pending && !passwordRequired)} onClick={() => setPasswordVisible((visible) => !visible)}>
            <Icon name={passwordVisible ? 'eye-off' : 'eye'} className="size-4" />
          </Button>
        </div>
        {mode === 'register' && activePasswordPolicy && <PasswordPolicyChecklist password={password} policy={activePasswordPolicy} identifier={username.trim()} />}
        {mode === 'register' && <p id="unihub-password-feedback" className="min-h-5 truncate text-sm text-[var(--status-error-text)]" title={passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : undefined} role="status">{passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : null}</p>}
      </SettingsStackedField>}
      {mode === 'register' && !isCodeEntryStep && activePasswordPolicy && (!pending || passwordRequired) && (
        <SettingsStackedField label={<label htmlFor="unihub-confirm-password">{t('platformAccount.confirmPassword')}</label>} controlClassName="flex-col items-stretch">
          <div className="relative w-full">
            <Input
              id="unihub-confirm-password"
              type={confirmPasswordVisible ? 'text' : 'password'}
              className="pe-10"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              aria-invalid={registerConfirmMismatch}
              disabled={busy}
              required
              minLength={activePasswordPolicy.minLength}
              maxLength={activePasswordPolicy.maxLength}
            />
            <Button type="button" variant="ghost" size="icon" className="absolute inset-e-0 top-0 h-full text-muted-foreground" aria-label={t(confirmPasswordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setConfirmPasswordVisible((visible) => !visible)}>
              <Icon name={confirmPasswordVisible ? 'eye-off' : 'eye'} className="size-4" />
            </Button>
          </div>
          <p className={`min-h-5 text-xs ${registerConfirmMismatch ? 'text-[var(--status-error-text)]' : registerConfirmMatch ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`} aria-live="polite">
            {registerConfirmMismatch ? t('platformAccount.passwordMatch.mismatch') : registerConfirmMatch ? t('platformAccount.passwordMatch.ok') : null}
          </p>
        </SettingsStackedField>
      )}
      {mode === 'register' && !useRegisterCodeFlow && pending && !busy && <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.registrationUnknown')}</p>}
      <Button
        type="submit"
        className="w-full"
        disabled={
          busy
          || (mode === 'register' && !useRegisterCodeFlow && recovery.status !== 'ready')
          || (mode === 'register' && !isCodeEntryStep && Boolean(activePasswordPolicy) && (!pending || passwordRequired) && (Boolean(registerPasswordCheck && !registerPasswordCheck.valid) || confirmPassword !== password))
        }
      >
        {t(
          isCodeEntryStep
            ? 'platformAccount.sendCode'
            : mode === 'login'
              ? 'platformAccount.signIn'
              : pending && !passwordRequired
                ? 'platformAccount.checkRegistration'
                : 'platformAccount.register',
        )}
      </Button>
    </form>}
    {mode === 'login' && (canSwitchLoginAuthMode || methods?.passwordRecoveryUrl) && (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canSwitchLoginAuthMode && (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            disabled={busy}
            onClick={() => {
              setLoginAuthMode((prev) => prev === 'password' ? 'code' : 'password');
              setPassword(''); setError(null); setRetryAt(null); setMessage(null);
            }}
          >
            {t(loginAuthMode === 'code' ? 'platformAccount.switchToPasswordLogin' : 'platformAccount.switchToCodeLogin')}
          </Button>
        )}
        {methods?.passwordRecoveryUrl && <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          disabled={busy}
          onClick={() => void openExternalUrl(methods.passwordRecoveryUrl ?? '')}
        >{t('platformAccount.forgotPassword')}</Button>}
      </div>
    )}
    {methods?.browserLogin && <Button className="w-full" variant="outline" disabled={busy} onClick={() => void browserLogin()}>{t('platformAccount.browserSignIn')}</Button>}
    <p className={`min-h-5 ${error || recovery.status === 'unavailable' ? 'text-[var(--status-error-text)]' : SETTINGS_HELPER_CLASS}`} role={error || recovery.status === 'unavailable' ? 'alert' : 'status'}>
      {error ? error === 'platformAccount.error.rateLimited' && retryAt !== null ? <RateLimitNotice key={retryAt} retryAt={retryAt} /> : t(error) : recovery.status === 'unavailable' ? t('platformAccount.error.recoveryStorage') : busy || !methods ? t('platformAccount.loading') : message ? t(message) : null}
    </p>
  </div>;
};
