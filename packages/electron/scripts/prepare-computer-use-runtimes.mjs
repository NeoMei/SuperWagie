import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTargetArchitecture } from './target-architecture.mjs';

const electronRoot = fileURLToPath(new URL('../', import.meta.url));
const defaultLockPath = fileURLToPath(new URL('../../web/server/lib/computer-use/runtimes.lock.json', import.meta.url));
const builtinLicensesDir = fileURLToPath(new URL('../../web/server/builtin-skills/LICENSES/', import.meta.url));

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = (file) => sha256(fs.readFileSync(file));
const tarExecutable = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : '/usr/bin/tar';

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Computer-use runtime command failed: ${command} ${args.join(' ')}\n${result.stderr?.trim() || result.stdout?.trim() || result.status}`);
  }
  return result.stdout;
};

const assertSafeArchiveEntries = (entries) => {
  for (const entry of entries) {
    const normalized = entry.replaceAll('\\', '/');
    if (normalized.startsWith('/') || normalized.includes(':') || normalized.split('/').includes('..')) {
      throw new Error(`Unsafe computer-use archive entry: ${entry}`);
    }
  }
};

const extractArchive = (archivePath, destination) => {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const isZip = archivePath.toLowerCase().endsWith('.zip');
  if (isZip && process.platform === 'linux') {
    const listed = spawnSync(tarExecutable, ['-tf', archivePath], { encoding: 'utf8', windowsHide: true });
    if (listed.status === 0) {
      assertSafeArchiveEntries(listed.stdout.split(/\r?\n/).filter(Boolean));
      run(tarExecutable, ['-xf', archivePath, '-C', destination]);
      return;
    }
    const zipList = run('unzip', ['-Z1', archivePath]).split(/\r?\n/).filter(Boolean);
    assertSafeArchiveEntries(zipList);
    run('unzip', ['-q', archivePath, '-d', destination]);
    return;
  }
  const entries = run(tarExecutable, ['-tf', archivePath]).split(/\r?\n/).filter(Boolean);
  assertSafeArchiveEntries(entries);
  run(tarExecutable, ['-xf', archivePath, '-C', destination]);
};

const downloadArtifact = async (url, destination) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new Error(`Computer-use runtime download failed: ${response.status} ${url}`);
  }
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
};

const cachedArtifact = async (artifact, cacheDirectory, download = downloadArtifact) => {
  if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || path.basename(artifact.filename) !== artifact.filename) {
    throw new Error(`Invalid computer-use runtime lock entry: ${artifact?.filename || 'unknown'}`);
  }
  fs.mkdirSync(cacheDirectory, { recursive: true });
  const file = path.join(cacheDirectory, artifact.filename);
  if (fs.existsSync(file) && fileHash(file) === artifact.sha256) {
    return file;
  }
  const temporary = `${file}.download-${process.pid}-${Date.now()}`;
  try {
    await download(artifact.url, temporary);
    if (fileHash(temporary) !== artifact.sha256) {
      throw new Error(`Computer-use runtime checksum mismatch for ${artifact.filename}`);
    }
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    fs.rmSync(file, { force: true });
    throw error;
  }
  return file;
};

const findArchiveFile = (extractRoot, filename) => {
  const direct = path.join(extractRoot, filename);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  for (const entry of fs.readdirSync(extractRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.endsWith('.app')) continue;
    const candidate = path.join(extractRoot, entry.name, filename);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
};

export const readExecutableArchitecture = (executablePath, platform) => {
  let descriptor;
  try {
    descriptor = fs.openSync(executablePath, 'r');
    const header = Buffer.alloc(128);
    const count = fs.readSync(descriptor, header, 0, header.length, 0);
    if (platform === 'darwin' && count >= 8) {
      const magic = header.readUInt32LE(0);
      if (magic === 0xfeedfacf) {
        return ({ 0x01000007: 'x64', 0x0100000c: 'arm64' })[header.readUInt32LE(4)] || null;
      }
      if (magic === 0xbebafeca || magic === 0xcafebabe) {
        return 'universal';
      }
    }
    if (platform === 'linux' && count >= 20 && header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && header[4] === 2 && header[5] === 1) {
      return ({ 62: 'x64', 183: 'arm64' })[header.readUInt16LE(18)] || null;
    }
    if (platform === 'win32' && count >= 64 && header.subarray(0, 2).toString('latin1') === 'MZ') {
      const pe = Buffer.alloc(6);
      if (fs.readSync(descriptor, pe, 0, pe.length, header.readUInt32LE(0x3c)) === pe.length && pe.subarray(0, 4).toString('latin1') === 'PE\0\0') {
        return ({ 0x8664: 'x64', 0xaa64: 'arm64' })[pe.readUInt16LE(4)] || null;
      }
    }
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
};

const listResourceFiles = (directory) => {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (entry.name === 'manifest.json' || entry.name === '.gitkeep') continue;
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`Unsupported computer-use resource entry in ${directory}: ${entry.name}`);
    }
    const full = path.join(directory, entry.name);
    files.push({
      path: entry.name,
      sha256: fileHash(full),
      size: fs.statSync(full).size,
    });
  }
  return files;
};

const probeBinaryVersion = (binaryPath) => {
  const result = spawnSync(binaryPath, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  return (result.stdout || '').trim() || null;
};

const verifySingleResource = (directory, {
  component,
  expectedVersion,
  expectedBinary,
  platform,
  architecture,
  verifyDigests = true,
}) => {
  const manifestPath = path.join(directory, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new Error(`Missing or invalid ${component} manifest: ${directory}`);
  }
  const target = `${platform}-${architecture}`;
  if (manifest.schemaVersion !== 1 || manifest.component !== component || manifest.target !== target) {
    throw new Error(`${component} resource target ${manifest.target} does not match expected ${target}`);
  }
  if (expectedVersion && manifest.version !== expectedVersion) {
    throw new Error(`${component} resource version ${manifest.version} does not match pinned ${expectedVersion}`);
  }
  if (manifest.binary !== expectedBinary || !/^[a-f0-9]{64}$/.test(manifest.binarySha256 || '')) {
    throw new Error(`Invalid ${component} binary manifest entry`);
  }
  if (!fs.existsSync(path.join(directory, 'LICENSE'))) {
    throw new Error(`Missing ${component} LICENSE in ${directory}`);
  }
  const executable = path.join(directory, expectedBinary);
  if (!fs.existsSync(executable)) {
    throw new Error(`Missing ${component} binary: ${executable}`);
  }
  const actualArch = readExecutableArchitecture(executable, platform);
  if (actualArch !== architecture && !(platform === 'darwin' && actualArch === 'universal')) {
    throw new Error(`${component} architecture mismatch: expected ${platform}/${architecture}, got ${actualArch || 'invalid executable'}`);
  }
  if (verifyDigests) {
    if (!Array.isArray(manifest.files) || JSON.stringify(listResourceFiles(directory)) !== JSON.stringify(manifest.files)) {
      throw new Error(`${component} resource integrity mismatch: ${directory}`);
    }
    if (fileHash(executable) !== manifest.binarySha256) {
      throw new Error(`${component} binary hash mismatch: ${executable}`);
    }
  }
  return manifest;
};

export const verifyComputerUseResources = (resourcesPath, {
  platform = process.platform,
  arch = process.arch,
  lockFile = defaultLockPath,
  verifyDigests = true,
} = {}) => {
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const cuaBinary = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
  const bskBinary = platform === 'win32' ? 'bsk.exe' : 'bsk';
  const cua = verifySingleResource(path.join(resourcesPath, 'cua-driver'), {
    component: 'cua-driver',
    expectedVersion: lock.cuaDriver?.version,
    expectedBinary: cuaBinary,
    platform,
    architecture: arch,
    verifyDigests,
  });
  const browserskill = verifySingleResource(path.join(resourcesPath, 'browserskill'), {
    component: 'browserskill',
    expectedVersion: lock.browserskill?.version,
    expectedBinary: bskBinary,
    platform,
    architecture: arch,
    verifyDigests,
  });
  const superPilotDir = path.join(resourcesPath, 'superpilot');
  const superpilot = fs.existsSync(path.join(superPilotDir, 'manifest.json'))
    ? verifySingleResource(superPilotDir, {
      component: 'superpilot',
      expectedVersion: lock.superpilot?.version,
      expectedBinary: platform === 'win32' ? 'superpilot.exe' : 'superpilot',
      platform,
      architecture: arch,
      verifyDigests,
    })
    : null;
  return { cua, browserskill, superpilot };
};

const replaceResourceDir = (stagingDir, outputDir) => {
  fs.mkdirSync(outputDir, { recursive: true });
  for (const entry of fs.readdirSync(outputDir)) {
    if (entry === '.gitkeep') continue;
    fs.rmSync(path.join(outputDir, entry), { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(stagingDir)) {
    fs.renameSync(path.join(stagingDir, entry), path.join(outputDir, entry));
  }
};

const stageComponent = async ({
  component,
  spec,
  target,
  platform,
  architecture,
  requiredBinary,
  optionalBinaries = [],
  optionalDocs = [],
  fallbackLicensePath,
  cacheRoot,
  outputDir,
  download,
  skipRuntimeProbe = false,
}) => {
  const artifact = spec?.targets?.[target];
  if (!artifact) {
    throw new Error(`No ${component} runtime pinned in lockfile for ${target}`);
  }
  try {
    const existing = verifySingleResource(outputDir, {
      component,
      expectedVersion: spec.version,
      expectedBinary: requiredBinary,
      platform,
      architecture,
      verifyDigests: true,
    });
    if (existing.archiveSha256 === artifact.sha256) {
      return { manifest: existing, reused: true };
    }
  } catch {
    // Proceed to fresh staging when existing directory is empty or stale.
  }

  const cacheDir = path.join(cacheRoot, component, spec.version, target);
  const archivePath = await cachedArtifact(artifact, cacheDir, download);
  const extractDir = path.join(cacheDir, `extract-${process.pid}`);
  const stagingDir = `${outputDir}.staging-${process.pid}`;
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    extractArchive(archivePath, extractDir);
    const primarySource = findArchiveFile(extractDir, requiredBinary);
    if (!primarySource) {
      throw new Error(`Archive ${artifact.filename} did not contain ${requiredBinary}`);
    }
    const stagedPrimary = path.join(stagingDir, requiredBinary);
    fs.copyFileSync(primarySource, stagedPrimary);
    if (process.platform !== 'win32') fs.chmodSync(stagedPrimary, 0o755);

    for (const optionalBinary of optionalBinaries) {
      const found = findArchiveFile(extractDir, optionalBinary);
      if (!found) continue;
      const dst = path.join(stagingDir, optionalBinary);
      fs.copyFileSync(found, dst);
      if (process.platform !== 'win32') fs.chmodSync(dst, 0o755);
    }

    const archiveLicense = findArchiveFile(extractDir, 'LICENSE');
    fs.copyFileSync(archiveLicense || fallbackLicensePath, path.join(stagingDir, 'LICENSE'));

    for (const docName of optionalDocs) {
      const found = findArchiveFile(extractDir, docName);
      if (found) fs.copyFileSync(found, path.join(stagingDir, docName));
    }

    if (!skipRuntimeProbe && platform === process.platform && architecture === process.arch) {
      const versionOutput = probeBinaryVersion(stagedPrimary);
      if (!versionOutput || !versionOutput.includes(spec.version)) {
        throw new Error(`Prepared ${component} failed --version verification (${versionOutput || 'no output'})`);
      }
    }

    const manifest = {
      schemaVersion: 1,
      component,
      version: spec.version,
      repository: spec.repository,
      tag: spec.tag,
      target,
      archiveFilename: artifact.filename,
      archiveSha256: artifact.sha256,
      binary: requiredBinary,
      binarySha256: fileHash(stagedPrimary),
      files: listResourceFiles(stagingDir),
    };
    fs.writeFileSync(path.join(stagingDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    verifySingleResource(stagingDir, {
      component,
      expectedVersion: spec.version,
      expectedBinary: requiredBinary,
      platform,
      architecture,
      verifyDigests: true,
    });
    replaceResourceDir(stagingDir, outputDir);
    return { manifest, reused: false };
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
};

export const stageComputerUseRuntimes = async ({
  platform = process.platform,
  architecture = resolveTargetArchitecture().node,
  resourcesRoot = path.join(electronRoot, 'resources'),
  cacheRoot = path.join(electronRoot, '.cache', 'computer-use'),
  lockFile = defaultLockPath,
  licensesDir = builtinLicensesDir,
  download = downloadArtifact,
  skipRuntimeProbe = false,
} = {}) => {
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const target = `${platform}-${architecture}`;
  const isWin = platform === 'win32';

  const cuaResult = await stageComponent({
    component: 'cua-driver',
    spec: lock.cuaDriver,
    target,
    platform,
    architecture,
    requiredBinary: isWin ? 'cua-driver.exe' : 'cua-driver',
    optionalBinaries: isWin
      ? ['cua-cursor-theme.exe']
      : ['cua-cursor-theme', ...(platform === 'linux' ? ['wayland-helper'] : [])],
    optionalDocs: ['THIRD_PARTY_NOTICES.md'],
    fallbackLicensePath: path.join(licensesDir, 'CuaDriver-LICENSE'),
    cacheRoot,
    outputDir: path.join(resourcesRoot, 'cua-driver'),
    download,
    skipRuntimeProbe,
  });

  const bskResult = await stageComponent({
    component: 'browserskill',
    spec: lock.browserskill,
    target,
    platform,
    architecture,
    requiredBinary: isWin ? 'bsk.exe' : 'bsk',
    optionalBinaries: [],
    optionalDocs: [],
    fallbackLicensePath: path.join(licensesDir, 'BrowserSkill-LICENSE'),
    cacheRoot,
    outputDir: path.join(resourcesRoot, 'browserskill'),
    download,
    skipRuntimeProbe,
  });

  verifyComputerUseResources(resourcesRoot, { platform, arch: architecture, lockFile, verifyDigests: true });
  return { target, cua: cuaResult, browserskill: bskResult };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requestedTarget = process.argv.find((arg) => arg.startsWith('--target='))?.slice('--target='.length);
  const requestedResources = process.argv.find((arg) => arg.startsWith('--resources='))?.slice('--resources='.length);
  const [platform, architecture] = requestedTarget?.split('-') || [];
  const options = {};
  if (platform && architecture) {
    options.platform = platform;
    options.architecture = architecture;
  }
  if (requestedResources) {
    options.resourcesRoot = path.resolve(requestedResources);
  }
  stageComputerUseRuntimes(options)
    .then((result) => {
      console.log(`[computer-use] prepared ${result.target}: cua-driver ${result.cua.manifest.version} (${result.cua.reused ? 'cached' : 'staged'}), bsk ${result.browserskill.manifest.version} (${result.browserskill.reused ? 'cached' : 'staged'})`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
