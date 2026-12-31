import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import { createChannelProbe } from './channel.ts';
import {
  HOST_OS, detectManagedBy, installTargetPath, resolveBinary, runCli, type ManagedBy, type RunResult,
} from './cli.ts';
import { InstallError, acquireInstallLock } from './install.ts';
import {
  installScriptUrl, probeInstallScript, runInstallScript, runSetup, serverUrlFrom,
  type InstallDeps, type InstallProgress,
} from './installer.ts';
import {
  createIdentityLock, createIdentityService, identityErrorMessage, parseHandoffCode, type LoginRequest,
} from './identity.ts';
import {
  composeStatus, isCapabilityMissing, normalizeAutostart, probeVersion, stderrTail, upgradeGate,
  type JobPhaseView, type StatusView,
} from './status.ts';
import { CLI_UPDATE_TIMEOUT_MS, cliUpdate } from './update.ts';
import {
  collectWorkspaceDeliveries, collectWorkspaceTasks, createTaskReplyCache, createWorkspaceCooldown, interpretRun,
  interpretWorkspaceList, isNotFoundRetryableAck, maxCharsFrom, parseDeliveryAckRequest, statDirectory, taskBindArgs,
  taskClaimArgs, taskDeliveriesArgs, taskDeliveryAckArgs, taskListArgs, taskShowArgs, workspaceListArgs,
  type BindRequest, type TaskReply, type WorkspaceProbe,
} from './tasks.ts';
import { createGroupRoutes } from './groupRoutes.ts';
import { createWorkspaceInviteRoutes } from './workspaceInvites.ts';
import { clampWait, createTeamEventsClient, readDaemonStatus } from './teamEvents.ts';
import {
  clampServiceWait, createTaskEventsDaemonClient, createTaskEventsHub, createTaskEventsLoop,
  parseTaskEventsAfter,
} from './taskEvents.ts';

// Windows refuses to rename a directory that some process uses as its cwd, and
// the host spawns services with cwd = package directory. Leaving it keeps the
// built-in bundle locked while dev runs; everything below uses absolute paths.
process.chdir(os.tmpdir());

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const logFile = path.join(os.homedir(), '.xuangene', 'daemon.log');
const LOG_TAIL_BYTES = 64 * 1024;
const DAEMON_TIMEOUT_MS = 15_000;
// `daemon start` polls its own health endpoint for up to 45s; the probe budget
// would kill it mid-start and call a slow cold start "not running".
const DAEMON_START_TIMEOUT_MS = 60_000;
const AUTOSTART_TIMEOUT_MS = 15_000;
const RELEASE_TIMEOUT_MS = 10_000;
const VERSION_TIMEOUT_MS = 3_000;
// Below the guest's 20s request budget, so a hung CLI comes back as a timeout
// reply instead of a transport failure the panel cannot explain.
const TASK_TIMEOUT_MS = 15_000;
const BODY_MAX_BYTES = 64 * 1024;

const json = (res: http.ServerResponse, status: number, body: JsonValue): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const text = (res: http.ServerResponse, status: number, body: string): void => {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
};

// ---- jobs: memory only; a service restart drops them and the panel says so.

type Failure = { code: string; message: string; detail?: string; note?: string };

type Job = {
  id: string;
  kind: 'install' | 'update' | 'setup';
  state: 'running' | 'done' | 'failed' | 'cancelled';
  phase: JobPhaseView;
  error: Failure | null;
  loginUrl: string | null;
  account: string | null;
  marker: string | null;
  /** Raw output tail; the failure screen shows it instead of opening a log. */
  tail: string[];
  note: string | null;
};

const jobs = new Map<string, Job>();
let runningJob: string | null = null;
let lastFailure: Failure | null = null;
/** A cancel that arrives between two phases still has to stop the job. */
const cancellations = new Set<string>();
/** The child to kill, registered by the phase that is running. */
const childKills = new Map<string, () => void>();

const busy = (): { id: string; kind: string; phase: string } | null => {
  if (!runningJob) return null;
  const job = jobs.get(runningJob);
  return job ? { id: job.id, kind: job.kind, phase: job.phase } : null;
};

