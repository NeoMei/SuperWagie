// Identity probe, handoff login and daemon guard for the local Xuangene CLI.
// The CLI's JSON status is the only authority; this module never reads the CLI
// credential file and never logs or persists the handoff code.
import fs from 'node:fs/promises';

import { jsonRow, jsonText, parseJson, type JsonValue } from '../shared/json.ts';
import { cliEnv, runCli as defaultRunCli, runProcess as defaultRunProcess, type ManagedBy, type RunResult } from './cli.ts';
import { isCapabilityMissing } from './status.ts';

export const AUTH_STATUS_TIMEOUT_MS = 3_000;
export const LOGIN_TIMEOUT_MS = 15_000;

export type GuardCode = 'identity_mismatch' | 'identity_required' | 'token_invalid' | 'auth_status_failed' | 'server_mismatch';

export type IdentityView =
  | { ok: true; authenticated: true; unihubUserId: string | null; serverUrl: string }
  | { ok: true; authenticated: false; code: GuardCode }
  | { ok: false; code: 'cli-too-old' | 'auth_status_failed' | 'cli-not-installed' };

export type GuardResult = { ok: true; skipped?: boolean } | { ok: false; code: GuardCode };

export type LoginRequest = { handoffCode: string; expectedUserId: string; expectedServerUrl: string };

export type LoginResult =
  | { ok: true; identity: { authenticated: true; unihubUserId: string | null; serverUrl: string } }
  | { ok: false; code: string; message: string; detail?: string };

