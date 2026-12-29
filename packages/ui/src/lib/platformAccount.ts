import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey, isTransientRuntimeKey } from '@/lib/runtime-switch';

const signedInSchema = z.object({
  status: z.literal('signed-in'),
  user: z.object({ id: z.string(), name: z.string(), email: z.string(), phone: z.string().optional() }),
  accounts: z.array(z.object({ id: z.string(), kind: z.enum(['personal', 'team']), name: z.string(), role: z.string() })),
  accountId: z.string().nullable(), expiresAt: z.string(),
  deviceAccount: z.literal(true).optional(),
  accessTier: z.enum(['free', 'paid']).optional(),
  usageMode: z.enum(['included', 'paid']).optional(),
  platformKeyProvisioned: z.boolean().optional(),
  productCreditWallet: z.literal(true).optional(),
  membership: z.array(z.object({ id: z.string(), product_id: z.string(), status: z.string(), paid_through: z.string(), offer: z.object({ name: z.string(), id: z.string().optional(), rank: z.number().int().nonnegative().optional(), period: z.string().optional(), price: z.string().regex(/^(0|[1-9]\d*)$/).optional(), monthly_credit: z.string().regex(/^(0|[1-9]\d*)$/).optional() }) })),
  credits: z.object({ available: z.string().regex(/^\d+$/), reserved: z.string().regex(/^\d+$/), activeMembership: z.boolean().optional(), membershipPaidThrough: z.string().optional(), batches: z.array(z.object({ id: z.string(), kind: z.enum(['subscription', 'addon', 'other']), sourceScope: z.enum(['product', 'shared']), productId: z.literal('superwagie').optional(), available: z.string().regex(/^\d+$/), reserved: z.string().regex(/^\d+$/), startsAt: z.string(), expiresAt: z.string(), frozen: z.boolean() })).optional() }),
  consoleUrl: z.string().url().nullable(), modelService: z.enum(['available', 'unavailable']),
  modelRecoveryAvailable: z.boolean().optional(),
  modelUnavailableReason: z.string().optional(),
});
const stateSchema = z.discriminatedUnion('status', [signedInSchema, z.object({ status: z.enum(['unsupported', 'unconfigured', 'signed-out', 'expired']), deviceAccount: z.literal(true).optional() })]);
export type PlatformAccountState = z.infer<typeof stateSchema>;
const signedInIdentitySchema = signedInSchema.pick({
  status: true, user: true, expiresAt: true, deviceAccount: true, accessTier: true, usageMode: true, platformKeyProvisioned: true,
});
const identitySessionSchema = z.discriminatedUnion('status', [
  signedInIdentitySchema,
  z.object({ status: z.literal('disabled') }),
  z.object({ status: z.enum(['unsupported', 'unconfigured', 'signed-out', 'expired']), deviceAccount: z.literal(true).optional() }),
]);
export type PlatformIdentitySession = z.infer<typeof identitySessionSchema>;
type PlatformAccountStateListener = (state: PlatformIdentitySession, runtimeKey: string) => void;
let disabledPlatformRuntime: (() => boolean) | undefined;
let deviceAccountRuntime: (() => boolean) | undefined;
let includedModelsRuntime: (() => boolean) | undefined;
let unprovisionedPlatformKeyRuntime: (() => boolean) | undefined;
const isIncludedDeviceSession = (state: PlatformIdentitySession): boolean => state.status === 'signed-in'
  && state.deviceAccount === true && (state.accessTier === 'free' || state.usageMode === 'included');
const isUnprovisionedDeviceSession = (state: PlatformIdentitySession): boolean => state.status === 'signed-in'
  && state.deviceAccount === true && state.platformKeyProvisioned === false;
