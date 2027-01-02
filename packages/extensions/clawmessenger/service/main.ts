import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Windows refuses to replace a directory that a process uses as its cwd.
// The host spawns services with cwd = package directory; stay out of it.
process.chdir(os.tmpdir());

interface OutboundProxyConfig {
  NO_PROXY: string;
  HTTP_PROXY?: string;
  HTTPS_PROXY?: string;
}

const applyOutboundProxyFromEnv = (env: NodeJS.ProcessEnv = process.env): void => {
  const httpProxy = (env.HTTP_PROXY ?? env.http_proxy ?? '').trim();
  const httpsProxy = (env.HTTPS_PROXY ?? env.https_proxy ?? '').trim();
  if (!httpProxy && !httpsProxy) return;
  const entries = (env.NO_PROXY ?? env.no_proxy ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry !== '[::1]');
  const bypass = entries.includes('*') ? ['*'] : entries;
  if (bypass[0] !== '*') {
    for (const host of ['localhost', '127.0.0.1', '::1']) {
      if (!bypass.includes(host)) bypass.push(host);
    }
  }
  const cleanNoProxy = bypass.join(',');
  env.NO_PROXY = cleanNoProxy;
  env.no_proxy = cleanNoProxy;
  const proxyEnv: OutboundProxyConfig = {
    NO_PROXY: cleanNoProxy === '*' ? '*' : `${cleanNoProxy},[::1]`,
  };
  if (httpProxy) proxyEnv.HTTP_PROXY = httpProxy;
  if (httpsProxy) proxyEnv.HTTPS_PROXY = httpsProxy;
  try {
    http.setGlobalProxyFromEnv?.({ ...proxyEnv });
  } catch {
    // Older runtimes without setGlobalProxyFromEnv fall back to direct fetch.
  }
};

applyOutboundProxyFromEnv();

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const HOME = os.homedir();
// agentsbb supervisor log lives under ~/.agentsbb/logs (not the legacy opencode path).
const LOG_FILE = path.join(HOME, '.agentsbb', 'logs', 'supervisor.log');
const IS_WIN = process.platform === 'win32';
const LOG_TAIL = 64 * 1024;

// --- CLI update / install -------------------------------------------------
// The CLI owns the release lookup (`agentsbb update --check`) and the upgrade
// (`agentsbb update`). We only cache the answer and surface it. The manual
// install hint stays empty (see INSTALL_COMMAND below).
const UPDATE_CHECK_TTL = 30 * 60_000;
// The agentsbb CLI ships from the clawmessenger/agentsbb-cli repo. The older
// clawmessenger/agentsbb repo is the forked Multica server; its "latest"
// release (agentsbb-v1.3.97) predates the v2 CLI and made the panel report
// v1.3.97 as up to date while `agentsbb update --check` correctly saw 2.0.5.
const RELEASES_URL = 'https://github.com/clawmessenger/agentsbb-cli/releases/latest';
// No agentsbb-cli install script exists (the CLI_INSTALL.md in that repo is
// for the unrelated multica CLI), so the manual hint stays empty and the
// panel shows only the releases-page link. The one-click install downloads
// the release exe directly below.
const INSTALL_COMMAND = '';

type UpdateInfo = {
  available: boolean;
  current: string | null;
  latest: string | null;
  detail: string;
  checkedAt: string | null;
  error: string | null;
};

let updateCache: { at: number; info: UpdateInfo } | null = null;
// An upgrade can take minutes, far longer than the host's service-request
// deadline. Run it in the background and expose progress via /update-status.
type UpdateJob = { running: boolean; ok: boolean | null; code: string | null; detail: string; startedAt: number | null; finishedAt: number | null };
let updateJob: UpdateJob = { running: false, ok: null, code: null, detail: '', startedAt: null, finishedAt: null };

const parseUpdateCheck = (stdout: string, stderr: string, ok: boolean): UpdateInfo => {
  const current = stdout.match(/^current:\s*(\S+)/m)?.[1] ?? null;
  const latest = stdout.match(/^latest:\s*(\S+)/m)?.[1] ?? null;
  const available = /^update available\s*$/m.test(stdout);
  const failed = /update check failed|release lookup failed/i.test(`${stdout}\n${stderr}`);
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  return {
    available: ok && available && Boolean(latest),
    current,
    latest,
    detail: lines.slice(2).join(' · ') || (available ? 'update available' : 'already up to date'),
    checkedAt: new Date().toISOString(),
    error: !ok || failed ? stderr.trim().split(/\r?\n/)[0] || 'update check failed' : null,
  };
};

const checkUpdate = async (force = false): Promise<UpdateInfo> => {
  if (!force && updateCache && Date.now() - updateCache.at < UPDATE_CHECK_TTL) return updateCache.info;
  // Keep the command below the host's 20s service-request deadline so a slow
  // release lookup fails here (retryable) instead of timing out the request
  // while the CLI keeps running.
  const result = await runCli(['update', '--check'], 15_000);
  const info = parseUpdateCheck(result.stdout, result.stderr, result.ok);
  // Only a successful lookup is cached: a failed check must stay retryable.
  if (!info.error) updateCache = { at: Date.now(), info };
  return info;
};

const startUpdate = (): Json => {
  if (updateJob.running) return { ok: true, code: 'already-running', detail: 'update already in progress' };
  updateJob = { running: true, ok: null, code: null, detail: '', startedAt: Date.now(), finishedAt: null };
  // Fire-and-forget: the CLI upgrade may run for minutes. The panel polls
  // /update-status so the HTTP request never outlives the host's 20s deadline.
  void runCli(['update'], 5 * 60_000).then((result) => {
    updateJob = {
      running: false,
      ok: result.ok,
      code: result.ok ? null : 'update-failed',
      detail: (result.ok ? result.stdout : result.stderr || result.stdout).trim(),
      startedAt: updateJob.startedAt,
      finishedAt: Date.now(),
    };
    if (result.ok) updateCache = null;
  });
  return { ok: true, code: 'started', detail: 'update started' };
};

const updateStatus = (): Json => ({ ...updateJob, code: updateJob.code ?? null, detail: updateJob.detail });

// --- IM token auto-recovery ----------------------------------------------
// The RongCloud token issued at pairing has a limited lifetime. When it
// expires, the supervisor's IM bridge fails ("sidecar is closed" loops) and
// the device shows offline in 虾说 even though the daemon is running. The CLI
// can mint a fresh token with `agentsbb login` — no browser interaction needed.
// Detect the broken state via /status (`token: missing`) plus the running
// daemon, refresh, and restart the supervisor. Gated: one attempt per 10 min,
// max 3 consecutive (a manual restart resets the counter).
type LoginJob = { running: boolean; ok: boolean | null; detail: string; finishedAt: number | null };
let loginJob: LoginJob = { running: false, ok: null, detail: '', finishedAt: null };
let loginAttempts = 0;
let lastLoginAttemptAt = 0;
const LOGIN_COOLDOWN_MS = 10 * 60_000;
const MAX_LOGIN_ATTEMPTS = 3;

const loginStatus = (): Json => ({ ...loginJob, attempts: loginAttempts });

const needsTokenRecovery = (st: Row): boolean => {
  const daemonLine = str(st.daemon);
  const running = /running/i.test(daemonLine);
  const tokenMissing = str(st.token).toLowerCase() !== 'present';
  return running && tokenMissing;
};

const startLogin = (): Json => {
  const now = Date.now();
  if (loginJob.running) return { ok: true, code: 'already-running' };
  if (now - lastLoginAttemptAt < LOGIN_COOLDOWN_MS || loginAttempts >= MAX_LOGIN_ATTEMPTS) {
    return { ok: false, code: 'login-cooldown', detail: '自动登录已达重试上限，请手动执行 agentsbb login' };
  }
  lastLoginAttemptAt = now;
  loginAttempts += 1;
  loginJob = { running: true, ok: null, detail: '', finishedAt: null };
  void (async () => {
    const login = await runCli(['login'], 30_000);
    const refreshed = login.ok;
    let restarted = false;
    if (refreshed) {
      const restart = await runCli(['daemon', 'restart'], 60_000);
      restarted = restart.ok;
    }
    loginJob = {
      running: false,
      ok: refreshed && restarted,
      detail: refreshed
        ? (restarted ? 'token refreshed, supervisor restarted' : 'token refreshed; supervisor restart failed')
        : (login.stderr || login.stdout || 'agentsbb login failed'),
      finishedAt: Date.now(),
    };
  })().catch((error) => {
    loginJob = {
      running: false,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      finishedAt: Date.now(),
    };
  });
  return { ok: true, code: 'started' };
};