const startJob = (kind: Job['kind'], task: (job: Job) => Promise<void>): string | null => {
  if (runningJob) return null;
  const job: Job = {
    id: randomUUID(), kind, state: 'running',
    phase: kind === 'update' ? 'update' : kind === 'setup' ? 'setup' : 'script',
    error: null, loginUrl: null, account: null, marker: null, tail: [], note: null,
  };
  jobs.set(job.id, job);
  runningJob = job.id;
  lastFailure = null;
  while (jobs.size > 20) {
    const oldest = jobs.keys().next().value;
    if (oldest === undefined || oldest === runningJob) break;
    jobs.delete(oldest);
  }
  void task(job)
    .then(() => { job.state = 'done'; })
    .catch((error) => {
      job.state = error instanceof InstallError && error.code === 'cancelled' ? 'cancelled' : 'failed';
      job.error = error instanceof InstallError
        ? { code: error.code, message: error.message, note: error.note }
        : { code: 'install-failed', message: error instanceof Error ? error.message : String(error) };
      if (job.state === 'failed') lastFailure = job.error;
      if (job.error.code === 'install-failed') console.error('xuangene install failed:', job.error.message);
    })
    .finally(() => {
      cancellations.delete(job.id);
      childKills.delete(job.id);
      runningJob = null;
    });
  return job.id;
};

const managedByOf = async (binary: string): Promise<ManagedBy> => detectManagedBy(binary);

const identityService = createIdentityService({ resolveBinary, managedByOf });

// Shared lock: a login and a guarded start/restart must not consume two codes
// or interleave against the same CLI config. Stop stays unguarded and unlocked.
const withIdentityLock = createIdentityLock();

// Probed once per binary *and observed version*: old CLIs have no
// `daemon autostart`, and polling it every 30s would spawn a process that always
// fails. Keying on the path alone kept saying "unsupported" after the user
// replaced the file in place with a newer CLI.
const autostartCapable = new Map<string, { version: string | null; capable: boolean }>();

const supportsAutostart = async (binary: string, managedBy: ManagedBy, version: string | null): Promise<boolean> => {
  const cached = autostartCapable.get(binary);
  if (cached && cached.version === version) return cached.capable;
  const run = await runCli(binary, ['daemon', 'autostart', '--help'], VERSION_TIMEOUT_MS, managedBy);
  const text = `${run.stdout}\n${run.stderr}`;
  const unknownCommand = /unknown command/i.test(text);
  const capable = run.code === 0 && !unknownCommand && /autostart/i.test(text);
  // Only a definite answer is worth remembering. A timeout or a transient exit
  // would otherwise pin "unsupported" to this version forever.
  if (run.code === 0 || unknownCommand) autostartCapable.set(binary, { version, capable });
  return capable;
};

// The button is enabled only when the environment actually publishes an
// installer script. The probe reads headers and drops the body; the script is
// not downloaded twice.
let installProbeReason: string | null = null;

const probeScript = async (): Promise<boolean> => {
  const probe = await probeInstallScript(installScriptUrl(serverUrlFrom(process.env), HOST_OS));
  installProbeReason = probe.reason;
  return probe.ok;
};

const installChannel = createChannelProbe(probeScript);

const status = async (): Promise<StatusView> => {
  const view = await composeStatus({ busy });
  const autostart = view.binary && !await supportsAutostart(view.binary.path, view.binary.managedBy, view.binary.installedVersion)
    ? { state: 'unsupported' as const, detail: 'cli-too-old' }
    : view.autostart;
  // Only the first-install path needs a reachable channel; asking on every poll
  // of an installed machine would be a request nobody reads.
  const channel = view.binary ? { ok: true, probing: false } : installChannel();
  return {
    ...view,
    autostart,
    installAvailable: channel.ok,
    probing: channel.probing,
    installReason: channel.ok ? null : installProbeReason,
    lastError: lastFailure,
  };
};

// ---- daemon and autostart

/**
 * `status` is only attached on success. Re-probing after a failure made the
 * worst case 15s (command) + 9s (probe) and the SDK gives up at 20s, so the
 * panel reported "service unavailable" while the command had actually worked.
 * A timeout is already the answer "it did not respond"; the panel re-reads
 * /status right after anyway.
 */
const daemonAction = async (args: string[]): Promise<{ ok: boolean; exitCode: number; code?: string; detail?: string; status?: StatusView }> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, exitCode: -1, code: 'cli-not-installed' };
  const run = await runCli(binary, args, DAEMON_TIMEOUT_MS, await managedByOf(binary));
  // daemon start/stop/restart take no --output flag; their failure is the exit
  // code plus stderr. There is no JSON code to pass through.
  if (run.timedOut || run.code !== 0) {
    const failure: Failure = run.timedOut
      ? { code: 'daemon-timeout', message: `daemon ${DAEMON_TIMEOUT_MS / 1000} 秒内没有返回` }
      : { code: 'daemon-error', message: 'daemon 命令失败' };
    const detail = stderrTail(run.stderr);
    if (detail) failure.detail = detail;
    lastFailure = failure;
    return { ok: false, exitCode: run.code, code: failure.code, detail: failure.detail };
  }
  // A daemon command that worked is the fix for whatever failed before; the
  // panel would otherwise keep the old red line beside "running".
  lastFailure = null;
  return { ok: true, exitCode: 0, status: await status() };
};

