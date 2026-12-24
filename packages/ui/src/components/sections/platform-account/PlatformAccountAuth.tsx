import React from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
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
  matchesVerificationIdentifier,
  passwordLoginPlatformAccount,
  readPlatformAuthMethods,
  readPlatformLoginUsername,
  readPlatformRememberedAccount,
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
import { OtpCodeInput } from './AuthUxHelpers';
import { accountMonogram, computePasswordStrength, resolveWebmailShortcut } from './authUxUtils';

const recoverySchema = z.object({
  idempotencyKey: z.string().uuid(), username: z.string().min(1), email: z.string().optional(), displayName: z.string().optional(), referralCode: z.string().optional(),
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
const isPhoneLikeIdentifier = (value: string): boolean => {
  const digits = value.trim().replace(/[\s\-()+]+/g, '');
  return /^\d{7,15}$/.test(digits);
};
const formatVerificationTarget = (identifierType: 'email' | 'phone', identifier: string): string => {
  if (identifierType !== 'phone') return identifier;
  const digits = identifier.trim().replace(/[\s\-()+]+/g, '');
  if (/^861[3-9]\d{9}$/.test(digits)) return `+86 ${digits.slice(2)}`;
  if (/^\d{7,15}$/.test(digits) && !identifier.startsWith('+')) return `+${digits}`;
  return identifier;
};
const identifierLabels = {
  email: 'platformAccount.identifier.email',
  username: 'platformAccount.identifier.username',
  phone: 'platformAccount.identifier.phone',
} satisfies Record<PlatformIdentifierType, I18nKey>;
const identifierIcons: Record<PlatformIdentifierType, IconName> = {
  email: 'mail',
  phone: 'smartphone',
  username: 'user',
};
const readRecovery = (runtimeKey: string): RecoveryState => {
  try {
    const stored = localStorage.getItem(storageKey(runtimeKey));
    return { status: 'ready', pending: stored ? recoverySchema.parse(JSON.parse(stored)) : null };
  } catch { return { status: 'unavailable' }; }
};
const definitiveRegistrationError = (error: PlatformAccountError) => ['invalid_request', 'platform_request_invalid', 'registration_conflict', 'invalid_password', 'invalid_referral_code', 'forbidden', 'rate_limited', 'interaction_required', 'platform_headless_unconfigured', 'client_not_enabled'].includes(error.code);

const resolveActiveSignInMethods = (methods: PlatformAuthMethods | null) => {
  if (methods?.signInMethods?.length) {
    const signUpIds = methods.signUp?.identifiers ?? [];
    const hasNonUsername = methods.signInMethods.some((m) => m.identifier !== 'username');
    const filtered = !signUpIds.includes('username') && hasNonUsername
      ? methods.signInMethods.filter((m) => m.identifier !== 'username')
      : methods.signInMethods;
    if (filtered.length) return filtered;
  }
  return [{ identifier: 'username' as const, password: Boolean(methods?.passwordLogin), verificationCode: false }];
};

const isSendableIdentifier = (type: PlatformIdentifierType, value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (type === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
  if (type === 'phone') {
    const digits = trimmed.replace(/[\s\-()]+/g, '').replace(/^\+/, '');
    return /^\d{7,15}$/.test(digits);
  }
  return true;
};

const AUTH_INPUT_CLASS = 'h-11 rounded-xl border border-border/85 bg-background px-3.5 text-sm shadow-none transition-colors hover:border-border focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/15 dark:bg-surface-elevated/90';
const AUTH_PRIMARY_BTN_CLASS = 'h-11 w-full rounded-xl border-0 bg-primary text-sm font-medium text-primary-foreground shadow-sm transition-all hover:bg-primary hover:opacity-90 active:scale-[0.99] disabled:opacity-45 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary';

const RateLimitNotice: React.FC<{ retryAt: number }> = ({ retryAt }) => {
  const { t } = useI18n();
  const now = useDurationTickerNow(retryAt > Date.now());
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  return <span role="timer" aria-live="off">{seconds > 0
    ? t('platformAccount.error.rateLimitedWait', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
    : t('platformAccount.error.rateLimitedReady')}</span>;
};

const InlineSendCodeAction: React.FC<{
  resendAt: number | null;
  disabled: boolean;
  sent?: boolean;
  onSend: () => void;
}> = ({ resendAt, disabled, sent = false, onSend }) => {
  const { t } = useI18n();
  const active = resendAt !== null && resendAt > Date.now();
  const now = useDurationTickerNow(active);
  const seconds = resendAt !== null ? Math.max(0, Math.ceil((resendAt - now) / 1000)) : 0;
  const isDisabled = disabled || seconds > 0;
  return (
    <button
      type="button"
      disabled={isDisabled}
      onClick={onSend}
      className={`text-xs font-medium transition-opacity ${
        isDisabled
          ? 'cursor-not-allowed text-muted-foreground/70'
          : 'text-[var(--primary-text)] hover:underline'
      }`}
    >
      {seconds > 0
        ? t('platformAccount.resendShort', { seconds })
        : t(sent ? 'platformAccount.resendCode' : 'platformAccount.sendCodeShort')}
    </button>
  );
};

const RegisterStepIndicator: React.FC<{ step: 1 | 2 }> = ({ step }) => {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-2 text-xs">
      <span className={`inline-flex items-center gap-1.5 ${step === 1 ? 'font-medium text-foreground' : 'text-emerald-700 dark:text-emerald-400'}`}>
        <span className={`flex size-4 items-center justify-center rounded-full text-[10px] font-semibold ${
          step === 1 ? 'bg-primary text-primary-foreground' : 'bg-emerald-600 text-white dark:bg-emerald-500'
        }`}>
          {step === 1 ? '1' : '✓'}
        </span>
        <span>{t('platformAccount.registerStep.verify')}</span>
      </span>
      <span className="h-px w-6 bg-border" aria-hidden="true" />
      <span className={`inline-flex items-center gap-1.5 ${step === 2 ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
        <span className={`flex size-4 items-center justify-center rounded-full text-[10px] font-semibold ${
          step === 2 ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
        }`}>
          2
        </span>
        <span>{t('platformAccount.registerStep.password')}</span>
      </span>
    </div>
  );
};

const PasswordPolicyChecklist: React.FC<{
  password: string;
  policy: PlatformPasswordPolicy;
  identifier?: string;
}> = ({ password, policy, identifier }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = React.useState(false);
  const { valid, rules } = evaluatePasswordPolicy(password, policy, identifier);
  const strength = computePasswordStrength(password, valid);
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
  const ruleIcon = (state: 'idle' | 'pass' | 'fail' | 'info'): IconName => {
    switch (state) {
      case 'pass': return 'checkbox-circle';
      case 'fail': return 'close-circle';
      case 'info': return 'information';
      default: return 'checkbox-blank-circle';
    }
  };
  const strengthLabel = strength === 3
    ? t('platformAccount.passwordStrength.strong')
    : strength === 2
      ? t('platformAccount.passwordStrength.medium')
      : t('platformAccount.passwordStrength.weak');
  const strengthColor = (barIndex: number) => {
    if (barIndex > strength) return 'bg-border/60';
    if (strength === 3) return 'bg-emerald-500';
    if (strength === 2) return 'bg-amber-500';
    return 'bg-rose-500';
  };
  const showFullList = (password.length > 0 && !valid) || expanded;

  return (
    <div id="unihub-password-rules" className="mt-2 space-y-2 text-xs">
      {password.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="grid flex-1 grid-cols-3 gap-1.5" aria-hidden="true">
            {[1, 2, 3].map((idx) => (
              <span key={idx} className={`h-1 rounded-full transition-colors ${strengthColor(idx)}`} />
            ))}
          </div>
          <span className={`shrink-0 text-[11px] font-medium ${
            strength === 3 ? 'text-emerald-700 dark:text-emerald-400' : strength === 2 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--status-error-text)]'
          }`}>
            {strengthLabel}
          </span>
        </div>
      )}
      {password.length > 0 && valid && !expanded ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Icon name="checkbox-circle" className="size-3.5 shrink-0" />
            <span>{t('platformAccount.passwordRules.allPassed')}</span>
          </span>
          <button type="button" className="text-[11px] opacity-80 hover:underline" onClick={() => setExpanded(true)}>
            {t('platformAccount.passwordRules.showDetails')}
          </button>
        </div>
      ) : !showFullList ? (
        <div className="flex items-center justify-between gap-2 text-muted-foreground">
          <span>{t('platformAccount.passwordRules.length', { min: policy.minLength, max: policy.maxLength })}</span>
          <button type="button" className="shrink-0 text-[11px] text-[var(--primary-text)] hover:underline" onClick={() => setExpanded(true)}>
            {t('platformAccount.passwordRules.showDetails')}
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-border/60 bg-muted/35 px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="font-medium text-foreground/90">{t('platformAccount.passwordRules.title')}</p>
            {(password.length === 0 || valid) && (
              <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setExpanded(false)}>
                {t('platformAccount.passwordRules.hideDetails')}
              </button>
            )}
          </div>
          <ul className="space-y-1.5">
            {rules.map((rule) => (
              <li key={rule.id} data-rule={rule.id} data-state={rule.state} className={`flex items-start gap-2 ${stateClasses(rule.state)}`}>
                <Icon name={ruleIcon(rule.state)} className="mt-0.5 size-3.5 shrink-0" />
                <span className="leading-snug">{ruleLabel(rule.id)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

const AuthMethodCircleButton: React.FC<{
  icon: IconName;
  label: string;
  ariaLabel?: string;
  disabled: boolean;
  onClick: () => void;
}> = ({ icon, label, ariaLabel, disabled, onClick }) => (
  <button
    type="button"
    aria-label={ariaLabel ?? label}
    disabled={disabled}
    onClick={onClick}
    className="group flex flex-col items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
  >
    <span className="flex size-11 items-center justify-center rounded-full border border-border/70 bg-muted/40 transition-all duration-150 group-hover:border-primary/40 group-hover:bg-primary/10 group-hover:text-[var(--primary-text)] group-focus-visible:ring-2 group-focus-visible:ring-ring">
      <Icon name={icon} className="size-5" />
    </span>
    <span className="text-xs font-normal">{label}</span>
  </button>
);

const readInitialReferralCode = (fallback = ''): string => {
  if (fallback) return fallback;
  try {
    if (typeof window !== 'undefined') {
      const fromQuery = new URLSearchParams(window.location.search).get('ref')?.trim();
      if (fromQuery && /^[A-Za-z0-9]{4,16}$/.test(fromQuery)) {
        const clean = fromQuery.toUpperCase();
        sessionStorage.setItem('unihub_referral_code', clean);
        return clean;
      }
      const saved = sessionStorage.getItem('unihub_referral_code')?.trim();
      if (saved && /^[A-Za-z0-9]{4,16}$/.test(saved)) {
        return saved.toUpperCase();
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return '';
};

export const PlatformAccountAuth: React.FC<{ onSignedIn: (state: PlatformIdentitySession) => void }> = ({ onSignedIn }) => {
  const { t } = useI18n();
  const runtimeKey = getRuntimeKey();
  const [recovery, setRecovery] = React.useState(() => readRecovery(runtimeKey));
  const pending = recovery.status === 'ready' ? recovery.pending : null;
  const rememberedAccount = React.useMemo(() => readPlatformRememberedAccount(runtimeKey), [runtimeKey]);
  const savedLoginIdentifier = rememberedAccount?.identifier ?? readPlatformLoginUsername(runtimeKey);
  const [usingOtherAccount, setUsingOtherAccount] = React.useState(false);
  const [mode, setMode] = React.useState<'login' | 'register'>(pending ? 'register' : 'login');
  const [methods, setMethods] = React.useState<PlatformAuthMethods | null>(null);
  const [username, setUsername] = React.useState(() => pending?.username ?? savedLoginIdentifier);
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
  const [referralCode, setReferralCode] = React.useState(() => readInitialReferralCode(pending?.referralCode ?? ''));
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
  const usernameInputRef = React.useRef<HTMLInputElement>(null);
  const passwordInputRef = React.useRef<HTMLInputElement>(null);
  const verifyCodeInputRef = React.useRef<HTMLInputElement>(null);
  const didInitialFocus = React.useRef(false);
  const lastAutoSubmittedCode = React.useRef<string>('');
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
      const activeMethods = resolveActiveSignInMethods(value);
      if (value.signInMethods?.length) {
        const saved = readPlatformLoginUsername(runtimeKey);
        const preferred = saved.includes('@') && activeMethods.some((m) => m.identifier === 'email')
          ? 'email'
          : (saved && isPhoneLikeIdentifier(saved) && activeMethods.some((m) => m.identifier === 'phone'))
            ? 'phone'
            : (saved && !saved.includes('@') && !isPhoneLikeIdentifier(saved) && activeMethods.some((m) => m.identifier === 'username'))
              ? 'username'
              : activeMethods[0].identifier;
        setLoginIdentifierType(preferred);
        const method = activeMethods.find((m) => m.identifier === preferred) ?? activeMethods[0];
        setLoginAuthMode(method.password ? 'password' : 'code');
        const savedMatchesPreferred = (preferred === 'email' && saved.includes('@'))
          || (preferred === 'phone' && isPhoneLikeIdentifier(saved))
          || (preferred === 'username' && !saved.includes('@') && !isPhoneLikeIdentifier(saved));
        if (saved && !savedMatchesPreferred) {
          setUsername((prev) => (prev === saved ? '' : prev));
        }
      }
      if (value.signUp?.identifiers.length) {
        setRegisterIdentifierType(value.signUp.identifiers[0]);
      }
      const initialSaved = readPlatformRememberedAccount(runtimeKey)?.identifier ?? readPlatformLoginUsername(runtimeKey);
      const initialRecovery = readRecovery(runtimeKey);
      const hasInitialPending = initialRecovery.status === 'ready' && Boolean(initialRecovery.pending);
      if (!didInitialFocus.current && initialSaved && !hasInitialPending) {
        didInitialFocus.current = true;
        queueMicrotask(() => passwordInputRef.current?.focus());
      }
    }).catch((cause) => {
      if (requestGeneration.current === version && runtimeKey === getRuntimeKey()) {
        setError(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null, 'platformAccount.error.methods'));
      }
    });
    return () => { ++requestGeneration.current; };
  }, [runtimeKey]);

  const signInMethods = React.useMemo(() => resolveActiveSignInMethods(methods), [methods]);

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
    lastAutoSubmittedCode.current = '';
  };

  const verifyCodeSubmission = async (codeOverride?: string) => {
    if (!nativeVerification || submissionActive.current) return;
    const effectiveCode = (codeOverride ?? verificationCode).trim();
    if (!verificationCodeVerified && !effectiveCode) return;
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
        code: verificationCodeVerified ? undefined : effectiveCode,
        password: nativeVerification.requirePassword ? submittedPassword : undefined,
        ...(nativeVerification.intent === 'register' && referralCode.trim() ? { referralCode: referralCode.trim().toUpperCase() } : {}),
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

  const submitVerificationCode = async (event: React.FormEvent) => {
    event.preventDefault();
    await verifyCodeSubmission();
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
      lastAutoSubmittedCode.current = '';
      queueMicrotask(() => verifyCodeInputRef.current?.focus());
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

  const requestLoginVerificationCode = async () => {
    if (submissionActive.current || !useLoginCodeFlow) return;
    const targetIdentifier = username.trim();
    if (!isSendableIdentifier(activeSignInMethod.identifier, targetIdentifier)) return;
    const targetType = activeSignInMethod.identifier as 'email' | 'phone';
    const matchesExisting = nativeVerification
      && nativeVerification.intent === 'login'
      && nativeVerification.identifierType === targetType
      && matchesVerificationIdentifier(targetType, nativeVerification.identifier, targetIdentifier);
    if (matchesExisting) {
      await resendVerification();
      return;
    }
    submissionActive.current = true;
    setError(null); setRetryAt(null); setMessage(null); setPasswordIssues([]);
    const version = ++generation.current;
    setBusy(true);
    try {
      const challenge = await sendPlatformVerificationCode({
        intent: 'login',
        identifierType: targetType,
        identifier: targetIdentifier,
      });
      if (!current(version)) return;
      setNativeVerification(challenge);
      setVerificationCode('');
      setVerificationCodeVerified(false);
      lastAutoSubmittedCode.current = '';
      setVerificationResendAt(Date.now() + challenge.resendAfter * 1000);
      queueMicrotask(() => verifyCodeInputRef.current?.focus());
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
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (submissionActive.current) return;

    if (useLoginCodeFlow) {
      await verifyCodeSubmission();
      return;
    }

    if (useRegisterCodeFlow) {
      const targetType = registerIdentifierType as 'email' | 'phone';
      const targetIdentifier = username.trim();
      if (!targetIdentifier) return;
      submissionActive.current = true;
      setError(null); setRetryAt(null); setMessage(null); setPasswordIssues([]);
      const version = ++generation.current;
      setBusy(true);
      try {
        const challenge = await sendPlatformVerificationCode({
          intent: 'register',
          identifierType: targetType,
          identifier: targetIdentifier,
          ...(referralCode.trim() ? { referralCode: referralCode.trim().toUpperCase() } : {}),
        });
        if (!current(version)) return;
        setNativeVerification(challenge);
        setVerificationCode('');
        setVerificationCodeVerified(false);
        setPassword('');
        setConfirmPassword('');
        setVerificationResendAt(Date.now() + challenge.resendAfter * 1000);
        queueMicrotask(() => verifyCodeInputRef.current?.focus());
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
        if (!pending && referralCode.trim()) intent.referralCode = referralCode.trim().toUpperCase();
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
          <SelectTrigger className={`${SETTINGS_SELECT_TRIGGER_CLASS} h-11 rounded-xl`} aria-label={t('platformAccount.chooseAccount')}><SelectValue>{selectedNativeAccountLabel}</SelectValue></SelectTrigger>
          <SelectContent>{nativeAuthorization.accounts.map((account) => <SelectItem key={account.id} value={account.id}>{t('platformAccount.accountName', { kind: t(account.kind === 'personal' ? 'platformAccount.personal' : 'platformAccount.team'), name: account.name })}</SelectItem>)}</SelectContent>
        </Select>
      </SettingsStackedField>
      <SettingsCheckboxRow checked={shareProfile} onChange={setShareProfile} disabled={busy}
        label={t('platformAccount.shareProfile')} description={t('platformAccount.shareProfileHint')} ariaLabel={t('platformAccount.shareProfile')} />
      <Button type="submit" className={AUTH_PRIMARY_BTN_CLASS} disabled={busy || !nativeAccountId}>{t('platformAccount.confirmAuthorization')}</Button>
      {error && <p role="alert" className="rounded-xl bg-[var(--status-error-background)] px-3.5 py-2.5 text-xs text-[var(--status-error-text)]">{t(error)}</p>}
    </form>
  </div>;
  if (nativeMfa) return <div className="w-full max-w-[24rem] space-y-4 text-start">
    <form onSubmit={(event) => void completeNativeMfa(event)} className="space-y-4">
      {nativeMfa.factors.length > 1 && <div className="flex justify-center"><SettingsChipGroup value={nativeFactor} onChange={setNativeFactor} aria-label={t('platformAccount.mfaCode')} options={[
        { value: 'Totp', label: t('platformAccount.mfaAuthenticator'), disabled: busy },
        { value: 'BackupCode', label: t('platformAccount.mfaBackupCode'), disabled: busy },
      ]} /></div>}
      <div className="space-y-1.5">
        <label htmlFor="unihub-mfa-code" className="block text-xs font-medium text-foreground/85">{t('platformAccount.mfaCode')}</label>
        <div className="relative">
          <Icon name="shield-keyhole" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
          <Input id="unihub-mfa-code" className={`${AUTH_INPUT_CLASS} ps-10`} inputMode="numeric" autoComplete="one-time-code" value={nativeCode} onChange={(event) => setNativeCode(event.target.value)} disabled={busy} required maxLength={32} />
        </div>
        <p className="text-xs text-muted-foreground">{t('platformAccount.mfaHint')}</p>
      </div>
      <Button type="submit" className={AUTH_PRIMARY_BTN_CLASS} disabled={busy || !nativeCode.trim()}>{t('platformAccount.signIn')}</Button>
      {error && <p role="alert" className="rounded-xl bg-[var(--status-error-background)] px-3.5 py-2.5 text-xs text-[var(--status-error-text)]">{t(error)}</p>}
    </form>
  </div>;

  if (nativeVerification && nativeVerification.intent === 'register') {
    const policy = activePasswordPolicy;
    const passwordCheck = policy ? evaluatePasswordPolicy(password, policy, nativeVerification.identifier) : null;
    const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== password;
    const confirmMatches = confirmPassword.length > 0 && confirmPassword === password;
    const canSubmitVerification = !busy
      && (verificationCodeVerified || verificationCode.trim().length > 0)
      && (!nativeVerification.requirePassword || (password.length > 0 && confirmPassword === password && (passwordCheck ? passwordCheck.valid : true)));
    const webmail = nativeVerification.identifierType === 'email' ? resolveWebmailShortcut(nativeVerification.identifier) : null;
    return <div className="w-full max-w-[24rem] space-y-4 text-start">
      <RegisterStepIndicator step={2} />
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/35 px-3.5 py-2.5 text-xs" role="status">
        <span className="min-w-0 truncate text-foreground/90">
          {t(verificationCodeVerified ? 'platformAccount.verificationCodeVerified' : 'platformAccount.verificationCodeSent', {
            target: formatVerificationTarget(nativeVerification.identifierType, nativeVerification.identifier),
          })}
        </span>
        {webmail && !verificationCodeVerified ? (
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--primary-text)] hover:underline"
            onClick={() => void openExternalUrl(webmail.url)}
          >
            <span>{t('platformAccount.openWebmail', { provider: webmail.name })}</span>
            <Icon name="external-link" className="size-3" />
          </button>
        ) : (
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            disabled={busy}
            onClick={() => resetTransient()}
          >
            {t('platformAccount.changeAccount')}
          </button>
        )}
      </div>
      <form onSubmit={(event) => void submitVerificationCode(event)} className="space-y-4">
        {!verificationCodeVerified && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="unihub-verify-code" className="block text-xs font-medium text-foreground/85">{t('platformAccount.verificationCode')}</label>
              <InlineSendCodeAction resendAt={verificationResendAt} sent disabled={busy} onSend={() => void resendVerification()} />
            </div>
            <OtpCodeInput
              id="unihub-verify-code"
              inputRef={verifyCodeInputRef}
              ariaLabel={t('platformAccount.verificationCode')}
              value={verificationCode}
              onChange={(next) => { setVerificationCode(next); setError(null); }}
              disabled={busy}
              required
            />
          </div>
        )}
        {nativeVerification.requirePassword && <>
          <div className="space-y-1.5">
            <label htmlFor="unihub-password" className="block text-xs font-medium text-foreground/85">{t('platformAccount.password')}</label>
            <div className="relative w-full">
              <Icon name="lock" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
              <Input
                id="unihub-password"
                type={passwordVisible ? 'text' : 'password'}
                className={`${AUTH_INPUT_CLASS} pe-10 ps-10`}
                placeholder={t('platformAccount.newPasswordPlaceholder')}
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
              <Button type="button" variant="ghost" size="icon" className="absolute inset-e-1 top-1/2 size-9 -translate-y-1/2 rounded-lg text-muted-foreground hover:text-foreground" aria-label={t(passwordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setPasswordVisible((visible) => !visible)}>
                <Icon name={passwordVisible ? 'eye-off' : 'eye'} className="size-4" />
              </Button>
            </div>
            {policy && <PasswordPolicyChecklist password={password} policy={policy} identifier={nativeVerification.identifier} />}
            <p id="unihub-password-feedback" className={passwordIssues[0] ? 'mt-1 text-xs text-[var(--status-error-text)]' : 'sr-only'} role="status">
              {passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : null}
            </p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="unihub-confirm-password" className="block text-xs font-medium text-foreground/85">{t('platformAccount.confirmRegisterPassword')}</label>
            <div className="relative w-full">
              <Icon name="lock" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
              <Input
                id="unihub-confirm-password"
                type={confirmPasswordVisible ? 'text' : 'password'}
                className={`${AUTH_INPUT_CLASS} pe-10 ps-10`}
                placeholder={t('platformAccount.confirmPasswordPlaceholder')}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                aria-invalid={confirmMismatch}
                disabled={busy}
                required
                minLength={policy?.minLength ?? 8}
                maxLength={policy?.maxLength ?? 256}
              />
              <Button type="button" variant="ghost" size="icon" className="absolute inset-e-1 top-1/2 size-9 -translate-y-1/2 rounded-lg text-muted-foreground hover:text-foreground" aria-label={t(confirmPasswordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setConfirmPasswordVisible((visible) => !visible)}>
                <Icon name={confirmPasswordVisible ? 'eye-off' : 'eye'} className="size-4" />
              </Button>
            </div>
            {(confirmMismatch || confirmMatches) && (
              <p className={`text-xs ${confirmMismatch ? 'text-[var(--status-error-text)]' : 'text-emerald-700 dark:text-emerald-400'}`} aria-live="polite">
                {confirmMismatch ? t('platformAccount.passwordMatch.mismatch') : t('platformAccount.passwordMatch.ok')}
              </p>
            )}
          </div>
        </>}
        <Button type="submit" className={AUTH_PRIMARY_BTN_CLASS} disabled={!canSubmitVerification}>
          {t('platformAccount.completeRegistration')}
        </Button>
      </form>
      <div className="flex justify-center">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          disabled={busy}
          onClick={() => resetTransient()}
        >
          <Icon name="arrow-left" className="size-3.5" />
          <span>{t('platformAccount.changeAccount')}</span>
        </button>
      </div>
      {(error || busy) && (
        <div className={error ? 'space-y-1.5 rounded-xl bg-[var(--status-error-background)] px-3.5 py-2.5 text-xs text-[var(--status-error-text)]' : `text-center ${SETTINGS_HELPER_CLASS}`} role={error ? 'alert' : 'status'}>
          <p>{error ? error === 'platformAccount.error.rateLimited' && retryAt !== null ? <RateLimitNotice key={retryAt} retryAt={retryAt} /> : t(error) : t('platformAccount.loading')}</p>
          {error === 'platformAccount.error.registrationConflict' && (
            <button
              type="button"
              className="font-medium underline underline-offset-4"
              onClick={() => {
                const targetType = nativeVerification.identifierType === 'phone' && signInMethods.some((m) => m.identifier === 'phone')
                  ? 'phone'
                  : 'email';
                const targetMethod = signInMethods.find((m) => m.identifier === targetType);
                setMode('login');
                setLoginIdentifierType(targetType);
                setLoginAuthMode(targetMethod?.password ? 'password' : 'code');
                setUsingOtherAccount(true);
                resetTransient();
              }}
            >
              {t(nativeVerification.identifierType === 'phone' ? 'platformAccount.signIn' : 'platformAccount.recovery.signInWithEmail')} →
            </button>
          )}
        </div>
      )}
    </div>;
  }

  if (!methods && !error) {
    return (
      <div className="flex min-h-[240px] w-full max-w-[24rem] flex-col items-center justify-center gap-2 text-center" role="status">
        <Icon name="loader" className="size-5 animate-spin text-muted-foreground" />
        <p className="text-xs text-muted-foreground">{t('platformAccount.loading')}</p>
      </div>
    );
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
  const identifierDescription = currentIdentifierType === 'phone'
    ? t('platformAccount.phoneHint')
    : mode === 'register'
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

  const showReturningAccountCard = mode === 'login'
    && Boolean(methods?.signInMethods?.length)
    && activeSignInMethod.identifier === 'email'
    && !usingOtherAccount
    && Boolean(rememberedAccount?.identifier.includes('@'))
    && username.trim().toLowerCase() === rememberedAccount?.identifier.toLowerCase();

  const phoneSignInMethod = signInMethods.find((m) => m.identifier === 'phone') ?? null;
  const showSmsMethodButton = mode === 'login'
    && Boolean(methods?.signInMethods?.length)
    && activeSignInMethod.identifier !== 'phone';
  const otherSignInIdentifiers = mode === 'login'
    ? signInMethods.filter((m) => m.identifier !== activeSignInMethod.identifier && m.identifier !== 'phone')
    : [];
  const hasOtherSignInMethods = mode === 'login'
    && (showSmsMethodButton || otherSignInIdentifiers.length > 0);
  const inlineLoginChallenge = nativeVerification && nativeVerification.intent === 'login'
    && nativeVerification.identifierType === activeSignInMethod.identifier
    && matchesVerificationIdentifier(activeSignInMethod.identifier, nativeVerification.identifier, username)
    ? nativeVerification
    : null;
  const inlineWebmail = inlineLoginChallenge && inlineLoginChallenge.identifierType === 'email'
    ? resolveWebmailShortcut(inlineLoginChallenge.identifier)
    : null;

  const statusText = error
    ? null
    : recovery.status === 'unavailable'
      ? t('platformAccount.error.recoveryStorage')
      : busy || !methods
        ? t('platformAccount.loading')
        : message
          ? t(message)
          : null;

  return <div className="w-full max-w-[24rem] space-y-5 text-start">
    {mode === 'register' && useRegisterCodeFlow && <RegisterStepIndicator step={1} />}
    {mode === 'register' && !useRegisterCodeFlow && (
      <h2 className="text-center text-base font-semibold tracking-tight text-foreground">{t('platformAccount.heading.register')}</h2>
    )}
    {mode === 'login' && currentIdentifierType === 'phone' && (
      <h2 className="text-center text-base font-semibold tracking-tight text-foreground">{t('platformAccount.heading.phone')}</h2>
    )}
    {showReturningAccountCard && rememberedAccount && (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-border/60 bg-muted/25 px-4 py-4 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-primary/12 text-base font-semibold text-[var(--primary-text)] ring-2 ring-background">
          {accountMonogram(rememberedAccount.displayName, rememberedAccount.identifier)}
        </div>
        <div className="space-y-0.5">
          <div className="flex items-center justify-center gap-1.5">
            <span className="text-sm font-semibold text-foreground">
              {rememberedAccount.displayName || t('platformAccount.welcomeBack')}
            </span>
            <span className="inline-flex items-center rounded-full border border-emerald-500/40 bg-emerald-500/8 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/10 dark:text-emerald-300">
              {t('platformAccount.lastSignedIn')}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{rememberedAccount.identifier}</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setUsingOtherAccount(true);
            setUsername('');
            resetTransient();
            queueMicrotask(() => usernameInputRef.current?.focus());
          }}
          className="text-xs font-medium text-[var(--primary-text)] hover:underline disabled:opacity-40"
        >
          {t('platformAccount.useOtherAccount')}
        </button>
      </div>
    )}
    {canSwitchLoginAuthMode && (
      <div className="grid grid-cols-2 border-b border-border/60" role="tablist" aria-label={t('platformAccount.authMode')}>
        <button
          type="button"
          role="tab"
          aria-selected={loginAuthMode === 'password'}
          disabled={busy}
          onClick={() => {
            setLoginAuthMode('password');
            setError(null); setRetryAt(null); setMessage(null);
            queueMicrotask(() => passwordInputRef.current?.focus());
          }}
          className={`relative pb-2.5 text-center text-xs transition-colors ${loginAuthMode === 'password' ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground hover:text-foreground'}`}
        >
          {t('platformAccount.tab.password')}
          {loginAuthMode === 'password' && <span className="absolute inset-x-8 bottom-0 h-0.5 rounded-full bg-primary" />}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={loginAuthMode === 'code'}
          disabled={busy}
          onClick={() => {
            setLoginAuthMode('code');
            setPassword(''); setError(null); setRetryAt(null); setMessage(null);
          }}
          className={`relative pb-2.5 text-center text-xs transition-colors ${loginAuthMode === 'code' ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground hover:text-foreground'}`}
        >
          {t('platformAccount.tab.code')}
          {loginAuthMode === 'code' && <span className="absolute inset-x-8 bottom-0 h-0.5 rounded-full bg-primary" />}
        </button>
      </div>
    )}
    {mode === 'register' && availableRegisterIdentifiers.length > 1 && <div className="flex justify-center"><SettingsChipGroup value={registerIdentifierType} onChange={(value) => {
      setRegisterIdentifierType(value);
      resetTransient();
    }} aria-label={t('platformAccount.identifierMethod')} options={availableRegisterIdentifiers.map((id) => ({
      value: id, label: t(identifierLabels[id]), disabled: busy,
    }))} /></div>}
    {passwordForm && <form onSubmit={(event) => void submit(event)} className="space-y-4">
      {!showReturningAccountCard && (
        <div className="space-y-1.5">
          <label htmlFor="unihub-username" className="block text-xs font-medium text-foreground/85">{identifierFieldLabel}</label>
          <div className="relative">
            <Icon name={identifierIcons[currentIdentifierType]} className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
            <Input
              ref={usernameInputRef}
              id="unihub-username"
              className={`${AUTH_INPUT_CLASS} ps-10 ${username && !busy && !(mode === 'register' && !useRegisterCodeFlow && !!pending) ? 'pe-9' : ''}`}
              type={currentIdentifierType === 'email' ? 'email' : currentIdentifierType === 'phone' ? 'tel' : 'text'}
              placeholder={identifierPlaceholder}
              autoComplete={currentIdentifierType === 'email' ? 'email' : currentIdentifierType === 'phone' ? 'tel' : 'username'}
              value={username}
              onChange={(event) => {
                const nextValue = event.target.value;
                setUsername(nextValue);
                if (nativeVerification?.intent === 'login' && !matchesVerificationIdentifier(nativeVerification.identifierType, nativeVerification.identifier, nextValue)) {
                  setNativeVerification(null);
                  setVerificationCode('');
                  setVerificationResendAt(null);
                  lastAutoSubmittedCode.current = '';
                }
              }}
              disabled={busy || (mode === 'register' && !useRegisterCodeFlow && !!pending)}
              required
              minLength={mode === 'register' && currentIdentifierType === 'username' ? 2 : undefined}
              maxLength={currentIdentifierType === 'username' ? 64 : 254}
              pattern={mode === 'register' && currentIdentifierType === 'username' ? '[a-z][a-z0-9_\\-]{1,63}' : undefined}
            />
            {username && !busy && !(mode === 'register' && !useRegisterCodeFlow && !!pending) && (
              <button
                type="button"
                aria-label={t('platformAccount.clearIdentifier')}
                onClick={() => {
                  setUsername('');
                  if (nativeVerification?.intent === 'login') {
                    setNativeVerification(null);
                    setVerificationCode('');
                    setVerificationResendAt(null);
                    lastAutoSubmittedCode.current = '';
                  }
                }}
                className="absolute inset-e-2 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <Icon name="close" className="size-3.5" />
              </button>
            )}
          </div>
          {identifierDescription && <p className="text-xs leading-relaxed text-muted-foreground">{identifierDescription}</p>}
        </div>
      )}
      {useLoginCodeFlow && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="unihub-verify-code" className="block text-xs font-medium text-foreground/85">{t('platformAccount.verificationCode')}</label>
            <InlineSendCodeAction
              resendAt={inlineLoginChallenge ? verificationResendAt : null}
              sent={Boolean(inlineLoginChallenge)}
              disabled={busy || !isSendableIdentifier(activeSignInMethod.identifier, username)}
              onSend={() => void requestLoginVerificationCode()}
            />
          </div>
          <OtpCodeInput
            id="unihub-verify-code"
            inputRef={verifyCodeInputRef}
            ariaLabel={t('platformAccount.verificationCode')}
            value={verificationCode}
            onChange={(next) => {
              setVerificationCode(next);
              setError(null);
              if (inlineLoginChallenge && /^\d{6}$/.test(next) && lastAutoSubmittedCode.current !== next && !busy) {
                lastAutoSubmittedCode.current = next;
                void verifyCodeSubmission(next);
              }
            }}
            disabled={busy}
            required
          />
          {inlineLoginChallenge ? (
            <div className="flex items-center justify-between gap-2 text-xs" role="status">
              <span className="truncate text-emerald-700 dark:text-emerald-400">
                {t('platformAccount.verificationCodeSent', {
                  target: formatVerificationTarget(inlineLoginChallenge.identifierType, inlineLoginChallenge.identifier),
                })}
              </span>
              {inlineWebmail && (
                <button
                  type="button"
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--primary-text)] hover:underline"
                  onClick={() => void openExternalUrl(inlineWebmail.url)}
                >
                  <span>{t('platformAccount.openWebmail', { provider: inlineWebmail.name })}</span>
                  <Icon name="external-link" className="size-3" />
                </button>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground/80">{t('platformAccount.autoSubmitHint')}</p>
          )}
        </div>
      )}
      {mode === 'register' && !useRegisterCodeFlow && currentIdentifierType === 'username' && <>
        <div className="space-y-1.5">
          <label htmlFor="unihub-display-name" className="block text-xs font-medium text-foreground/85">{t('platformAccount.displayName')}</label>
          <Input id="unihub-display-name" className={AUTH_INPUT_CLASS} autoComplete="nickname" value={displayName} onChange={(event) => setDisplayName(registrationDisplayName(event.target.value))} disabled={busy || !!pending} maxLength={160} />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="unihub-email" className="block text-xs font-medium text-foreground/85">{t('platformAccount.email')}</label>
          <div className="relative">
            <Icon name="mail" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
            <Input id="unihub-email" className={`${AUTH_INPUT_CLASS} ps-10`} type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy || !!pending} maxLength={254} />
          </div>
        </div>
      </>}
      {!isCodeEntryStep && <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="unihub-password" className="block text-xs font-medium text-foreground/85">{t('platformAccount.password')}</label>
          {mode === 'login' && methods?.passwordRecoveryUrl && (
            <button
              type="button"
              className="text-xs text-[var(--primary-text)] transition-opacity hover:underline disabled:opacity-40"
              disabled={busy}
              onClick={() => void openExternalUrl(methods.passwordRecoveryUrl ?? '')}
            >
              {t('platformAccount.forgotPassword')}
            </button>
          )}
        </div>
        <div className="relative w-full">
          <Icon name="lock" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
          <Input
            ref={passwordInputRef}
            id="unihub-password"
            type={passwordVisible ? 'text' : 'password'}
            className={`${AUTH_INPUT_CLASS} pe-10 ps-10`}
            placeholder={t(mode === 'register' ? 'platformAccount.newPasswordPlaceholder' : 'platformAccount.passwordPlaceholder')}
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
          <Button type="button" variant="ghost" size="icon" className="absolute inset-e-1 top-1/2 size-9 -translate-y-1/2 rounded-lg text-muted-foreground hover:text-foreground" aria-label={t(passwordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy || (mode === 'register' && !!pending && !passwordRequired)} onClick={() => setPasswordVisible((visible) => !visible)}>
            <Icon name={passwordVisible ? 'eye-off' : 'eye'} className="size-4" />
          </Button>
        </div>
        {mode === 'register' && !activePasswordPolicy && <p className="text-xs leading-relaxed text-muted-foreground">{t('platformAccount.passwordHint')}</p>}
        {mode === 'register' && activePasswordPolicy && <PasswordPolicyChecklist password={password} policy={activePasswordPolicy} identifier={username.trim()} />}
        {mode === 'register' && <p id="unihub-password-feedback" className="min-h-4 truncate text-xs text-[var(--status-error-text)]" title={passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : undefined} role="status">{passwordIssues[0] ? t(passwordIssueKeys[passwordIssues[0]]) : null}</p>}
      </div>}
      {mode === 'register' && !isCodeEntryStep && activePasswordPolicy && (!pending || passwordRequired) && (
        <div className="space-y-1.5">
          <label htmlFor="unihub-confirm-password" className="block text-xs font-medium text-foreground/85">{t('platformAccount.confirmRegisterPassword')}</label>
          <div className="relative w-full">
            <Icon name="lock" className="pointer-events-none absolute inset-s-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/75" />
            <Input
              id="unihub-confirm-password"
              type={confirmPasswordVisible ? 'text' : 'password'}
              className={`${AUTH_INPUT_CLASS} pe-10 ps-10`}
              placeholder={t('platformAccount.confirmPasswordPlaceholder')}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              aria-invalid={registerConfirmMismatch}
              disabled={busy}
              required
              minLength={activePasswordPolicy.minLength}
              maxLength={activePasswordPolicy.maxLength}
            />
            <Button type="button" variant="ghost" size="icon" className="absolute inset-e-1 top-1/2 size-9 -translate-y-1/2 rounded-lg text-muted-foreground hover:text-foreground" aria-label={t(confirmPasswordVisible ? 'platformAccount.hidePassword' : 'platformAccount.showPassword')} disabled={busy} onClick={() => setConfirmPasswordVisible((visible) => !visible)}>
              <Icon name={confirmPasswordVisible ? 'eye-off' : 'eye'} className="size-4" />
            </Button>
          </div>
          {(registerConfirmMismatch || registerConfirmMatch) && (
            <p className={`text-xs ${registerConfirmMismatch ? 'text-[var(--status-error-text)]' : 'text-emerald-700 dark:text-emerald-400'}`} aria-live="polite">
              {registerConfirmMismatch ? t('platformAccount.passwordMatch.mismatch') : t('platformAccount.passwordMatch.ok')}
            </p>
          )}
        </div>
      )}
      {mode === 'register' && !isCodeEntryStep && (
        <div className="space-y-1.5">
          <label htmlFor="unihub-referral-code" className="block text-xs font-medium text-foreground/85">{t('platformAccount.referralCode')}</label>
          <Input
            id="unihub-referral-code"
            className={AUTH_INPUT_CLASS}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder={t('platformAccount.referralCodePlaceholder')}
            value={referralCode}
            onChange={(event) => {
              setReferralCode(event.target.value);
              if (error === 'platformAccount.error.invalidReferralCode') setError(null);
            }}
            disabled={busy || (!useRegisterCodeFlow && !!pending)}
            maxLength={16}
          />
        </div>
      )}
      {mode === 'register' && !useRegisterCodeFlow && pending && !busy && <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.registrationUnknown')}</p>}
      <Button
        type="submit"
        className={AUTH_PRIMARY_BTN_CLASS}
        disabled={
          busy
          || (useLoginCodeFlow && (!inlineLoginChallenge || !verificationCode.trim()))
          || (mode === 'register' && !useRegisterCodeFlow && recovery.status !== 'ready')
          || (mode === 'register' && !isCodeEntryStep && Boolean(activePasswordPolicy) && (!pending || passwordRequired) && (Boolean(registerPasswordCheck && !registerPasswordCheck.valid) || confirmPassword !== password))
        }
      >
        {t(
          useRegisterCodeFlow
            ? 'platformAccount.sendCode'
            : mode === 'login'
              ? 'platformAccount.signIn'
              : pending && !passwordRequired
                ? 'platformAccount.checkRegistration'
                : 'platformAccount.register',
        )}
      </Button>
    </form>}
    {(error || recovery.status === 'unavailable') ? (
      <div className="space-y-2 rounded-xl bg-[var(--status-error-background)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--status-error-text)]" role="alert">
        <p>
          {error
            ? (error === 'platformAccount.error.rateLimited' && retryAt !== null
              ? <RateLimitNotice key={retryAt} retryAt={retryAt} />
              : t(error))
            : t('platformAccount.error.recoveryStorage')}
        </p>
        {mode === 'login' && error === 'platformAccount.error.credentials' && (
          <div className="flex flex-wrap items-center gap-3 pt-0.5">
            {canSwitchLoginAuthMode && loginAuthMode === 'password' && (
              <button
                type="button"
                className="font-medium underline underline-offset-4"
                onClick={() => { setLoginAuthMode('code'); setPassword(''); setError(null); }}
              >
                {t('platformAccount.recovery.tryCode')} →
              </button>
            )}
            {methods?.registration && (
              <button
                type="button"
                className="font-medium underline underline-offset-4"
                onClick={() => {
                  const signUpIds = methods.signUp?.identifiers ?? [];
                  if (activeSignInMethod?.identifier && signUpIds.includes(activeSignInMethod.identifier)) {
                    setRegisterIdentifierType(activeSignInMethod.identifier);
                  } else if (username.includes('@') && signUpIds.includes('email')) {
                    setRegisterIdentifierType('email');
                  } else if (isPhoneLikeIdentifier(username) && signUpIds.includes('phone')) {
                    setRegisterIdentifierType('phone');
                  }
                  setMode('register');
                  resetTransient();
                }}
              >
                {t('platformAccount.recovery.createAccount')} →
              </button>
            )}
            {methods?.passwordRecoveryUrl && (
              <button
                type="button"
                className="font-medium underline underline-offset-4"
                onClick={() => void openExternalUrl(methods.passwordRecoveryUrl ?? '')}
              >
                {t('platformAccount.forgotPassword')}
              </button>
            )}
          </div>
        )}
        {mode === 'register' && error === 'platformAccount.error.registrationConflict' && (
          <button
            type="button"
            className="font-medium underline underline-offset-4"
            onClick={() => {
              const targetType = registerIdentifierType === 'phone' && signInMethods.some((m) => m.identifier === 'phone')
                ? 'phone'
                : 'email';
              const targetMethod = signInMethods.find((m) => m.identifier === targetType);
              setMode('login');
              setLoginIdentifierType(targetType);
              setLoginAuthMode(targetMethod?.password ? 'password' : 'code');
              setUsingOtherAccount(true);
              resetTransient();
            }}
          >
            {t(registerIdentifierType === 'phone' ? 'platformAccount.signIn' : 'platformAccount.recovery.signInWithEmail')} →
          </button>
        )}
      </div>
    ) : statusText ? (
      <p className="text-center text-xs text-muted-foreground" role="status">{statusText}</p>
    ) : null}
    {methods?.passwordLogin && methods.registration && (
      <p className="text-center text-xs text-muted-foreground">
        {t(mode === 'login' ? 'platformAccount.noAccountPrompt' : 'platformAccount.hasAccountPrompt')}{' '}
        <button
          type="button"
          className="font-medium text-[var(--primary-text)] underline-offset-4 hover:underline disabled:opacity-40"
          disabled={busy}
          onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); resetTransient(); }}
        >
          {t(mode === 'login' ? 'platformAccount.register' : 'platformAccount.signIn')}
        </button>
      </p>
    )}
    {hasOtherSignInMethods && (
      <div className="pt-1">
        <div className="flex items-center gap-3">
          <div className="h-px flex-1 bg-border/60" />
          <span className="text-[11px] text-muted-foreground/80">{t('platformAccount.otherSignInMethods')}</span>
          <div className="h-px flex-1 bg-border/60" />
        </div>
        <div className="mt-4 flex flex-wrap items-start justify-center gap-6">
          {showSmsMethodButton && (
            <AuthMethodCircleButton
              icon="smartphone"
              label={t('platformAccount.method.phone')}
              disabled={busy}
              onClick={() => {
                if (phoneSignInMethod) {
                  setLoginIdentifierType('phone');
                  setLoginAuthMode(phoneSignInMethod.verificationCode ? 'code' : 'password');
                  setUsername('');
                  resetTransient();
                } else {
                  setError(null); setRetryAt(null);
                  setMessage('platformAccount.smsComingSoon');
                }
              }}
            />
          )}
          {otherSignInIdentifiers.map((method) => (
            <AuthMethodCircleButton
              key={method.identifier}
              icon={identifierIcons[method.identifier]}
              label={t(identifierLabels[method.identifier])}
              disabled={busy}
              onClick={() => {
                setLoginIdentifierType(method.identifier);
                setLoginAuthMode(method.password ? 'password' : 'code');
                setUsingOtherAccount(false);
                setUsername(method.identifier === 'email' && savedLoginIdentifier.includes('@') ? savedLoginIdentifier : '');
                resetTransient();
              }}
            />
          ))}
        </div>
      </div>
    )}
    {methods?.browserLogin && (
      <Button className="h-10 w-full rounded-xl text-xs" variant="outline" disabled={busy} onClick={() => void browserLogin()}>
        {t('platformAccount.browserSignIn')}
      </Button>
    )}
  </div>;
};
