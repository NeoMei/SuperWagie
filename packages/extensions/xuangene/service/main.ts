import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import { extractRootEntry } from './archive.ts';
import { createChannelProbe } from './channel.ts';
import {
  binaryFileName, detectManagedBy, hostPlatform, installRecordPath, installTargetPath,
  parseCliVersion, resolveBinary, runCli, type ManagedBy,
} from './cli.ts';
import {
  InstallError, acquireInstallLock, assertSourceUrl, downloadToFile, fetchSafe, hasExecuteBit,
  replaceBinary, swapInstalledBinary, writeInstallRecord,
} from './install.ts';
import { RELEASE_BASE, selectStaticArtifact } from './release.ts';
import {
  composeStatus, isCapabilityMissing, normalizeAutostart, probeVersion, stderrTail, upgradeGate,
  type JobPhaseView, type StatusView,
} from './status.ts';
import { CLI_UPDATE_TIMEOUT_MS, cliUpdate } from './update.ts';
import {
  interpretRun, maxCharsFrom, statDirectory, taskBindArgs, taskClaimArgs, taskListArgs, taskShowArgs,
  type BindRequest, type TaskReply,
} from './tasks.ts';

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

// Per-process: a second backend under the same OS user must not delete the
// files the first one is still downloading.
const workDir = path.join(os.tmpdir(), `openchamber-xuangene-${process.pid}`);
const logFile = path.join(os.homedir(), '.xuangene', 'daemon.log');
const LOG_TAIL_BYTES = 64 * 1024;
const DAEMON_TIMEOUT_MS = 15_000;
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
  kind: 'install' | 'update';
  state: 'running' | 'done' | 'failed';
  phase: JobPhaseView;
  bytes: number;
  total: number | null;
  error: Failure | null;
};

const jobs = new Map<string, Job>();
let runningJob: string | null = null;
let lastFailure: Failure | null = null;

const busy = (): { id: string; kind: string; phase: string } | null => {
  if (!runningJob) return null;
  const job = jobs.get(runningJob);
  return job ? { id: job.id, kind: job.kind, phase: job.phase } : null;
};

const startJob = (kind: Job['kind'], task: (job: Job) => Promise<void>): string | null => {
  if (runningJob) return null;
  const job: Job = { id: randomUUID(), kind, state: 'running', phase: kind === 'update' ? 'update' : 'download', bytes: 0, total: null, error: null };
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
      job.state = 'failed';
      job.error = error instanceof InstallError
        ? { code: error.code, message: error.message, note: error.note }
        : { code: 'install-failed', message: error instanceof Error ? error.message : String(error) };
      lastFailure = job.error;
      if (job.error.code === 'install-failed') console.error('xuangene install failed:', job.error.message);
    })
    .finally(() => { runningJob = null; });
  return job.id;
};

const managedByOf = async (binary: string): Promise<ManagedBy> => detectManagedBy(binary);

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

// The install button used to be enabled whenever a release base was compiled in,
// which says nothing about whether the channel can install. Probing `/latest`
// alone is not enough: today's channel answers it and still 404s on
// manifest.json. So the probe walks the same two reads the install would, and
// checks that this platform has an artifact at the end.
const installChannel = createChannelProbe(async () => {
  const source = await staticManifest();
  if (!source.ok) return false;
  const platform = hostPlatform();
  return selectStaticArtifact(source.manifest, source.base, source.tag, platform.os, platform.arch).ok;
});

const status = async (): Promise<StatusView> => {
  const view = await composeStatus({ busy });
  const autostart = view.binary && !await supportsAutostart(view.binary.path, view.binary.managedBy, view.binary.installedVersion)
    ? { state: 'unsupported' as const, detail: 'cli-too-old' }
    : view.autostart;
  // Only the first-install path needs a reachable channel; asking on every poll
  // of an installed machine would be a request nobody reads.
  const channel = view.binary ? { ok: true, probing: false } : installChannel();
  return { ...view, autostart, installAvailable: channel.ok, probing: channel.probing, lastError: lastFailure };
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
  return {
    ok: false,
    code: 'release-check-failed',
    message: `exit ${run.code}`,
    detail: `${run.stdout}\n${run.stderr}`.trim(),
  };
};