const stateListeners = new Set<PlatformAccountStateListener>();
export const subscribePlatformAccountState = (listener: PlatformAccountStateListener): (() => void) => {
  stateListeners.add(listener);
  return () => { stateListeners.delete(listener); };
};
export const notifyPlatformAccountState = (state: PlatformIdentitySession, runtimeKey: string): void => {
  if (runtimeKey === getRuntimeKey()) {
    const current = captureRuntimeInstance();
    if (state.status === 'disabled') {
      disabledPlatformRuntime = current;
      deviceAccountRuntime = undefined;
    } else if (state.deviceAccount) {
      disabledPlatformRuntime = undefined;
      deviceAccountRuntime = current;
    }
    includedModelsRuntime = isIncludedDeviceSession(state) ? current : undefined;
    unprovisionedPlatformKeyRuntime = isUnprovisionedDeviceSession(state) ? current : undefined;
  }
  for (const listener of stateListeners) listener(state, runtimeKey);
};
const passwordIssueSchema = z.enum([
  'too_short', 'too_long', 'too_many_bytes', 'control_character',
  'special_character_required', 'repeated_character', 'letter_case_and_digit_required',
  'sequential_character', 'pwned', 'contains_user_info', 'restricted_word',
]);
export type PlatformPasswordIssue = z.infer<typeof passwordIssueSchema>;
export class PlatformAccountError extends Error {
  constructor(
    readonly code: string,
    readonly interactionKind?: string,
    readonly status = 400,
    readonly passwordIssues: PlatformPasswordIssue[] = [],
    readonly retryAfter?: number,
    readonly codeVerified = false,
  ) { super(code); this.name = 'PlatformAccountError'; }
}
export const requestPlatformAccount = async <T>(path: string, schema: z.ZodType<T>, method: 'GET' | 'POST' | 'PUT' | 'PATCH' = 'GET', body?: string, signal?: AbortSignal): Promise<T> => {
  const runtimeKey = getRuntimeKey();
  const currentRuntime = captureRuntimeInstance();
  let response: Response;
  try {
    response = await runtimeFetch(path, {
      method, credentials: 'include', headers: body ? { 'Content-Type': 'application/json' } : undefined, body, signal,
    });
  } catch {
    throw new PlatformAccountError('platform_unavailable');
  }
  let raw: unknown;
  try { raw = await response.json(); }
  catch { throw new PlatformAccountError('platform_response_invalid'); }
  if (!response.ok) {
    const error = z.object({
      error: z.string(),
      interaction: z.object({ kind: z.string() }).optional(),
      password_issues: z.array(passwordIssueSchema).max(16).catch([]),
      retry_after: z.number().int().positive().max(86400).optional().catch(undefined),
      codeVerified: z.boolean().optional().catch(undefined),
    }).safeParse(raw);
    if (error.success && error.data.error === 'platform_session_expired' && currentRuntime() && !signal?.aborted) notifyPlatformAccountState({ status: 'expired' }, runtimeKey);
    throw new PlatformAccountError(
      error.success ? error.data.error : 'platform_unavailable',
      error.success ? error.data.interaction?.kind : undefined,
      response.status,
      error.success && error.data.error === 'invalid_password' ? error.data.password_issues : [],
      error.success && error.data.error === 'rate_limited' ? error.data.retry_after : undefined,
      Boolean(error.success && error.data.error === 'invalid_password' && error.data.codeVerified),
    );
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new PlatformAccountError('platform_response_invalid');
  return parsed.data;
};
export const readPlatformAccount = () => requestPlatformAccount('/api/platform-account', stateSchema);

export const readPlatformIdentitySession = async (signal?: AbortSignal) => {
  const isCurrent = captureRuntimeInstance();
  const state = await requestPlatformAccount('/api/platform-account/session', identitySessionSchema, 'GET', undefined, signal);
  if (isCurrent() && !signal?.aborted) {
    disabledPlatformRuntime = state.status === 'disabled' ? isCurrent : undefined;
    deviceAccountRuntime = state.status !== 'disabled' && state.deviceAccount ? isCurrent : undefined;
    includedModelsRuntime = isIncludedDeviceSession(state) ? isCurrent : undefined;
    unprovisionedPlatformKeyRuntime = isUnprovisionedDeviceSession(state) ? isCurrent : undefined;
  }
  return state;
};

export const usesIncludedModelAllowance = (): boolean => includedModelsRuntime?.() === true;

export const isRetiredPlatformProvider = (id?: string | null): boolean => {
  if (!id) return false;
  if (disabledPlatformRuntime?.() === true) {
    return id === 'superwagie' || id === 'unihub' || id === 'llmrouter' || id.startsWith('superwagie-account-');
  }
  if (deviceAccountRuntime?.() === true) {
    if (id === 'unihub') return true;
    if ((usesIncludedModelAllowance() || unprovisionedPlatformKeyRuntime?.() === true)
      && (id === 'superwagie' || id === 'llmrouter' || id.startsWith('superwagie-account-'))) return true;
  }
  return false;
};
export const loginPlatformAccount = () => requestPlatformAccount('/api/platform-account/login', z.object({ authorizationUrl: z.string().url() }), 'POST');
const deviceChallengeSchema = z.object({
  authorizationUrl: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password
      && /^\/device\/verify\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(url.pathname);
  }),
  userCode: z.string().trim().min(1).max(128),
  interval: z.number().int().positive().max(2_147_483),
  expiresIn: z.number().int().positive().max(2_147_483),
});
const devicePollSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  signedInIdentitySchema.extend({ deviceAccount: z.literal(true) }),
]);
export const startDeviceAccountLogin = (intent: 'login' | 'register', signal: AbortSignal) =>
  requestPlatformAccount('/api/platform-account/login', deviceChallengeSchema, 'POST', JSON.stringify({ intent }), signal);
