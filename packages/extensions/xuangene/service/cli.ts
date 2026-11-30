// Binary discovery, source detection, and CLI invocation. Every path is absolute:
// the service chdirs out of its package directory so the app directory stays
// renameable while we run.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { jsonRow, jsonText, parseJson } from '../shared/json.ts';
import { RELEASE_BASE } from './release.ts';

export type HostOS = 'windows' | 'macos' | 'linux';
export type Arch = 'amd64' | 'arm64';
export type ManagedBy = 'package' | 'download' | 'unknown';

export const HOST_OS: HostOS = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
export const HOST_ARCH: Arch = process.arch === 'arm64' ? 'arm64' : 'amd64';

export type RunResult = { code: number; stdout: string; stderr: string; timedOut: boolean };

export const runProcess = (
  command: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RunResult> => new Promise((resolve) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let settled = false;
  const finish = (result: RunResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };
  const collected = (): RunResult => ({
    code: -1,
    stdout: Buffer.concat(out).toString('utf8'),
    stderr: Buffer.concat(err).toString('utf8'),
    timedOut: false,
  });
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish({ ...collected(), timedOut: true });
  }, timeoutMs);
  child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
  child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
  child.on('error', (error) => finish({ code: -1, stdout: '', stderr: error.message, timedOut: false }));
  child.on('close', (code) => finish({ ...collected(), code: code ?? -1 }));
});

export const hostPlatform = () => ({
  hostname: os.hostname(),
  user: (() => { try { return os.userInfo().username; } catch { return ''; } })(),
  os: HOST_OS,
  arch: HOST_ARCH,
});

export const binaryFileName = (): string => (HOST_OS === 'windows' ? 'xuangene.exe' : 'xuangene');

export const installRecordPath = (): string => {
  if (HOST_OS === 'windows') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'xuangene', 'install.json');
  }
  if (HOST_OS === 'macos') return path.join(os.homedir(), 'Library', 'Application Support', 'xuangene', 'install.json');
  return path.join(os.homedir(), '.config', 'xuangene', 'install.json');
};

export const installTargetPath = (): string => {
  if (HOST_OS === 'windows') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'xuangene', 'bin', 'xuangene.exe');
  }
  return path.join(os.homedir(), '.local', 'bin', 'xuangene');
};

export const fixedCandidatePaths = (): string[] => {
  if (HOST_OS === 'windows') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return [
      path.join(localAppData, 'xuangene', 'bin', 'xuangene.exe'),
      path.join(localAppData, 'xuangene', 'xuangene.exe'),
    ];
  }
  if (HOST_OS === 'macos') {
    return [
      '/opt/homebrew/bin/xuangene',
      '/usr/local/bin/xuangene',
      path.join(os.homedir(), '.local', 'bin', 'xuangene'),
    ];
  }
  return [
    '/usr/local/bin/xuangene',
    path.join(os.homedir(), '.local', 'bin', 'xuangene'),
    '/home/linuxbrew/.linuxbrew/bin/xuangene',
  ];
};

export const isExecutableFile = (file: string): boolean => {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const readInstallRecord = (): string | null => {
  try {
    const parsed = jsonRow(parseJson(fs.readFileSync(installRecordPath(), 'utf8')));
    const recorded = jsonText(parsed?.path);
    return recorded && path.isAbsolute(recorded) ? recorded : null;
  } catch {
    return null;
  }
};

export const resolveBinary = (): string | null => {
  const recorded = readInstallRecord();
  if (recorded && isExecutableFile(recorded)) return recorded;
  for (const candidate of fixedCandidatePaths()) {
    if (isExecutableFile(candidate)) return candidate;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryFileName());
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
};

const CELLAR_PREFIXES = ['/opt/homebrew/Cellar/', '/usr/local/Cellar/', '/home/linuxbrew/.linuxbrew/Cellar/'];

export const detectManagedBy = async (binary: string): Promise<ManagedBy> => {
  const real = await fs.promises.realpath(binary).catch(() => binary);
  if (HOST_OS === 'linux') {
    for (const [command, args] of [['dpkg', ['-S', real]], ['rpm', ['-qf', real]]] as const) {
      const result = await runProcess(command, [...args], 3000);
      if (result.code === 0 && result.stdout.trim()) return 'package';
    }
  }
  if (CELLAR_PREFIXES.some((prefix) => real.startsWith(prefix))) return 'package';
  const recorded = readInstallRecord();
  if (recorded && path.resolve(recorded) === path.resolve(binary)) return 'download';
  return 'unknown';
};

// The CLI runs on a need-to-know env. Spreading process.env would leak every
// user XUANGENE_* (tokens, ports) into a process we launched; the base is the
// one override we actually set.
const CLI_ENV_ALLOW = [
  'PATH', 'PATHEXT', 'COMSPEC', 'SystemRoot', 'SYSTEMROOT', 'WINDIR',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'USERNAME', 'USER',
];

const readEnv = (source: NodeJS.ProcessEnv, key: string): string | undefined => {
  const direct = source[key];
  if (direct !== undefined) return direct;
  // Windows env names are case-insensitive; process.env keeps the original case.
  const lower = key.toLowerCase();
  const actual = Object.keys(source).find((name) => name.toLowerCase() === lower);
  return actual ? source[actual] : undefined;
};

export const buildCliEnv = (source: NodeJS.ProcessEnv, binary: string, managedBy: ManagedBy): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CLI_ENV_ALLOW) {
    const value = readEnv(source, key);
    if (value !== undefined) env[key] = value;
  }
  // One trust root: the CLI gets our effective base. Without this it falls back
  // to the base baked into its build, so the upgrade target would be decided by
  // whatever the CLI was compiled with. A user-set env still wins for fixtures.
  const base = readEnv(source, 'XUANGENE_KF_RELEASE_API_BASE') || RELEASE_BASE;
  env.XUANGENE_KF_RELEASE_API_BASE = base;
  if (managedBy === 'download') {
    const dir = path.dirname(binary);
    env.PATH = env.PATH ? `${dir}${path.delimiter}${env.PATH}` : dir;
  }
  return env;
};

export const cliEnv = (binary: string, managedBy: ManagedBy): NodeJS.ProcessEnv => buildCliEnv(process.env, binary, managedBy);

export const runCli = (binary: string, args: string[], timeoutMs: number, managedBy: ManagedBy): Promise<RunResult> => (
  runProcess(binary, args, timeoutMs, cliEnv(binary, managedBy))
);

/** `version --output json` on old builds may print plain text; accept both. */
export const parseCliVersion = (output: string): string | null => {
  const reported = jsonText(jsonRow(parseJson(output))?.version);
  if (reported) return reported;
  const match = output.match(/\bv?(\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?)/);
  return match ? `v${match[1]}` : null;
};

/** Upgrade eligibility: strip a leading v, then require a plain dotted number. */
export const isCleanReleaseVersion = (version: string | null): version is string => (
  !!version && /^\d+(\.\d+){2,}$/.test(version.trim().replace(/^v/, ''))
);
