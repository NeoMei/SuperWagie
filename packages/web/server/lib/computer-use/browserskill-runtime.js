import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { installLockedComputerUseBinary } from './installer.js';
import {
  discoverBskBinary,
  resolveBskHome,
  resolveComputerUseShimDir,
} from './paths.js';

const execFileAsync = promisify(execFile);

const CHROME_EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/hhcmgoofomhgciiibhipgmgkgnoenaoi';
const EDGE_EXTENSION_STORE_URL = 'https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg';
const FIREFOX_SETUP_DOCS_URL = 'https://github.com/Tencent/BrowserSkill#browser-extension';

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const bskDaemonStatusSchema = z.object({
  pid: z.number().int(),
  daemon_version: z.string().optional(),
  protocol_version: z.string().optional(),
  ws_port: z.number().int().optional(),
  uptime_secs: z.number().int().optional(),
  sock_path: z.string().optional(),
  local_auth: z.object({
    mode: z.string().optional(),
    paired_devices: z.number().int().optional(),
  }).passthrough().optional(),
  browsers: z.array(z.object({}).passthrough()).optional(),
  sessions: z.array(z.object({}).passthrough()).optional(),
  version_skew_browsers: z.array(z.object({}).passthrough()).optional(),
}).passthrough();

const bskDoctorSchema = z.array(z.object({
  name: z.string(),
  ok: z.boolean(),
  status: z.string().optional(),
  detail: z.string().nullable().optional(),
  hint: z.string().nullable().optional(),
}).passthrough());

