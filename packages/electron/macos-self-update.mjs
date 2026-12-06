import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fsp from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * macOS self-install without an Apple Developer identity.
 *
 * Squirrel.Mac refuses to replace an ad-hoc signed bundle, so SuperWagie
 * installs its own update: download the release ZIP, verify it, unpack it,
 * then swap the bundle after the app exits. Everything here is plain file work
 * plus one detached shell script; the caller owns IPC, progress and quitting.
 */

// Electron mounts app.asar as a directory. Cleanup needs the physical file.
export const removeMacUpdateStaging = (dir) => {
  const disk = process.getBuiltinModule('original-fs')?.promises ?? fsp;
  return disk.rm(dir, { recursive: true, force: true });
};

export const withMacUpdateStaging = async (tempDir, stage) => {
  const dir = await fsp.mkdtemp(path.join(tempDir, 'superwagie-update-'));
  try {
    return { macStagedApp: await stage(dir), macStagingDir: dir };
  } catch (error) {
    try {
      await removeMacUpdateStaging(dir);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], error.message, { cause: error });
    }
    throw error;
  }
};

export const hashFile = async (file) => {
  const sha256 = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    sha256.update(chunk);
    size += chunk.length;
  }
  return { sha256: sha256.digest('hex'), size };
};

export const verifyDownload = async ({ file, sha256, size }) => {
  const actual = await hashFile(file);
  if (Number.isFinite(size) && size > 0 && actual.size !== size) {
    throw new Error(`E_UPDATE:size:${actual.size}/${size}`);
  }
  if (sha256 && actual.sha256 !== String(sha256).toLowerCase()) {
    throw new Error('E_UPDATE:checksum:');
  }
  return actual;
};

// A release ZIP can be several hundred MiB. Each completed range remains in the
// private staging file, including bytes flushed before a connection closes.
const RANGE_SIZE = 16 * 1024 * 1024;
const RETRY_DELAYS = [250, 1000, 2500];

const downloadRange = async ({ file, url, size, offset, fetchImpl, onProgress }) => {
  const end = Math.min(offset + RANGE_SIZE, size) - 1;
  const headers = { 'Accept-Encoding': 'identity' };
  if (size > 0) headers.Range = `bytes=${offset}-${end}`;
  const response = await fetchImpl(url, { headers, redirect: 'follow' });
  const partial = response.status === 206;
  const expectedRange = `bytes ${offset}-${end}/${size}`;
  if ((!partial && response.status !== 200) || !response.body
    || (partial && (!size || response.headers.get('content-range') !== expectedRange))) {
    await response.body?.cancel();
    const error = new Error(`E_UPDATE:downloadFailed:HTTP ${response.status}`);
    if ([408, 429, 500, 502, 503, 504].includes(response.status)) error.retryable = true;
    throw error;
  }

  // A 200 serves the whole asset, even when we asked for a later range.
  let received = partial ? offset : 0;
  const limit = partial ? end + 1 : size;
  const total = size || Number(response.headers.get('content-length')) || 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (limit > 0 && received > limit) {
        callback(new Error(`E_UPDATE:size:${received}/${limit}`));
        return;
      }
      onProgress(received, total);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(file, { flags: partial && offset ? 'a' : 'w' }));
  if (limit > 0 && received < limit) throw new TypeError('terminated');
  return received;
};

export const downloadMacUpdateZip = async ({ file, url, size, sha256, fetchImpl = fetch, onProgress = () => {} }) => {
  let offset = 0;
  let failures = 0;
  while (!size || offset < size) {
    try {
      offset = await downloadRange({ file, url, size, offset, fetchImpl, onProgress });
      if (!size) break;
      failures = 0;
    } catch (error) {
      const interrupted = error instanceof TypeError || error.code === 'ECONNRESET' || error.code === 'UND_ERR_SOCKET';
      if (!interrupted && !error.retryable) throw error;
      if (failures >= RETRY_DELAYS.length) {
        if (!interrupted) throw error;
        throw new Error('E_UPDATE:downloadInterrupted:', { cause: error });
      }
      await delay(RETRY_DELAYS[failures++]);
      offset = await fsp.stat(file).then((stat) => stat.size).catch((statError) => {
        if (statError.code === 'ENOENT') return 0;
        throw statError;
      });
      if (!size) offset = 0;
    }
  }
  return verifyDownload({ file, sha256, size });
};

