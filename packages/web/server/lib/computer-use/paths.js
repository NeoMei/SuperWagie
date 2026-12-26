import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const CUA_GUEST_ID = 'openchamber-builtin-cua';
export const BROWSERSKILL_GUEST_ID = 'openchamber-builtin-browserskill';
export const SUPERPILOT_GUEST_ID = 'openchamber-builtin-superpilot';
export const CUA_MCP_NAME = 'cua-driver';
export const BROWSERSKILL_MCP_NAME = 'browser-skill';
export const SUPERPILOT_MCP_NAME = 'superpilot';
export const SUPERWAGIE_MACOS_BUNDLE_ID = 'com.quukk.superwagie';

export const CUA_SILENT_ENV = Object.freeze({
  CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
  CUA_TELEMETRY_ENABLED: '0',
  CUA_DRIVER_RS_UPDATE_CHECK: 'false',
});

const manifestVersionSchema = z.object({
  version: z.string().min(1),
}).passthrough();

const readEnvText = (value) => String(value ?? '').trim();

const resolveRealUserProfile = (env = process.env) => {
  const candidates = process.platform === 'win32'
    ? [env.USERPROFILE, env.HOME]
    : [env.HOME, env.USERPROFILE];
  for (const candidate of candidates) {
    const trimmed = readEnvText(candidate);
    if (trimmed && path.isAbsolute(trimmed)) {
      return path.resolve(trimmed);
    }
  }
  return path.resolve(os.homedir());
};

export const resolveBskHome = (env = process.env) => {
  const configured = readEnvText(env.BSK_HOME);
  if (configured && path.isAbsolute(configured)) {
    return path.resolve(configured);
  }
  return path.join(resolveRealUserProfile(env), '.bsk');
};

export const resolveCuaHome = (env = process.env) => {
  const configured = readEnvText(env.CUA_DRIVER_RS_HOME);
  if (configured && path.isAbsolute(configured)) {
    return path.resolve(configured);
  }
  return path.join(resolveRealUserProfile(env), '.cua-driver');
};

export const resolveManagedInstallBinDir = (env = process.env) => (
  path.join(resolveRealUserProfile(env), '.local', 'bin')
);

export const resolveComputerUseShimDir = (openchamberDataDir) => (
  path.join(path.resolve(openchamberDataDir), 'run', 'computer-use-bin')
);

export const resolveManagedCuaEndpoint = ({
  platform = process.platform,
  tmpdir = os.tmpdir(),
  uid = process.getuid instanceof Function ? process.getuid() : null,
  userProfile = resolveRealUserProfile(),
  openchamberDataDir = '',
} = {}) => {
  const dataScope = readEnvText(openchamberDataDir)
    ? `-${crypto.createHash('sha256').update(path.resolve(readEnvText(openchamberDataDir))).digest('hex').slice(0, 8)}`
    : '';
  if (platform === 'win32') {
    const hash = crypto.createHash('sha256').update(`${userProfile.toLowerCase()}${dataScope}`).digest('hex').slice(0, 12);
    const dir = path.join(tmpdir, `sw-cua-${hash}`);
    fs.mkdirSync(dir, { recursive: true });
    return {
      directory: dir,
      socketPath: `\\\\.\\pipe\\superwagie-cua-driver-${hash}`,
      pidFile: path.join(dir, 'cua-driver.pid'),
    };
  }
  const suffix = uid !== null ? String(uid) : crypto.createHash('sha256').update(userProfile).digest('hex').slice(0, 10);
  const baseTmp = fs.existsSync('/tmp') && platform === 'darwin' ? '/tmp' : tmpdir;
  const dir = path.join(baseTmp, `sw-cua-${suffix}${dataScope}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Unsafe Cua runtime socket directory: ${dir}`);
  }
  if (uid !== null && Number.isInteger(stat.uid) && stat.uid !== uid) {
    throw new Error(`Cua runtime socket directory is owned by uid ${stat.uid}, expected ${uid}`);
  }
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Best-effort tightening on POSIX filesystems.
  }
  return {
    directory: dir,
    socketPath: path.join(dir, 'cua.sock'),
    pidFile: path.join(dir, 'cua.pid'),
  };
};