const parseJsonLoose = (text) => {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const objStart = raw.indexOf('{');
    const arrStart = raw.indexOf('[');
    const start = objStart === -1
      ? arrStart
      : arrStart === -1 ? objStart : Math.min(objStart, arrStart);
    if (start === -1) return null;
    try {
      return JSON.parse(raw.slice(start));
    } catch {
      return null;
    }
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const stoppedDaemonStatus = () => ({
  running: false,
  pid: null,
  daemonVersion: null,
  protocolVersion: null,
  wsPort: null,
  uptimeSecs: null,
  sockPath: null,
  localAuth: null,
  browsers: [],
  sessions: [],
  versionSkewBrowsers: [],
});

export const createBrowserSkillRuntime = ({
  openchamberDataDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  resourcesPath = process.resourcesPath || '',
  mcpBridge,
  onConfigChanged = () => {},
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
  installImpl = installLockedComputerUseBinary,
}) => {
  let foregroundDaemonChild = null;
  let stopRevision = 0;
  let lastError = null;
  let startPromise = null;

  const shimDir = resolveComputerUseShimDir(openchamberDataDir);

  const discoverBinary = () => discoverBskBinary({
    env,
    platform,
    resourcesPath,
    excludedDirs: [shimDir],
  });

  const ensureBskHomeDir = () => {
    const bskHome = resolveBskHome(env);
    fs.mkdirSync(bskHome, { recursive: true, mode: 0o700 });
    if (platform !== 'win32') {
      try {
        fs.chmodSync(bskHome, 0o700);
      } catch {
        // Best-effort permissions tightening.
      }
    }
    return bskHome;
  };

  const buildBskEnv = ({ autoStart = true } = {}) => {
    const bskEnv = {
      ...env,
      BSK_HOME: ensureBskHomeDir(),
    };
    if (!autoStart) {
      bskEnv.BSK_AUTO_START = '0';
    }
    return bskEnv;
  };

  const assertNotEnterprise = () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE: browser-control runtime is disabled in enterprise mode');
      error.statusCode = 403;
      throw error;
    }
  };

  const readVersion = async (binaryInfo) => {
    if (!binaryInfo.found || !binaryInfo.binaryPath) return null;
    if (binaryInfo.manifestVersion) return binaryInfo.manifestVersion;
    try {
      const { stdout } = await execFileImpl(binaryInfo.binaryPath, ['--version'], {
        env: buildBskEnv({ autoStart: false }),
        timeout: 6_000,
        windowsHide: true,
      });
      const match = /bsk\s+([^\s]+)/.exec(String(stdout || '').trim());
      return match ? match[1] : String(stdout || '').trim().split(/\r?\n/)[0] || null;
    } catch {
      return null;
    }
  };

  const probeDaemonStatus = async (binaryPath) => {
    if (!binaryPath) return stoppedDaemonStatus();
    try {
      const { stdout } = await execFileImpl(binaryPath, ['status', '--json'], {
        env: buildBskEnv({ autoStart: false }),
        timeout: 4_000,
        windowsHide: true,
      });
      const parsed = bskDaemonStatusSchema.safeParse(parseJsonLoose(stdout));
      if (!parsed.success) {
        return stoppedDaemonStatus();
      }
      const data = parsed.data;
      return {
        running: true,
        pid: data.pid,
        daemonVersion: data.daemon_version ?? null,
        protocolVersion: data.protocol_version ?? null,
        wsPort: data.ws_port ?? 52800,
        uptimeSecs: data.uptime_secs ?? null,
        sockPath: data.sock_path ?? null,
        localAuth: data.local_auth
          ? {
            mode: data.local_auth.mode ?? 'warn',
            pairedDevices: data.local_auth.paired_devices ?? 0,
          }
          : null,
        browsers: data.browsers ?? [],
        sessions: data.sessions ?? [],
        versionSkewBrowsers: data.version_skew_browsers ?? [],
      };
    } catch {
      return stoppedDaemonStatus();
    }
  };

  const alive = (child) => child && child.exitCode === null && !child.signalCode;

  const releaseChild = async (child) => {
    if (foregroundDaemonChild === child) foregroundDaemonChild = null;
    if (!alive(child)) return;
    try {
      child.kill('SIGTERM');
      const deadline = Date.now() + 1_500;
      while (alive(child) && Date.now() < deadline) await sleep(60);
      if (alive(child)) child.kill('SIGKILL');
    } catch {
      // Already exited.
    }
  };

  const spawnSupervisedForegroundDaemon = async (binaryPath) => {
    const child = spawnImpl(
      binaryPath,
      ['daemon', 'start', '--mode', 'local', '--foreground', '--daemon-idle', '24h'],
      {
        env: buildBskEnv({ autoStart: false }),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      },
    );
    foregroundDaemonChild = child;
    let stderrTail = '';
    child.stderr?.on('data', (chunk) => {
      stderrTail = `${stderrTail}${String(chunk || '')}`.slice(-3_000);
    });
    child.on('error', (err) => {
      if (foregroundDaemonChild !== child) return;
      foregroundDaemonChild = null;
      lastError = err.message;
    });
    child.on('exit', (code) => {
      if (foregroundDaemonChild === child) {
        foregroundDaemonChild = null;
        if (code && code !== 0) {
          lastError = stderrTail.trim() || `bsk foreground daemon exited with code ${code}`;
        }
      }
    });

    const deadline = Date.now() + 3_500;
    // A single status call can take four seconds, longer than the startup
    // window. Check once after the deadline before terminating a live child.
    let finalProbe = false;
    while (!finalProbe) {
      finalProbe = Date.now() >= deadline;
      if (foregroundDaemonChild !== child || !alive(child)) {
        throw new Error(lastError || stderrTail.trim() || 'bsk daemon exited early');
      }
      const status = await probeDaemonStatus(binaryPath);
      if (foregroundDaemonChild !== child || !alive(child)) {
        throw new Error(lastError || 'bsk daemon stopped during startup');
      }
      if (status.running) {
        // Another process may have won the race to bind the profile.
        if (status.pid !== child.pid) await releaseChild(child);
        return status;
      }
      if (!finalProbe) await sleep(100);
    }
    await releaseChild(child);
    lastError = 'bsk daemon startup timed out';
    throw new Error(lastError);
  };

  const startDaemon = async () => {
    assertNotEnterprise();
    if (startPromise) return startPromise;
    const revision = stopRevision;
    startPromise = (async () => {
      const binaryInfo = discoverBinary();
      if (!binaryInfo.found || !binaryInfo.binaryPath) {
        const error = new Error('BINARY_MISSING: bsk binary is not installed');
        error.statusCode = 400;
        throw error;
      }

      const daemonMetaPath = path.join(resolveBskHome(env), 'daemon.json');
      if (foregroundDaemonChild || fs.existsSync(daemonMetaPath)) {
        const existing = await probeDaemonStatus(binaryInfo.binaryPath);
        if (revision !== stopRevision) return stoppedDaemonStatus();
        if (existing.running) {
          lastError = null;
          onConfigChanged();
          return existing;
        }
      }

      lastError = null;
      if (foregroundDaemonChild) await releaseChild(foregroundDaemonChild);
      if (revision !== stopRevision) return stoppedDaemonStatus();
      const supervised = await spawnSupervisedForegroundDaemon(binaryInfo.binaryPath);
      if (supervised.running) {
        lastError = null;
      }
      onConfigChanged();
      return supervised;
    })().finally(() => {
      startPromise = null;
    });

    return startPromise;
  };

  const stopDaemon = async ({ onlyIfOwned = false } = {}) => {
    stopRevision += 1;
    const child = foregroundDaemonChild;
    // The profile can be taken over at any point, even between a successful
    // status probe and a stop command. Automatic cleanup targets only our child.
    if (onlyIfOwned) {
      if (!alive(child)) return { ok: true, skipped: true };
      await releaseChild(child);
      return { ok: true };
    }
    const binaryInfo = discoverBinary();
    if (binaryInfo.found && binaryInfo.binaryPath) {
      await execFileImpl(binaryInfo.binaryPath, ['daemon', 'stop'], {
        env: buildBskEnv({ autoStart: false }),
        timeout: 4_000,
        windowsHide: true,
      }).catch(() => null);
    }
    await releaseChild(child);
    return { ok: true };
  };

  const restartDaemon = async () => {
    assertNotEnterprise();
    await stopDaemon({ onlyIfOwned: false });
    await startPromise?.catch(() => null);
    return startDaemon();
  };

  const syncMcp = async ({ disabled = false, refresh = true, respectExistingDisabled = false } = {}) => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: bsk binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    const bskHome = ensureBskHomeDir();
    onConfigChanged();
    return mcpBridge.syncBrowserSkill({
      binaryPath: binaryInfo.binaryPath,
      bskHome,
      disabled,
      refresh,
      respectExistingDisabled,
    });
  };

  const getShimSpec = () => {
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) return null;
    return {
      binaryPath: binaryInfo.binaryPath,
      bskHome: resolveBskHome(env),
    };
  };

  const getStatus = async () => {
    const enterprise = isEnterpriseMode({ env });
    const binaryInfo = discoverBinary();
    const bskHome = resolveBskHome(env);
    const [version, daemon] = await Promise.all([
      readVersion(binaryInfo),
      enterprise || !binaryInfo.found
        ? Promise.resolve(stoppedDaemonStatus())
        : probeDaemonStatus(binaryInfo.binaryPath),
    ]);
    const mcp = mcpBridge.browserSkillStatus();

    let readiness = 'ready';
    if (enterprise) {
      readiness = 'enterprise_blocked';
    } else if (!binaryInfo.found) {
      readiness = 'binary_missing';
    } else if (!daemon.running) {
      readiness = 'daemon_stopped';
    } else if (daemon.browsers.length === 0) {
      readiness = 'extension_needed';
    }

    return {
      readiness,
      enterpriseBlocked: enterprise,
      platform,
      arch,
      bskHome,
      extensionUrls: {
        chrome: CHROME_EXTENSION_STORE_URL,
        edge: EDGE_EXTENSION_STORE_URL,
        firefoxDocs: FIREFOX_SETUP_DOCS_URL,
      },
      binary: {
        found: binaryInfo.found,
        source: binaryInfo.source,
        path: binaryInfo.binaryPath,
        version: version || daemon.daemonVersion,
      },
      daemon: {
        running: daemon.running,
        pid: daemon.pid,
        wsPort: daemon.wsPort,
        uptimeSecs: daemon.uptimeSecs,
        protocolVersion: daemon.protocolVersion,
        localAuth: daemon.localAuth,
        lastError,
      },
      browsers: daemon.browsers,
      sessions: daemon.sessions,
      versionSkewBrowsers: daemon.versionSkewBrowsers,
      mcp,
    };
  };

  const runDoctor = async () => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: bsk binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    let rawStdout = '';
    let rawStderr = '';
    try {
      const { stdout, stderr } = await execFileImpl(binaryInfo.binaryPath, ['doctor', '--json'], {
        env: buildBskEnv({ autoStart: false }),
        timeout: 18_000,
        windowsHide: true,
      });
      rawStdout = stdout;
      rawStderr = stderr;
    } catch (err) {
      rawStdout = err?.stdout || '';
      rawStderr = err?.stderr || err?.message || '';
    }
    const parsed = bskDoctorSchema.safeParse(parseJsonLoose(rawStdout));
    const checks = parsed.success ? parsed.data : [];
    const ok = checks.length > 0 && checks.every((item) => item.ok === true);
    return {
      ok,
      checks,
      rawOutput: checks.length > 0 ? null : String(rawStdout || rawStderr).trim(),
    };
  };

  const createPairingLink = async () => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: bsk binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    const status = await probeDaemonStatus(binaryInfo.binaryPath);
    if (!status.running) {
      await startDaemon();
    }
    const { stdout } = await execFileImpl(binaryInfo.binaryPath, ['daemon', 'pair'], {
      env: buildBskEnv({ autoStart: false }),
      timeout: 8_000,
      windowsHide: true,
    });
    const link = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (!link) {
      throw new Error('PAIRING_FAILED: daemon returned an empty pairing link');
    }
    return {
      ok: true,
      link,
    };
  };

  const stopSession = async (sessionId) => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: bsk binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    const args = sessionId === 'all'
      ? ['session', 'stop', '--all']
      : (() => {
        if (!SESSION_ID_RE.test(String(sessionId || ''))) {
          const error = new Error('INVALID_SESSION_ID');
          error.statusCode = 400;
          throw error;
        }
        return ['session', 'stop', String(sessionId)];
      })();

    await execFileImpl(binaryInfo.binaryPath, args, {
      env: buildBskEnv({ autoStart: false }),
      timeout: 8_000,
      windowsHide: true,
    });
    return getStatus();
  };

  const installBinary = async () => {
    assertNotEnterprise();
    await installImpl({
      component: 'browserskill',
      env,
      platform,
      arch,
    });
    onConfigChanged();
    await startDaemon().catch(() => null);
    await syncMcp({ disabled: false, refresh: true }).catch(() => null);
    return getStatus();
  };

  return {
    discoverBinary,
    getShimSpec,
    getStatus,
    runDoctor,
    startDaemon,
    stopDaemon,
    restartDaemon,
    createPairingLink,
    stopSession,
    installBinary,
    syncMcp,
    removeMcp: (opts) => mcpBridge.removeBrowserSkill(opts),
  };
};