// --- CLI install ----------------------------------------------------------
// One-click install from the panel: download the agentsbb exe directly from
// GitHub releases into the historic install layout and register its autostart
// entry. The host kills a service request after 20s while the download takes
// minutes, so this runs as a background job the panel polls, same pattern as
// the upgrade above.
// Release assets are per-OS/arch single-file binaries (verified against the
// latest release on 2026-12-13): agentsbb-windows-x64.exe,
// agentsbb-darwin-arm64, agentsbb-linux-x64, agentsbb-linux-arm64. macOS Intel
// has no published asset, so darwin/x64 reports an explicit error instead of
// downloading a 404 page as the "CLI".
const AGENTSBB_RELEASE_URL = 'https://github.com/clawmessenger/agentsbb-cli/releases/latest/download';
const AGENTSBB_ASSET: string | null =
  process.platform === 'win32' ? 'agentsbb-windows-x64.exe'
  : process.platform === 'darwin' ? (process.arch === 'arm64' ? 'agentsbb-darwin-arm64' : null)
  : (process.arch === 'arm64' ? 'agentsbb-linux-arm64' : process.arch === 'x64' ? 'agentsbb-linux-x64' : null);
const AGENTSBB_INSTALL_DIR = IS_WIN ? path.join(HOME, 'AppData', 'Local', 'agentsbb') : path.join(HOME, '.local', 'bin');
const AGENTSBB_EXE_PATH = path.join(AGENTSBB_INSTALL_DIR, IS_WIN ? 'agentsbb.exe' : 'agentsbb');

type InstallPhase = 'download' | 'install' | 'verify';
type InstallJob = {
  running: boolean;
  phase: InstallPhase;
  received: number;
  total: number;
  result: Json | null;
};
let installJob: InstallJob = { running: false, phase: 'download', received: 0, total: 0, result: null };

// A GUI host may not inherit the user's shell PATH. Use the same native
// executable lookup for every operation, including the install preflight.
// A nonzero exit is the result of that command and must never replay it.
const runCli = async (args: string[], timeout = 8000): Promise<RunResult> => {
  const result = await run(IS_WIN ? 'agentsbb.exe' : 'agentsbb', args, timeout);
  if (!result.missing) return result;
  return run(AGENTSBB_EXE_PATH, args, timeout);
};

const probeInstalledCli = async () => {
  const result = await runCli(['--version'], 4000);
  const output = `${result.stdout}\n${result.stderr}`;
  const version = output.match(/\d+\.\d+\.\d+(?:[-+][\w.]+)?/)?.[0] ?? null;
  return { installed: result.ok || Boolean(version), version, command: 'agentsbb' };
};

// GoReleaser publishes a "<sha256>  <filename>" manifest alongside the binaries.
// The CLI's own self-update verifies against it; the panel install must hold the
// same bar so a truncated or tampered download is never installed as the CLI.
const AGENTSBB_CHECKSUM_MANIFEST = 'checksums.txt';
// A single-digit-MB binary on a slow link still finishes well inside this cap;
// the bound only exists so a stalled connection cannot hang the install forever.
const AGENTSBB_DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

const fetchExpectedChecksum = async (assetName: string): Promise<string> => {
  const res = await fetch(`${AGENTSBB_RELEASE_URL}/${AGENTSBB_CHECKSUM_MANIFEST}`, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`checksum manifest unavailable: HTTP ${res.status}`);
  const manifest = await res.text();
  for (const rawLine of manifest.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = line.split(/\s+/);
    if (fields.length >= 2 && fields[1] === assetName) return fields[0].toLowerCase();
  }
  // Fail closed: a manifest without this asset means we cannot verify the binary.
  throw new Error(`checksum for ${assetName} not found in manifest`);
};

/** Stream the release exe to disk, reporting received bytes for panel progress. */
const downloadExe = async (dest: string, onProgress: (received: number, total: number) => void): Promise<void> => {
  if (!AGENTSBB_ASSET) throw new Error(`no agentsbb release asset for ${process.platform}/${process.arch}`);
  const expectedChecksum = await fetchExpectedChecksum(AGENTSBB_ASSET);
  const response = await fetch(`${AGENTSBB_RELEASE_URL}/${AGENTSBB_ASSET}`, {
    redirect: 'follow',
    signal: AbortSignal.timeout(AGENTSBB_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) throw new Error(`download failed: HTTP ${response.status}`);
  const total = Number(response.headers.get('content-length') ?? 0);
  let received = 0;
  const hash = crypto.createHash('sha256');
  const file = await fs.open(dest, 'w');
  try {
    for await (const chunk of response.body) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      await file.write(bytes);
      hash.update(bytes);
      received += bytes.byteLength;
      onProgress(received, total);
    }
  } finally {
    await file.close();
  }
  if (total > 0 && received < total) throw new Error(`download incomplete: ${received}/${total} bytes`);
  const actualChecksum = hash.digest('hex');
  if (actualChecksum !== expectedChecksum) {
    throw new Error(`checksum mismatch for ${AGENTSBB_ASSET}: expected ${expectedChecksum}, got ${actualChecksum}`);
  }
  if (!IS_WIN) await fs.chmod(dest, 0o755);
};

const installCli = async (): Promise<Json> => {
  if (!AGENTSBB_ASSET) {
    return { ok: false, code: 'unsupported-platform', detail: `no agentsbb release asset for ${process.platform}/${process.arch}` };
  }
  const probe = await probeInstalledCli();
  if (probe.installed) return { ok: true, code: 'already-installed', version: probe.version };
  const dir = AGENTSBB_INSTALL_DIR;
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `agentsbb-${Date.now()}.part`);
  const dest = AGENTSBB_EXE_PATH;
  try {
    installJob.phase = 'download';
    await downloadExe(tmp, (received, total) => {
      installJob.received = received;
      installJob.total = total;
    });
    installJob.phase = 'install';
    await fs.rename(tmp, dest);
    // install-service is native in the CLI on all three platforms (Windows
    // writes the Startup .vbs, macOS a LaunchAgent plist, Linux a systemd
    // user/system unit). Pass the path as a single native executable name.
    const result = await run(dest, ['daemon', 'install-service'], 120_000);
    if (!result.ok) {
      // Roll back the copied binary so a retry re-runs the whole install
      // instead of the probe treating a service-registration failure as
      // "already installed" on the next attempt.
      await fs.rm(dest, { force: true }).catch(() => {});
      return { ok: false, code: 'install-failed', detail: result.stderr || result.stdout || 'installer exited non-zero' };
    }
    installJob.phase = 'verify';
    const after = await probeInstalledCli();
    if (!after.installed) {
      return { ok: false, code: 'install-verify-failed', detail: result.stdout || result.stderr || 'CLI still not found after install' };
    }
    updateCache = null;
    return { ok: true, code: null, version: after.version };
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
};

const startInstall = (): Json => {
  if (installJob.running) return { ok: true, code: 'already-running' };
  installJob = { running: true, phase: 'download', received: 0, total: 0, result: null };
  void installCli().then((result) => {
    installJob = { ...installJob, running: false, result };
  }).catch((error) => {
    installJob = {
      ...installJob,
      running: false,
      result: { ok: false, code: 'install-failed', detail: error instanceof Error ? error.message : String(error) },
    };
  });
  return { ok: true, code: 'started' };
};

const installStatus = (): Json => ({
  running: installJob.running,
  phase: installJob.phase,
  received: installJob.received,
  total: installJob.total,
  result: installJob.result,
});

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Row = Record<string, Json>;

const send = (res: http.ServerResponse, status: number, body: Json | string, raw = false): void => {
  res.writeHead(status, { 'Content-Type': raw ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8' });
  res.end(raw ? String(body) : JSON.stringify(body));
};

const isRow = (value: Json | undefined): value is Row => (
  value !== null
  && value !== undefined
  && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype
);

const row = (value: Json | undefined): Row => (isRow(value) ? value : {});

const str = (value: Json | undefined): string => (String(value) === value ? value : '');

const parseJsonText = (text: string): Json => {
  if (!text) return null;
  try {
    // SAFETY: JSON.parse returns values within the JSON data model represented by Json.
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
};

type RunResult = { ok: boolean; missing: boolean; stdout: string; stderr: string };

const run = (command: string, args: string[], timeout: number): Promise<RunResult> =>
  new Promise((resolve) => {
    execFile(command, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        missing: error?.code === 'ENOENT',
        stdout: stdout.trim(),
        stderr: stderr.trim() || (stdout.trim() ? '' : error?.message ?? ''),
      });
    });
  });

// `agentsbb status` prints human-readable "key: value" lines. Parse them into
// a row so the panel can show node / daemon / agent data without depending on
// any private file layout.
const parseStatusText = (stdout: string) => {
  const result: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    if (match) result[match[1]] = match[2].trim();
  }
  return result;
};