export const pollDeviceAccountLogin = (signal: AbortSignal) =>
  requestPlatformAccount('/api/platform-account/device/poll', devicePollSchema, 'POST', undefined, signal);

export const selectPlatformAccount = async (accountId: string) => {
  const runtimeKey = getRuntimeKey();
  const state = await requestPlatformAccount('/api/platform-account/account', stateSchema, 'PUT', JSON.stringify({ accountId }));
  notifyPlatformAccountState(state, runtimeKey);
  return state;
};
export const logoutPlatformAccount = async () => {
  const runtimeKey = getRuntimeKey();
  const state = await requestPlatformAccount('/api/platform-account/logout', stateSchema, 'POST');
  notifyPlatformAccountState(state, runtimeKey);
  return state;
};

const identifierTypeSchema = z.enum(['email', 'username', 'phone']);
export type PlatformIdentifierType = z.infer<typeof identifierTypeSchema>;
const stripPhoneFormatting = (value: string): { hasPlus: boolean; digits: string } => {
  const trimmed = value.trim();
  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/[\s\-()]+/g, '');
  if (hasPlus) digits = digits.slice(1);
  return { hasPlus, digits: /^\d{7,15}$/.test(digits) ? digits : '' };
};
export const matchesVerificationIdentifier = (
  identifierType: PlatformIdentifierType,
  challengeIdentifier: string,
  rawInput: string,
): boolean => {
  const challengeTrimmed = challengeIdentifier.trim();
  const inputTrimmed = rawInput.trim();
  if (!challengeTrimmed || !inputTrimmed) return false;
  if (identifierType === 'phone') {
    const challengePhone = stripPhoneFormatting(challengeTrimmed).digits;
    const input = stripPhoneFormatting(inputTrimmed);
    if (!challengePhone || !input.digits) return false;
    if (challengePhone === input.digits) return true;
    if (!input.hasPlus && /^1[3-9]\d{9}$/.test(input.digits) && challengePhone === `86${input.digits}`) return true;
    if (!input.hasPlus && /^\d{10}$/.test(input.digits) && challengePhone === `1${input.digits}`) return true;
    return false;
  }
  return challengeTrimmed.toLowerCase() === inputTrimmed.toLowerCase();
};
const signInMethodSchema = z.object({
  identifier: identifierTypeSchema,
  password: z.boolean(),
  verificationCode: z.boolean(),
});
const signUpConfigSchema = z.object({
  enabled: z.boolean(),
  identifiers: z.array(identifierTypeSchema).max(6),
  password: z.boolean(),
  verify: z.boolean(),
});
const passwordPolicySchema = z.object({
  minLength: z.number().int().min(1).max(256).default(8),
  maxLength: z.number().int().min(1).max(1024).default(256),
  characterTypesMin: z.number().int().min(1).max(4).default(1),
  rejectSequences: z.boolean().default(true),
  rejectPwned: z.boolean().default(true),
  rejectUserInfo: z.boolean().default(true),
  asciiPrintableOnly: z.boolean().default(true),
});
const authMethodsSchema = z.object({
  passwordLogin: z.boolean(),
  registration: z.boolean(),
  browserLogin: z.boolean(),
  deviceLogin: z.boolean().optional(),
  passwordRecoveryUrl: z.string().url().nullable().optional(),
  signInMethods: z.array(signInMethodSchema).optional(),
  signUp: signUpConfigSchema.optional(),
  passwordPolicy: passwordPolicySchema.optional(),
});
export type PlatformAuthMethods = z.infer<typeof authMethodsSchema>;
export const readPlatformAuthMethods = () => requestPlatformAccount('/api/platform-account/auth-methods', authMethodsSchema);
interface PlatformRegistrationInput {
  username: string;
  password?: string;
  email?: string;
  displayName?: string;
  referralCode?: string;
  idempotencyKey: string;
}
const registrationSchema = z.object({ registrationId: z.string(), status: z.enum(['CREATED', 'UNKNOWN']), loginRequired: z.boolean(), retryAfter: z.number().int().nonnegative().optional() });
export const registerPlatformAccount = (input: PlatformRegistrationInput) => requestPlatformAccount('/api/platform-account/register', registrationSchema, 'POST', JSON.stringify(input));
const loginUsernameKey = (runtimeKey: string) => `superwagie.unihub.login-username.v1:${encodeURIComponent(runtimeKey)}`;
const rememberedAccountKey = (runtimeKey: string) => `superwagie.unihub.remembered-account.v1:${encodeURIComponent(runtimeKey)}`;
const loginUsernameSchema = z.string().trim().min(1).max(254).refine((value) => (
  value.includes('@') ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) : value.length <= 64
));
const rememberedAccountSchema = z.object({
  identifier: loginUsernameSchema,
  displayName: z.string().trim().max(80).optional(),
});
type PlatformRememberedAccount = z.infer<typeof rememberedAccountSchema>;
export const readPlatformLoginUsername = (runtimeKey: string): string => {
  if (isTransientRuntimeKey(runtimeKey)) return '';
  try {
    const parsed = loginUsernameSchema.safeParse(localStorage.getItem(loginUsernameKey(runtimeKey)));
    return parsed.success ? parsed.data : '';
  } catch { return ''; }
};
export const readPlatformRememberedAccount = (runtimeKey: string): PlatformRememberedAccount | null => {
  if (isTransientRuntimeKey(runtimeKey)) return null;
  try {
    const raw = localStorage.getItem(rememberedAccountKey(runtimeKey));
    if (raw) {
      const parsed = rememberedAccountSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    }
  } catch { /* Fall back to plain identifier storage. */ }
  const identifier = readPlatformLoginUsername(runtimeKey);
  return identifier ? { identifier } : null;
};
const nativeAuthorizationSchema = z.object({
  status: z.literal('account_required'),
  authorizationId: z.string().min(1).max(128),
  user: z.object({ id: z.string().min(1), name: z.string(), email: z.string(), phone: z.string().optional() }),
  accounts: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), kind: z.enum(['personal', 'enterprise']) })).min(2).max(200),
});
const nativeMfaSchema = z.object({
  status: z.literal('mfa_required'),
  authorizationId: z.string().min(1).max(128),
  factors: z.array(z.enum(['Totp', 'BackupCode'])).min(1).max(2),
});
const nativeVerificationChallengeSchema = z.object({
  status: z.literal('verification_required'),
  verificationId: z.string().min(1).max(128),
  intent: z.enum(['register', 'login']),
  identifierType: z.enum(['email', 'phone']),
  identifier: z.string().min(1).max(254),
  requirePassword: z.boolean(),
  resendAfter: z.number().int().positive().max(86_400),
});
const nativeLoginSchema = z.discriminatedUnion('status', [signedInIdentitySchema, nativeAuthorizationSchema, nativeMfaSchema]);
type PlatformNativeLoginResult = z.infer<typeof nativeLoginSchema>;
export type PlatformNativeAuthorization = z.infer<typeof nativeAuthorizationSchema>;
export type PlatformNativeMfa = z.infer<typeof nativeMfaSchema>;
export type PlatformNativeVerification = z.infer<typeof nativeVerificationChallengeSchema>;
const rememberLoginIdentifier = (identifier: string | undefined, runtimeKey: string, displayName?: string) => {
  if (!identifier || runtimeKey !== getRuntimeKey() || isTransientRuntimeKey(runtimeKey)) return;
  const parsed = loginUsernameSchema.safeParse(identifier);
  if (!parsed.success) return;
  try {
    localStorage.setItem(loginUsernameKey(runtimeKey), parsed.data);
    const trimmedName = displayName?.trim();
    const record: PlatformRememberedAccount = trimmedName && trimmedName.toLowerCase() !== parsed.data.toLowerCase()
      ? { identifier: parsed.data, displayName: Array.from(trimmedName).slice(0, 80).join('') }
      : { identifier: parsed.data };
    localStorage.setItem(rememberedAccountKey(runtimeKey), JSON.stringify(record));
  }
  catch { /* Username storage is optional; authentication already succeeded. */ }
};
const publishNativeLogin = (state: PlatformNativeLoginResult, runtimeKey: string, rememberedIdentifier?: string) => {
  if (state.status === 'signed-in') {
    rememberLoginIdentifier(rememberedIdentifier ?? state.user.email, runtimeKey, state.user.name);
    if (runtimeKey === getRuntimeKey()) notifyPlatformAccountState(state, runtimeKey);
  }
  return state;
};
export const authorizePlatformAccount = async (input: { authorizationId: string; accountId: string; shareProfile: boolean }) => {
  const runtimeKey = getRuntimeKey();
  return publishNativeLogin(await requestPlatformAccount('/api/platform-account/device/authorize', nativeLoginSchema, 'POST', JSON.stringify(input)), runtimeKey);
};
export const completePlatformAccountMfa = async (input: { authorizationId: string; factor: 'Totp' | 'BackupCode'; code: string }) => {
  const runtimeKey = getRuntimeKey();
  return publishNativeLogin(await requestPlatformAccount('/api/platform-account/device/mfa', nativeLoginSchema, 'POST', JSON.stringify(input)), runtimeKey);
};
export const sendPlatformVerificationCode = (input: { intent: 'register' | 'login'; identifierType: 'email' | 'phone'; identifier: string; referralCode?: string }) =>
  requestPlatformAccount('/api/platform-account/device/code/send', nativeVerificationChallengeSchema, 'POST', JSON.stringify(input));