/** ditto keeps the bundle's resource forks and permissions intact. */
export const unpackZip = ({ zipPath, destDir, ditto = '/usr/bin/ditto' }) => new Promise((resolve, reject) => {
  const child = spawn(ditto, ['-x', '-k', zipPath, destDir], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  child.on('error', reject);
  child.on('close', (code) => {
    if (code === 0) {
      resolve();
      return;
    }
    reject(new Error(`E_UPDATE:unpack:ditto ${code}${stderr.trim() ? ` ${stderr.trim()}` : ''}`));
  });
});

/** The release ZIP holds exactly one app bundle at its root. */
export const findAppBundle = async (dir) => {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const bundles = entries.filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'));
  if (bundles.length !== 1) {
    throw new Error(`E_UPDATE:bundle:${bundles.length}`);
  }
  return path.join(dir, bundles[0].name);
};

const readPlistJson = (plistPath) => new Promise((resolve, reject) => {
  const child = spawn('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += String(chunk); });
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  child.on('error', reject);
  child.on('close', (code) => {
    if (code !== 0) {
      reject(new Error(`Could not read ${plistPath}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
      return;
    }
    try {
      resolve(JSON.parse(stdout));
    } catch (error) {
      reject(new Error(`Could not parse ${plistPath}`, { cause: error }));
    }
  });
});

const BUNDLE_PLIST_SCHEMA = z.object({
  CFBundleIdentifier: z.string().optional(),
  CFBundleShortVersionString: z.string().optional(),
}).passthrough();

export const readBundleInfo = async ({ appPath, readPlist = readPlistJson }) => {
  const parsed = BUNDLE_PLIST_SCHEMA.safeParse(await readPlist(path.join(appPath, 'Contents', 'Info.plist')));
  if (!parsed.success) throw new Error('E_UPDATE:bundle:plist');
  return {
    bundleId: parsed.data.CFBundleIdentifier ?? '',
    version: parsed.data.CFBundleShortVersionString ?? '',
  };
};

/**
 * The staged bundle must be the same app at the version the feed promised.
 * Anything else means a truncated download or a feed that lies.
 */
export const validateStagedApp = async ({ stagedAppPath, expectedVersion, expectedBundleId, readPlist }) => {
  const info = await readBundleInfo({ appPath: stagedAppPath, readPlist });
  if (expectedBundleId && info.bundleId !== expectedBundleId) {
    throw new Error(`E_UPDATE:bundle:id`);
  }
  if (expectedVersion && info.version !== expectedVersion) {
    throw new Error(`E_UPDATE:bundle:${info.version || '?'}/${expectedVersion}`);
  }
  return info;
};

/**
 * The app cannot replace itself while it runs, so a detached script waits for
 * this process to exit, keeps the old bundle as a backup, swaps in the new one
 * and reopens the app. A failed swap restores the backup, so a broken update
 * never leaves the machine without a working app.
 */
const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

export const buildSwapScript = ({
  appPath,
  stagedAppPath,
  backupPath,
  pid,
  logPath,
  openCommand = '/usr/bin/open',
  copyCommand = '/usr/bin/ditto',
}) => {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    throw new Error('macOS update swap requires a positive integer pid');
  }
  return `#!/bin/sh
set -u
app=${shQuote(appPath)}
staged=${shQuote(stagedAppPath)}
backup=${shQuote(backupPath)}
log=${shQuote(logPath)}
open=${shQuote(openCommand)}
copy=${shQuote(copyCommand)}
pid=${numericPid}
{
  echo "[$(date)] waiting for pid $pid"
  while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
  if [ ! -d "$app" ]; then
    echo "missing bundle before replacement"
    exit 1
  fi
  rm -rf "$backup"
  if ! mv "$app" "$backup"; then
    echo "could not move the current app aside"
    "$open" "$app" || true
    exit 1
  fi
  if "$copy" "$staged" "$app"; then
    /usr/bin/xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
    rm -rf "$backup" "$staged"
    rm -f "$0"
    rmdir "$(dirname "$staged")" "$(dirname "$0")" 2>/dev/null || true
    echo "installed"
    "$open" "$app"
  else
    echo "copy failed, restoring"
    rm -rf "$app"
    [ -e "$backup" ] && mv "$backup" "$app"
    "$open" "$app"
    exit 1
  fi
} >> "$log" 2>&1
`;
};

export const launchSwap = async ({ scriptPath, shebang = '/bin/sh' }) => {
  await fsp.chmod(scriptPath, 0o755);
  const child = spawn(shebang, [scriptPath], { detached: true, stdio: 'ignore' });
  await once(child, 'spawn');
  child.unref();
  return child.pid;
};