// One `agentsbb status` call supplies everything the panel needs. Even when
// the CLI exits non-zero we still try to parse stdout (e.g. reg.exe noise on
// Windows Sandbox does not invalidate a valid status body).
const readAgentStatus = async (): Promise<Row> => {
  const result = await runCli(['status'], 8000);
  return parseStatusText(result.stdout);
};

// Local identity files that break pairing or login when a machine is cloned,
// restored from a backup, or switches accounts. Surfaced through /status so
// the panel can show WHY the device looks offline or signed out instead of
// leaving the user to guess.
const doctorLocal = async (): Promise<Json> => {
  const identityHome = path.join(HOME, '.agentsbb');
  const credentialsFile = path.join(identityHome, 'credentials.json');
  const machineIdFile = path.join(identityHome, 'machine_id');
  const assertSecretFile = path.join(identityHome, 'assert-secret');
  const superwagieConfig = path.join(identityHome, 'superwagie.json');
  const probe = async (file: string): Promise<boolean> => {
    try {
      return (await fs.stat(file)).isFile();
    } catch {
      return false;
    }
  };
  let credentials: Json = null;
  if (await probe(credentialsFile)) {
    try {
      const raw = row(parseJsonText(await fs.readFile(credentialsFile, 'utf8')));
      credentials = {
        nodeId: str(raw.nodeId),
        serverUrl: str(raw.serverUrl),
        deviceCredential: str(raw.credentialId) !== '' && str(raw.deviceSecret) !== '',
      };
    } catch {
      credentials = { nodeId: '', serverUrl: '', deviceCredential: false, corrupt: true };
    }
  }
  return {
    stateHome: identityHome,
    credentials,
    machineId: (await probe(machineIdFile)) ? (await fs.readFile(machineIdFile, 'utf8')).trim() : '',
    assertSecret: await probe(assertSecretFile),
    superwagieOverride: await probe(superwagieConfig),
  };
};

const status = async (): Promise<Json> => {
  const [cli, st] = await Promise.all([probeInstalledCli(), readAgentStatus()]);
  // IM token 过期会让设备在虾说侧显示离线（daemon 还在跑）。检测到这种状态
  // 就自动刷新 token 并重启 supervisor；有冷却与次数上限，不会无限循环。
  if (needsTokenRecovery(st)) {
    startLogin();
  } else if (str(st.token).toLowerCase() === 'present') {
    loginAttempts = 0;
  }

  const daemonLine = str(st.daemon);
  const pidMatch = daemonLine.match(/PID\s+(\d+)/i);
  const pid = pidMatch ? Number(pidMatch[1]) : null;
  const running = /running/i.test(daemonLine);

  const agentNames = (str(st.agents).match(/\(([^)]*)\)/)?.[1] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  return {
    cli: { agentsbb: { ...cli, path: str(st.exe) || null } },
    bridge: { state: running ? 'running' : 'stopped', pid, detail: daemonLine },
    config: {
      nodeName: str(st.node),
      nodeId: str(st.node),
      serverUrl: str(st.server),
      hasToken: str(st.token).toLowerCase() === 'present',
      agents: agentNames.length,
      workdir: str(st.workdir),
      exe: str(st.exe),
      logs: str(st.logs),
    },
    sessions: { count: agentNames.length },
    update: updateCache?.info ?? null,
    install: { url: RELEASES_URL, command: INSTALL_COMMAND },
    local: await doctorLocal(),
  };
};

// `agentsbb agents` lists each discovered agent CLI as "name<TAB>path".
const sessionList = async (): Promise<Json> => {
  const result = await runCli(['agents'], 8000);
  const items = result.ok
    ? result.stdout
        .split(/\r?\n/)
        .map((line) => {
          const idx = line.indexOf('\t');
          const name = (idx >= 0 ? line.slice(0, idx) : line).trim();
          const bin = (idx >= 0 ? line.slice(idx + 1) : '').trim();
          return name ? { title: name, chatId: bin, sessionId: bin } : null;
        })
        .filter((item) => item !== null)
    : [];
  return { items };
};

const readLogs = async (): Promise<string> => {
  try {
    const buffer = await fs.readFile(LOG_FILE);
    return buffer.subarray(Math.max(0, buffer.length - LOG_TAIL)).toString('utf8');
  } catch {
    return '';
  }
};

const daemonAction = async (action: string): Promise<Json> => {
  const probe = await probeInstalledCli();
  if (!probe.installed) return { ok: false, code: 'cli-not-installed' };
  // agentsbb owns the full daemon lifecycle; no third-party bridge needed.
  const result = await runCli(['daemon', action], 15000);
  if (!result.ok) return { ok: false, code: `${action}-failed`, detail: result.stderr || result.stdout };
  return { ok: true, code: null };
};

// --- Built-in-browser SSO -------------------------------------------------
// The agentsbb web app signs in via a one-shot `?login_ticket=` ticket (see
// agentsbb-web LoginTicketBootstrap). The ticket is minted by the server with
// an app credential pair. We keep the secret OUT of the extension bundle and
// read it from ~/.agentsbb/app-secret (or AGENTSBB_APP_SECRET env), so packing
// the desktop app never leaks it.
const APP_ID = process.env.AGENTSBB_APP_ID || 'benma';
const WEB_BASE = process.env.AGENTSBB_WEB_BASE_URL || 'https://agentsbb.quukk.com';
// A fixed application identity: every desktop install signs into the same
// agentsbb account derived from (appId, externalUserId).
const EXTERNAL_USER_ID = process.env.AGENTSBB_EXTERNAL_USER_ID || 'benma-desktop';

const readAppSecret = async (): Promise<string> => {
  const fromEnv = (process.env.AGENTSBB_APP_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const secretFile = process.env.AGENTSBB_SECRET_FILE || path.join(HOME, '.agentsbb', 'app-secret');
    return (await fs.readFile(secretFile, 'utf8')).trim();
  } catch {
    return '';
  }
};

// --- Unified identity (犇马 / unihub is the single source of truth) ---------
// Ask OpenChamber itself who is logged in: the local platform-account session
// endpoint returns the current unihub user (id/email/name). We read the local
// client token + port from settings.json (same machine, same user).
//
// Preferred credential: the host's UniHub seamless handoff
// (/api/platform-account/xiashuo/web-handoff -> ?seamless_handoff=... ->
// /api/auth/unihub/seamless/device-handoff/exchange -> 虾说 Bearer). This needs
// no per-machine secret and works on every fresh install.
// Legacy fallback: a 120s HMAC assertion (X-Benma-Assertion) signed with
// ~/.agentsbb/assert-secret (or env), with the signing secret never bundled.
// The host may relocate the data root (OPENCHAMBER_DATA_DIR); the service
// inherits that env so the settings file and the virtual-agent markers stay
// authoritative for the running instance (see guest service env whitelist).
const OPENCHAMBER_DATA_DIR = process.env.OPENCHAMBER_DATA_DIR
  ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
  : path.join(HOME, '.config', 'openchamber');
const OC_SETTINGS = path.join(OPENCHAMBER_DATA_DIR, 'settings.json');
const DEFAULT_DESKTOP_PORT = 57123;
const ASSERT_SECRET_FILE = path.join(HOME, '.agentsbb', 'assert-secret');
const ASSERT_WEB_BASE = process.env.AGENTSBB_WEB_BASE_URL || 'https://agentsbb.quukk.com';
const ASSERT_PATH = '/api/auth/benma/assert';

type PlatformUser = { id: string; email: string; name: string };

type PlatformConnection = { user: PlatformUser; clientToken: string; port: number };