const autostartAction = async (enabled: boolean): Promise<{ ok: boolean; exitCode: number; autostart: StatusView['autostart'] }> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, exitCode: -1, autostart: { state: 'unknown' } };
  const managedBy = await managedByOf(binary);
  // The capability cache is version-keyed; one probe earns it.
  const probed = await probeVersion(runCli, binary);
  const version = probed.kind === 'installed' ? probed.version : null;
  if (!await supportsAutostart(binary, managedBy, version)) {
    return { ok: false, exitCode: -1, autostart: { state: 'unsupported', detail: 'cli-too-old' } };
  }
  const run = await runCli(binary, ['daemon', 'autostart', enabled ? 'enable' : 'disable'], AUTOSTART_TIMEOUT_MS, managedBy);
  // Exit code says whether the attempt worked; the state block says what the
  // machine ended up with. `unsupported` is an answer, not a failure.
  // A failure does not re-probe: 15s + 9s would exceed the SDK's 20s budget, and
  // the panel re-reads /status immediately anyway.
  if (run.timedOut || run.code !== 0) return { ok: false, exitCode: run.code, autostart: { state: 'unknown' } };
  const next = await status();
  return { ok: true, exitCode: 0, autostart: normalizeAutostart(next.autostart) };
};

// ---- release metadata (read-only, never in /status)

const releaseCall = async (): Promise<JsonValue> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, code: 'cli-not-installed', message: 'no xuangene binary to ask' };
  const run = await runCli(binary, ['update', '--check', '--output', 'json'], RELEASE_TIMEOUT_MS, await managedByOf(binary));
  if (run.timedOut) return { ok: false, code: 'release-check-failed', message: 'update timed out' };
  const parsed = parseJson(run.stdout);
  if (parsed !== null) return parsed;
  const output = `${run.stdout}\n${run.stderr}`.trim();
  // A CLI older than `update --check` answers "unknown flag"; there is no static
  // fallback anymore, so name the only path that works for the user.
  if (run.code !== 0 && isCapabilityMissing(output)) {
    return { ok: false, code: 'cli-too-old', message: '当前 CLI 版本太老，无法在线检查更新，请按官方文档重新安装' };
  }
  return {
    ok: false,
    code: 'release-check-failed',
    message: `exit ${run.code}`,
    detail: output,
  };
};

const releaseCheck = async (): Promise<JsonValue> => {
  const view = await composeStatus();
  const binary = view.binary;
  if (!binary) return releaseCall();
  const gate = upgradeGate(binary.build, binary.installedVersion);
  if (!gate.ok) return { ok: false, code: gate.code, message: gate.message };
  // The CLI owns its own channel; there is no static fallback to read anymore.
  // An old CLI without `--check` answers with its own capability-missing error.
  return releaseCall();
};

// ---- install / update / setup jobs

const daemonIsRunning = async (binary: string): Promise<boolean> => {
  const run = await runCli(binary, ['daemon', 'status', '--output', 'json'], VERSION_TIMEOUT_MS, await managedByOf(binary));
  if (run.timedOut || run.code !== 0) return false;
  const state = jsonText(jsonRow(parseJson(run.stdout))?.status);
  return state === 'running' || state === 'starting';
};

const startDaemon = async (binary: string): Promise<boolean> => {
  await runCli(binary, ['daemon', 'start'], DAEMON_START_TIMEOUT_MS, await managedByOf(binary));
  return daemonIsRunning(binary);
};

const enableAutostart = async (binary: string): Promise<boolean> => {
  const run = await runCli(binary, ['daemon', 'autostart', 'enable'], AUTOSTART_TIMEOUT_MS, await managedByOf(binary));
  return !run.timedOut && run.code === 0;
};

const applyProgress = (job: Job, progress: InstallProgress): void => {
  if (progress.phase !== undefined) job.phase = progress.phase;
  if (progress.marker !== undefined) job.marker = progress.marker;
  if (progress.loginUrl !== undefined) job.loginUrl = progress.loginUrl;
  if (progress.account !== undefined) job.account = progress.account;
  if (progress.tail !== undefined) job.tail = progress.tail;
  if (progress.note !== undefined) job.note = progress.note;
};

const installDeps = (job: Job): InstallDeps => ({
  os: HOST_OS,
  serverUrl: serverUrlFrom(process.env),
  isCancelled: () => cancellations.has(job.id),
  onChild: (kill) => {
    if (kill) childKills.set(job.id, kill);
    else childKills.delete(job.id);
  },
  resolveBinary,
  verifyBinary: async (binary) => (await probeVersion(runCli, binary)).kind === 'installed',
  daemonRunning: daemonIsRunning,
  startDaemon,
  enableAutostart,
  report: (progress) => { applyProgress(job, progress); },
});