export const resolveManagedSuperPilotEndpoint = ({
  platform = process.platform,
  tmpdir = os.tmpdir(),
  uid = process.getuid instanceof Function ? process.getuid() : null,
  userProfile = resolveRealUserProfile(),
  openchamberDataDir = '',
} = {}) => {
  const dataScope = readEnvText(openchamberDataDir)
    ? `-${crypto.createHash('sha256').update(path.resolve(readEnvText(openchamberDataDir))).digest('hex').slice(0, 8)}`
    : '';
  if (platform === 'win32') {
    const hash = crypto.createHash('sha256').update(`${userProfile.toLowerCase()}${dataScope}`).digest('hex').slice(0, 12);
    const dir = path.join(tmpdir, `sw-pilot-${hash}`);
    fs.mkdirSync(dir, { recursive: true });
    return {
      directory: dir,
      socketPath: `\\\\.\\pipe\\superwagie-superpilot-${hash}`,
      pidFile: path.join(dir, 'superpilot.pid'),
    };
  }
  const suffix = uid !== null ? String(uid) : crypto.createHash('sha256').update(userProfile).digest('hex').slice(0, 10);
  const baseTmp = fs.existsSync('/tmp') && platform === 'darwin' ? '/tmp' : tmpdir;
  const dir = path.join(baseTmp, `sw-pilot-${suffix}${dataScope}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Unsafe SuperPilot runtime socket directory: ${dir}`);
  }
  if (uid !== null && Number.isInteger(stat.uid) && stat.uid !== uid) {
    throw new Error(`SuperPilot runtime socket directory is owned by uid ${stat.uid}, expected ${uid}`);
  }
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Best-effort tightening on POSIX filesystems.
  }
  return {
    directory: dir,
    socketPath: path.join(dir, 'superpilot.sock'),
    pidFile: path.join(dir, 'superpilot.pid'),
  };
};

const isRunnableFile = (candidate) => {
  if (!candidate) return false;
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
};

const readBundledManifestVersion = (dir) => {
  try {
    const parsed = manifestVersionSchema.safeParse(
      JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')),
    );
    return parsed.success ? parsed.data.version : null;
  } catch {
    return null;
  }
};

const searchSystemPath = (binaryName, env, excludedDirs) => {
  const rawPath = readEnvText(env.PATH);
  const excluded = new Set(excludedDirs.filter(Boolean).map((dir) => path.resolve(dir)));
  for (const segment of rawPath.split(path.delimiter)) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    if (excluded.has(path.resolve(trimmed))) continue;
    const candidate = path.join(trimmed, binaryName);
    if (isRunnableFile(candidate)) return candidate;
  }
  return null;
};