// Static channel: two GETs, no CLI. Used only when this machine has no binary.
const fetchJson = async (url: string): Promise<JsonValue> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELEASE_TIMEOUT_MS);
  try {
    // Every hop is checked inside fetchSafe; a redirect cannot smuggle a plain
    // http hop past a first check that only looks at the final URL.
    const response = await fetchSafe(url, { signal: controller.signal });
    if (!response.ok) return { ok: false, code: 'release-check-failed', message: `HTTP ${response.status}` };
    const payload = parseJson(await response.text());
    if (payload === null) return { ok: false, code: 'release-check-failed', message: 'response is not JSON' };
    return payload;
  } catch (error) {
    if (error instanceof InstallError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'release-check-failed', message: error instanceof Error ? error.message : 'network error' };
  } finally {
    clearTimeout(timer);
  }
};

type StaticSource =
  | { ok: true; base: string; tag: string; manifest: JsonValue }
  | { ok: false; code: string; message: string };

const staticManifest = async (): Promise<StaticSource> => {
  const base = RELEASE_BASE;
  const latest = await fetchJson(`${base}/latest`);
  const payload = jsonRow(latest) ?? {};
  if (payload.ok === false) {
    return {
      ok: false,
      code: jsonText(payload.code) ?? 'release-check-failed',
      message: jsonText(payload.message) ?? 'latest failed',
    };
  }
  const tag = jsonText(payload.tag_name) ?? '';
  if (!tag) return { ok: false, code: 'release-check-failed', message: 'latest has no tag_name' };
  const manifest = await fetchJson(`${base}/${tag}/manifest.json`);
  const body = jsonRow(manifest) ?? {};
  if (body.ok === false) {
    return {
      ok: false,
      code: jsonText(body.code) ?? 'release-check-failed',
      message: jsonText(body.message) ?? 'manifest.json failed',
    };
  }
  return { ok: true, base, tag, manifest };
};

// A released CLI has no `update` command at all, and a 1.0.x CLI has the command
// but not the flag (`unknown flag: --check`). Both are capability gaps and may
// fall back to the static channel; a timeout or any other exit must not.
const capabilityMissingReply = (payload: JsonValue | undefined): boolean => {
  const value = jsonRow(payload);
  if (!value || value.ok !== false) return false;
  return isCapabilityMissing(`${jsonText(value.detail) ?? ''}\n${jsonText(value.message) ?? ''}`);
};

const newerThan = (latest: string, current: string): boolean => {
  const a = latest.split('.').map((part) => Number(part) || 0);
  const b = current.split('.').map((part) => Number(part) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0);
  }
  return false;
};

const releaseCheck = async (): Promise<JsonValue> => {
  const view = await composeStatus();
  const binary = view.binary;
  if (!binary) return releaseCall();
  const gate = upgradeGate(binary.build, binary.installedVersion);
  if (!gate.ok) return { ok: false, code: gate.code, message: gate.message };
  const answer = await releaseCall();
  if (!capabilityMissingReply(answer)) return answer;
  const current = binary.installedVersion?.trim().replace(/^v/, '');
  if (!current) return { ok: false, code: 'cli-too-old', message: '读不到当前 CLI 版本，请手动升级' };
  const source = await staticManifest();
  if (!source.ok) return { ok: false, code: source.code, message: source.message };
  const latest = source.tag.replace(/^v/, '');
  const available = newerThan(latest, current);
  return { ok: true, update_available: available, latest, reason: available ? 'newer-available' : 'up-to-date' };
};

// ---- install / update job

