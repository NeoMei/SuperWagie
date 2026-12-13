import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { resolveManagedInstallBinDir } from './paths.js';

const defaultLockFile = fileURLToPath(new URL('./runtimes.lock.json', import.meta.url));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const tarExecutable = () => (
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : '/usr/bin/tar'
);

const assertSafeEntries = (entries) => {
  for (const entry of entries) {
    const normalized = entry.replaceAll('\\', '/');
    if (normalized.startsWith('/') || normalized.includes(':') || normalized.split('/').includes('..')) {
      throw new Error(`Unsafe archive path in runtime package: ${entry}`);
    }
  }
};

const extractRuntimeArchive = (archivePath, destination) => {
  fs.mkdirSync(destination, { recursive: true });
  const tar = tarExecutable();
  const list = spawnSync(tar, ['-tf', archivePath], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (list.status === 0) {
    assertSafeEntries(list.stdout.split(/\r?\n/).filter(Boolean));
    const unpack = spawnSync(tar, ['-xf', archivePath, '-C', destination], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    if (unpack.status !== 0) {
      throw new Error(`Failed to unpack ${path.basename(archivePath)}: ${unpack.stderr?.trim() || unpack.status}`);
    }
    return;
  }
  if (archivePath.toLowerCase().endsWith('.zip')) {
    const zipList = spawnSync('unzip', ['-Z1', archivePath], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    if (zipList.status !== 0) {
      throw new Error(`Failed to list ${path.basename(archivePath)}: ${zipList.stderr?.trim() || list.stderr?.trim() || 'archive tool unavailable'}`);
    }
    assertSafeEntries(zipList.stdout.split(/\r?\n/).filter(Boolean));
    const unpack = spawnSync('unzip', ['-q', archivePath, '-d', destination], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    if (unpack.status !== 0) {
      throw new Error(`Failed to unpack ${path.basename(archivePath)}: ${unpack.stderr?.trim() || unpack.status}`);
    }
    return;
  }
  throw new Error(`Failed to inspect ${path.basename(archivePath)}: ${list.stderr?.trim() || list.status}`);
};

const findExtractedFile = (root, filename) => {
  const direct = path.join(root, filename);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.endsWith('.app')) continue;
    const nested = path.join(root, entry.name, filename);
    if (fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested;
  }
  return null;
};

const defaultDownload = async (url, destination) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status}): ${url}`);
  }
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
};

export const installLockedComputerUseBinary = async ({
  component,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  lockFile = defaultLockFile,
  installDir = resolveManagedInstallBinDir(env),
  download = defaultDownload,
}) => {
  if (isEnterpriseMode({ env })) {
    const error = new Error('ENTERPRISE_MODE: runtime downloads are disabled in enterprise mode');
    error.statusCode = 403;
    throw error;
  }

  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const spec = component === 'cua-driver' ? lock.cuaDriver : component === 'browserskill' ? lock.browserskill : null;
  if (!spec) {
    throw new Error(`Unknown computer-use component: ${component}`);
  }

  const target = `${platform}-${arch}`;
  const artifact = spec.targets?.[target];
  if (!artifact || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
    const error = new Error(`UNSUPPORTED_PLATFORM: no pinned ${component} binary for ${target}`);
    error.statusCode = 400;
    throw error;
  }

  const isWin = platform === 'win32';
  const binaries = component === 'cua-driver'
    ? [isWin ? 'cua-driver.exe' : 'cua-driver', ...(isWin ? ['cua-cursor-theme.exe'] : ['cua-cursor-theme', ...(platform === 'linux' ? ['wayland-helper'] : [])])]
    : [isWin ? 'bsk.exe' : 'bsk'];
  const primaryBinary = binaries[0];

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `sw-install-${component}-`));
  try {
    const archivePath = path.join(tempRoot, path.basename(artifact.filename));
    await download(artifact.url, archivePath);
    const actualSha = sha256(fs.readFileSync(archivePath));
    if (actualSha !== artifact.sha256) {
      throw new Error(`Checksum mismatch for ${artifact.filename}: expected ${artifact.sha256}, received ${actualSha}`);
    }

    const extractDir = path.join(tempRoot, 'extract');
    extractRuntimeArchive(archivePath, extractDir);
    const primarySrc = findExtractedFile(extractDir, primaryBinary);
    if (!primarySrc) {
      throw new Error(`Archive ${artifact.filename} is missing ${primaryBinary}`);
    }

    fs.mkdirSync(installDir, { recursive: true });
    for (const binName of binaries) {
      const src = binName === primaryBinary ? primarySrc : findExtractedFile(extractDir, binName);
      if (!src) continue;
      const dst = path.join(installDir, binName);
      const staged = `${dst}.tmp-${process.pid}-${Date.now()}`;
      fs.copyFileSync(src, staged);
      if (!isWin) fs.chmodSync(staged, 0o755);
      fs.renameSync(staged, dst);
    }

    return {
      ok: true,
      component,
      version: spec.version,
      target,
      binaryPath: path.join(installDir, primaryBinary),
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
};