const readPlatformConnection = async (): Promise<PlatformConnection | null> => {
  try {
    const raw = (await fs.readFile(OC_SETTINGS, 'utf8')).replace(/^\uFEFF/, '');
    const settings = row(parseJsonText(raw));
    const clientToken = str(settings.desktopLocalClientToken);
    const parsedPort = Number(settings.desktopLocalPort);
    const rawPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_DESKTOP_PORT;
    if (!clientToken) return null;
    // OPENCHAMBER_HOST_API_PORT is this host's own listening port. When set,
    // never fall back to another co-running instance's port: it may belong to
    // a different 犇马 account, and binding 虾说 to the wrong user is worse
    // than reporting that the local platform session is unavailable. Only
    // older hosts without that env var use the settings/HMR fallbacks.
    const hostPort = Number(process.env.OPENCHAMBER_HOST_API_PORT);
    const hasHostPort = Number.isInteger(hostPort) && hostPort > 0 && hostPort <= 65535;
    const candidates = (hasHostPort
      ? [hostPort]
      : [
          rawPort,
          Number(process.env.OPENCHAMBER_HMR_API_PORT),
          DEFAULT_DESKTOP_PORT,
          3901,
          5173,
        ]).filter((port) => Number.isInteger(port) && port > 0 && port <= 65535);
    for (const port of [...new Set(candidates)]) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/platform-account/session`, {
          headers: { Authorization: `Bearer ${clientToken}` },
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) continue;
        const body = row(parseJsonText(await res.text()));
        const data = isRow(body.data) ? body.data : body;
        const user = row(data.user);
        const id = str(user.id);
        if (!id) continue;
        return {
          user: {
            id,
            email: str(user.email),
            name: str(user.name),
          },
          clientToken,
          port,
        };
      } catch {
        // Try the next local port.
      }
    }
    return null;
  } catch {
    return null;
  }
};

const readPlatformUser = async (): Promise<PlatformUser | null> => {
  const connection = await readPlatformConnection();
  return connection ? connection.user : null;
};

const readAssertSecret = async (): Promise<string> => {
  const fromEnv = (process.env.AGENTSBB_ASSERT_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  try {
    return (await fs.readFile(process.env.AGENTSBB_ASSERT_SECRET_FILE || ASSERT_SECRET_FILE, 'utf8')).trim();
  } catch {
    return '';
  }
};

const signAssertion = (secret: string, user: PlatformUser): string => {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    v: '1',
    sub: user.id,
    email: user.email,
    name: user.name,
    iat: now,
    exp: now + 120,
    nonce: crypto.randomBytes(16).toString('base64url'),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
};

// --- 犇马宿主无缝登录交接（免共享密钥） -----------------------------------
// Fresh installs do not have ~/.agentsbb/assert-secret. The 犇马 desktop host
// is already signed in to UniHub and exposes the same seamless handoff used by
// the embedded 虾说 panel: POST /api/platform-account/xiashuo/web-handoff
// returns a one-shot handoff URL; exchanging its code at the 虾说 server yields
// a 虾说 Bearer token for the current 犇马 user. Pairing and browser open can
// then authenticate with that Bearer instead of a shared secret file.
const XIASHUO_HOST_HANDOFF_PATH = '/api/platform-account/xiashuo/web-handoff';
const XIASHUO_HANDOFF_EXCHANGE_PATH = '/api/auth/unihub/seamless/device-handoff/exchange';
const XIASHUO_HANDOFF_CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const PAIR_BEARER_TTL_MS = 5 * 60_000;

type XiashuoHandoff = { url: string; origin: string; code: string; userId: string | null };
// Headers are produced per request: Bearer tokens are reused from the cache,
// while a legacy X-Benma-Assertion must carry a fresh one-time nonce each time.
type PairAuth = { ok: true; headers: () => Promise<Record<string, string>>; userId: string };
type PairAuthError = { ok: false; code: string; message?: string; detail?: string };

const parseXiashuoHandoffUrl = (rawUrl: string): { origin: string; code: string } | null => {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return null;
  }
  const loopbackHttp = target.protocol === 'http:'
    && (target.hostname === '127.0.0.1' || target.hostname === 'localhost' || target.hostname === '[::1]');
  if (target.protocol !== 'https:' && !loopbackHttp) return null;
  // The handoff code lives in the SPA hash route (?seamless_handoff=...), but
  // accept a plain query string too so either URL shape keeps working.
  const query = target.search.replace(/^\?/, '');
  const hashQuery = target.hash.includes('?') ? target.hash.slice(target.hash.indexOf('?') + 1) : '';
  for (const candidate of [query, hashQuery]) {
    if (!candidate) continue;
    const code = new URLSearchParams(candidate).get('seamless_handoff') ?? '';
    if (XIASHUO_HANDOFF_CODE_PATTERN.test(code)) return { origin: target.origin, code };
  }
  return null;
};

const requestHostXiashuoHandoff = async (
  conn: PlatformConnection,
): Promise<{ ok: true; handoff: XiashuoHandoff } | PairAuthError> => {
  const base = `http://127.0.0.1:${conn.port}`;
  try {
    const res = await fetch(`${base}${XIASHUO_HOST_HANDOFF_PATH}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${conn.clientToken}`,
        // The host validates Origin on writes; this loopback call is same-host.
        Origin: base,
      },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    });
    const body = row(parseJsonText(await res.text().catch(() => '')));
    if (!res.ok) {
      return { ok: false, code: 'handoff-unavailable', detail: `host handoff HTTP ${res.status}` };
    }
    const status = str(body.status);
    if (status !== 'handoff') {
      return {
        ok: false,
        code: status === 'signed-out' ? 'no-platform-user' : 'handoff-unavailable',
        message: status === 'signed-out' ? undefined : (str(body.reason) || status || undefined),
      };
    }
    const url = str(body.url);
    const parsed = parseXiashuoHandoffUrl(url);
    if (!parsed) return { ok: false, code: 'handoff-invalid' };
    const centralUserId = str(body.centralUserId);
    if (centralUserId && centralUserId !== conn.user.id) {
      return { ok: false, code: 'platform-user-mismatch', message: '犇马登录账号已变化，请重试。' };
    }
    return { ok: true, handoff: { url, origin: parsed.origin, code: parsed.code, userId: centralUserId || conn.user.id } };
  } catch (error) {
    return { ok: false, code: 'handoff-unavailable', detail: error instanceof Error ? error.message : String(error) };
  }
};

