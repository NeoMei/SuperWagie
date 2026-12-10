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

export interface InstalledRuntime {
  version: string;
  nodePath: string;
  cliPath: string;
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

function looksLikeNodeBinary(candidate: string): boolean {
  const name = basename(candidate).toLowerCase();
  return name === 'node' || name === 'node.exe';
}

async function isExecutableNode(candidate: string): Promise<string | null> {
  if (!isAbsolute(candidate) || !looksLikeNodeBinary(candidate)) return null;
  try {
    const resolved = await realpath(candidate);
    if (!looksLikeNodeBinary(resolved)) return null;
    await access(resolved, process.platform === 'win32' ? constants.R_OK : constants.X_OK);
    const { stdout } = await execFileAsync(resolved, ['--version'], { timeout: 6_000, windowsHide: true });
    if (/^v\d+\.\d+\.\d+/u.test(stdout.trim())) return resolved;
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolve a standalone `node` executable (never the Electron binary when running
 * under ELECTRON_RUN_AS_NODE=1, because OpenCode spawns MCP commands directly).
 */
export async function resolveRealNodePath(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const direct = await isExecutableNode(process.execPath);
  if (direct) return direct;

  const pathEnv = env.PATH || env.Path || '';
  const separator = process.platform === 'win32' ? ';' : ':';
  const binaryName = process.platform === 'win32' ? 'node.exe' : 'node';
  const dirs = pathEnv.split(separator).filter(Boolean);
  if (process.platform !== 'win32') {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const resolved = await isExecutableNode(join(dir, binaryName));
    if (resolved) return resolved;
  }
  return null;
}

async function readRuntimeAtDir(directory: string, fallbackNode: string | null): Promise<InstalledRuntime | null> {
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

    let recordedNode: string | null = null;
    try {
      const meta = asJsonRow(parseJsonValue(await readFile(join(directory, RUNTIME_MANIFEST), 'utf8')) ?? undefined);
      const recordedPath = asJsonString(meta.nodePath);
      if (recordedPath) {
        recordedNode = await isExecutableNode(recordedPath);
      }
    } catch {
      // Fall back to resolved Node below.
    }
    const nodePath = recordedNode ?? fallbackNode;
    if (!nodePath) return null;
    return { version: pkgVersion, nodePath, cliPath };
  } catch {
    return null;
  }
}

export async function detectInstalledRuntime(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstalledRuntime | null> {
  const fallbackNode = await resolveRealNodePath(env);
  const pinned = await readRuntimeAtDir(gatewayRuntimeDir(home, GATEWAY_PACKAGE_VERSION), fallbackNode);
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
    const found = await readRuntimeAtDir(join(root, name), fallbackNode);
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
    };
  }
  const nodePath = await resolveRealNodePath(env);
  return {
    installed: false,
    version: null,
    nodePath,
    cliPath: null,
    command: null,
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

export async function ensureGatewayRuntime(
  home: string,
  options: { version?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<InstalledRuntime> {
  const version = options.version ?? GATEWAY_PACKAGE_VERSION;
  const env = options.env ?? process.env;
  const existing = await detectInstalledRuntime(home, env);
  if (existing && existing.version === version) return existing;

  const nodePath = await resolveRealNodePath(env);
  if (!nodePath) {
    throw new Error('NODE_NOT_FOUND: Node.js is required to install and run the AgentWiki MCP gateway');
  }

  const root = gatewayRuntimeRoot(home);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700).catch(() => undefined);

  const staging = await mkdtemp(join(root, `.install-${version}-`));
  try {
    const cache = join(root, '.npm-cache');
    await mkdir(cache, { recursive: true, mode: 0o700 }).catch(() => undefined);
    await writeFile(
      join(staging, 'package.json'),
      `${JSON.stringify({ private: true, dependencies: { [GATEWAY_PACKAGE_NAME]: version } }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );
    const npmEnv: NodeJS.ProcessEnv = {
      ...env,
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
    const npmCli = await resolveNpmCli(nodePath, env);
    if (npmCli) {
      await execFileAsync(nodePath, [npmCli, ...installArgs], {
        cwd: staging,
        env: npmEnv,
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
    } else {
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      await execFileAsync(npmBin, installArgs, {
        cwd: staging,
        env: npmEnv,
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
    }

    await writeFile(
      join(staging, RUNTIME_MANIFEST),
      `${JSON.stringify({ version, nodePath, installedAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );

    const target = gatewayRuntimeDir(home, version);
    try {
      await rename(staging, target);
    } catch {
      const raced = await readRuntimeAtDir(target, nodePath);
      if (raced) return raced;
      throw new Error('RUNTIME_INSTALL_FAILED: failed to finalize gateway runtime directory');
    }

    const installed = await readRuntimeAtDir(target, nodePath);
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