export const resendPlatformVerificationCode = (input: { verificationId: string }) =>
  requestPlatformAccount('/api/platform-account/device/code/resend', nativeVerificationChallengeSchema, 'POST', JSON.stringify(input));
export const verifyPlatformVerificationCode = async (input: { verificationId: string; code?: string; password?: string; referralCode?: string; identifier?: string }) => {
  const runtimeKey = getRuntimeKey();
  const { identifier, ...payload } = input;
  const state = await requestPlatformAccount('/api/platform-account/device/code/verify', nativeLoginSchema, 'POST', JSON.stringify(payload));
  return publishNativeLogin(state, runtimeKey, identifier);
};
export const passwordLoginPlatformAccount = async (input: { identifierType?: PlatformIdentifierType; identifier?: string; username?: string; password: string }) => {
  const runtimeKey = getRuntimeKey();
  const state = await requestPlatformAccount('/api/platform-account/password-login', nativeLoginSchema, 'POST', JSON.stringify(input));
  return publishNativeLogin(state, runtimeKey, input.identifier ?? input.username);
};

const usageCount = z.string().regex(/^(0|[1-9]\d*)$/);
const usageAsset = z.enum(['CREDIT/6', 'CNY/6', 'LR_QUOTA/0']);
// Match Go strings.TrimSpace nonblank semantics without changing literal identities.
// JavaScript trim additionally strips BOM and does not strip NEL.
const nativeIdentitySchema = z.string().max(128).refine((value) => new TextEncoder().encode(value).length <= 128
  && /\P{White_Space}/u.test(value));