const updateTask = async (job: Job): Promise<void> => {
  const binary = resolveBinary();
  if (!binary) throw new InstallError('cli-not-installed', '没有可升级的 xuangene');
  const managedBy = await managedByOf(binary);
  if (managedBy === 'package') throw new InstallError('package-managed', '这个 xuangene 由系统包管理器维护，扩展不能覆盖它');
  if (managedBy === 'unknown') throw new InstallError('unknown-source', '无法判断这个 xuangene 的来源，扩展不会覆盖它');
  const view = await composeStatus();
  const gate = upgradeGate(view.binary?.build ?? 'unknown', view.binary?.installedVersion ?? null);
  if (!gate.ok) throw new InstallError(gate.code, gate.message);
  // The CLI owns its upgrade. A restart would fail a task in flight, so it only
  // happens when the daemon is running and idle; otherwise the panel's
  // version-drift notice offers the restart.
  const restart = (view.running?.running ?? false) && (view.running?.tasks ?? 0) === 0;
  await cliUpdate({
    runUpdate: () => runCli(binary, ['update'], CLI_UPDATE_TIMEOUT_MS, managedBy),
    restart,
    restartDaemon: () => runCli(binary, ['daemon', 'restart'], DAEMON_TIMEOUT_MS, managedBy),
    onPhase: (phase) => { job.phase = phase; },
  });
  // The binary at this path changed under us; the capability probe is stale.
  autostartCapable.delete(binary);
};

type StartResult = { ok: true; jobId: string } | { ok: false; code: string; message: string };

const startJobWithLock = async (kind: Job['kind'], task: (job: Job) => Promise<void>): Promise<StartResult> => {
  if (busy()) return { ok: false, code: 'busy', message: '另一个安装作业还在运行' };
  // The in-memory `busy` check cannot see another backend process; the lock can.
  let releaseLock: () => Promise<void>;
  try {
    releaseLock = await acquireInstallLock(installTargetPath());
  } catch (error) {
    if (error instanceof InstallError) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
  const jobId = startJob(kind, async (job) => {
    try {
      await task(job);
    } finally {
      cancellations.delete(job.id);
      childKills.delete(job.id);
      await releaseLock();
    }
  });
  if (!jobId) {
    await releaseLock();
    return { ok: false, code: 'busy', message: '另一个安装作业还在运行' };
  }
  return { ok: true, jobId };
};

/** The install body: run the release script only; the panel drives /setup next. */
const runInstallTask = async (job: Job): Promise<void> => {
  await runInstallScript(installDeps(job));
  const installed = resolveBinary();
  if (installed) autostartCapable.delete(installed);
};

/** `POST /install` and `POST /update`: run the release script only when nothing is installed. */
const startInstall = async (): Promise<StartResult> => {
  const binary = resolveBinary();
  if (!binary) return startJobWithLock('install', runInstallTask);
  const managedBy = await managedByOf(binary);
  if (managedBy === 'package') return { ok: false, code: 'package-managed', message: '这个 xuangene 由系统包管理器维护' };
  if (managedBy === 'unknown') return { ok: false, code: 'unknown-source', message: '无法判断这个 xuangene 的来源' };
  return startJobWithLock('update', (job) => updateTask(job));
};

/**
 * `POST /reinstall`: the script ran but left nothing usable — a try inside the
 * setup stage, or a PATH/record write that never landed. Same body as a first
 * install, but it does not ask whether a binary exists, because the whole point
 * is to replace it. A package manager's copy stays off limits.
 */
const startReinstall = async (): Promise<StartResult> => {
  const binary = resolveBinary();
  // unknown is deliberate: a script that dies before writing install.json leaves
  // exactly an unknown-source binary, and this route is its only repair.
  if (binary && await managedByOf(binary) === 'package') {
    return { ok: false, code: 'package-managed', message: '这个 xuangene 由系统包管理器维护' };
  }
  return startJobWithLock('install', runInstallTask);
};

/** `POST /setup`: the binary exists, only login + daemon are missing. */
const startSetup = async (handoffCode?: string): Promise<StartResult> => {
  if (!resolveBinary()) return { ok: false, code: 'cli-not-installed', message: 'xuangene 还没有安装' };
  return startJobWithLock('setup', (job) => {
    const binary = resolveBinary();
    if (!binary) throw new InstallError('cli-not-installed', 'xuangene 还没有安装');
    return runSetup(installDeps(job), binary, handoffCode ? { handoffCode } : {});
  });
};

// ---- logs

type LogRead = { text: string; ino: number | null; bytes: number };

const readTail = async (): Promise<LogRead | null> => {
  const handle = await fs.open(logFile, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const opened = await handle.stat();
    const start = Math.max(0, opened.size - LOG_TAIL_BYTES);
    const length = opened.size - start;
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, start);
    return { text: buffer.toString('utf8'), ino: opened.ino ?? null, bytes: length };
  } finally {
    await handle.close();
  }
};

