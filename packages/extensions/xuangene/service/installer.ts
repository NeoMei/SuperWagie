// First install runs the release's own installer script, then the CLI's own
// `setup`. Both are opaque programs, so the only things we trust are: their exit
// codes, the binary the script left behind, and `daemon status --output json`.
// Their text is only shown to the user.
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import { cliEnv, type HostOS } from './cli.ts';
import { InstallError } from './install.ts';
import type { JobPhaseView } from './status.ts';

const DEFAULT_SERVER_URL = 'https://www.xuangene.com';
// Script (download) and setup (login + daemon) each get this; the CLI's own
// login and workspace waits are 5 minutes apiece.
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const BUFFER_LIMIT = 16_000;
const TAIL_LINES = 12;

export const serverUrlFrom = (env: NodeJS.ProcessEnv): string => (
  (env.XUANGENE_SERVER_URL ?? '').trim().replace(/\/+$/, '') || DEFAULT_SERVER_URL
);

/** Which script an environment publishes; the packages come from inside it. */
export const installScriptUrl = (serverUrl: string, os: HostOS): string => (
  `${serverUrl.trim().replace(/\/+$/, '')}/api/kf/cli/${os === 'windows' ? 'install.ps1' : 'install.sh'}`
);

type InstallCommand = { file: string; args: string[] };

export const installScriptCommand = (url: string, os: HostOS): InstallCommand => {
  if (os === 'windows') {
    // Redirected PowerShell 5.1 writes with the console code page, which turns
    // the script's ✓ into mojibake; the progress bar slows the download tenfold.
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; irm '${url.replace(/'/g, "''")}' | iex`,
      ],
    };
  }
  return { file: 'bash', args: ['-c', `curl -fsSL '${url.replace(/'/g, `'\\''`)}' | bash`] };
};

type ScriptProbe = { ok: boolean; reason: string | null };

/**
 * The install button's reachability probe: one GET, headers only. The body is
 * cancelled instead of read, so a working channel costs a request, not a script.
 */
export const probeInstallScript = async (
  url: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<ScriptProbe> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { signal: controller.signal });
    await response.body?.cancel().catch(() => {});
    return { ok: response.ok, reason: response.ok ? null : `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
};

// Built from the code point so the source keeps no literal control character.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** Last readable line of the accumulated output. Display only, never a verdict. */
export const scriptMarker = (buffer: string): string | null => {
  const lines = buffer.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? '').replace(ANSI, '').trim();
    if (!line || /^[-=_*~]{3,}$/.test(line)) continue;
    return line.slice(0, 160);
  }
  return null;
};

export const tailLines = (buffer: string, max: number): string[] => (
  buffer.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line !== '').slice(-max)
);

type SetupFacts = {
  loginSeen: boolean;
  loginUrl: string | null;
  account: string | null;
  workspace: boolean;
  daemon: boolean;
};

const BROWSE_HINT = /If the browser didn't open, visit:\s*\r?\n\s*(https?:\/\/\S+)/g;
const ACCOUNT = /Authenticated as ([^\r\n]+)/;

/**
 * Facts about an accumulated setup output. The URL is the one printed after the
 * "visit:" hint; the workspace stage prints that hint again, so the last one
 * wins and replaces the login link.
 */
export const setupFacts = (buffer: string): SetupFacts => {
  const urls = [...buffer.matchAll(BROWSE_HINT)];
  const account = ACCOUNT.exec(buffer)?.[1]?.trim() ?? null;
  return {
    loginSeen: /Opening browser to authenticate\./.test(buffer),
    loginUrl: urls.length > 0 ? (urls[urls.length - 1]?.[1] ?? null) : null,
    account: account || null,
    workspace: buffer.includes('No workspaces found'),
    daemon: /Starting daemon|Restarting daemon/.test(buffer),
  };
};

export type SpawnResult = {
  code: number | null;
  timedOut: boolean;
  cancelled: boolean;
  /** The spawn itself failed (missing powershell, unexecutable binary). */
  spawnError: string | null;
};

type SpawnOptions = {
  stdin?: string;
  timeoutMs: number;
  /** Kill children too: only the installer script spawns any. */
  killTree: boolean;
  env?: NodeJS.ProcessEnv;
  onData: (text: string) => void;
};

type LineProcess = { done: Promise<SpawnResult>; kill: () => void };
export type SpawnFn = (file: string, args: string[], options: SpawnOptions) => LineProcess;

/**
 * Spawns with pipes, decodes UTF-8 across chunk boundaries, and stops the child
 * on timeout or on `kill()`. The result settles immediately on kill: the caller
 * is waiting on it, and the OS takes a moment to finish the termination.
 */