const installTask = async (job: Job, releaseLock: () => Promise<void>): Promise<void> => {
  const binary = resolveBinary();
  if (binary) {
    try {
      const managedBy = await managedByOf(binary);
      if (managedBy === 'package') throw new InstallError('package-managed', '这个 xuangene 由系统包管理器维护，扩展不能覆盖它');
      if (managedBy === 'unknown') throw new InstallError('unknown-source', '无法判断这个 xuangene 的来源，扩展不会覆盖它');
      const view = await composeStatus();
      const gate = upgradeGate(view.binary?.build ?? 'unknown', view.binary?.installedVersion ?? null);
      if (!gate.ok) throw new InstallError(gate.code, gate.message);
      // The CLI owns its upgrade. A restart would fail a task in flight, so it
      // only happens when the daemon is running and idle; otherwise the panel's
      // version-drift notice offers the restart.
      const restart = (view.running?.running ?? false) && (view.running?.tasks ?? 0) === 0;
      await cliUpdate({
        runUpdate: () => runCli(binary, ['update'], CLI_UPDATE_TIMEOUT_MS, managedBy),
        restart,
        restartDaemon: () => runCli(binary, ['daemon', 'restart'], DAEMON_TIMEOUT_MS, managedBy),
        onPhase: (phase) => { job.phase = phase; job.bytes = 0; job.total = null; },
      });
      // The binary at this path changed under us; the capability probe is stale.
      autostartCapable.delete(binary);
    } finally {
      await releaseLock();
    }
    return;
  }

  // No CLI: a first install still reads the static manifest and downloads here.
  job.phase = 'download';
  const platform = hostPlatform();
  const archivePath = path.join(workDir, `artifact-${job.id}`);
  let staged: string | null = null;
  // Every refusal below leaves before the download starts, and each one must
  // still release the machine-level lock or this host stays busy for 10 minutes.
  try {
    const source = await staticManifest();
    if (!source.ok) throw new InstallError(source.code, source.message);
    const selection = selectStaticArtifact(source.manifest, source.base, source.tag, platform.os, platform.arch);
    if (!selection.ok) throw new InstallError(selection.code, selection.message);
    assertSourceUrl(selection.artifact.url);

    const digest = await downloadToFile(selection.artifact.url, archivePath, {
      progress: (phase, bytes, total) => {
        job.phase = phase;
        job.bytes = bytes;
        job.total = total;
      },
    });
    job.phase = 'verify';
    if (digest !== selection.artifact.sha256) {
      throw new InstallError('checksum-mismatch', '下载的内容与 manifest 的 sha256 不一致');
    }

    job.phase = 'extract';
    const archive = await fs.readFile(archivePath);
    const entry = extractRootEntry(archive, selection.artifact.format, binaryFileName());
    if (!entry) throw new InstallError('download-failed', `压缩包里没有根条目 ${binaryFileName()}`);
    const target = installTargetPath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    const stagedPath = process.platform === 'win32'
      ? path.join(path.dirname(target), `.xuangene-new-${job.id}.exe`)
      : path.join(path.dirname(target), `.xuangene-new-${job.id}`);
    staged = stagedPath;
    await fs.writeFile(stagedPath, entry);
    // Official unix tar.gz headers ship mode 0666, so chmod is ours to do. A
    // silent chmod failure must stop the job here, before the old binary moves.
    if (process.platform !== 'win32') {
      await fs.chmod(stagedPath, 0o755);
      const { mode } = await fs.stat(stagedPath);
      if (!hasExecuteBit(mode)) throw new InstallError('binary-not-runnable', 'the extracted binary has no execute bit after chmod');
    }

    // A fresh install has no daemon to stop or restart.
    await swapInstalledBinary({
      daemon: null,
      replace: () => replaceBinary({
        staged: stagedPath,
        target,
        expectVersion: selection.version ?? undefined,
        runVersion: async (file) => {
          const run = await runCli(file, ['version', '--output', 'json'], VERSION_TIMEOUT_MS, 'download');
          if (run.code !== 0) return null;
          return parseCliVersion(run.stdout);
        },
        progress: (phase) => { job.phase = phase; job.bytes = 0; job.total = null; },
      }),
      record: () => writeInstallRecord(installRecordPath(), target),
      onStart: () => { job.phase = 'start'; job.bytes = 0; job.total = null; },
    });
    // The binary at this path changed under us; the capability probe is stale.
    autostartCapable.delete(target);
  } finally {
    await fs.rm(archivePath, { force: true }).catch(() => {});
    if (staged) await fs.rm(staged, { force: true }).catch(() => {});
    await releaseLock();
  }
};