// lumberjack may rename the file between open and read: an empty tail or a
// different inode both mean we read the rotation we were late for.
const readLogTail = async (): Promise<string | null> => {
  const first = await readTail();
  if (!first) return null;
  if (first.bytes > 0 && first.ino !== null) {
    const after = await fs.stat(logFile).catch(() => null);
    if (after && after.ino === first.ino) return first.text;
  }
  const second = await readTail();
  return second ? second.text : null;
};

// ---- tasks: argv and exit codes are translated in tasks.ts; this only wraps
// the binary lookup and the HTTP body.

const taskCall = async (args: string[]): Promise<TaskReply> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, code: 'cli-not-installed', message: 'no xuangene binary to run task commands' };
  return interpretRun(await runCli(binary, args, TASK_TIMEOUT_MS, await managedByOf(binary)));
};

const WORKSPACE_LIST_TTL_MS = 5 * 60_000;
const TASKS_RESULT_TTL_MS = 2_000;

let workspaceProbeCache: { fingerprint: string; at: number; probe: WorkspaceProbe } | null = null;
const tasksCache = createTaskReplyCache(TASKS_RESULT_TTL_MS);

/** The version only changes with the binary on disk; no `--version` spawn on the poll path. */
const binaryFingerprint = async (binary: string): Promise<string> => {
  const stat = await fs.stat(binary).catch(() => null);
  return `${binary}\u0000${stat?.mtimeMs ?? 0}\u0000${stat?.size ?? 0}`;
};

const workspaceProbe = async (binary: string, managedBy: ManagedBy, fingerprint: string): Promise<WorkspaceProbe> => {
  const now = Date.now();
  if (workspaceProbeCache && workspaceProbeCache.fingerprint === fingerprint
    && now - workspaceProbeCache.at < WORKSPACE_LIST_TTL_MS) return workspaceProbeCache.probe;
  const probe = interpretWorkspaceList(await runCli(binary, workspaceListArgs(), TASK_TIMEOUT_MS, managedBy));
  // A transient failure retries on the next tick; only a settled answer is
  // worth keeping for five minutes (including "this CLI has no workspace list").
  if (probe.kind !== 'failed') workspaceProbeCache = { fingerprint, at: now, probe };
  return probe;
};

const aggregateTasks = async (): Promise<TaskReply> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, code: 'cli-not-installed', message: 'no xuangene binary to run task commands' };
  const managedBy = await managedByOf(binary);
  const probe = await workspaceProbe(binary, managedBy, await binaryFingerprint(binary));
  // Old CLI: today's behavior, one default workspaces entry with no identity.
  if (probe.kind === 'too-old') return taskCall(taskListArgs());
  if (probe.kind === 'failed') return probe.reply;
  return collectWorkspaceTasks(probe.workspaces, (workspaceId) => taskCall(taskListArgs(workspaceId)));
};

/**
 * Two consumers poll `/tasks` on their own five-second timers; the cache merges
 * overlapping and adjacent reads. It is keyed by the binary identity, so an
 * install or update cannot serve a conclusion about the previous build.
 */
const tasksReply = async (): Promise<TaskReply> => {
  const binary = resolveBinary();
  const fingerprint = binary ? await binaryFingerprint(binary) : '';
  return tasksCache.get(fingerprint, aggregateTasks);
};

const deliveryCooldown = createWorkspaceCooldown();
const teamEvents = createTeamEventsClient({
  readStatus: () => readDaemonStatus({ resolveBinary, managedByOf, runCli }),
});
const groupDeliveryCooldown = createWorkspaceCooldown();
const groupEventsClient = createTeamEventsClient({
  readStatus: () => readDaemonStatus({ resolveBinary, managedByOf, runCli }),
}, { statusKey: 'group_events', path: '/kf/group/events' });
const runGroupCli = async (args: string[]): Promise<RunResult> => {
  const binary = resolveBinary();
  if (!binary) {
    return {
      code: 2,
      stdout: '',
      stderr: JSON.stringify({ error: 'no xuangene binary to run group commands', code: 'cli-not-installed' }),
      timedOut: false,
    };
  }
  return runCli(binary, args, TASK_TIMEOUT_MS, await managedByOf(binary));
};
const groupRoutes = createGroupRoutes({
  runGroupCli,
  workspaceList: async () => {
    const binary = resolveBinary();
    if (!binary) {
      return { kind: 'failed', reply: { ok: false, code: 'cli-not-installed', message: 'no xuangene binary to run group commands' } };
    }
    const managedBy = await managedByOf(binary);
    return workspaceProbe(binary, managedBy, await binaryFingerprint(binary));
  },
  groupEvents: groupEventsClient,
  cooldown: groupDeliveryCooldown,
});
const runWorkspaceInviteCli = async (args: string[]): Promise<RunResult> => {
  const binary = resolveBinary();
  if (!binary) {
    return {
      code: 2,
      stdout: '',
      stderr: JSON.stringify({ error: 'no xuangene binary to run invitation commands', code: 'cli-not-installed' }),
      timedOut: false,
    };
  }
  return runCli(binary, args, TASK_TIMEOUT_MS, await managedByOf(binary));
};
const workspaceInviteRoutes = createWorkspaceInviteRoutes({
  runCli: runWorkspaceInviteCli,
  onWorkspaceMembershipChanged: () => {
    workspaceProbeCache = null;
    tasksCache.invalidate();
  },
});