export type IdentityDeps = {
  resolveBinary: () => string | null;
  managedByOf: (binary: string) => Promise<ManagedBy>;
  runCli?: (binary: string, args: string[], timeoutMs: number, managedBy: ManagedBy) => Promise<RunResult>;
  runProcess?: (command: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<RunResult>;
  binaryEnv?: (binary: string, managedBy: ManagedBy) => NodeJS.ProcessEnv;
  fingerprint?: (binary: string) => Promise<string>;
  statusTimeoutMs?: number;
  loginTimeoutMs?: number;
};

type Probe =
  | { ok: true; authenticated: true; serverUrl: string; unihubUserId: string | null }
  | { ok: true; authenticated: false; code: string }
  | { ok: false; code: 'cli-too-old' | 'auth_status_failed' };

export const normalizeServerUrl = (value: string | null | undefined): string => (
  (value ?? '').trim().replace(/\/+$/, '')
);

/** Handoff codes are opaque URL-safe tokens; anything else is refused before it reaches env. */
export const parseHandoffCode = (value: JsonValue | undefined): string | null => {
  const text = (jsonText(value) ?? '').trim();
  return /^[A-Za-z0-9_-]{16,256}$/.test(text) ? text : null;
};

const isJsonBoolean = (value: JsonValue | undefined): value is boolean => value === true || value === false;

export const identityErrorMessage = (code: string): string => {
  switch (code) {
    case 'identity_mismatch': return '本机璇玑 CLI 登录的账号与当前犇马账号不一致';
    case 'identity_required': return '本机璇玑 CLI 尚未登录';
    case 'token_invalid': return '本机璇玑 CLI 登录已失效';
    case 'auth_status_failed': return '无法读取本机璇玑 CLI 的登录状态';
    case 'server_mismatch': return '本机璇玑 CLI 连接的服务器与犇马不一致';
    case 'cli-too-old': return '当前 CLI 版本过旧，请手动升级';
    case 'cli-not-installed': return 'xuangene 还没有安装';
    case 'login_failed': return '璇玑登录失败';
    case 'identity_busy': return '另一个身份操作还在进行';
    case 'busy': return '另一个身份操作还在进行';
    default: return code;
  }
};

const errorCodeForStatus = (code: string): GuardCode => {
  if (code === 'not_authenticated') return 'identity_required';
  if (code === 'invalid_token') return 'token_invalid';
  return 'auth_status_failed';
};

const cleanOutput = (text: string, secret: string): string => {
  const redacted = secret ? text.split(secret).join('***') : text;
  return redacted.trim().slice(-2000);
};

const defaultFingerprint = async (binary: string): Promise<string> => {
  const stat = await fs.stat(binary).catch(() => null);
  return `${binary}\u0000${stat?.mtimeMs ?? 0}\u0000${stat?.size ?? 0}`;
};

export const createIdentityLock = () => {
  let busy = false;
  return async <T>(busyValue: T, run: () => Promise<T>): Promise<T> => {
    if (busy) return busyValue;
    busy = true;
    try {
      return await run();
    } finally {
      busy = false;
    }
  };
};

export const createIdentityService = (deps: IdentityDeps) => {
  const runCli = deps.runCli ?? defaultRunCli;
  const runProcess = deps.runProcess ?? defaultRunProcess;
  const binaryEnv = deps.binaryEnv ?? cliEnv;
  const fingerprint = deps.fingerprint ?? defaultFingerprint;
  const statusTimeoutMs = deps.statusTimeoutMs ?? AUTH_STATUS_TIMEOUT_MS;
  const loginTimeoutMs = deps.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
  // Only an old-CLI verdict is cached, keyed by the binary on disk. Timeouts
  // and network failures must retry on the next action.
  const oldCli = new Set<string>();

  const authStatus = async (binary: string, managedBy: ManagedBy): Promise<Probe> => {
    const mark = await fingerprint(binary);
    if (oldCli.has(mark)) return { ok: false, code: 'cli-too-old' };
    let run: RunResult;
    try {
      run = await runCli(binary, ['auth', 'status', '--output', 'json'], statusTimeoutMs, managedBy);
    } catch {
      return { ok: false, code: 'auth_status_failed' };
    }
    if (run.timedOut) return { ok: false, code: 'auth_status_failed' };
    const row = jsonRow(parseJson(run.stdout));
    if (row !== null && isJsonBoolean(row.authenticated)) {
      if (row.authenticated === true) {
        return {
          ok: true,
          authenticated: true,
          serverUrl: jsonText(row.server_url) ?? '',
          unihubUserId: jsonText(jsonRow(row.user)?.unihub_user_id),
        };
      }
      return { ok: true, authenticated: false, code: jsonText(row.code) ?? 'request_failed' };
    }
    const output = `${run.stdout}\n${run.stderr}`;
    if (row !== null || (run.code !== 0 && isCapabilityMissing(output)) || (run.code === 0 && run.stdout.trim() !== '')) {
      oldCli.add(mark);
      return { ok: false, code: 'cli-too-old' };
    }
    return { ok: false, code: 'auth_status_failed' };
  };

  const evaluate = (probe: Probe, expectedUserId: string, expectedServerUrl: string): GuardResult => {
    if (!probe.ok) return { ok: false, code: 'auth_status_failed' };
    if (!probe.authenticated) return { ok: false, code: errorCodeForStatus(probe.code) };
    if (normalizeServerUrl(probe.serverUrl) !== normalizeServerUrl(expectedServerUrl)) {
      return { ok: false, code: 'server_mismatch' };
    }
    if (!probe.unihubUserId || probe.unihubUserId !== expectedUserId) {
      return { ok: false, code: 'identity_mismatch' };
    }
    return { ok: true };
  };

  const getIdentity = async (): Promise<IdentityView> => {
    const binary = deps.resolveBinary();
    if (!binary) return { ok: false, code: 'cli-not-installed' };
    const managedBy = await deps.managedByOf(binary);
    const probe = await authStatus(binary, managedBy);
    if (!probe.ok) return { ok: false, code: probe.code };
    if (probe.authenticated) {
      return {
        ok: true,
        authenticated: true,
        unihubUserId: probe.unihubUserId,
        serverUrl: normalizeServerUrl(probe.serverUrl),
      };
    }
    return { ok: true, authenticated: false, code: errorCodeForStatus(probe.code) };
  };

  const guard = async (expected: { expectedUserId: string; expectedServerUrl: string }): Promise<GuardResult> => {
    const binary = deps.resolveBinary();
    if (!binary) return { ok: true, skipped: true };
    const managedBy = await deps.managedByOf(binary);
    const probe = await authStatus(binary, managedBy);
    if (!probe.ok && probe.code === 'cli-too-old') return { ok: true, skipped: true };
    return evaluate(probe, expected.expectedUserId, expected.expectedServerUrl);
  };

  const login = async (input: LoginRequest): Promise<LoginResult> => {
    const binary = deps.resolveBinary();
    if (!binary) return { ok: false, code: 'cli-not-installed', message: identityErrorMessage('cli-not-installed') };
    const managedBy = await deps.managedByOf(binary);
    const env: NodeJS.ProcessEnv = { ...binaryEnv(binary, managedBy), XUANGENE_UNIHUB_HANDOFF: input.handoffCode };
    let run: RunResult;
    try {
      run = await runProcess(binary, ['login', '--unihub-handoff'], loginTimeoutMs, env);
    } catch {
      return { ok: false, code: 'login_failed', message: identityErrorMessage('login_failed') };
    }
    if (run.timedOut) {
      return { ok: false, code: 'login_failed', message: '登录超时' };
    }
    if (run.code !== 0) {
      const detail = cleanOutput(`${run.stdout}\n${run.stderr}`, input.handoffCode);
      const failure: LoginResult & { ok: false } = {
        ok: false,
        code: 'login_failed',
        message: identityErrorMessage('login_failed'),
      };
      if (detail) failure.detail = detail;
      return failure;
    }
    const probe = await authStatus(binary, managedBy);
    if (!probe.ok) {
      return { ok: false, code: probe.code, message: identityErrorMessage(probe.code) };
    }
    const verdict = evaluate(probe, input.expectedUserId, input.expectedServerUrl);
    if (!verdict.ok) {
      return { ok: false, code: verdict.code, message: identityErrorMessage(verdict.code) };
    }
    return {
      ok: true,
      identity: {
        authenticated: true,
        unihubUserId: probe.unihubUserId,
        serverUrl: normalizeServerUrl(probe.serverUrl),
      },
    };
  };

  return { getIdentity, guard, login };
};