const startInstall = async (kind: Job['kind']): Promise<{ ok: true; jobId: string } | { ok: false; code: string; message: string }> => {
  if (busy()) return { ok: false, code: 'busy', message: '另一个安装作业还在运行' };
  const binary = resolveBinary();
  if (binary) {
    const managedBy = await managedByOf(binary);
    if (managedBy === 'package') return { ok: false, code: 'package-managed', message: '这个 xuangene 由系统包管理器维护' };
    if (managedBy === 'unknown') return { ok: false, code: 'unknown-source', message: '无法判断这个 xuangene 的来源' };
  }
  // The in-memory `busy` check cannot see another backend process; the lock can.
  let releaseLock: () => Promise<void>;
  try {
    releaseLock = await acquireInstallLock(installTargetPath());
  } catch (error) {
    if (error instanceof InstallError) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
  const jobId = startJob(kind, (job) => installTask(job, releaseLock));
  if (!jobId) {
    await releaseLock();
    return { ok: false, code: 'busy', message: '另一个安装作业还在运行' };
  }
  return { ok: true, jobId };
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

  if (route === 'POST /daemon/start') { json(res, 200, await daemonAction(['daemon', 'start'])); return; }
  if (route === 'POST /daemon/stop') { json(res, 200, await daemonAction(['daemon', 'stop'])); return; }
  if (route === 'POST /daemon/restart') { json(res, 200, await daemonAction(['daemon', 'restart'])); return; }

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

  if (route === 'GET /tasks') { json(res, 200, await taskCall(taskListArgs())); return; }

  if (route === 'GET /task/show') {
    const taskId = (url.searchParams.get('taskId') ?? '').trim();
    if (!taskId) { json(res, 400, { ok: false, code: 'usage', message: 'taskId is required' }); return; }
    json(res, 200, await taskCall(taskShowArgs(taskId, maxCharsOf(url))));
    return;
  }

  if (route === 'POST /task/claim') {
    const taskId = taskIdOf(await readBody(req));
    if (!taskId) { json(res, 400, { ok: false, code: 'usage', message: 'taskId is required' }); return; }
    json(res, 200, await taskCall(taskClaimArgs(taskId)));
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
    };
    const directory = jsonText(body?.directory);
    if (directory !== null) request.directory = directory;
    const args = taskBindArgs(request);
    if (!args) {
      json(res, 400, { ok: false, code: 'usage', message: 'directory is required with a session' });
      return;
    }
    json(res, 200, await taskCall(args));
    return;
  }

  if (route === 'POST /fs/stat') {
    const target = jsonText((await readBody(req))?.path)?.trim() ?? '';
    if (!target) { json(res, 400, { ok: false, code: 'usage', message: 'path is required' }); return; }
    json(res, 200, { ok: true, kind: await statDirectory(target) });
    return;
  }

  if (route === 'POST /install' || route === 'POST /update') {
    const started = await startInstall(route === 'POST /install' ? 'install' : 'update');
    json(res, started.ok ? 202 : 409, started);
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
  await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(workDir, { recursive: true }).catch(() => {});
  console.log(`xuangene workbench service on 127.0.0.1:${port}`);
  server.listen(port, '127.0.0.1');
})();