const taskEventsHub = createTaskEventsHub({ invalidate: () => tasksCache.invalidate() });
const taskEventsLoop = createTaskEventsLoop({
  client: createTaskEventsDaemonClient({
    readStatus: () => readDaemonStatus({ resolveBinary, managedByOf, runCli }),
  }),
  hub: taskEventsHub,
});
let taskEventsStarted = false;
let taskEventsFirstSettled: () => void = () => {};
const taskEventsFirst = new Promise<void>((resolve) => { taskEventsFirstSettled = resolve; });
const runTaskEvents = async (): Promise<void> => {
  let first = true;
  for (;;) {
    let delay = 0;
    try {
      delay = await taskEventsLoop.step();
    } catch {
      delay = 30_000;
    }
    if (first) {
      first = false;
      taskEventsFirstSettled();
    }
    if (delay > 0) await new Promise<void>((resolve) => { setTimeout(resolve, delay); });
  }
};
const ensureTaskEvents = (): Promise<void> => {
  if (!taskEventsStarted) {
    taskEventsStarted = true;
    void runTaskEvents();
  }
  return taskEventsFirst;
};

/**
 * Deliveries use the same 5-minute `workspace list` cache as `/tasks`, then one
 * `task deliveries` per workspace. It deliberately has no `/tasks`-style cache:
 * every tick must claim fresh work.
 */
const aggregateDeliveries = async (): Promise<TaskReply> => {
  const binary = resolveBinary();
  if (!binary) return { ok: false, code: 'cli-not-installed', message: 'no xuangene binary to run task commands' };
  const managedBy = await managedByOf(binary);
  const probe = await workspaceProbe(binary, managedBy, await binaryFingerprint(binary));
  if (probe.kind === 'too-old') {
    return { ok: false, code: 'cli-too-old', message: 'task commands are unavailable' };
  }
  if (probe.kind === 'failed') return probe.reply;
  return collectWorkspaceDeliveries(probe.workspaces, (workspaceId) => {
    const args = taskDeliveriesArgs(workspaceId);
    if (!args) return Promise.resolve({ ok: false, code: 'usage', message: 'workspaceId is required' });
    return taskCall(args);
  }, (workspaceId) => deliveryCooldown.isCooling(workspaceId));
};

const workspaceIdOf = (value: JsonRow | null): string | null => jsonText(value?.workspaceId)?.trim() || null;

/** Absent means the CLI default; the number itself is never rewritten. */
const maxCharsOf = (url: URL): number => maxCharsFrom(url.searchParams.get('maxChars'));

const readBody = async (req: http.IncomingMessage): Promise<JsonRow | null> => {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    // SAFETY: an IncomingMessage without setEncoding yields Buffers.
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    if (bytes > BODY_MAX_BYTES) return null;
    chunks.push(buffer);
  }
  return jsonRow(parseJson(Buffer.concat(chunks).toString('utf8')));
};

const setupHandoffOf = (body: JsonRow | null): { ok: true; handoffCode?: string } | { ok: false } => {
  const raw = body?.handoffCode;
  if (raw === undefined || raw === null) return { ok: true };
  const handoffCode = parseHandoffCode(raw);
  return handoffCode ? { ok: true, handoffCode } : { ok: false };
};

const identityLoginOf = (body: JsonRow | null): LoginRequest | null => {
  const handoffCode = parseHandoffCode(body?.handoffCode);
  const expectedUserId = jsonText(body?.expectedUserId)?.trim() ?? '';
  const expectedServerUrl = jsonText(body?.expectedServerUrl)?.trim() ?? '';
  if (!handoffCode || !expectedUserId || !/^https?:\/\/\S+$/i.test(expectedServerUrl)) return null;
  return { handoffCode, expectedUserId, expectedServerUrl };
};