export const spawnLines: SpawnFn = (file, args, options) => {
  const child = spawn(file, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: options.env ?? process.env,
  });
  const decoder = new StringDecoder('utf8');
  let settled = false;
  let timedOut = false;
  let cancelled = false;
  let resolveDone: (result: SpawnResult) => void = () => {};

  const finish = (result: SpawnResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveDone(result);
  };

  const terminate = (): void => {
    if (!child.pid) {
      child.kill();
      return;
    }
    if (process.platform !== 'win32') {
      child.kill();
      return;
    }
    // Windows has no graceful stop for a console program; taskkill is the tree
    // killer, and `/T` is only safe for the installer script.
    const killer = spawn(
      'taskkill',
      ['/pid', String(child.pid), ...(options.killTree ? ['/T'] : []), '/F'],
      { windowsHide: true, stdio: 'ignore' },
    );
    killer.on('error', () => { child.kill(); });
  };

  const stop = (reason: 'timeout' | 'cancel'): void => {
    if (settled) return;
    if (reason === 'timeout') timedOut = true;
    else cancelled = true;
    terminate();
    finish({ code: null, timedOut, cancelled, spawnError: null });
  };

  const timer = setTimeout(() => { stop('timeout'); }, options.timeoutMs);

  child.stdout?.on('data', (chunk: Buffer) => options.onData(decoder.write(chunk)));
  child.stderr?.on('data', (chunk: Buffer) => options.onData(decoder.write(chunk)));
  child.on('error', (error) => finish({ code: null, timedOut: false, cancelled: false, spawnError: error.message }));
  child.on('close', (code) => {
    if (settled) return;
    const rest = decoder.end();
    if (rest) options.onData(rest);
    finish({ code, timedOut: false, cancelled: false, spawnError: null });
  });

  if (child.stdin) {
    // A child that exits before reading leaves EPIPE here; the exit code is the
    // answer, not a stream error.
    child.stdin.on('error', () => {});
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  }

  return {
    done: new Promise<SpawnResult>((resolve) => { resolveDone = resolve; }),
    kill: () => { stop('cancel'); },
  };
};

export type InstallProgress = {
  phase?: JobPhaseView;
  marker?: string | null;
  loginUrl?: string | null;
  account?: string | null;
  tail?: string[];
  note?: string | null;
};

export type InstallDeps = {
  os: HostOS;
  serverUrl: string;
  isCancelled: () => boolean;
  onChild: (kill: (() => void) | null) => void;
  resolveBinary: () => string | null;
  verifyBinary: (binary: string) => Promise<boolean>;
  daemonRunning: (binary: string) => Promise<boolean>;
  startDaemon: (binary: string) => Promise<boolean>;
  enableAutostart: (binary: string) => Promise<boolean>;
  report: (progress: InstallProgress) => void;
  /** Test seam; the real spawn is the default. */
  spawnLines?: SpawnFn;
  timeoutMs?: number;
};

const collect = (buffer: string, text: string): string => (buffer + text).slice(-BUFFER_LIMIT);
const lastLine = (buffer: string): string | null => tailLines(buffer, 1)[0] ?? null;

const phaseOf = (facts: SetupFacts): JobPhaseView => {
  if (facts.daemon) return 'daemon';
  if (facts.workspace) return 'workspace';
  if (facts.loginSeen || facts.loginUrl) return 'login';
  return 'setup';
};

const cancelled = (): InstallError => new InstallError('cancelled', '已取消安装');

const timeoutLabel = (ms: number): string => `${Math.round(ms / 60_000)} 分钟`;

/** Script → setup → daemon. Resolves only when the daemon is really running. */
/**
 * A spawn can throw synchronously (Windows EPERM, bun's uv_spawn); that is a
 * spawnError like any other, not an exception that escapes as install-failed.
 */
const guardedSpawn = (spawnProcess: SpawnFn): SpawnFn => (file, args, options) => {
  try {
    return spawnProcess(file, args, options);
  } catch (error) {
    return {
      done: Promise.resolve({
        code: null, timedOut: false, cancelled: false,
        spawnError: error instanceof Error ? error.message : String(error),
      }),
      kill: () => {},
    };
  }
};

/** Script only (download/install the binary). Setup is a separate job now. */
export const runInstallScript = async (deps: InstallDeps): Promise<string> => {
  const spawnProcess = guardedSpawn(deps.spawnLines ?? spawnLines);
  const timeoutMs = deps.timeoutMs ?? INSTALL_TIMEOUT_MS;
  let buffer = '';

  deps.report({ phase: 'script' });
  const command = installScriptCommand(installScriptUrl(deps.serverUrl, deps.os), deps.os);
  const script = spawnProcess(command.file, command.args, {
    timeoutMs,
    killTree: true,
    onData: (text) => {
      buffer = collect(buffer, text);
      deps.report({ marker: scriptMarker(buffer), tail: tailLines(buffer, TAIL_LINES) });
    },
  });
  deps.onChild(script.kill);
  const scriptResult = await script.done;
  deps.onChild(null);

  if (scriptResult.cancelled || deps.isCancelled()) throw cancelled();
  if (scriptResult.spawnError) throw new InstallError('installer-script-failed', scriptResult.spawnError);
  if (scriptResult.timedOut) throw new InstallError('installer-script-failed', `安装脚本 ${timeoutLabel(timeoutMs)}没有结束`);
  if (scriptResult.code !== 0) {
    throw new InstallError('installer-script-failed', lastLine(buffer) ?? `安装脚本退出码 ${scriptResult.code ?? '-'}`);
  }

  const binary = deps.resolveBinary();
  if (!binary) throw new InstallError('binary-not-runnable', '脚本跑完了，但找不到安装后的可执行文件');
  if (!await deps.verifyBinary(binary)) throw new InstallError('binary-not-runnable', '脚本跑完了，但可执行文件起不来');
  return binary;
};

