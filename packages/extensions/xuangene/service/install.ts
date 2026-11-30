// Download and replace primitives for install/update jobs.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export type JobPhase = 'download' | 'verify' | 'extract' | 'place' | 'start';
export type ProgressFn = (phase: JobPhase, bytes: number, total: number | null) => void;

export class InstallError extends Error {
  code: string;
  /** A second fact the code cannot carry; the panel translates it. */
  note?: string;
  constructor(code: string, message: string, note?: string) {
    super(message);
    this.code = code;
    this.note = note;
  }
}

const IDLE_TIMEOUT_MS = 30_000;

const isLoopbackHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host === '[::1]' || host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
};

/** https everywhere; plain http only for a loopback channel. Unknown is refused. */
export const assertSourceUrl = (value: string): URL => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InstallError('insecure-source', `not a URL: ${value}`);
  }
  if (url.origin === 'null') throw new InstallError('insecure-source', `unresolved origin: ${value}`);
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url;
  throw new InstallError('insecure-source', `refusing ${url.protocol}//${url.host}`);
};

const MAX_REDIRECTS = 5;

export type FetchOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch };

/**
 * Fetches with `redirect: 'manual'` so every hop is checked before it is
 * followed. `redirect: 'follow'` only exposes the final URL, which let
 * `https -> http -> https` slip through the earlier after-the-fact check.
 */
export const fetchSafe = async (url: string, options: FetchOptions = {}): Promise<Response> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const target = assertSourceUrl(current);
    const response = await fetchImpl(target, { signal: options.signal, redirect: 'manual' });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    if (hop === MAX_REDIRECTS) throw new InstallError('download-failed', 'too many redirects');
    current = new URL(location, target).toString();
    await response.body?.cancel().catch(() => {});
  }
  throw new InstallError('download-failed', 'too many redirects');
};

export type DownloadOptions = {
  fetchImpl?: typeof fetch;
  idleMs?: number;
  progress?: ProgressFn;
};

/** Streams the artifact to disk while hashing; the idle timer resets per chunk. */
export const downloadToFile = async (url: string, destination: string, options: DownloadOptions = {}): Promise<string> => {
  const idleMs = options.idleMs ?? IDLE_TIMEOUT_MS;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), idleMs);
  const reset = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), idleMs);
  };
  const fail = (message: string): never => {
    throw new InstallError('download-failed', message);
  };
  let response: Response;
  try {
    response = await fetchSafe(url, { signal: controller.signal, fetchImpl: options.fetchImpl });
  } catch (error) {
    clearTimeout(timer);
    if (error instanceof InstallError) throw error;
    return fail(error instanceof Error ? error.message : 'network error');
  }
  if (!response.ok || !response.body) {
    clearTimeout(timer);
    return fail(`HTTP ${response.status}`);
  }
  const total = Number(response.headers.get('content-length')) || null;
  const hash = createHash('sha256');
  const file = await fsp.open(destination, 'w');
  let bytes = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      reset();
      await file.write(value);
      hash.update(value);
      bytes += value.length;
      options.progress?.('download', bytes, total);
    }
  } catch (error) {
    await file.close();
    await fsp.rm(destination, { force: true });
    return fail(error instanceof Error ? error.message : 'download interrupted');
  } finally {
    clearTimeout(timer);
  }
  await file.close();
  return hash.digest('hex');
};

/** Writes `{"path": ...}` through a temp file so a half-written record is impossible. */
export const writeInstallRecord = async (recordPath: string, binaryPath: string): Promise<void> => {
  await fsp.mkdir(path.dirname(recordPath), { recursive: true });
  const temp = `${recordPath}.${process.pid}.tmp`;
  await fsp.writeFile(temp, JSON.stringify({ path: binaryPath }));
  await fsp.rename(temp, recordPath);
};

export type ReplaceOptions = {
  staged: string;
  target: string;
  runVersion: (file: string) => Promise<string | null>;
  /** Version the release metadata promised; a mismatch is the channel's bug, not the machine's. */
  expectVersion?: string;
  progress?: ProgressFn;
  /** Test seam: only used to make the rollback itself fail. */
  renameImpl?: typeof fsp.rename;
};

/** Official tar.gz headers ship mode 000666; chmod fixes it, but a silent failure must not reach the user. */
export const hasExecuteBit = (mode: number): boolean => (mode & 0o111) !== 0;

