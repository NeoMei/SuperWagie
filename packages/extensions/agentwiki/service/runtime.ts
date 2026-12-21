import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { asJsonRow, asJsonString, parseJsonValue } from '../shared/json.ts';
import { GATEWAY_PACKAGE_NAME, GATEWAY_PACKAGE_VERSION } from '../shared/protocol.ts';
import type { RuntimeStatus } from '../shared/types.ts';

const execFileAsync = promisify(execFile);
const PACKAGE_SEGMENTS = ['node_modules', '@neomei', 'agentwiki-local-sync'] as const;
const RUNTIME_DIR_PREFIX = 'local-sync-';
const RUNTIME_MANIFEST = 'runtime.json';
const INSTALL_TIMEOUT_MS = 8 * 60_000;

declare global {
  namespace NodeJS {
    interface Process {
      readonly resourcesPath?: string;
    }
  }
}

export interface InstalledRuntime {
  version: string;
  nodePath: string;
  cliPath: string;
  electronRunAsNode?: boolean;
}

export interface ResolvedNodeExecutable {
  nodePath: string;
  electronRunAsNode: boolean;
}

export function gatewayRuntimeRoot(home: string): string {
  return join(home, '.agentwiki', 'runtime');
}

export function gatewayRuntimeDir(home: string, version = GATEWAY_PACKAGE_VERSION): string {
  return join(gatewayRuntimeRoot(home), `${RUNTIME_DIR_PREFIX}${version}`);
}