export const runInstall = async (deps: InstallDeps): Promise<void> => {
  const spawnProcess = guardedSpawn(deps.spawnLines ?? spawnLines);
  const timeoutMs = deps.timeoutMs ?? INSTALL_TIMEOUT_MS;
  const binary = await runInstallScript(deps);
  await runSetupFrom(deps, spawnProcess, binary, timeoutMs);
};

/** `POST /setup`: the binary is already installed, only configuration is left. */
export const runSetup = async (
  deps: InstallDeps,
  binary: string,
  options: { handoffCode?: string } = {},
): Promise<void> => (
  runSetupFrom(
    deps,
    guardedSpawn(deps.spawnLines ?? spawnLines),
    binary,
    deps.timeoutMs ?? INSTALL_TIMEOUT_MS,
    options.handoffCode,
  )
);

const runSetupFrom = async (
  deps: InstallDeps,
  spawnProcess: SpawnFn,
  binary: string,
  timeoutMs: number,
  handoffCode?: string,
): Promise<void> => {
  let buffer = '';
  let phase: JobPhaseView = 'setup';
  let loginUrl: string | null = null;
  let account: string | null = null;
  // The buffer keeps only its tail and the login lines print first, so facts are
  // latched as they arrive: reading them back later would erase a real success.
  let sawLogin = false;
  let sawWorkspace = false;
  let sawDaemon = false;
  const redact = (text: string): string => (handoffCode ? text.split(handoffCode).join('***') : text);

  if (deps.isCancelled()) throw cancelled();
  deps.report({ phase: 'setup' });
  const env = cliEnv(binary, 'download');
  if (handoffCode) env.XUANGENE_UNIHUB_HANDOFF = handoffCode;
  const setup = spawnProcess(binary, handoffCode ? ['setup', '--unihub-handoff'] : ['setup'], {
    stdin: handoffCode ? undefined : 'y\n',
    timeoutMs,
    killTree: false,
    env,
    onData: (text) => {
      // Parse the full chunk before trimming: one chunk can carry both the
      // account line and >16KB behind it, and the tail would drop the former.
      const merged = buffer + redact(text);
      const facts = setupFacts(merged);
      buffer = merged.slice(-BUFFER_LIMIT);
      sawLogin = sawLogin || facts.loginSeen;
      sawWorkspace = sawWorkspace || facts.workspace;
      sawDaemon = sawDaemon || facts.daemon;
      deps.report({ marker: scriptMarker(buffer), tail: tailLines(buffer, TAIL_LINES) });
      if (facts.loginUrl && facts.loginUrl !== loginUrl) {
        loginUrl = facts.loginUrl;
        deps.report({ loginUrl });
      }
      if (facts.account && facts.account !== account) {
        account = facts.account;
        deps.report({ account });
      }
      const next = phaseOf({
        loginSeen: sawLogin, loginUrl, account, workspace: sawWorkspace, daemon: sawDaemon,
      });
      if (next !== phase) {
        phase = next;
        deps.report({ phase: next });
      }
    },
  });
  deps.onChild(setup.kill);
  const result = await setup.done;
  deps.onChild(null);

  if (result.cancelled || deps.isCancelled()) throw cancelled();
  if (result.spawnError) throw new InstallError('setup-failed', redact(result.spawnError));
  if (result.timedOut) throw new InstallError('login-timeout', `登录没有在 ${timeoutLabel(timeoutMs)}内完成`);
  // `setup` refuses to restart a daemon with active work: it saves the config and
  // exits non-zero on purpose, so that exit is a finished install, not a failure.
  const daemonBusy = /daemon has \d+ active/.test(buffer);
  // A declined overwrite exits 0 without an account line; only that line proves
  // the browser round-trip landed.
  if (account === null) throw new InstallError('setup-failed', lastLine(buffer) ?? `xuangene setup 退出码 ${result.code ?? '-'}`);
  if (result.code !== 0 && !daemonBusy) {
    throw new InstallError('setup-failed', lastLine(buffer) ?? `xuangene setup 退出码 ${result.code ?? '-'}`);
  }
  if (daemonBusy) deps.report({ note: 'daemon-busy' });

  deps.report({ phase: 'daemon' });
  let running = false;
  try {
    running = await deps.daemonRunning(binary);
  } catch {
    running = false;
  }
  if (!running) {
    try {
      running = await deps.startDaemon(binary);
    } catch {
      running = false;
    }
  }
  if (!running) throw new InstallError('daemon-not-running', '已登录，但守护进程没有启动');

  let autostart = false;
  try {
    autostart = await deps.enableAutostart(binary);
  } catch {
    autostart = false;
  }
  if (!autostart) deps.report({ note: 'autostart-failed' });
  deps.report({ phase: 'done' });
};