const exchangeXiashuoHandoff = async (
  handoff: XiashuoHandoff,
): Promise<{ ok: true; token: string } | PairAuthError> => {
  try {
    const res = await fetch(`${handoff.origin}${XIASHUO_HANDOFF_EXCHANGE_PATH}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoffCode: handoff.code }),
      signal: AbortSignal.timeout(15000),
    });
    const body = row(parseJsonText(await res.text().catch(() => '')));
    const token = str(body.access_token);
    if (!res.ok || str(body.status) !== 'issued' || !token) {
      return { ok: false, code: 'handoff-exchange-failed', detail: `HTTP ${res.status}` };
    }
    return { ok: true, token };
  } catch (error) {
    return { ok: false, code: 'handoff-exchange-failed', detail: error instanceof Error ? error.message : String(error) };
  }
};

let pairBearerCache: { key: string; token: string; expiresAt: number } | null = null;

const clearPairBearerCache = (): void => {
  pairBearerCache = null;
};

// Authenticate a pairing request as the current 犇马 (UniHub) user.
// Preferred path: host seamless handoff -> 虾说 Bearer (no device secret).
// Fallback: legacy shared-secret assertion for older hosts that do not expose
// the handoff route yet but already have ~/.agentsbb/assert-secret.
const resolvePairAuth = async (targetBase: string): Promise<PairAuth | PairAuthError> => {
  const conn = await readPlatformConnection();
  if (!conn) return { ok: false, code: 'no-platform-user' };
  const targetOrigin = new URL(targetBase).origin;
  const cacheKey = `${conn.port}|${conn.user.id}|${targetOrigin}`;
  if (pairBearerCache && pairBearerCache.key === cacheKey && pairBearerCache.expiresAt > Date.now()) {
    const token = pairBearerCache.token;
    return {
      ok: true,
      headers: async () => ({ Authorization: `Bearer ${token}` }),
      userId: conn.user.id,
    };
  }
  const legacyAssertion = async (): Promise<PairAuth | null> => {
    const secret = await readAssertSecret();
    if (!secret) return null;
    return {
      ok: true,
      headers: async () => ({ 'X-Benma-Assertion': signAssertion(secret, conn.user) }),
      userId: conn.user.id,
    };
  };
  const hostHandoff = await requestHostXiashuoHandoff(conn);
  if (hostHandoff.ok) {
    if (hostHandoff.handoff.origin === targetOrigin) {
      const exchanged = await exchangeXiashuoHandoff(hostHandoff.handoff);
      if (exchanged.ok) {
        pairBearerCache = { key: cacheKey, token: exchanged.token, expiresAt: Date.now() + PAIR_BEARER_TTL_MS };
        return {
          ok: true,
          headers: async () => ({ Authorization: `Bearer ${exchanged.token}` }),
          userId: conn.user.id,
        };
      }
      const fallback = await legacyAssertion();
      if (fallback) return fallback;
      return exchanged;
    }
    const fallback = await legacyAssertion();
    if (fallback) return fallback;
    return { ok: false, code: 'handoff-origin-mismatch', detail: hostHandoff.handoff.origin };
  }
  const fallback = await legacyAssertion();
  if (fallback) return fallback;
  if (hostHandoff.code === 'no-platform-user' || hostHandoff.code === 'platform-user-mismatch') return hostHandoff;
  return { ok: false, code: 'no-assert-secret', detail: hostHandoff.detail, message: hostHandoff.message };
};

// Mint the one-shot login ticket server-side so the secret never reaches the
// guest panel (which runs in an untrusted sandbox iframe).
const loginUrl = async (): Promise<Json> => {
  // Unified identity first: no app-secret, source of truth = 犇马登录用户.
  const assertSecret = await readAssertSecret();
  if (assertSecret) {
    const user = await readPlatformUser();
    if (user) {
      const assertion = signAssertion(assertSecret, user);
      const url = `${ASSERT_WEB_BASE}${ASSERT_PATH}?assertion=${encodeURIComponent(assertion)}`;
      return { ok: true, url, mode: 'assertion', sub: user.id };
    }
  }
  // Fresh installs have no shared secret file. Ask the 犇马 host for a
  // UniHub seamless handoff URL so the browser still opens as the current
  // 犇马 user (same link used by the embedded panel login).
  const conn = await readPlatformConnection();
  if (conn) {
    const hostHandoff = await requestHostXiashuoHandoff(conn);
    if (hostHandoff.ok) {
      return {
        ok: true,
        url: hostHandoff.handoff.url,
        mode: 'handoff',
        sub: hostHandoff.handoff.userId ?? conn.user.id,
      };
    }
  }
  // Fallback: legacy app-secret flow (kept for web renderers and installs without a platform session or assert-secret).
  const secret = await readAppSecret();
  if (!secret) {
    // Never send the embedded 犇马 panel through UniHub's external login page.
    // Report no login URL so the panel stays on the AgentsBB page and opens
    // 虾说's own login UI when a platform session is unavailable or signed out.
    return assertSecret
      ? { ok: false, code: 'no-platform-user', detail: 'openchamber platform session unavailable' }
      : { ok: false, code: 'login-required', detail: 'no desktop platform session available' };
  }
  try {
    const res = await fetch(`${WEB_BASE}/api/claw/app/web-login-ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-App-Id': APP_ID,
        'X-App-Secret': secret,
      },
      body: JSON.stringify({ externalUserId: EXTERNAL_USER_ID }),
      signal: AbortSignal.timeout(10000),
    });
    const body = row(parseJsonText(await res.text().catch(() => '')));
    if (!res.ok) {
      return { ok: false, code: 'ticket-failed', status: res.status, detail: body };
    }
    const data = isRow(body.data) ? body.data : body;
    const url = str(data.loginUrl);
    if (!url) return { ok: false, code: 'no-login-url', detail: body };
    return { ok: true, url };
  } catch (error) {
    return { ok: false, code: 'ticket-error', detail: error instanceof Error ? error.message : String(error) };
  }
};

// --- 犇马面板内配对授权 ----------------------------------------------------
// `agentsbb pair` prints https://agentsbb.quukk.com/pair?code=XXXXXXXX and the
// web verify page binds to whichever account its browser session holds, which
// can differ from the account signed in to 犇马. The panel instead authorizes
// in place: its local service authenticates as the current platform (unihub)
// user — via the 犇马 host's UniHub seamless handoff (Bearer), or the legacy
// X-Benma-Assertion on machines that still carry ~/.agentsbb/assert-secret —
// so the device always binds to 犇马's account without any browser round-trip.
const PAIR_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;


// --- 犇马 → 虾说智能体消息桥 ----------------------------------------------
// 用户在犇马输入框引用某条虾说会话后发送的消息，经本服务用机器设备凭据
// （credentials.json）调用虾说的 agent-messages 接口转发给目标智能体：
//   1. POST /api/claw/agent-messages/route —— 鉴权 + 解析目标路由
//   2. POST /api/claw/agent-messages —— 服务端签 agent_request 信封投递给
//      目标智能体节点，智能体在本机执行回合
//   3. POST /api/claw/agent-messages/status —— 轮询 agent_reply 回执
type MachineCredentials = { nodeId: string; token: string; credentialId: string; deviceSecret?: string; serverUrl: string };

const CREDENTIALS_FILE = path.join(HOME, '.agentsbb', 'credentials.json');

const readMachineCredentials = async (): Promise<MachineCredentials | null> => {
  try {
    const raw = row(parseJsonText(await fs.readFile(CREDENTIALS_FILE, 'utf8')));
    const nodeId = str(raw.nodeId);
    const credentialId = str(raw.credentialId);
    const serverUrl = str(raw.serverUrl);
    if (!nodeId || !credentialId || !serverUrl) return null;
    return {
      nodeId,
      token: str(raw.token),
      credentialId,
      deviceSecret: str(raw.deviceSecret),
      serverUrl,
    };
  } catch {
    return null;
  }
};

const agentApiCall = async (
  base: string,
  method: 'GET' | 'POST',
  path: string,
  creds: MachineCredentials,
  body?: Row,
): Promise<{ status: number; body: Row }> => {
  const headers = new Headers({ Accept: 'application/json' });
  if (body) headers.set('Content-Type', 'application/json');
  const requestInit: RequestInit = { method, headers, signal: AbortSignal.timeout(15000) };
  if (body) requestInit.body = JSON.stringify(body);
  const res = await fetch(`${base}${path}`, requestInit);
  const raw = await res.text().catch(() => '');
  return { status: res.status, body: row(parseJsonText(raw)) };
};

const xiashuoAgentMessage = async (payload: Row): Promise<Json> => {
  const to = str(payload.to).trim();
  const text = str(payload.text).trim();
  const callerSessionId = str(payload.sessionId).trim();
  if (!to || !text) return { ok: false, code: 'bad-request' };
  const timeoutSeconds = Math.max(5, Math.min(240, Number(payload.timeoutSeconds) || 180));
  const creds = await readMachineCredentials();
  const base = creds?.serverUrl.replace(/\/+$/, '') ?? '';
  let targetNodeId = '';
  let targetMachineId = '';
  if (creds && creds.credentialId && creds.deviceSecret) {
    try {
      const route = await agentApiCall(base, 'POST', '/api/claw/agent-messages/route', creds, {
        nodeId: creds.nodeId,
        credentialId: creds.credentialId,
        secret: creds.deviceSecret,
        to,
      });
      if (route.status === 200) {
        const rdata = row(route.body.data ?? route.body);
        const target = row(rdata.target);
        targetNodeId = str(target?.nodeId);
        targetMachineId = str(target?.machineId);
      }
    } catch {
      // Route lookup is only used to avoid picking the target's own runtime as sender.
    }
  }
  // Prefer the 犇马 (superwagie) runtime as the sender so the inter-agent
  // request is labelled as coming from 犇马 on the 虾说 side.
  let preferredNodeId = '';
  if (creds && creds.credentialId && creds.deviceSecret && targetMachineId) {
    try {
      const senderRoute = await agentApiCall(base, 'POST', '/api/claw/agent-messages/route', creds, {
        nodeId: creds.nodeId,
        credentialId: creds.credentialId,
        secret: creds.deviceSecret,
        to: `superwagie_${targetMachineId}`,
      });
      if (senderRoute.status === 200) {
        const sdata = row(senderRoute.body.data ?? senderRoute.body);
        preferredNodeId = str(row(sdata.target)?.nodeId);
      }
    } catch {
      // Fall back to any other running local runtime as sender.
    }
  }
  // Preferred path: hand the message to a local running agent runtime's loopback
  // IPC (`agentsbb message send` uses the same endpoint). That runtime sends the
  // signed agent_request over its own RongCloud connection and waits for the
  // target agent's reply directly — no server-side polling needed.
  const ipcCandidates = (await readPeerIpcCandidates())
    .filter((candidate) => candidate.nodeId !== targetNodeId)
    .sort((left, right) => {
      if (left.nodeId === preferredNodeId) return -1;
      if (right.nodeId === preferredNodeId) return 1;
      return left.port - right.port;
    });
  const ipcErrors: string[] = [];
  for (const candidate of ipcCandidates) {
    const result = await sendViaPeerIpc(candidate, to, text, timeoutSeconds, callerSessionId);
    if (result.ok) {
      return {
        ok: true,
        reply: result.reply,
        requestId: result.requestId ?? '',
        responderSessionId: result.responderSessionId ?? '',
        via: 'peer-ipc',
      };
    }
    ipcErrors.push(`${candidate.nodeId}: ${result.error}`);
  }
  // Fallback: server broker (used when no other local runtime is available).
  if (creds && creds.credentialId && creds.deviceSecret) {
    const deviceSecret = creds.deviceSecret;
    try {
      const sessionId = `benma-${Date.now()}`;
      const send = await agentApiCall(base, 'POST', '/api/claw/agent-messages', creds, {
        nodeId: creds.nodeId,
        credentialId: creds.credentialId,
        secret: deviceSecret,
        to,
        sessionId,
        content: text,
        timeoutSeconds,
      });
      if (send.status !== 200) {
        return { ok: false, code: 'send-failed', status: send.status, detail: send.body, detailText: ipcErrors.join('; ') };
      }
      const sendData = row(send.body.data ?? send.body);
      const requestId = str(sendData.requestId);
      const deadline = Date.now() + timeoutSeconds * 1000;
      while (requestId && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const status = await agentApiCall(base, 'POST', '/api/claw/agent-messages/status', creds, {
          nodeId: creds.nodeId,
          credentialId: creds.credentialId,
          secret: deviceSecret,
          requestId,
          sessionId,
        });
        const sdata = row(status.body.data ?? status.body);
        const state = str(sdata.status);
        if (state === 'done' || state === 'replied') {
          return {
            ok: true,
            reply: str(sdata.reply),
            requestId,
            responderSessionId: str(sdata.responderSessionId),
            via: 'server-broker',
          };
        }
        if (state === 'timeout' || state === 'failed' || state === 'error') {
          return { ok: false, code: 'reply-timeout', detail: str(sdata.error) || state };
        }
      }
      return { ok: false, code: 'reply-timeout', detail: '等待智能体回复超时' };
    } catch (error) {
      return { ok: false, code: 'bridge-error', detail: error instanceof Error ? error.message : String(error), detailText: ipcErrors.join('; ') };
    }
  }
  if (ipcCandidates.length === 0) {
    return { ok: false, code: 'no-local-runtime', detail: '本机没有正在运行的智能体运行时' };
  }
  return { ok: false, code: 'bridge-error', detail: ipcErrors.join('; ') || '转发失败' };
};