export function localGatewayCommand(
  runtime: Pick<InstalledRuntime, 'nodePath' | 'cliPath'>,
  connectionId: string,
): string[] {
  return [runtime.nodePath, runtime.cliPath, 'gateway', '--connection', connectionId];
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function normalizedBasename(candidate: string): string {
  const normalized = candidate.replace(/\\/gu, '/');
  return basename(normalized).toLowerCase();
}

function looksLikeNodeBinary(candidate: string): boolean {
  const name = normalizedBasename(candidate);
  return name === 'node' || name === 'node.exe';
}

export function isSupportedGatewayNodeVersion(raw: string): boolean {
  const match = /^v?(\d+)\.\d+\.\d+/u.exec(raw.trim());
  if (!match) return false;
  const major = Number.parseInt(match[1] ?? '0', 10);
  return major === 24 || major === 26;
}

async function isExecutableNode(candidate: string): Promise<string | null> {
  if (!isAbsolute(candidate) || !looksLikeNodeBinary(candidate)) return null;
  try {
    const resolved = await realpath(candidate);
    if (!looksLikeNodeBinary(resolved)) return null;
    await access(resolved, process.platform === 'win32' ? constants.R_OK : constants.X_OK);
    const { stdout } = await execFileAsync(resolved, ['--version'], { timeout: 6_000, windowsHide: true });
    if (isSupportedGatewayNodeVersion(stdout)) return resolved;
  } catch {
    return null;
  }
  return null;
}

async function resolveElectronAsNodeExecutable(
  candidate: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!candidate || !isAbsolute(candidate) || looksLikeNodeBinary(candidate)) return null;
  try {
    const resolved = await realpath(candidate).catch(() => candidate);
    await access(resolved, process.platform === 'win32' ? constants.R_OK : constants.X_OK);
    const { stdout } = await execFileAsync(resolved, ['--version'], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 6_000,
      windowsHide: true,
    });
    if (isSupportedGatewayNodeVersion(stdout)) return resolved;
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolve a Node 24/26 runtime capable of running `@neomei/agentwiki-local-sync`.
 * Prefers a standalone `node` binary on PATH, and falls back to the host Electron
 * executable (`ELECTRON_RUN_AS_NODE=1`) on clean Windows/macOS machines without Node.js.
 */
export async function resolveNodeRuntime(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedNodeExecutable | null> {
  if (env.OPENCHAMBER_AGENTWIKI_SKIP_PROCESS_EXEC_NODE !== '1') {
    const direct = await isExecutableNode(process.execPath);
    if (direct) return { nodePath: direct, electronRunAsNode: false };
  }

  const pathEnv = env.PATH || env.Path || '';
  const separator = process.platform === 'win32' ? ';' : ':';
  const binaryName = process.platform === 'win32' ? 'node.exe' : 'node';
  const dirs = pathEnv.split(separator).filter(Boolean);
  if (process.platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    dirs.push(join(programFiles, 'nodejs'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const resolved = await isExecutableNode(join(dir, binaryName));
    if (resolved) return { nodePath: resolved, electronRunAsNode: false };
  }

  const hostCandidate = env.OPENCHAMBER_AGENTWIKI_HOST_EXEC_PATH?.trim()
    || (env.OPENCHAMBER_AGENTWIKI_SKIP_PROCESS_EXEC_NODE === '1' ? '' : process.execPath);
  const electronAsNode = await resolveElectronAsNodeExecutable(hostCandidate, env);
  if (electronAsNode) {
    return { nodePath: electronAsNode, electronRunAsNode: true };
  }
  return null;
}

export async function resolveRealNodePath(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await resolveNodeRuntime(env))?.nodePath ?? null;
}

async function readRuntimeAtDir(
  directory: string,
  fallbackNode: ResolvedNodeExecutable | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstalledRuntime | null> {
  const cliPath = join(directory, ...PACKAGE_SEGMENTS, 'dist', 'cli.js');
  const manifestPath = join(directory, ...PACKAGE_SEGMENTS, 'package.json');
  try {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    const [cliStat, pkgRaw] = await Promise.all([
      stat(cliPath),
      readFile(manifestPath, 'utf8'),
    ]);
    if (!cliStat.isFile()) return null;
    const pkg = asJsonRow(parseJsonValue(pkgRaw) ?? undefined);
    const pkgName = asJsonString(pkg.name);
    const pkgVersion = asJsonString(pkg.version);
    if (pkgName !== GATEWAY_PACKAGE_NAME || !pkgVersion) return null;

    let recordedNode: ResolvedNodeExecutable | null = null;
    try {
      const meta = asJsonRow(parseJsonValue(await readFile(join(directory, RUNTIME_MANIFEST), 'utf8')) ?? undefined);
      const recordedPath = asJsonString(meta.nodePath);
      const recordedElectron = meta.electronRunAsNode === true;
      if (recordedPath) {
        if (!recordedElectron && looksLikeNodeBinary(recordedPath)) {
          const valid = await isExecutableNode(recordedPath);
          if (valid) recordedNode = { nodePath: valid, electronRunAsNode: false };
        } else {
          const valid = await resolveElectronAsNodeExecutable(recordedPath, env);
          if (valid) recordedNode = { nodePath: valid, electronRunAsNode: true };
        }
      }
    } catch {
      // Fall back to resolved Node below.
    }
    const chosen = recordedNode ?? fallbackNode;
    if (!chosen) return null;
    return {
      version: pkgVersion,
      nodePath: chosen.nodePath,
      cliPath,
      electronRunAsNode: chosen.electronRunAsNode,
    };
  } catch {
    return null;
  }
}

export async function detectInstalledRuntime(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstalledRuntime | null> {
  const fallbackNode = await resolveNodeRuntime(env);
  const pinned = await readRuntimeAtDir(gatewayRuntimeDir(home, GATEWAY_PACKAGE_VERSION), fallbackNode, env);
  if (pinned) return pinned;

  const root = gatewayRuntimeRoot(home);
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return null;
  }
  const candidates: InstalledRuntime[] = [];
  for (const name of entries) {
    if (!name.startsWith(RUNTIME_DIR_PREFIX)) continue;
    const found = await readRuntimeAtDir(join(root, name), fallbackNode, env);
    if (found) candidates.push(found);
  }
  candidates.sort((a, b) => compareSemver(b.version, a.version));
  return candidates[0] ?? null;
}

export async function inspectRuntimeStatus(
  home: string,
  connectionId?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RuntimeStatus> {
  const installed = await detectInstalledRuntime(home, env);
  if (installed) {
    return {
      installed: true,
      version: installed.version,
      nodePath: installed.nodePath,
      cliPath: installed.cliPath,
      command: connectionId ? localGatewayCommand(installed, connectionId) : null,
      electronRunAsNode: installed.electronRunAsNode === true,
    };
  }
  const nodeRuntime = await resolveNodeRuntime(env);
  return {
    installed: false,
    version: null,
    nodePath: nodeRuntime?.nodePath ?? null,
    cliPath: null,
    command: null,
    electronRunAsNode: nodeRuntime?.electronRunAsNode === true,
  };
}

async function resolveNpmCli(nodePath: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const candidates: string[] = [];
  const execPath = env.npm_execpath;
  if (execPath && isAbsolute(execPath)) {
    const sibling = execPath.replace(/(?:npx|npm)-cli\.js$/u, 'npm-cli.js');
    candidates.push(sibling);
  }
  const nodeDir = dirname(nodePath);
  candidates.push(
    process.platform === 'win32'
      ? join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  );
  const pathEnv = env.PATH || env.Path || '';
  const separator = process.platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(separator).filter(Boolean)) {
    if (!isAbsolute(dir)) continue;
    if (process.platform === 'win32') {
      candidates.push(join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    } else {
      const resolvedBin = await realpath(join(dir, 'npm')).catch(() => '');
      if (resolvedBin.endsWith('npm-cli.js')) {
        candidates.push(resolvedBin);
      }
      candidates.push(join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    }
  }
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile() && candidate.endsWith('npm-cli.js')) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

async function resolvePathNpmExecutable(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (process.platform === 'win32') return null;
  const pathEnv = env.PATH || env.Path || '';
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, 'npm');
    try {
      await access(candidate, constants.X_OK);
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

async function isExecutableBunCarrier(candidate: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (!candidate || !isAbsolute(candidate)) return null;
  try {
    const resolved = await realpath(candidate).catch(() => candidate);
    await access(resolved, process.platform === 'win32' ? constants.R_OK : constants.X_OK);
    const { stdout } = await execFileAsync(resolved, ['install', '--help'], {
      env: { ...env, BUN_BE_BUN: '1' },
      timeout: 6_000,
      windowsHide: true,
    });
    if (/\bbun install\b/iu.test(stdout)) return resolved;
  } catch {
    return null;
  }
  return null;
}

export async function resolveBunPackageInstaller(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const opencodeName = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
  const bunName = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates: string[] = [];

  const bundledCliDir = env.OPENCHAMBER_BUNDLED_OPENCODE_CLI_DIR?.trim();
  if (bundledCliDir && isAbsolute(bundledCliDir)) {
    candidates.push(join(bundledCliDir, opencodeName));
  }

  const resourcesDir = process.resourcesPath?.trim();
  if (resourcesDir && isAbsolute(resourcesDir)) {
    candidates.push(join(resourcesDir, 'opencode-cli', opencodeName));
  }

  if (isAbsolute(process.execPath)) {
    const execDir = dirname(process.execPath);
    candidates.push(
      process.platform === 'darwin'
        ? join(execDir, '..', 'Resources', 'opencode-cli', opencodeName)
        : join(execDir, 'resources', 'opencode-cli', opencodeName),
    );
  }

  const pathEnv = env.PATH || env.Path || '';
  const separator = process.platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(separator).filter(Boolean)) {
    candidates.push(join(dir, bunName), join(dir, opencodeName));
  }

  const homeDir = env.USERPROFILE || env.HOME || '';
  if (homeDir && isAbsolute(homeDir)) {
    candidates.push(
      join(homeDir, '.bun', 'bin', bunName),
      join(homeDir, '.opencode', 'bin', opencodeName),
    );
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const valid = await isExecutableBunCarrier(candidate, env);
    if (valid) return valid;
  }
  return null;
}

export async function ensureGatewayRuntime(
  home: string,
  options: { version?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<InstalledRuntime> {
  const version = options.version ?? GATEWAY_PACKAGE_VERSION;
  const env = options.env ?? process.env;
  const existing = await detectInstalledRuntime(home, env);
  if (existing && existing.version === version) return existing;

  const nodeRuntime = await resolveNodeRuntime(env);
  if (!nodeRuntime) {
    throw new Error('NODE_NOT_FOUND: Node.js 24+ or desktop runtime is required to run the AgentWiki MCP gateway');
  }
  const { nodePath, electronRunAsNode } = nodeRuntime;

  const root = gatewayRuntimeRoot(home);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700).catch(() => undefined);

  const staging = await mkdtemp(join(root, `.install-${version}-`));
  try {
    await writeFile(
      join(staging, 'package.json'),
      `${JSON.stringify({ private: true, dependencies: { [GATEWAY_PACKAGE_NAME]: version } }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );

    const npmCli = electronRunAsNode ? null : await resolveNpmCli(nodePath, env);
    const pathNpm = !electronRunAsNode && !npmCli ? await resolvePathNpmExecutable(env) : null;
    if (npmCli || pathNpm) {
      const cache = join(root, '.npm-cache');
      await mkdir(cache, { recursive: true, mode: 0o700 }).catch(() => undefined);
      const separator = process.platform === 'win32' ? ';' : ':';
      const existingPath = env.PATH || env.Path || '';
      const npmEnv: NodeJS.ProcessEnv = {
        ...env,
        PATH: [dirname(nodePath), existingPath].filter(Boolean).join(separator),
        npm_config_cache: cache,
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_update_notifier: 'false',
      };
      const installArgs = [
        'install',
        '--prefix', staging,
        `${GATEWAY_PACKAGE_NAME}@${version}`,
        '--save-exact',
        '--omit=dev',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
      ];
      if (npmCli) {
        await execFileAsync(nodePath, [npmCli, ...installArgs], {
          cwd: staging,
          env: npmEnv,
          timeout: INSTALL_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        });
      } else if (pathNpm) {
        await execFileAsync(pathNpm, installArgs, {
          cwd: staging,
          env: npmEnv,
          timeout: INSTALL_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        });
      }
    } else {
      const bunCarrier = await resolveBunPackageInstaller(env);
      if (!bunCarrier) {
        throw new Error('PACKAGE_INSTALLER_NOT_FOUND: neither npm nor bundled Bun runtime is available');
      }
      const bunCache = join(root, '.bun-cache');
      await mkdir(bunCache, { recursive: true, mode: 0o700 }).catch(() => undefined);
      await execFileAsync(
        bunCarrier,
        [
          'install',
          '--cwd', staging,
          '--production',
          '--ignore-scripts',
          '--linker=hoisted',
          '--use-system-ca',
          '--no-progress',
          '--silent',
          `--cache-dir=${bunCache}`,
        ],
        {
          cwd: staging,
          env: { ...env, BUN_BE_BUN: '1' },
          timeout: INSTALL_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        },
      );
    }

    await writeFile(
      join(staging, RUNTIME_MANIFEST),
      `${JSON.stringify({ version, nodePath, electronRunAsNode, installedAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );

    const target = gatewayRuntimeDir(home, version);
    try {
      await rename(staging, target);
    } catch {
      const raced = await readRuntimeAtDir(target, nodeRuntime, env);
      if (raced) return raced;
      throw new Error('RUNTIME_INSTALL_FAILED: failed to finalize gateway runtime directory');
    }

    const installed = await readRuntimeAtDir(target, nodeRuntime, env);
    if (!installed) {
      throw new Error('RUNTIME_INSTALL_FAILED: installed gateway package is incomplete');
    }
    return installed;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export function buildRecommendedMcpCommand(
  runtime: RuntimeStatus,
  connectionId: string,
): string[] | null {
  if (runtime.installed && runtime.nodePath && runtime.cliPath) {
    return [runtime.nodePath, runtime.cliPath, 'gateway', '--connection', connectionId];
  }
  return null;
}
