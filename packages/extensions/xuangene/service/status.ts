// Composes the panel-facing status: our own binary probe, one `daemon status`
// call, and the autostart block the CLI reports. Nothing here trusts the CLI's
// own binary block: resolution and source detection are ours (spec §7).
import { jsonNumber, jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import {
  detectManagedBy, hostPlatform, isCleanReleaseVersion, parseCliVersion, resolveBinary, runCli,
  type Arch, type HostOS, type ManagedBy, type RunResult,
} from './cli.ts';

export type Build = 'release' | 'dev' | 'unknown';

export type BinaryInfo = {
  path: string;
  installedVersion: string | null;
  build: Build;
  managedBy: ManagedBy;
  os: HostOS | null;
  arch: Arch | null;
};

export type RunningInfo = {
  running: boolean;
  state: string;
  version: string | null;
  pid: number | null;
  startedAt: string | null;
  /** Tasks in flight. A restart would fail them, so an update waits for zero. */
  tasks: number;
  /**
   * Tasks the daemon is actively working on, including preparing/waiting
   * phases; null when the CLI did not report it. Never treat null as zero.
   */
  activeTasks?: number | null;
};

export type AutostartState = 'enabled' | 'disabled' | 'unsupported' | 'unknown';
export type AutostartInfo = { state: AutostartState; method?: string; detail?: string };

export type JobPhaseView = 'script' | 'setup' | 'login' | 'workspace' | 'daemon' | 'done' | 'start' | 'update';

export type StatusView = {
  ok: boolean;
  code?: string;
  reason?: string;
  binary: BinaryInfo | null;
  running?: RunningInfo;
  autostart: AutostartInfo;
  update: null;
  platform: { hostname: string; user: string; os: HostOS; arch: Arch };
  desktopSession: boolean;
  busy: JsonValue | null;
  /** True when a release source is available for a first install. */
  installAvailable?: boolean;
  /** True while the channel probe that decides `installAvailable` is in flight. */
  probing?: boolean;
  /** Why the install script could not be reached; the panel turns it into words. */
  installReason?: string | null;
  /** Last terminal failure; cleared when a new job starts. */
  lastError?: { code: string; message: string; detail?: string } | null;
  /** Detail for a non-ok top-level status (daemon probe failure). */
  detail?: string;
};

export type StatusDeps = {
  resolveBinary: () => string | null;
  runCli: (binary: string, args: string[], timeoutMs: number, managedBy: ManagedBy) => Promise<RunResult>;
  detectManagedBy: (binary: string) => Promise<ManagedBy>;
  platform: () => StatusView['platform'];
  desktopSession: () => boolean;
  busy: () => JsonValue | null;
};

const STATUS_TIMEOUT_MS = 3000;

const desktopSessionFor = (): boolean => {
  if (process.platform === 'linux') {
    return Boolean(process.env.XDG_SESSION_TYPE || process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  }
  return true;
};

export const defaultDeps: StatusDeps = {
  resolveBinary,
  runCli,
  detectManagedBy,
  platform: hostPlatform,
  desktopSession: desktopSessionFor,
  busy: () => null,
};

const normalizeOs = (value: JsonValue | undefined): HostOS | null => (
  value === 'windows' || value === 'macos' || value === 'linux' ? value : null
);
const normalizeArch = (value: JsonValue | undefined): Arch | null => (
  value === 'amd64' || value === 'arm64' ? value : null
);

export const normalizeAutostart = (raw: JsonValue | undefined): AutostartInfo => {
  const value = jsonRow(raw) ?? {};
  const state = value.state === 'enabled' || value.state === 'disabled' || value.state === 'unsupported' || value.state === 'unknown'
    ? value.state
    : 'unknown';
  const result: AutostartInfo = { state };
  const method = jsonText(value.method);
  const detail = jsonText(value.detail);
  if (method) result.method = method;
  if (detail) result.detail = detail;
  return result;
};

// Only the CLI's own marker is trusted. A missing marker stays `unknown` so the
// upgrade gate can fall back to the version string; it must not be guessed here.
const buildOf = (reported: JsonValue | undefined): Build => (
  reported === 'release' || reported === 'dev' ? reported : 'unknown'
);

export type UpgradeGate =
  | { ok: true }
  | { ok: false; code: 'non-release-build' | 'cli-too-old'; message: string };

/**
 * Spec §9: `release` upgrades, `dev` refuses, and only a missing marker falls
 * back to the version string. A `release` build's odd version (1.1.6-hotfix)
 * stays upgradeable, which a version regex would have banned forever.
 */
export const upgradeGate = (build: Build, version: string | null): UpgradeGate => {
  if (build === 'release') return { ok: true };
  if (build === 'dev') {
    return { ok: false, code: 'non-release-build', message: '当前 CLI 是非发布构建（dev），扩展不会自动覆盖' };
  }
  return isCleanReleaseVersion(version)
    ? { ok: true }
    : { ok: false, code: 'cli-too-old', message: '当前 CLI 版本过旧，请手动升级' };
};

const CAPABILITY_MISSING = ['unknown flag', 'unknown shorthand flag', 'unknown command', 'flag provided but not defined'];

/** The only stderr reading allowed (spec §11): four fixed strings, case-insensitive. */
export const isCapabilityMissing = (stderr: string): boolean => {
  const lower = stderr.toLowerCase();
  return CAPABILITY_MISSING.some((needle) => lower.includes(needle));
};

export type VersionProbe =
  | { kind: 'installed'; version: string; json: JsonValue | null }
  | { kind: 'cli-too-old' }
  | { kind: 'binary-not-runnable' };

/**
 * Spec §11: try `--output json`; only a capability-missing stderr means an old
 * CLI and earns a plain retry. Judge on fs + execute + parse, never on errno,
 * because Windows reports each failure (AV block, wrong arch, corruption) with
 * a different code.
 */
export const probeVersion = async (runCliImpl: StatusDeps['runCli'], binary: string): Promise<VersionProbe> => {
  const flagged = await runCliImpl(binary, ['version', '--output', 'json'], STATUS_TIMEOUT_MS, 'unknown');
  let result = flagged;
  if (flagged.timedOut || flagged.code !== 0) {
    if (!isCapabilityMissing(flagged.stderr)) return { kind: 'binary-not-runnable' };
    result = await runCliImpl(binary, ['version'], STATUS_TIMEOUT_MS, 'unknown');
  }
  if (result.timedOut || result.code !== 0) return { kind: 'binary-not-runnable' };
  const version = parseCliVersion(result.stdout);
  if (version) return { kind: 'installed', version, json: parseJson(result.stdout) };
  if (/xuangene/i.test(result.stdout)) return { kind: 'cli-too-old' };
  return { kind: 'binary-not-runnable' };
};

// Last non-empty stderr line, trimmed and capped. We show it, we never parse it.
export const stderrTail = (stderr: string): string => {
  const lines = stderr.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim() !== '');
  return (lines[lines.length - 1] ?? '').slice(0, 200);
};

export const probeDetail = (probed: JsonRow | null, daemon: RunResult): string | undefined => {
  // The CLI's failure branch carries `message` (err.Error()), not `detail`.
  const reported = jsonText(probed?.message) ?? jsonText(probed?.detail);
  if (reported) return reported.slice(0, 200);
  if (daemon.timedOut) return `本地 CLI ${STATUS_TIMEOUT_MS / 1000} 秒未返回`;
  return stderrTail(daemon.stderr) || undefined;
};

export const composeStatus = async (overrides: Partial<StatusDeps> = {}): Promise<StatusView> => {
  const deps: StatusDeps = { ...defaultDeps, ...overrides };
  const platform = deps.platform();
  const desktopSession = deps.desktopSession();
  const binary = deps.resolveBinary();
  if (!binary) {
    return {
      ok: true,
      reason: 'cli-not-installed',
      binary: null,
      autostart: { state: 'unknown' },
      update: null,
      platform,
      desktopSession,
      busy: deps.busy(),
    };
  }

  const probe = await probeVersion(deps.runCli, binary);
  const managedBy = await deps.detectManagedBy(binary);
  const version = probe.kind === 'installed' ? jsonRow(probe.json) : null;
  const info: BinaryInfo = {
    path: binary,
    installedVersion: probe.kind === 'installed' ? probe.version : null,
    build: buildOf(undefined),
    managedBy,
    os: normalizeOs(version?.os),
    arch: normalizeArch(version?.arch),
  };
  if (probe.kind !== 'installed') {
    return {
      ok: false,
      code: probe.kind,
      binary: info,
      autostart: { state: 'unknown' },
      update: null,
      platform,
      desktopSession,
      busy: deps.busy(),
    };
  }

  const daemon = await deps.runCli(binary, ['daemon', 'status', '--output', 'json'], STATUS_TIMEOUT_MS, managedBy);
  const probed = jsonRow(parseJson(daemon.stdout));
  if (daemon.timedOut || daemon.code !== 0 || !probed) {
    return {
      ok: false,
      // A port clash must not read as "no response": timeout is only a timeout.
      code: jsonText(probed?.code) ?? (daemon.timedOut ? 'daemon-timeout' : 'daemon-error'),
      detail: probeDetail(probed, daemon),
      binary: info,
      running: { running: false, state: 'unresponsive', version: null, pid: null, startedAt: null, tasks: 0, activeTasks: null },
      autostart: normalizeAutostart(probed?.autostart),
      update: null,
      platform,
      desktopSession,
      busy: deps.busy(),
    };
  }

  const state = jsonText(probed.status) ?? 'unknown';
  const reportedBuild = jsonRow(probed.binary)?.build;
  return {
    ok: true,
    binary: { ...info, build: buildOf(reportedBuild) },
    running: {
      running: state === 'running' || state === 'starting',
      state,
      version: jsonText(probed.cli_version),
      pid: jsonNumber(probed.pid),
      startedAt: jsonText(probed.started_at),
      tasks: jsonNumber(probed.running_task_count) ?? 0,
      activeTasks: jsonNumber(probed.active_task_count),
    },
    autostart: normalizeAutostart(probed.autostart),
    update: null,
    platform,
    desktopSession,
    busy: deps.busy(),
  };
};