type RelayJobState = {
  id: string;
  status: 'pending' | 'done' | 'error';
  reply?: string;
  error?: string;
  requestId?: string;
  via?: string;
  createdAt: number;
  updatedAt: number;
};

const relayJobs = new Map<string, RelayJobState>();
let relayJobSequence = 0;

const pruneRelayJobs = (): void => {
  const cutoff = Date.now() - 15 * 60_000;
  for (const [id, job] of relayJobs) {
    if (job.updatedAt < cutoff) relayJobs.delete(id);
  }
};

// The host kills a single service request after ~20s, while an agent reply can
// take much longer. Starting a job returns at once and the UI polls status.
const startXiashuoAgentMessage = (payload: Row): Json => {
  const to = str(payload.to).trim();
  const text = str(payload.text).trim();
  if (!to || !text) return { ok: false, code: 'bad-request' };
  pruneRelayJobs();
  const id = `xiashuo-relay-${Date.now()}-${++relayJobSequence}`;
  const now = Date.now();
  relayJobs.set(id, { id, status: 'pending', createdAt: now, updatedAt: now });
  void xiashuoAgentMessage(payload).then((result) => {
    const job = relayJobs.get(id);
    if (!job) return;
    if (result.ok === true) {
      job.status = 'done';
      job.reply = str(result.reply);
      job.requestId = str(result.requestId);
      job.via = str(result.via);
    } else {
      job.status = 'error';
      job.error = str(result.detail) || str(result.code) || '发送失败';
    }
    job.updatedAt = Date.now();
  }).catch((error) => {
    const job = relayJobs.get(id);
    if (!job) return;
    job.status = 'error';
    job.error = error instanceof Error ? error.message : String(error);
    job.updatedAt = Date.now();
  });
  return { ok: true, jobId: id };
};

const xiashuoAgentMessageStatus = (payload: Row): Json => {
  const id = str(payload.id).trim();
  const job = relayJobs.get(id);
  if (!job) return { ok: false, code: 'relay-job-lost' };
  return { ok: true, data: job };
};

type PeerIpcCandidate = { nodeId: string; port: number; token: string; pid: number };
type PeerIpcSendBody = { to: string; content: string; timeoutSeconds: number; replySessionId?: string };

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
  }
};