const nativeMeasurementSchema = z.object({
  key: nativeIdentitySchema,
  unit: z.enum(['token', 'character', 'audio_second', 'image', 'request', 'video_second', 'provider_unit']),
  provider_unit: nativeIdentitySchema.optional(),
  // Summary totals aggregate many valid 38-digit source quantities. Keep them exact.
  quantity: z.object({ value: z.string().max(1024).regex(/^(0|[1-9]\d*)$/), scale: z.number().int().min(0).max(9) }),
}).refine((measurement) => (measurement.unit === 'provider_unit') === (measurement.provider_unit !== undefined)
  && (!['token', 'character', 'image', 'request'].includes(measurement.unit) || measurement.quantity.scale === 0));
const nativeUsageSchema = z.array(z.object({
  operation: z.enum(['chat', 'responses', 'embedding', 'rerank', 'speech', 'transcription', 'image_generation', 'image_edit', 'ocr', 'video']),
  measurements: z.array(nativeMeasurementSchema).min(1).max(4096),
})).max(10).refine((groups) => {
  const operations = new Set<string>();
  return groups.every((group) => {
    if (operations.has(group.operation)) return false;
    operations.add(group.operation);
    const dimensions = new Set<string>();
    return group.measurements.every((measurement) => {
      const dimension = JSON.stringify([measurement.key, measurement.unit, measurement.provider_unit]);
      if (dimensions.has(dimension)) return false;
      dimensions.add(dimension);
      switch (measurement.unit) {
        case 'token': return ['chat', 'responses', 'embedding', 'rerank'].includes(group.operation)
          && ['input', 'output', 'cache_read', 'cache_write', 'reasoning'].includes(measurement.key);
        case 'request': return ['chat', 'ocr'].includes(group.operation) && measurement.key === 'requests';
        case 'character': return group.operation === 'speech' && measurement.key === 'characters';
        case 'audio_second': return group.operation === 'transcription' && measurement.key === 'audio';
        case 'image': return ['image_generation', 'image_edit'].includes(group.operation);
        case 'video_second': return group.operation === 'video' && measurement.key === 'video';
        case 'provider_unit': return group.operation === 'video' && measurement.key === 'provider';
      }
    });
  });
});
const usageSummarySchema = z.object({
  visibility: z.enum(['actor', 'account']),
  calls_total: usageCount, settled_calls: usageCount, pending_calls: usageCount, missing_usage_calls: usageCount,
  unknown_calls: usageCount, unknown_time: usageCount,
  usage: z.object({ input: usageCount.optional(), output: usageCount.optional(), cache_read: usageCount.optional(), cache_write: usageCount.optional(), reasoning: usageCount.optional() }),
  usage_complete: z.boolean(),
  native_usage: nativeUsageSchema.optional(),
  usage_coverage: z.object({ legacy_token_calls: usageCount.max(1024), native_metered_calls: usageCount.max(1024) }).optional(),
  charges_by_asset: z.partialRecord(usageAsset, usageCount).optional(),
  refunds_by_asset: z.partialRecord(usageAsset, usageCount).optional(),
});
type UsageProduct = 'superwagie' | 'llmrouter';
const platformUsagePath = (accountId: string, product: UsageProduct) => `/api/platform-account/usage/${encodeURIComponent(accountId)}${product === 'llmrouter' ? '/llmrouter' : ''}`;
export const readPlatformUsageSummary = (accountId: string, product: UsageProduct) => requestPlatformAccount(`${platformUsagePath(accountId, product)}/summary`, usageSummarySchema);