const guardedDaemon = async (req: http.IncomingMessage, args: string[]): Promise<JsonValue> => {
  const body = await readBody(req);
  const expectedUserId = jsonText(body?.expectedUserId)?.trim() ?? '';
  if (!expectedUserId) return daemonAction(args);
  const expectedServerUrl = jsonText(body?.expectedServerUrl)?.trim() ?? '';
  if (!/^https?:\/\/\S+$/i.test(expectedServerUrl)) {
    lastFailure = { code: 'server_mismatch', message: identityErrorMessage('server_mismatch') };
    return { ok: false, exitCode: -1, code: 'server_mismatch' };
  }
  return withIdentityLock<JsonValue>({ ok: false, exitCode: -1, code: 'identity_busy' }, async () => {
    const verdict = await identityService.guard({ expectedUserId, expectedServerUrl });
    if (!verdict.ok) {
      lastFailure = { code: verdict.code, message: identityErrorMessage(verdict.code) };
      return { ok: false, exitCode: -1, code: verdict.code };
    }
    return daemonAction(args);
  });
};

const taskIdOf = (body: JsonRow | null): string => jsonText(body?.taskId)?.trim() ?? '';

const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    json(res, 401, { ok: false, code: 'unauthorized' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = `${req.method ?? 'GET'} ${url.pathname}`;

  if (route === 'GET /health') { json(res, 200, {}); return; }
  if (route === 'GET /status') { json(res, 200, await status()); return; }

  if (route === 'GET /logs') {
    const tail = await readLogTail();
    if (tail === null) { json(res, 404, { ok: false, code: 'log-unavailable' }); return; }
    text(res, 200, tail);
    return;
  }

  if (route === 'GET /identity') { json(res, 200, await identityService.getIdentity()); return; }
  if (route === 'POST /identity/login') {
    const request = identityLoginOf(await readBody(req));
    if (!request) { json(res, 400, { ok: false, code: 'usage', message: 'handoffCode, expectedUserId and expectedServerUrl are required' }); return; }
    const result = await withIdentityLock(
      { ok: false, code: 'identity_busy', message: identityErrorMessage('identity_busy') },
      () => identityService.login(request),
    );
    if (result.ok === true) {
      workspaceProbeCache = null;
      tasksCache.invalidate();
    }
    json(res, 200, result);
    return;
  }

  if (route === 'POST /daemon/start') { json(res, 200, await guardedDaemon(req, ['daemon', 'start'])); return; }
  if (route === 'POST /daemon/stop') { json(res, 200, await daemonAction(['daemon', 'stop'])); return; }
  if (route === 'POST /daemon/restart') { json(res, 200, await guardedDaemon(req, ['daemon', 'restart'])); return; }

  if (route === 'POST /autostart/enable') {
    const result = await autostartAction(true);
    json(res, 200, { ...result, state: result.autostart.state });
    return;
  }
  if (route === 'POST /autostart/disable') {
    const result = await autostartAction(false);
    json(res, 200, { ...result, state: result.autostart.state });
    return;
  }

  if (route === 'GET /release/check') { json(res, 200, await releaseCheck()); return; }

  if (route === 'GET /tasks') { json(res, 200, await tasksReply()); return; }

  if (route === 'GET /deliveries') { json(res, 200, await aggregateDeliveries()); return; }

  if (route === 'GET /team/events') {
    const wait = clampWait(url.searchParams.get('wait'));
    const afterParam = url.searchParams.get('after');
    const after = afterParam === null || afterParam === '' ? null : afterParam;
    const outcome = await teamEvents.poll({ after, wait });
    if (outcome.busy) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' });
      res.end(JSON.stringify({ ok: false, code: 'busy', retry_after_ms: 2000 }));
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    json(res, 200, outcome.body);
    return;
  }

  if (route === 'GET /task/events') {
    await ensureTaskEvents();
    const wait = clampServiceWait(url.searchParams.get('wait'));
    const after = parseTaskEventsAfter(url.searchParams.get('after'));
    const reply = await taskEventsHub.wait(after, wait);
    res.setHeader('Cache-Control', 'no-store');
    json(res, 200, reply);
    return;
  }

  if (url.pathname.startsWith('/group/')) {
    const method = req.method ?? 'GET';
    const body = method === 'POST' ? await readBody(req) : null;
    const result = await groupRoutes({ method, path: url.pathname, query: url.searchParams, body });
    if (result) {
      if (result.headers) {
        for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
      }
      json(res, result.status, result.body);
      return;
    }
  }

  if (url.pathname.startsWith('/workspace/invites')) {
    const method = req.method ?? 'GET';
    const body = method === 'POST' ? await readBody(req) : null;
    const result = await workspaceInviteRoutes({ method, path: url.pathname, query: url.searchParams, body });
    if (result) {
      if (result.headers) {
        for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
      }
      json(res, result.status, result.body);
      return;
    }
  }

  if (route === 'POST /deliveries/ack') {
    const request = parseDeliveryAckRequest(await readBody(req));
    const args = request ? taskDeliveryAckArgs(request) : null;
    if (!args) {
      json(res, 400, {
        ok: false, code: 'usage', message: 'messageId, workspaceId, leaseToken, status and retryable are required',
      });
      return;
    }
    if (request && isNotFoundRetryableAck(request)) deliveryCooldown.record(request.workspaceId);
    json(res, 200, await taskCall(args));
    return;
  }

  if (route === 'GET /task/show') {
    const taskId = (url.searchParams.get('taskId') ?? '').trim();
    if (!taskId) { json(res, 400, { ok: false, code: 'usage', message: 'taskId is required' }); return; }
    const workspaceId = (url.searchParams.get('workspaceId') ?? '').trim() || null;
    json(res, 200, await taskCall(taskShowArgs(taskId, maxCharsOf(url), workspaceId)));
    return;
  }

  if (route === 'POST /task/claim') {
    const body = await readBody(req);
    const taskId = taskIdOf(body);
    if (!taskId) { json(res, 400, { ok: false, code: 'usage', message: 'taskId is required' }); return; }
    const reply = await taskCall(taskClaimArgs(taskId, workspaceIdOf(body)));
    // The cached queue predates this claim; a handoff-refresh must not replay it.
    if (reply.ok) tasksCache.invalidate();
    json(res, 200, reply);
    return;
  }

  if (route === 'POST /task/bind') {
    const body = await readBody(req);
    const taskId = taskIdOf(body);
    if (!taskId) { json(res, 400, { ok: false, code: 'usage', message: 'taskId is required' }); return; }
    const session = jsonText(body?.session);
    if (session === null) { json(res, 400, { ok: false, code: 'usage', message: 'session is required' }); return; }
    const request: BindRequest = {
      taskId,
      session,
      promptDispatched: body?.promptDispatched === true,
      rebind: body?.rebind === true,
      workspaceId: workspaceIdOf(body),
    };
    const directory = jsonText(body?.directory);
    if (directory !== null) request.directory = directory;
    const args = taskBindArgs(request);
    if (!args) {
      json(res, 400, { ok: false, code: 'usage', message: 'directory is required with a session' });
      return;
    }
    const reply = await taskCall(args);
    // Bind and release both change the queue; the old answer is now wrong.
    if (reply.ok) tasksCache.invalidate();
    json(res, 200, reply);
    return;
  }

  if (route === 'POST /fs/stat') {
    const target = jsonText((await readBody(req))?.path)?.trim() ?? '';
    if (!target) { json(res, 400, { ok: false, code: 'usage', message: 'path is required' }); return; }
    json(res, 200, { ok: true, kind: await statDirectory(target) });
    return;
  }

  if (route === 'POST /install' || route === 'POST /update') {
    const started = await startInstall();
    json(res, started.ok ? 202 : 409, started);
    return;
  }

  if (route === 'POST /reinstall') {
    const started = await startReinstall();
    json(res, started.ok ? 202 : 409, started);
    return;
  }

  if (route === 'POST /setup') {
    const parsed = setupHandoffOf(await readBody(req));
    if (!parsed.ok) { json(res, 400, { ok: false, code: 'usage', message: 'invalid handoffCode' }); return; }
    const started = await startSetup(parsed.handoffCode);
    json(res, started.ok ? 202 : 409, started);
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/job/') && url.pathname.endsWith('/cancel')) {
    const jobId = url.pathname.slice('/job/'.length, -'/cancel'.length);
    const job = jobs.get(jobId);
    if (!job) { json(res, 404, { ok: false, code: 'job-interrupted' }); return; }
    // The update command is a single await with its own timeout; there is no
    // child to stop, so saying "cancelled" would be a lie.
    if (job.kind === 'update') { json(res, 409, { ok: false, code: 'not-cancellable' }); return; }
    if (job.state !== 'running') { json(res, 409, { ok: false, code: 'not-running' }); return; }
    cancellations.add(job.id);
    childKills.get(job.id)?.();
    json(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/job/')) {
    const job = jobs.get(url.pathname.slice('/job/'.length));
    if (!job) { json(res, 404, { ok: false, code: 'job-interrupted' }); return; }
    json(res, 200, job);
    return;
  }

  json(res, 404, { ok: false, code: 'not-found' });
};

const server = http.createServer((req, res) => {
  void handle(req, res).catch((error) => {
    console.error('xuangene service request failed:', error instanceof Error ? error.message : String(error));
    if (!res.headersSent) json(res, 500, { ok: false, code: 'internal-error' });
    else res.end();
  });
});

void (async () => {
  console.log(`xuangene workbench service on 127.0.0.1:${port}`);
  server.listen(port, '127.0.0.1');
})();

