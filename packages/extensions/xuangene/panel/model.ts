// Panel-side normalizer: every field of the service payload is optional and
// must degrade to `unknown`, never throw. Panels ship independently of the CLI.
import {
  jsonNumber, jsonRow, jsonText,
  type JsonRow, type JsonValue,
} from '../shared/json.ts';

export type BinaryView = {
  path: string;
  installedVersion: string | null;
  build: string | null;
  managedBy: string | null;
  os: string | null;
  arch: string | null;
};

export type RunningView = {
  running: boolean;
  state: string;
  version: string | null;
  pid: number | null;
  startedAt: string | null;
  /** Tasks in flight; an update waits for zero. */
  tasks: number;
};

export type AutostartView = { state: string; method: string | null; detail: string | null };

export type StatusView = {
  ok: boolean;
  code: string | null;
  detail: string | null;
  reason: string | null;
  binary: BinaryView | null;
  running: RunningView;
  autostart: AutostartView;
  platform: { hostname: string; os: string | null; arch: string | null };
  desktopSession: boolean;
  busy: JsonRow | null;
  /** True once a release source is compiled in: the static manifest can install without a CLI. */
  installAvailable: boolean;
  /** The channel probe behind `installAvailable` has not answered yet. */
  probing: boolean;
  /** Last terminal job failure, so a failed first install stays visible. */
  lastError: { code: string; message: string } | null;
  /** Why the installer script probe failed (`HTTP 500`, a DNS message, …). */
  installReason: string | null;
};

export type PanelKind = 'not-installed' | 'running' | 'stopped' | 'unresponsive' | 'error';

export const normalizeStatus = (raw: JsonValue | undefined): StatusView => {
  const value = jsonRow(raw) ?? {};
  const binary = jsonRow(value.binary);
  const running = jsonRow(value.running) ?? {};
  const autostart = jsonRow(value.autostart) ?? {};
  const platform = jsonRow(value.platform) ?? {};
  const lastError = jsonRow(value.lastError);
  return {
    ok: value.ok === true,
    code: jsonText(value.code),
    detail: jsonText(value.detail),
    reason: jsonText(value.reason),
    binary: binary ? {
      path: jsonText(binary.path) ?? '',
      installedVersion: jsonText(binary.installedVersion),
      build: jsonText(binary.build),
      managedBy: jsonText(binary.managedBy),
      os: jsonText(binary.os),
      arch: jsonText(binary.arch),
    } : null,
    running: {
      running: running.running === true,
      state: jsonText(running.state) ?? 'unknown',
      version: jsonText(running.version),
      pid: jsonNumber(running.pid),
      startedAt: jsonText(running.startedAt),
      tasks: jsonNumber(running.tasks) ?? 0,
    },
    autostart: {
      state: jsonText(autostart.state) ?? 'unknown',
      method: jsonText(autostart.method),
      detail: jsonText(autostart.detail),
    },
    platform: { hostname: jsonText(platform.hostname) ?? '', os: jsonText(platform.os), arch: jsonText(platform.arch) },
    desktopSession: value.desktopSession !== false,
    busy: jsonRow(value.busy),
    installAvailable: value.installAvailable === true,
    probing: value.probing === true,
    lastError: lastError
      ? { code: jsonText(lastError.code) ?? '', message: jsonText(lastError.message) ?? '' }
      : null,
    installReason: jsonText(value.installReason),
  };
};

export const kindOf = (status: StatusView): PanelKind => {
  if (!status.ok) return status.code === 'daemon-timeout' ? 'unresponsive' : 'error';
  if (!status.binary) return 'not-installed';
  const state = status.running.state;
  if (state === 'unresponsive') return 'unresponsive';
  return status.running.running ? 'running' : 'stopped';
};

/** Disk version and running version differ: the daemon still runs the replaced inode. */
export const versionMismatch = (status: StatusView): { running: string; disk: string } | null => {
  const disk = status.binary?.installedVersion;
  const live = status.running.version;
  if (!disk || !live || disk === live) return null;
  return { running: live, disk };
};

/** The CLI binary may be a different architecture than the host (Rosetta). */
export const archMismatch = (status: StatusView): { binary: string; host: string } | null => {
  const binary = status.binary?.arch;
  const host = status.platform.arch;
  if (!binary || !host || binary === host) return null;
  return { binary, host };
};

export type UpdateView = {
  available: boolean;
  latest: string | null;
  /** CLI's own diagnosis (`up-to-date` / `newer-available` / `dev-build`); never a decision input. */
  checkReason: string | null;
  errorCode: string | null;
};

/** `update --check` answer, tolerant of both an update and a payload error. */
export const normalizeCheck = (raw: JsonValue | undefined): UpdateView => {
  const value = jsonRow(raw) ?? {};
  const ok = value.ok === true;
  return {
    available: ok && value.update_available === true,
    latest: ok ? jsonText(value.latest) : null,
    checkReason: jsonText(value.reason),
    errorCode: ok ? null : jsonText(value.code) ?? 'release-check-failed',
  };
};

export type JobView = {
  id: string | null;
  kind: 'install' | 'update' | 'setup' | null;
  state: 'running' | 'done' | 'failed' | 'cancelled' | 'unknown';
  phase: string;
  loginUrl: string | null;
  account: string | null;
  /** One line of live output from the running step. */
  marker: string | null;
  /** Raw output tail, shown on the failure screen. */
  tail: string[];
  /** A machine note for a second fact the result cannot carry. */
  note: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** A machine note for a second fact the error code cannot carry. */
  errorNote: string | null;
};

/** A finished job says "installed"; that is the whole truth only if the daemon is up. */
export const jobOutcome = (status: StatusView | null): 'done' | 'done-stopped' => (
  status && status.ok && status.binary && !status.running.running ? 'done-stopped' : 'done'
);

const textList = (value: JsonValue | undefined): string[] => (
  Array.isArray(value) ? value.flatMap((item) => jsonText(item) ?? []) : []
);

export const normalizeJob = (raw: JsonValue | undefined): JobView => {
  const value = jsonRow(raw) ?? {};
  const error = jsonRow(value.error) ?? {};
  const state = value.state === 'running' || value.state === 'done' || value.state === 'failed' || value.state === 'cancelled'
    ? value.state
    : 'unknown';
  const kind = value.kind === 'install' || value.kind === 'update' || value.kind === 'setup' ? value.kind : null;
  // A 404 job (service restarted mid-job) puts the code at the top level, not in
  // `error`; without this the panel showed the generic "status unknown" copy.
  return {
    id: jsonText(value.id),
    kind,
    state,
    phase: jsonText(value.phase) ?? 'script',
    loginUrl: jsonText(value.loginUrl),
    account: jsonText(value.account),
    marker: jsonText(value.marker),
    tail: textList(value.tail),
    note: jsonText(value.note),
    errorCode: jsonText(error.code) ?? (state === 'unknown' ? jsonText(value.code) : null),
    errorMessage: jsonText(error.message),
    errorNote: jsonText(error.note),
  };
};