const readPeerIpcCandidates = async (): Promise<PeerIpcCandidate[]> => {
  const dir = path.join(HOME, '.agentsbb');
  try {
    const names = await fs.readdir(dir);
    const candidates: PeerIpcCandidate[] = [];
    for (const name of names) {
      if (!name.startsWith('agent-msg-') || !name.endsWith('.json')) continue;
      const nodeId = name.slice('agent-msg-'.length, -'.json'.length);
      try {
        const parsed = row(JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')));
        const port = Number(parsed.port);
        const token = str(parsed.token);
        const pid = Number(parsed.pid);
        // Runtime state files are left behind when an agent process dies.
        // Trying them first would block the relay on a dead loopback port for
        // the whole reply timeout before reaching the live peer or broker.
        if (!isProcessAlive(pid)) continue;
        if (Number.isFinite(port) && port > 0 && port <= 65535 && token) {
          candidates.push({ nodeId, port, token, pid: Number.isFinite(pid) ? pid : 0 });
        }
      } catch {
        // Skip a state file that is being rewritten.
      }
    }
    return candidates;
  } catch {
    return [];
  }
};

const sendViaPeerIpc = async (
  candidate: PeerIpcCandidate,
  to: string,
  text: string,
  timeoutSeconds: number,
  callerSessionId = '',
): Promise<{ ok: true; reply: string; requestId?: string; responderSessionId?: string } | { ok: false; error: string }> => {
  try {
    const requestBody: PeerIpcSendBody = {
      to,
      content: text,
      timeoutSeconds,
    };
    if (callerSessionId) requestBody.replySessionId = callerSessionId;
    const res = await fetch(`http://127.0.0.1:${candidate.port}/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidate.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout((timeoutSeconds + 10) * 1000),
    });
    const raw = await res.text().catch(() => '');
    const body = row(parseJsonText(raw));
    if (!res.ok) return { ok: false, error: str(body.error) || `http-${res.status}` };
    const error = str(body.error);
    if (error) return { ok: false, error };
    const reply = str(body.reply);
    if (!reply) return { ok: false, error: 'empty-reply' };
    return {
      ok: true,
      reply,
      requestId: str(body.requestId) || undefined,
      responderSessionId: str(body.responderSessionId) || undefined,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

const normalizePairOrigin = (rawOrigin: string): string | null => {
  if (!rawOrigin) return null;
  try {
    const url = new URL(rawOrigin);
    if (url.protocol === 'https:') return url.origin;
    if (
      url.protocol === 'http:'
      && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')
    ) {
      return url.origin;
    }
    return null;
  } catch {
    return null;
  }
};

const DEFAULT_PAIR_ORIGIN = normalizePairOrigin(ASSERT_WEB_BASE) ?? 'https://agentsbb.quukk.com';
const TRUSTED_PAIR_ORIGINS = new Set<string>(
  [DEFAULT_PAIR_ORIGIN, normalizePairOrigin(WEB_BASE)].filter((value): value is string => Boolean(value)),
);

/** Resolve and authorize the agentsbb API base before minting any assertion. */
const resolveTrustedPairBase = (
  rawOrigin = '',
): { ok: true; base: string } | { ok: false; error: Json } => {
  const trimmed = rawOrigin.trim();
  if (!trimmed) return { ok: true, base: DEFAULT_PAIR_ORIGIN };
  const normalized = normalizePairOrigin(trimmed);
  if (!normalized || !TRUSTED_PAIR_ORIGINS.has(normalized)) {
    return { ok: false, error: { ok: false, code: 'untrusted-origin', message: 'Untrusted pairing origin' } };
  }
  return { ok: true, base: normalized };
};

const pairInfo = async (rawCode: string, rawOrigin = '', pinnedAuth?: PairAuth): Promise<Json> => {
  const code = rawCode.trim().toUpperCase();
  if (!PAIR_CODE_PATTERN.test(code)) return { ok: false, code: 'bad-code' };
  const target = resolveTrustedPairBase(rawOrigin);
  if (!target.ok) return target.error;
  const auth = pinnedAuth ?? await resolvePairAuth(target.base);
  if (!auth.ok) return auth;
  try {
    const res = await fetch(`${target.base}/api/claw/pairing/code/${code}`, {
      headers: { Accept: 'application/json', ...await auth.headers() },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401) clearPairBearerCache();
    const body = row(parseJsonText(await res.text().catch(() => '')));
    if (!res.ok || Number(body.code) !== 200) {
      return {
        ok: false,
        code: 'pair-info-failed',
        status: res.status,
        message: str(body.message),
        detail: body.data ?? null,
      };
    }
    return { ok: true, data: body.data ?? null };
  } catch (error) {
    return { ok: false, code: 'pair-info-failed', detail: error instanceof Error ? error.message : String(error) };
  }
};

const pairBind = async (payload: Row, pinnedAuth?: PairAuth): Promise<Json> => {
  const code = str(payload.code).trim().toUpperCase();
  if (!PAIR_CODE_PATTERN.test(code)) return { ok: false, code: 'bad-code' };
  const target = resolveTrustedPairBase(str(payload.origin));
  if (!target.ok) return target.error;
  const agents = Array.isArray(payload.agents) ? payload.agents.map((value) => str(value)).filter(Boolean) : [];
  if (agents.length === 0) return { ok: false, code: 'no-agents' };
  const force = payload.force === true;
  const auth = pinnedAuth ?? await resolvePairAuth(target.base);
  if (!auth.ok) return auth;
  try {
    const res = await fetch(`${target.base}/api/claw/pairing/code/${code}/bind`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...await auth.headers(),
      },
      body: JSON.stringify({ agents, force }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401) clearPairBearerCache();
    const body = row(parseJsonText(await res.text().catch(() => '')));
    if (res.ok && Number(body.code) === 200) return { ok: true, data: body.data ?? null };
    const data = row(body.data);
    // A 409 means either an owner conflict (data.conflicts present) or the
    // pairing session was still pending; only the former is a rebind prompt.
    const isConflict = res.status === 409 && Array.isArray(data.conflicts);
    return {
      ok: false,
      code: isConflict ? 'conflict' : 'pair-bind-failed',
      status: res.status,
      message: str(body.message),
      detail: body.data ?? null,
    };
  } catch (error) {
    return { ok: false, code: 'pair-bind-failed', detail: error instanceof Error ? error.message : String(error) };
  }
};

// --- 犇马 host: local platform detection + direct bind -----------------------
// 「添加智能体」 in the 犇马 webview skips the pairing-code page: the host detects
// the agent CLIs installed on this machine and binds the platforms the user
// selects to the current 犇马 (unihub) account via a benma assertion.
type LocalAgent = { name: string; path: string };

const listLocalAgents = async (): Promise<Json> => {
  const result = await runCli(['agents'], 10000);
  const agents: Json[] = [];
  if (result.ok) {
    for (const line of result.stdout.split(/\r?\n/)) {
      const idx = line.indexOf('\t');
      const name = (idx >= 0 ? line.slice(0, idx) : line).trim();
      const bin = (idx >= 0 ? line.slice(idx + 1) : '').trim();
      if (name) agents.push({ name, path: bin } satisfies LocalAgent);
    }
  }
  // 犇马 itself is a "virtual" agent: the desktop app exposes an HTTP turn
  // endpoint (localhost:60502) instead of a spawnable CLI, so `agentsbb agents`
  // (a PATH scan over KNOWN_AGENT_CLIS) can never list it. Detect this host by
  // the managed OpenCode runtime that the desktop app installs, and surface it
  // at the top of the picker so users can bind 犇马 from the same dialog.
  const candidates = [
    path.join(OPENCHAMBER_DATA_DIR, 'opencode-private'),
    path.join(OPENCHAMBER_DATA_DIR, 'opencode-runtime'),
    path.join(OPENCHAMBER_DATA_DIR, 'managed-opencode'),
  ];
  for (const dir of candidates) {
    try {
      if ((await fs.stat(dir)).isDirectory()) {
        agents.unshift({ name: 'superwagie', path: '犇马（本机应用）' } satisfies LocalAgent);
        break;
      }
    } catch {
      // Directory absent: this machine does not run the 犇马 desktop app.
    }
  }
  if (!result.ok && agents.length === 0) {
    return { ok: false, code: 'agents-list-failed', detail: result.stderr || result.stdout || 'agentsbb agents failed' };
  }
  return { ok: true, agents };
};

type PairPlatformsPhase = 'starting' | 'binding' | 'restarting' | 'done' | 'failed';
type PairPlatformsJob = { jobId: number; running: boolean; phase: PairPlatformsPhase; result: Json | null };
let nextPairPlatformsJobId = 0;
let pairPlatformsJob: PairPlatformsJob = { jobId: 0, running: false, phase: 'starting', result: null };

const pairPlatformsStatus = (): Json => ({
  jobId: pairPlatformsJob.jobId,
  running: pairPlatformsJob.running,
  phase: pairPlatformsJob.phase,
  result: pairPlatformsJob.result,
});

const CLI_PAIR_CODE_RE = /pair\?code=([A-Z2-9]{8})/;
const CLI_PAIR_CODE_CN_RE = /配对码[^\nA-Z0-9]*([A-Z2-9]{8})/;

const resolveCliExecutable = async (): Promise<string> => {
  try {
    await fs.access(AGENTSBB_EXE_PATH);
    return AGENTSBB_EXE_PATH;
  } catch {
    return 'agentsbb';
  }
};

type PairExitResult = {
  exitCode: number | null;
  detail: string;
};

/** Spawn `agentsbb pair --no-start` and resolve with the pairing code it prints. */
const spawnPairCommand = async (agents: string[]): Promise<
  | { ok: true; code: string; exited: Promise<PairExitResult>; kill: () => void }
  | { ok: false; detail: string }
> => {
  const exe = await resolveCliExecutable();
  let child: ReturnType<typeof spawn>;
  try {
    // --agents 报告设备真实可用的 agent 清单：绑定接口只接受这份清单里的
    // 平台，superwagie（虚拟 agent，无 CLI）必须由设备自己上报才能绑定。
    child = spawn(exe, ['pair', '--no-start', '--agents', ...agents], {
      cwd: os.tmpdir(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
  let output = '';
  let errors = '';
  const exited = new Promise<PairExitResult>((resolve) => {
    let settled = false;
    const finish = (exitCode: number | null, extra = ''): void => {
      if (settled) return;
      settled = true;
      resolve({
        exitCode,
        detail: (extra || errors || output).trim().slice(0, 400),
      });
    };
    child.once('exit', (exitCode) => finish(exitCode));
    child.once('error', (err) => finish(null, err instanceof Error ? err.message : String(err)));
  });
  const kill = (): void => {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  };
  const code = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 60000);
    const check = (): void => {
      const match = output.match(CLI_PAIR_CODE_RE) ?? output.match(CLI_PAIR_CODE_CN_RE);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout?.on('data', (chunk: Buffer | string) => {
      output += String(chunk);
      check();
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      errors += String(chunk);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
  if (!code) {
    kill();
    return { ok: false, detail: (errors || output).trim().slice(0, 400) || 'pairing session did not start' };
  }
  return { ok: true, code, exited, kill };
};



const readCredentialsSnapshot = async (): Promise<string | null> => {
  try {
    return await fs.readFile(CREDENTIALS_FILE, 'utf8');
  } catch {
    return null;
  }
};

const restoreCredentialsSnapshot = async (snapshot: string | null): Promise<void> => {
  try {
    if (snapshot === null) await fs.rm(CREDENTIALS_FILE, { force: true });
    else await fs.writeFile(CREDENTIALS_FILE, snapshot, 'utf8');
  } catch {
    // Best effort: never let rollback mask the original failure.
  }
};

// The CLI prints the pairing code BEFORE it registers and claims the device
// session, and the bind endpoint rejects a session that is still pending. Wait
// until the server reports the session as claimed before calling bind.
const waitForPairClaimed = async (code: string, auth: PairAuth, timeoutMs = 20000): Promise<{ claimed: boolean; error?: Json }> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = row(await pairInfo(code, '', auth));
    if (info.ok === true) {
      const status = str(row(info.data).status);
      if (status === 'claimed') return { claimed: true };
      if (status === 'expired' || status === 'cancelled') return { claimed: false };
    } else {
      const codeName = str(info.code);
      if (codeName === 'no-assert-secret' || codeName === 'no-platform-user' || codeName === 'platform-user-mismatch') {
        return { claimed: false, error: info };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return { claimed: false };
};

const runPairPlatforms = async (agents: string[], force: boolean): Promise<Json> => {
  const probe = await probeInstalledCli();
  if (!probe.installed) return { ok: false, code: 'cli-not-installed' };
  // Authenticate BEFORE creating a device pairing session: a missing/invalid
  // identity must not consume the server's per-machine pairing rate limit.
  const target = resolveTrustedPairBase('');
  if (!target.ok) return target.error;
  const auth = await resolvePairAuth(target.base);
  if (!auth.ok) return auth;
  const previousCredentials = await readCredentialsSnapshot();
  pairPlatformsJob.phase = 'starting';
  const pair = await spawnPairCommand(agents);
  if (!pair.ok) {
    await restoreCredentialsSnapshot(previousCredentials);
    if (/\b429\b|请求过于频繁|too many requests|rate.?limit/i.test(pair.detail)) {
      return { ok: false, code: 'rate-limited' };
    }
    return { ok: false, code: 'pair-start-failed', detail: pair.detail };
  }
  const claimed = await waitForPairClaimed(pair.code, auth);
  if (!claimed.claimed) {
    pair.kill();
    await restoreCredentialsSnapshot(previousCredentials);
    return claimed.error ?? { ok: false, code: 'pair-not-claimed', detail: '设备尚未完成注册，请稍后重试' };
  }
  pairPlatformsJob.phase = 'binding';
  const bound = await pairBind({ code: pair.code, agents, force }, auth);
  if (row(bound).ok !== true) {
    pair.kill();
    await restoreCredentialsSnapshot(previousCredentials);
    return bound;
  }
  // Let the CLI observe the binding, persist credentials, and exit cleanly (its device poll runs every ~2s).
  const completion = await Promise.race([
    pair.exited.then((res) => ({ timedOut: false, ...res })),
    new Promise<{ timedOut: true; exitCode: null; detail: string }>((resolve) => (
      setTimeout(() => resolve({ timedOut: true, exitCode: null, detail: '' }), 15000)
    )),
  ]);
  pair.kill();
  // The server-side bind already succeeded. The CLI persisting credentials and
  // exiting cleanly is best-effort: a slow disk or a non-zero exit must not roll
  // back the local credentials, which would leave the device bound on the server
  // but unbound locally, so the next pair hits a 409 owner conflict. Keep what the
  // CLI wrote and surface the exit problem as a warning on the successful bind.
  const exitWarning = completion.timedOut
    ? 'local pairing CLI timed out saving credentials'
    : completion.exitCode !== 0
      ? (completion.detail || `local pairing CLI exited with code ${String(completion.exitCode)}`)
      : '';
  // Restart the supervisor so the newly bound platforms come online.
  pairPlatformsJob.phase = 'restarting';
  const restarted = await runCli(['daemon', 'restart'], 30000);
  const warnings = [
    exitWarning,
    restarted.ok ? '' : (restarted.stderr || restarted.stdout || 'supervisor restart failed'),
  ].filter(Boolean);
  if (warnings.length > 0) {
    return {
      ok: true,
      data: row(bound).data ?? null,
      warning: warnings.join('\n'),
    };
  }
  return bound;
};

const startPairPlatforms = (payload: Row): Json => {
  if (pairPlatformsJob.running) return { ok: false, code: 'already-running' };
  const agents = Array.isArray(payload.agents)
    ? payload.agents.map((value) => str(value).trim()).filter(Boolean)
    : [];
  if (agents.length === 0) return { ok: false, code: 'no-agents' };
  const force = payload.force === true;
  const jobId = nextPairPlatformsJobId + 1;
  nextPairPlatformsJobId = jobId;
  pairPlatformsJob = { jobId, running: true, phase: 'starting', result: null };
  void runPairPlatforms(agents, force).then((result) => {
    pairPlatformsJob = {
      jobId,
      running: false,
      phase: row(result).ok === true ? 'done' : 'failed',
      result,
    };
  }).catch((error) => {
    pairPlatformsJob = {
      jobId,
      running: false,
      phase: 'failed',
      result: { ok: false, code: 'pair-platforms-failed', detail: error instanceof Error ? error.message : String(error) },
    };
  });
  return { ok: true, code: 'started', jobId };
};

// Open a URL in the system browser instead of the host's chat-side browser
// panel. `host.openUrl` follows the user's "open links in browser panel"
// setting, which squeezes the full workspace into a narrow side panel; the
// Start button wants a top-level browser window/tab. Only http(s) is allowed.
const openInBrowser = async (rawUrl: string): Promise<Json> => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'bad-url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'bad-url' };
  }
  const target = url.toString();
  // Fire-and-forget: `start` returns non-zero on some Windows setups even when
  // the browser did open, so do not read its exit code. Detached + unref keeps
  // the service alive and lets the browser outlive it.
  const child = IS_WIN
    ? spawn('cmd.exe', ['/c', 'start', '""', target], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [target], { detached: true, stdio: 'ignore' });
  const spawned = await new Promise<boolean>((resolve) => {
    if (child.pid) { resolve(true); return; }
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
  });
  child.unref();
  return spawned
    ? { ok: true, url: target }
    : { ok: false, code: 'open-failed' };
};

const readJsonBody = async (req: http.IncomingMessage): Promise<Row> => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString('utf8');
    if (text) return row(parseJsonText(text));
  } catch {
    // Invalid JSON: treat as an empty body.
  }
  return {};
};

const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    send(res, 401, { ok: false, code: 'unauthorized' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = `${req.method ?? 'GET'} ${url.pathname}`;

  if (route === 'GET /health') {
    send(res, 200, {});
    return;
  }
  if (route === 'GET /status') {
    send(res, 200, await status());
    return;
  }
  if (route === 'GET /update-check') {
    const force = url.searchParams.get('force') === '1';
    send(res, 200, await checkUpdate(force));
    return;
  }
  if (route === 'GET /update-status') {
    send(res, 200, updateStatus());
    return;
  }
  if (route === 'GET /login-status') {
    send(res, 200, loginStatus());
    return;
  }
  if (route === 'POST /install') {
    send(res, 200, startInstall());
    return;
  }
  if (route === 'GET /install-state') {
    send(res, 200, installStatus());
    return;
  }
  if (route === 'POST /update') {
    send(res, 200, startUpdate());
    return;
  }
  if (route === 'GET /sessions') {
    send(res, 200, await sessionList());
    return;
  }
  if (route === 'GET /logs') {
    send(res, 200, await readLogs(), true);
    return;
  }
  if (route === 'GET /login-url') {
    send(res, 200, await loginUrl());
    return;
  }
  if (route === 'GET /pair-info') {
    send(res, 200, await pairInfo(url.searchParams.get('code') ?? '', url.searchParams.get('origin') ?? ''));
    return;
  }
  if (route === 'POST /pair-bind') {
    send(res, 200, await pairBind(await readJsonBody(req)));
    return;
  }
  if (route === 'POST /xiashuo-agent-message') {
    send(res, 200, startXiashuoAgentMessage(await readJsonBody(req)));
    return;
  }
  if (route === 'POST /xiashuo-agent-message-status') {
    send(res, 200, xiashuoAgentMessageStatus(await readJsonBody(req)));
    return;
  }
  if (route === 'GET /local-agents') {
    send(res, 200, await listLocalAgents());
    return;
  }
  if (route === 'GET /pair-platforms-state') {
    send(res, 200, pairPlatformsStatus());
    return;
  }
  if (route === 'POST /pair-platforms') {
    send(res, 200, startPairPlatforms(await readJsonBody(req)));
    return;
  }
  if (route === 'POST /open') {
    const body = await readJsonBody(req);
    send(res, 200, await openInBrowser(str(body.url)));
    return;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/daemon/')) {
    const action = url.pathname.slice('/daemon/'.length);
    if (action === 'start' || action === 'stop' || action === 'restart') {
      send(res, 200, await daemonAction(action));
      return;
    }
  }

  send(res, 404, { ok: false, code: 'not-found' });
};

const server = http.createServer((req, res) => {
  void handle(req, res).catch((error) => {
    console.error('clawmessenger service request failed:', error instanceof Error ? error.message : String(error));
    if (!res.headersSent) send(res, 500, { ok: false, code: 'internal-error' });
    else res.end();
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`clawmessenger workbench service on 127.0.0.1:${port}`);
});