const modelTaskSchema = z.object({
  sessionID: z.string(), taskID: z.string(), actorID: z.string(), accountID: z.string(), model: z.string(), blocked: z.boolean(),
  calls: z.array(z.object({ callID: z.string(), status: z.enum(['PREPARED', 'DISPATCHED', 'DELIVERED', 'UNKNOWN', 'SETTLED', 'RELEASED', 'REJECTED']), asset: z.enum(['CREDIT/6', 'CNY/6', 'LR_QUOTA/0']).optional(), charged: z.string().regex(/^\d+$/).optional() })),
});
export type PlatformModelTask = z.infer<typeof modelTaskSchema>;
const mediaHistorySchema = z.object({ tasks: z.array(z.object({ sessionID: z.string().regex(/^media_[a-f0-9]{32}$/), model: z.string().min(1) })), nextCursor: z.string().regex(/^media_[a-f0-9]{32}$/).nullable() });
export type PlatformMediaHistory = z.infer<typeof mediaHistorySchema>;
export const readPlatformMediaHistory = (after?: string) => requestPlatformAccount(`/api/platform-model/media-tasks${after ? `?after=${encodeURIComponent(after)}` : ''}`, mediaHistorySchema);
export const readPlatformModelTask = async (sessionID: string): Promise<PlatformModelTask | null> => {
  try { return await requestPlatformAccount(`/api/platform-model/sessions/${encodeURIComponent(sessionID)}`, modelTaskSchema); }
  catch (error) { if (error instanceof PlatformAccountError && error.code === 'platform_task_unbound') return null; throw error; }
};
export const reconcilePlatformModelTask = (sessionID: string) => requestPlatformAccount(`/api/platform-model/sessions/${encodeURIComponent(sessionID)}/reconcile`, modelTaskSchema, 'POST');
/** Exact scaled decimal display; only the scale is a JavaScript number. */
export const formatPlatformQuantity = (quantity: { value: string; scale: number }): string => {
  if (quantity.scale === 0) return quantity.value;
  const digits = quantity.value.padStart(quantity.scale + 1, '0');
  return `${digits.slice(0, -quantity.scale)}.${digits.slice(-quantity.scale)}`;
};