const sameVersion = (a: string, b: string): boolean => (
  a.trim().replace(/^v/i, '').toLowerCase() === b.trim().replace(/^v/i, '').toLowerCase()
);

/**
 * Swaps the staged binary in, verifies it runs, and rolls back on failure.
 * The old file is renamed aside first: Windows cannot rename over an existing
 * exe, and a running exe makes the rename fail with EPERM/EBUSY.
 */
export const replaceBinary = async (options: ReplaceOptions): Promise<void> => {
  const { staged, target, runVersion } = options;
  const rename = options.renameImpl ?? fsp.rename;
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const backup = `${target}.previous`;
  await fsp.rm(backup, { force: true });
  const hadTarget = await fsp.access(target).then(() => true, () => false);
  if (hadTarget) {
    try {
      await rename(target, backup);
    } catch (error) {
      // SAFETY: fs rename failures carry an errno code; only `code` is read.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        throw new InstallError('binary-locked', 'the binary is in use; stop the daemon first');
      }
      throw error;
    }
  }
  try {
    options.progress?.('place', 0, null);
    try {
      await rename(staged, target);
    } catch (error) {
      // SAFETY: fs rename failures carry an errno code; only `code` is read.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        throw new InstallError('binary-locked', 'the binary is in use; stop the daemon first');
      }
      throw error;
    }
    if (process.platform !== 'win32') await fsp.chmod(target, 0o755);
    const observed = await runVersion(target);
    if (!observed) throw new InstallError('binary-not-runnable', 'the new binary did not run');
    // sha256 only proves the bytes match the manifest, not the version in it: a
    // manifest pointing at the wrong artifact passes both checks unless compared.
    if (options.expectVersion && !sameVersion(observed, options.expectVersion)) {
      throw new InstallError('version-mismatch', `release metadata says ${options.expectVersion}, the artifact reports ${observed}`);
    }
  } catch (error) {
    const dropped = await fsp.rm(target, { force: true }).then(() => true, () => false);
    const restored = !hadTarget || await rename(backup, target).then(() => true, () => false);
    if (!dropped || !restored) {
      // The target may be gone or still the rejected file. Saying "rolled back"
      // here would be a claim about the disk that is not true.
      const code = error instanceof InstallError ? error.code : 'install-failed';
      const message = error instanceof Error ? error.message : String(error);
      throw new InstallError(code, message, 'rollback-failed');
    }
    throw error;
  }
  await fsp.rm(backup, { force: true }).catch(() => {});
};

export const sha256File = async (file: string): Promise<string> => {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return hash.digest('hex');
};

export type DaemonRun = { code: number; timedOut: boolean };

export type DaemonControl = {
  /** Old binary, before anything moves. */
  stop: () => Promise<DaemonRun>;
  /** Old binary again, after a rollback put it back. */
  restart: () => Promise<DaemonRun>;
  /** New binary, after a successful replace. */
  start: () => Promise<DaemonRun>;
};

export type SwapDeps = {
  /** null when the daemon was not running: nothing was stopped, so nothing to restart. */
  daemon: DaemonControl | null;
  replace: () => Promise<void>;
  record: () => Promise<void>;
  /** Panel progress hook, fired once the files are in place and start begins. */
  onStart?: () => void;
};

const failed = (run: DaemonRun): boolean => run.timedOut || run.code !== 0;

/**
 * Any untrusted status stops a replacement: the code may be absent, too old, or
 * the daemon may be unreachable. All three make swapping the binary unsafe.
 * A failed daemon probe reports `running: false`, exactly like a stopped daemon,
 * so the caller must distinguish "asked and was told stopped" from "could not ask".
 * Returns the error code to abort with, or null when the status is trustworthy.
 */
export const untrustedStatus = (view: { ok: boolean; code?: string; running?: { state: string } }): string | null => {
  if (!view.ok) return view.code ?? 'daemon-probe-failed';
  // ok:true with no running block is a payload the CLI did not fill in, not a
  // stopped daemon: `state` stays 'unknown' exactly when nothing was reported.
  if (!view.running) return 'daemon-probe-failed';
  return view.running.state === 'unknown' ? 'daemon-probe-failed' : null;
};

/**
 * The side-effect chain of an upgrade: stop -> replace -> start -> record.
 * Each step can fail after the previous one succeeded, and the world must not
 * stay half-changed. The two failure branches are deliberately different:
 * - replace failed  -> the old files are back, so the daemon we stopped must return.
 * - start failed    -> the files are correct, so do NOT roll them back; only the
 *                      process is missing. Rolling back would hand back an older
 *                      version that works when a newer one is already in place.
 */