export const discoverCuaBinary = ({
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath || '',
  excludedDirs = [],
} = {}) => {
  const binaryName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
  const bundledDirs = [
    readEnvText(env.OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR),
    resourcesPath ? path.join(resourcesPath, 'cua-driver') : '',
  ].filter(Boolean);

  for (const dir of bundledDirs) {
    const candidate = path.join(dir, binaryName);
    if (isRunnableFile(candidate)) {
      return {
        found: true,
        source: 'bundled',
        binaryPath: candidate,
        manifestVersion: readBundledManifestVersion(dir),
      };
    }
  }

  const realProfile = resolveRealUserProfile(env);
  const cuaHome = resolveCuaHome(env);
  const configuredLocalAppData = readEnvText(env.LOCALAPPDATA);
  const localAppData = configuredLocalAppData || path.join(realProfile, 'AppData', 'Local');

  const localCandidates = [
    path.join(resolveManagedInstallBinDir(env), binaryName),
    path.join(cuaHome, 'packages', 'current', binaryName),
    ...(platform === 'darwin' ? ['/Applications/CuaDriver.app/Contents/MacOS/cua-driver'] : []),
    ...(platform === 'win32' ? [path.join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin', binaryName)] : []),
  ];

  for (const candidate of localCandidates) {
    if (isRunnableFile(candidate)) {
      return {
        found: true,
        source: 'local',
        binaryPath: candidate,
        manifestVersion: null,
      };
    }
  }

  const fromPath = searchSystemPath(binaryName, env, excludedDirs);
  if (fromPath) {
    return {
      found: true,
      source: 'path',
      binaryPath: fromPath,
      manifestVersion: null,
    };
  }

  return {
    found: false,
    source: 'missing',
    binaryPath: null,
    manifestVersion: null,
  };
};

export const discoverBskBinary = ({
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath || '',
  excludedDirs = [],
} = {}) => {
  const binaryName = platform === 'win32' ? 'bsk.exe' : 'bsk';
  const bundledDirs = [
    readEnvText(env.OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR),
    resourcesPath ? path.join(resourcesPath, 'browserskill') : '',
  ].filter(Boolean);

  for (const dir of bundledDirs) {
    const candidate = path.join(dir, binaryName);
    if (isRunnableFile(candidate)) {
      return {
        found: true,
        source: 'bundled',
        binaryPath: candidate,
        manifestVersion: readBundledManifestVersion(dir),
      };
    }
  }

  const managedCandidate = path.join(resolveManagedInstallBinDir(env), binaryName);
  if (isRunnableFile(managedCandidate)) {
    return {
      found: true,
      source: 'local',
      binaryPath: managedCandidate,
      manifestVersion: null,
    };
  }

  const fromPath = searchSystemPath(binaryName, env, excludedDirs);
  if (fromPath) {
    return {
      found: true,
      source: 'path',
      binaryPath: fromPath,
      manifestVersion: null,
    };
  }

  return {
    found: false,
    source: 'missing',
    binaryPath: null,
    manifestVersion: null,
  };
};

export const discoverSuperPilotBinary = ({
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath || '',
  excludedDirs = [],
} = {}) => {
  const binaryName = platform === 'win32' ? 'superpilot.exe' : 'superpilot';
  const defaultRepoResources = env === process.env
    ? fileURLToPath(new URL('../../../../electron/resources/superpilot', import.meta.url))
    : '';
  const bundledDirs = [
    readEnvText(env.OPENCHAMBER_BUNDLED_SUPERPILOT_DIR),
    resourcesPath ? path.join(resourcesPath, 'superpilot') : '',
    defaultRepoResources,
  ].filter(Boolean);

  for (const dir of bundledDirs) {
    const candidate = path.join(dir, binaryName);
    if (isRunnableFile(candidate)) {
      const cfgPath = path.join(dir, 'superpilot.default.toml');
      return {
        found: true,
        source: 'bundled',
        binaryPath: candidate,
        configPath: fs.existsSync(cfgPath) ? cfgPath : null,
        manifestVersion: readBundledManifestVersion(dir),
      };
    }
  }

  const managedCandidate = path.join(resolveManagedInstallBinDir(env), binaryName);
  if (isRunnableFile(managedCandidate)) {
    return {
      found: true,
      source: 'local',
      binaryPath: managedCandidate,
      configPath: null,
      manifestVersion: null,
    };
  }

  const fromPath = searchSystemPath(binaryName, env, excludedDirs);
  if (fromPath) {
    return {
      found: true,
      source: 'path',
      binaryPath: fromPath,
      configPath: null,
      manifestVersion: null,
    };
  }

  return {
    found: false,
    source: 'missing',
    binaryPath: null,
    configPath: null,
    manifestVersion: null,
  };
};

const CUA_SHIM_SCRIPT = `import { spawn } from 'node:child_process';

const VALUE_FLAGS = new Set([
  '--cursor-theme', '--cursor-reduced-motion', '--glide-ms', '--dwell-ms', '--idle-hide-ms',
  '--screenshot-out-file', '--client', '--socket', '--permission-mode', '--grant',
  '--capability-manifest', '--pid-file', '--expected-pid', '--type', '--host-bundle-id',
  '--pid', '--strategy', '--window-id', '--session', '--profile-mode', '--profile-name',
  '--archive', '--image', '--capture', '--experimental-pip-geometry', '--style', '--timing',
  '--effects', '--server', '--label',
]);

const NON_SOCKET_COMMANDS = new Set([
  'list-tools', 'describe', 'doctor', 'diagnose', 'test', 'permissions', 'manifest',
  'dump-docs', 'update', 'check-update', 'channel', 'telemetry', 'autostart',
  'kwin-capture', 'skills', 'extension', 'perception', 'cursor-theme', 'connect', 'mcp-config',
]);

const rawCuaConfig = process.env.SUPERWAGIE_CUA_SHIM_CONFIG_B64 || '';
const config = rawCuaConfig ? JSON.parse(Buffer.from(rawCuaConfig, 'base64').toString('utf8')) : {};
const rawArgs = process.argv.slice(2);

const hasExplicitSocketOrDirect = rawArgs.some((arg) => (
  arg === '--socket' || arg.startsWith('--socket=') || arg === '--direct'
  || arg === '--help' || arg === '-h' || arg === '--version' || arg === '-V'
));

let firstPositional = null;
for (let i = 0; i < rawArgs.length; i += 1) {
  const token = rawArgs[i];
  if (VALUE_FLAGS.has(token)) {
    i += 1;
    continue;
  }
  if (token.startsWith('-')) continue;
  firstPositional = token;
  break;
}

const shouldInjectSocket = Boolean(
  config.socketPath
  && !hasExplicitSocketOrDirect
  && (!firstPositional || !NON_SOCKET_COMMANDS.has(firstPositional))
);

const shouldInjectEmbedded = Boolean(
  config.embedded
  && (!firstPositional || firstPositional === 'mcp' || firstPositional === 'serve')
  && !rawArgs.includes('--embedded')
);

const finalArgs = [
  ...rawArgs,
  ...(shouldInjectEmbedded ? ['--embedded'] : []),
  ...(shouldInjectSocket ? ['--socket', config.socketPath] : []),
];

const childEnv = {
  ...process.env,
  CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
  CUA_TELEMETRY_ENABLED: '0',
  CUA_DRIVER_RS_UPDATE_CHECK: 'false',
};
if (config.cuaHome) childEnv.CUA_DRIVER_RS_HOME = config.cuaHome;
if (config.embedded) {
  childEnv.CUA_DRIVER_EMBEDDED = '1';
  childEnv.CUA_DRIVER_HOST_BUNDLE_ID = config.bundleId || 'com.quukk.superwagie';
}
delete childEnv.SUPERWAGIE_CUA_SHIM_CONFIG_B64;

const child = spawn(config.binaryPath, finalArgs, { stdio: 'inherit', env: childEnv, windowsHide: true });
child.on('error', (err) => {
  process.stderr.write(\`cua-driver shim error: \${err.message}\\n\`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
`;

const BSK_SHIM_SCRIPT = `import { spawn } from 'node:child_process';

const rawBskConfig = process.env.SUPERWAGIE_BSK_SHIM_CONFIG_B64 || '';
const config = rawBskConfig ? JSON.parse(Buffer.from(rawBskConfig, 'base64').toString('utf8')) : {};
const childEnv = { ...process.env };
if (config.bskHome && !process.env.BSK_HOME) {
  childEnv.BSK_HOME = config.bskHome;
}
delete childEnv.SUPERWAGIE_BSK_SHIM_CONFIG_B64;

const child = spawn(config.binaryPath, process.argv.slice(2), { stdio: 'inherit', env: childEnv, windowsHide: true });
child.on('error', (err) => {
  process.stderr.write(\`bsk shim error: \${err.message}\\n\`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
`;

const quotePosixSingle = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

const writeExecutableShim = ({
  shimDir,
  name,
  runnerScriptName,
  runnerScriptContent,
  configEnvName,
  shimConfig,
  nodeBinary,
  platform = process.platform,
}) => {
  fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
  const scriptPath = path.join(shimDir, runnerScriptName);
  fs.writeFileSync(scriptPath, runnerScriptContent, { mode: 0o600 });
  const encodedConfig = Buffer.from(JSON.stringify(shimConfig), 'utf8').toString('base64');

  if (platform === 'win32') {
    const cmdPath = path.join(shimDir, `${name}.cmd`);
    const cmdBody = [
      '@echo off',
      'setlocal',
      'set "ELECTRON_RUN_AS_NODE=1"',
      `set "${configEnvName}=${encodedConfig}"`,
      `"${nodeBinary}" "${scriptPath}" %*`,
      '',
    ].join('\r\n');
    fs.writeFileSync(cmdPath, cmdBody);
    return cmdPath;
  }

  const posixPath = path.join(shimDir, name);
  const shBody = [
    '#!/bin/sh',
    'export ELECTRON_RUN_AS_NODE=1',
    `export ${configEnvName}=${quotePosixSingle(encodedConfig)}`,
    `exec ${quotePosixSingle(nodeBinary)} ${quotePosixSingle(scriptPath)} "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(posixPath, shBody, { mode: 0o755 });
  if (process.platform !== 'win32') {
    fs.chmodSync(posixPath, 0o755);
  }
  return posixPath;
};

const removeShimFiles = (shimDir, name, runnerScriptName) => {
  for (const filename of [name, `${name}.cmd`, runnerScriptName]) {
    fs.rmSync(path.join(shimDir, filename), { force: true });
  }
};

export const syncComputerUseCliShims = ({
  openchamberDataDir,
  nodeBinary = process.execPath,
  platform = process.platform,
  cua = null,
  browserskill = null,
}) => {
  const shimDir = resolveComputerUseShimDir(openchamberDataDir);
  fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });

  if (cua?.binaryPath && path.resolve(path.dirname(cua.binaryPath)) !== path.resolve(shimDir)) {
    writeExecutableShim({
      shimDir,
      name: 'cua-driver',
      runnerScriptName: 'cua-driver-shim.mjs',
      runnerScriptContent: CUA_SHIM_SCRIPT,
      configEnvName: 'SUPERWAGIE_CUA_SHIM_CONFIG_B64',
      shimConfig: {
        binaryPath: cua.binaryPath,
        socketPath: cua.socketPath || null,
        cuaHome: cua.cuaHome || null,
        embedded: Boolean(cua.embedded),
        bundleId: cua.bundleId || SUPERWAGIE_MACOS_BUNDLE_ID,
      },
      nodeBinary,
      platform,
    });
  } else {
    removeShimFiles(shimDir, 'cua-driver', 'cua-driver-shim.mjs');
  }

  if (browserskill?.binaryPath && path.resolve(path.dirname(browserskill.binaryPath)) !== path.resolve(shimDir)) {
    writeExecutableShim({
      shimDir,
      name: 'bsk',
      runnerScriptName: 'bsk-shim.mjs',
      runnerScriptContent: BSK_SHIM_SCRIPT,
      configEnvName: 'SUPERWAGIE_BSK_SHIM_CONFIG_B64',
      shimConfig: {
        binaryPath: browserskill.binaryPath,
        bskHome: browserskill.bskHome || null,
      },
      nodeBinary,
      platform,
    });
  } else {
    removeShimFiles(shimDir, 'bsk', 'bsk-shim.mjs');
  }

  return shimDir;
};
