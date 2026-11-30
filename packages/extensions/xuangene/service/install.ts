// Download and replace primitives for install/update jobs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export type JobPhase = 'download' | 'verify' | 'extract' | 'place' | 'start';
export type ProgressFn = (phase: JobPhase, bytes: number, total: number | null) => void;

export class InstallError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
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

export type DownloadOptions = {
  fetchImpl?: typeof fetch;
  idleMs?: number;
  progress?: ProgressFn;
};

/** Streams the artifact to disk while hashing; the idle timer resets per chunk. */
export const downloadToFile = async (url: string, destination: string, options: DownloadOptions = {}): Promise<string> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const idleMs = options.idleMs ?? IDLE_TIMEOUT_MS;
  assertSourceUrl(url);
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
    response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
  } catch (error) {
    clearTimeout(timer);
    return fail(error instanceof Error ? error.message : 'network error');
  }
  if (!response.ok || !response.body) {
    clearTimeout(timer);
    return fail(`HTTP ${response.status}`);
  }
  // A redirect must not smuggle an insecure hop past the first check.
  assertSourceUrl(response.url || url);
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
  progress?: ProgressFn;
};

/** Official tar.gz headers ship mode 000666; chmod fixes it, but a silent failure must not reach the user. */
export const hasExecuteBit = (mode: number): boolean => (mode & 0o111) !== 0;

/**
 * Swaps the staged binary in, verifies it runs, and rolls back on failure.
 * The old file is renamed aside first: Windows cannot rename over an existing
 * exe, and a running exe makes the rename fail with EPERM/EBUSY.
 */
export const replaceBinary = async (options: ReplaceOptions): Promise<void> => {
  const { staged, target, runVersion } = options;
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const backup = `${target}.previous`;
  await fsp.rm(backup, { force: true });
  const hadTarget = await fsp.access(target).then(() => true, () => false);
  if (hadTarget) {
    try {
      await fsp.rename(target, backup);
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
      await fsp.rename(staged, target);
    } catch (error) {
      // SAFETY: fs rename failures carry an errno code; only `code` is read.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        throw new InstallError('binary-locked', 'the binary is in use; stop the daemon first');
      }
      throw error;
    }
    if (process.platform !== 'win32') await fsp.chmod(target, 0o755);
    if (!await runVersion(target)) throw new InstallError('binary-not-runnable', 'the new binary did not run');
  } catch (error) {
    await fsp.rm(target, { force: true }).catch(() => {});
    if (hadTarget) await fsp.rename(backup, target).catch(() => {});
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