export const swapInstalledBinary = async (deps: SwapDeps): Promise<void> => {
  if (deps.daemon) {
    const stop = await deps.daemon.stop();
    // Two levels only: runCli fails through spawn errors, signals and our own
    // timeout, and only the timeout is distinguishable.
    if (failed(stop)) {
      throw new InstallError(
        stop.timedOut ? 'daemon-timeout' : 'daemon-error',
        'the daemon did not stop; the binary is still in use',
      );
    }
  }
  try {
    await deps.replace();
  } catch (error) {
    if (deps.daemon) {
      // A failed recovery must be visible, but it must not replace the code the
      // user needs: they have to know both why the upgrade failed and that the
      // daemon is still down.
      let recovery: DaemonRun | null = null;
      try { recovery = await deps.daemon.restart(); } catch { recovery = null; }
      if (recovery === null || failed(recovery)) {
        // Two facts can be true at once: the rollback may have failed as well.
        // Keep the first instead of overwriting it with the second.
        const rollbackFailed = error instanceof InstallError && error.note === 'rollback-failed';
        const note = rollbackFailed ? 'rollback-and-recovery-failed' : 'daemon-recovery-failed';
        if (error instanceof InstallError) throw new InstallError(error.code, error.message, note);
        throw new InstallError('install-failed', error instanceof Error ? error.message : String(error), note);
      }
    }
    throw error;
  }
  if (deps.daemon) {
    deps.onStart?.();
    const start = await deps.daemon.start();
    if (failed(start)) throw new InstallError('daemon-restart-failed', 'the new binary is installed, but the daemon did not start');
  }
  try {
    await deps.record();
  } catch (error) {
    // The binary is installed and possibly running: rolling back here would be
    // worse than a missing record, so report what is missing instead.
    throw new InstallError('install-failed', error instanceof Error ? error.message : String(error), 'record-not-written');
  }
};

const LOCK_STALE_MS = 10 * 60_000;

/** Signal 0 asks "does this pid exist"; EPERM means it exists but is not ours. */
const ownerAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // SAFETY: NodeJS errno errors carry `code`.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const lockHolder = async (lock: string): Promise<number | null> => {
  const text = await fsp.readFile(lock, 'utf8').catch(() => null);
  const pid = Number((text ?? '').split(':')[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

/**
 * A machine-level lock: two backends under one OS user can both decide to
 * upgrade the same binary. `wx` is the atomic claim.
 *
 * An old mtime alone does not prove the holder is gone: a slow download can
 * outlive the window. So takeover also asks whether the recorded pid still
 * exists, and only a lock whose owner is missing (or unreadable, from an older
 * format) is reclaimed. The owner token is what makes release safe: the process
 * that lost the lock must not delete the one that took over.
 */
export const acquireInstallLock = async (
  target: string,
  options: { now?: () => number; staleMs?: number } = {},
): Promise<() => Promise<void>> => {
  const lock = `${target}.lock`;
  const now = options.now ?? Date.now;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const owner = `${process.pid}:${randomUUID()}`;
  await fsp.mkdir(path.dirname(lock), { recursive: true });
  const take = async (): Promise<boolean> => {
    const handle = await fsp.open(lock, 'wx').catch(() => null);
    if (!handle) return false;
    try {
      await handle.writeFile(owner);
    } finally {
      await handle.close();
    }
    return true;
  };
  if (!await take()) {
    const held = await fsp.stat(lock).catch(() => null);
    if (!held || now() - held.mtimeMs < staleMs) throw new InstallError('busy', 'another install is already running on this machine');
    const holder = await lockHolder(lock);
    if (holder !== null && ownerAlive(holder)) throw new InstallError('busy', 'another install is already running on this machine');
    // Takeover itself is an unconditional rm + re-take: two processes that both
    // judge the same lock dead can both claim it. The owner token protects the
    // release side only, not this window.
    await fsp.rm(lock, { force: true });
    if (!await take()) throw new InstallError('busy', 'another install is already running on this machine');
  }
  return async () => {
    const current = await fsp.readFile(lock, 'utf8').catch(() => null);
    if (current !== owner) return;
    await fsp.rm(lock, { force: true }).catch(() => {});
  };
};
