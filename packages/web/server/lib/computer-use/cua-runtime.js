import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { installLockedComputerUseBinary } from './installer.js';
import {
  CUA_SILENT_ENV,
  SUPERWAGIE_MACOS_BUNDLE_ID,
  discoverCuaBinary,
  resolveComputerUseShimDir,
  resolveCuaHome,
  resolveManagedCuaEndpoint,
} from './paths.js';

const execFileAsync = promisify(execFile);
const MAX_STDERR_TAIL_CHARS = 4_000;

const cuaDaemonStatusSchema = z.object({
  running: z.boolean().optional(),
  status: z.string().optional(),
  ok: z.boolean().optional(),
  pid: z.number().int().optional(),
}).passthrough();

const cuaStandalonePermSchema = z.object({
  accessibility: z.union([z.boolean(), z.string()]).optional(),
  screen_recording: z.union([z.boolean(), z.string()]).optional(),
}).passthrough();

const cuaDoctorSchema = z.object({
  ok: z.boolean().optional(),
  build: z.object({
    version: z.string().optional(),
    git_sha: z.string().optional(),
    exe_sha256: z.string().optional(),
  }).passthrough().optional(),
  probes: z.array(z.object({
    label: z.string(),
    message: z.string(),
    status: z.string(),
    detail: z.string().optional(),
  }).passthrough()).optional(),
}).passthrough();

const extractJsonBlock = (text) => {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  if (start === -1) return null;
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return null;
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const socketArtifactExists = (socketPath, platform) => {
  if (!socketPath || platform === 'win32') return false;
  try {
    return fs.existsSync(socketPath);
  } catch {
    return false;
  }
};

const canConnectEndpoint = (socketPath, timeoutMs = 200) => new Promise((resolve) => {
  if (!socketPath) {
    resolve(false);
    return;
  }
  let settled = false;
  const finish = (ok, client) => {
    if (settled) return;
    settled = true;
    try {
      client?.destroy();
    } catch {
      // Ignore cleanup errors on probe socket.
    }
    resolve(ok);
  };
  let client;
  try {
    client = net.createConnection(socketPath);
  } catch {
    resolve(false);
    return;
  }
  client.setTimeout(timeoutMs);
  client.once('connect', () => finish(true, client));
  client.once('timeout', () => finish(false, client));
  client.once('error', () => finish(false, client));
});

const normalizeGrantValue = (val) => {
  if (val === true || val === 'granted') return 'granted';
  if (val === false || val === 'denied') return 'denied';
  return 'unknown';
};

export const createCuaRuntime = ({
  openchamberDataDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  resourcesPath = process.resourcesPath || '',
  desktopPermissions = null,
  mcpBridge,
  onConfigChanged = () => {},
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
  installImpl = installLockedComputerUseBinary,
}) => {
  let daemonChild = null;
  let daemonPid = null;
  let daemonStartedAt = null;
  let daemonOwned = false;
  let lastError = null;
  let stderrTail = '';
  let startPromise = null;

  const isEmbeddedMode = () => (
    platform === 'darwin'
    && (env.OPENCHAMBER_RUNTIME === 'desktop' || Boolean(desktopPermissions))
  );

  const resolveEndpoint = () => resolveManagedCuaEndpoint({ platform, openchamberDataDir });
  const shimDir = resolveComputerUseShimDir(openchamberDataDir);

  const discoverBinary = () => discoverCuaBinary({
    env,
    platform,
    resourcesPath,
    excludedDirs: [shimDir],
  });

  const buildRuntimeEnv = () => {
    const runtimeEnv = {
      ...env,
      ...CUA_SILENT_ENV,
      CUA_DRIVER_RS_HOME: resolveCuaHome(env),
    };
    if (isEmbeddedMode()) {
      runtimeEnv.CUA_DRIVER_EMBEDDED = '1';
      runtimeEnv.CUA_DRIVER_HOST_BUNDLE_ID = SUPERWAGIE_MACOS_BUNDLE_ID;
    }
    return runtimeEnv;
  };

  const readVersion = async (binaryInfo) => {
    if (!binaryInfo.found || !binaryInfo.binaryPath) return null;
    if (binaryInfo.manifestVersion) return binaryInfo.manifestVersion;
    try {
      const { stdout } = await execFileImpl(binaryInfo.binaryPath, ['--version'], {
        env: buildRuntimeEnv(),
        timeout: 8_000,
        windowsHide: true,
      });
      const match = /cua-driver\s+([^\s]+)/.exec(String(stdout || '').trim());
      return match ? match[1] : String(stdout || '').trim().split(/\r?\n/)[0] || null;
    } catch {
      return null;
    }
  };

  const probeDaemonStatus = async (binaryPath, endpoint) => {
    if (!binaryPath) return { running: false, pid: null, detail: null };
    try {
      const { stdout } = await execFileImpl(
        binaryPath,
        ['status', '--socket', endpoint.socketPath, '--pid-file', endpoint.pidFile],
        {
          env: buildRuntimeEnv(),
          timeout: 4_000,
          windowsHide: true,
        },
      );
      const output = String(stdout || '').trim();
      const parsed = cuaDaemonStatusSchema.safeParse(extractJsonBlock(output));
      if (parsed.success) {
        const running = parsed.data.running === true || parsed.data.status === 'running' || parsed.data.ok === true;
        return {
          running,
          pid: parsed.data.pid ?? daemonPid,
          detail: output,
        };
      }
      const lower = output.toLowerCase();
      const running = (lower.includes('running') && !lower.includes('not running'))
        || Boolean(daemonChild && daemonChild.exitCode === null && socketArtifactExists(endpoint.socketPath, platform));
      const pidMatch = /\bpid[:=\s]+(\d+)\b/i.exec(output);
      return {
        running,
        pid: pidMatch ? Number(pidMatch[1]) : daemonPid,
        detail: output || null,
      };
    } catch {
      return {
        running: false,
        pid: null,
        detail: null,
      };
    }
  };

  const readPermissions = async (binaryInfo) => {
    if (platform !== 'darwin') {
      return {
        supported: false,
        platform,
        mode: 'not_applicable',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        allGranted: true,
      };
    }
    if (desktopPermissions && desktopPermissions.getStatus instanceof Function) {
      const status = await desktopPermissions.getStatus();
      const accessibility = status?.accessibility || 'unknown';
      const screenRecording = status?.screenRecording || 'unknown';
      return {
        supported: true,
        platform: 'darwin',
        mode: 'embedded-host',
        bundleId: status?.bundleId || SUPERWAGIE_MACOS_BUNDLE_ID,
        accessibility,
        screenRecording,
        allGranted: accessibility === 'granted' && screenRecording === 'granted',
      };
    }
    if (binaryInfo.found && binaryInfo.binaryPath) {
      try {
        const { stdout } = await execFileImpl(binaryInfo.binaryPath, ['permissions', 'status', '--json'], {
          env: buildRuntimeEnv(),
          timeout: 6_000,
          windowsHide: true,
        });
        const parsed = cuaStandalonePermSchema.safeParse(extractJsonBlock(stdout));
        const accessibility = parsed.success ? normalizeGrantValue(parsed.data.accessibility) : 'unknown';
        const screenRecording = parsed.success ? normalizeGrantValue(parsed.data.screen_recording) : 'unknown';
        return {
          supported: true,
          platform: 'darwin',
          mode: 'standalone',
          accessibility,
          screenRecording,
          allGranted: accessibility === 'granted' && screenRecording === 'granted',
        };
      } catch {
        // Fallback when standalone permission probe cannot run.
      }
    }
    return {
      supported: true,
      platform: 'darwin',
      mode: isEmbeddedMode() ? 'embedded-host' : 'standalone',
      accessibility: 'unknown',
      screenRecording: 'unknown',
      allGranted: false,
    };
  };

  const appendStderr = (chunk) => {
    stderrTail = `${stderrTail}${String(chunk || '')}`.slice(-MAX_STDERR_TAIL_CHARS);
  };

  const assertNotEnterprise = () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE: computer-use runtime is disabled in enterprise mode');
      error.statusCode = 403;
      throw error;
    }
  };

  const startDaemon = async () => {
    assertNotEnterprise();
    if (startPromise) return startPromise;
    startPromise = (async () => {
      const binaryInfo = discoverBinary();
      if (!binaryInfo.found || !binaryInfo.binaryPath) {
        const error = new Error('BINARY_MISSING: cua-driver binary is not installed');
        error.statusCode = 400;
        throw error;
      }

      const endpoint = resolveEndpoint();
      const hasPriorDaemonHint = fs.existsSync(endpoint.pidFile)
        || socketArtifactExists(endpoint.socketPath, platform);
      if (hasPriorDaemonHint) {
        const existing = await probeDaemonStatus(binaryInfo.binaryPath, endpoint);
        if (existing.running) {
          lastError = null;
          onConfigChanged();
          return existing;
        }
      }

      if (platform !== 'win32') {
        fs.rmSync(endpoint.socketPath, { force: true });
        fs.rmSync(endpoint.pidFile, { force: true });
      }

      const embedded = isEmbeddedMode();
      const args = [
        'serve',
        ...(embedded ? ['--embedded', '--host-bundle-id', SUPERWAGIE_MACOS_BUNDLE_ID] : []),
        '--no-permissions-gate',
        '--no-overlay',
        '--socket',
        endpoint.socketPath,
        '--pid-file',
        endpoint.pidFile,
      ];

      stderrTail = '';
      lastError = null;
      const child = spawnImpl(binaryInfo.binaryPath, args, {
        env: buildRuntimeEnv(),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      daemonChild = child;
      daemonPid = child.pid ?? null;
      daemonStartedAt = Date.now();
      daemonOwned = true;

      child.stderr?.on('data', (chunk) => appendStderr(chunk));
      child.on('error', (err) => {
        lastError = err.message;
      });
      child.on('exit', (code, signal) => {
        if (daemonChild === child) {
          daemonChild = null;
          daemonPid = null;
          daemonStartedAt = null;
          daemonOwned = false;
          if (code && code !== 0) {
            lastError = stderrTail.trim() || `cua-driver exited with code ${code}${signal ? ` (${signal})` : ''}`;
          }
        }
      });

      const deadline = Date.now() + 3_500;
      let attempts = 0;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          const message = stderrTail.trim() || `cua-driver exited early with code ${child.exitCode}`;
          lastError = message;
          throw new Error(message);
        }
        if (await canConnectEndpoint(endpoint.socketPath)) {
          onConfigChanged();
          return {
            running: true,
            pid: child.pid ?? null,
            detail: null,
          };
        }
        attempts += 1;
        if (attempts === 1 || attempts % 4 === 0) {
          const status = await probeDaemonStatus(binaryInfo.binaryPath, endpoint);
          if (status.running || (platform !== 'win32' && socketArtifactExists(endpoint.socketPath, platform))) {
            onConfigChanged();
            return {
              running: true,
              pid: status.pid || child.pid || null,
              detail: status.detail,
            };
          }
        }
        await sleep(60);
      }

      onConfigChanged();
      return probeDaemonStatus(binaryInfo.binaryPath, endpoint);
    })().finally(() => {
      startPromise = null;
    });

    return startPromise;
  };

  const stopDaemon = async ({ onlyIfOwned = false } = {}) => {
    if (onlyIfOwned && !daemonOwned && !daemonChild) {
      return { ok: true, skipped: true };
    }
    const binaryInfo = discoverBinary();
    const endpoint = resolveEndpoint();

    if (binaryInfo.found && binaryInfo.binaryPath) {
      try {
        await execFileImpl(binaryInfo.binaryPath, ['stop', '--socket', endpoint.socketPath], {
          env: buildRuntimeEnv(),
          timeout: 3_000,
          windowsHide: true,
        });
      } catch {
        // Proceed to direct process termination if CLI stop does not reach daemon.
      }
    }

    const child = daemonChild;
    daemonChild = null;
    daemonPid = null;
    daemonStartedAt = null;
    daemonOwned = false;

    if (child && child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited child.
      }
      const deadline = Date.now() + 1_500;
      while (child.exitCode === null && Date.now() < deadline) {
        await sleep(60);
      }
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore already-exited child.
        }
      }
    }

    if (platform !== 'win32') {
      const stillRunning = binaryInfo.found && binaryInfo.binaryPath
        ? (await probeDaemonStatus(binaryInfo.binaryPath, endpoint)).running
        : false;
      if (!stillRunning) {
        fs.rmSync(endpoint.socketPath, { force: true });
        fs.rmSync(endpoint.pidFile, { force: true });
      }
    }
    return { ok: true };
  };

  const restartDaemon = async () => {
    assertNotEnterprise();
    await stopDaemon();
    return startDaemon();
  };

  const syncMcp = async ({ disabled = false, refresh = true, respectExistingDisabled = false } = {}) => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: cua-driver binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    const endpoint = resolveEndpoint();
    onConfigChanged();
    return mcpBridge.syncCua({
      binaryPath: binaryInfo.binaryPath,
      embedded: isEmbeddedMode(),
      socketPath: endpoint.socketPath,
      cuaHome: resolveCuaHome(env),
      disabled,
      refresh,
      respectExistingDisabled,
    });
  };

  const getShimSpec = () => {
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) return null;
    const endpoint = resolveEndpoint();
    return {
      binaryPath: binaryInfo.binaryPath,
      socketPath: endpoint.socketPath,
      cuaHome: resolveCuaHome(env),
      embedded: isEmbeddedMode(),
      bundleId: SUPERWAGIE_MACOS_BUNDLE_ID,
    };
  };

  const getStatus = async () => {
    const enterprise = isEnterpriseMode({ env });
    const binaryInfo = discoverBinary();
    const endpoint = resolveEndpoint();
    const [version, daemon, permissions] = await Promise.all([
      readVersion(binaryInfo),
      enterprise || !binaryInfo.found
        ? Promise.resolve({ running: false, pid: null, detail: null })
        : probeDaemonStatus(binaryInfo.binaryPath, endpoint),
      readPermissions(binaryInfo),
    ]);
    const mcp = mcpBridge.cuaStatus();
    const embedded = isEmbeddedMode();

    let readiness = 'ready';
    if (enterprise) {
      readiness = 'enterprise_blocked';
    } else if (!binaryInfo.found) {
      readiness = 'binary_missing';
    } else if (platform === 'darwin' && !permissions.allGranted) {
      readiness = 'permissions_required';
    } else if (!daemon.running) {
      readiness = 'daemon_stopped';
    }

    return {
      readiness,
      enterpriseBlocked: enterprise,
      platform,
      arch,
      mode: embedded ? 'embedded' : 'standalone',
      hostBundleId: embedded ? SUPERWAGIE_MACOS_BUNDLE_ID : null,
      cuaHome: resolveCuaHome(env),
      socketPath: endpoint.socketPath,
      binary: {
        found: binaryInfo.found,
        source: binaryInfo.source,
        path: binaryInfo.binaryPath,
        version,
      },
      daemon: {
        running: daemon.running,
        pid: daemon.pid,
        uptimeSecs: daemon.running && daemonStartedAt ? Math.max(0, Math.floor((Date.now() - daemonStartedAt) / 1_000)) : null,
        detail: daemon.detail,
        lastError,
      },
      permissions,
      mcp,
    };
  };

  const runDoctor = async () => {
    assertNotEnterprise();
    const binaryInfo = discoverBinary();
    if (!binaryInfo.found || !binaryInfo.binaryPath) {
      const error = new Error('BINARY_MISSING: cua-driver binary is not installed');
      error.statusCode = 400;
      throw error;
    }
    const { stdout, stderr } = await execFileImpl(binaryInfo.binaryPath, ['doctor', '--json'], {
      env: buildRuntimeEnv(),
      timeout: 15_000,
      windowsHide: true,
    });
    const parsed = cuaDoctorSchema.safeParse(extractJsonBlock(stdout));
    return {
      ok: parsed.success && parsed.data.ok === true,
      build: parsed.success ? (parsed.data.build ?? null) : null,
      probes: parsed.success ? (parsed.data.probes ?? []) : [],
      rawOutput: parsed.success ? null : String(stdout || stderr || '').trim(),
    };
  };

  const requestPermission = async (kind) => {
    assertNotEnterprise();
    if (platform !== 'darwin') {
      return getStatus();
    }
    if (desktopPermissions) {
      if (kind === 'accessibility' && desktopPermissions.requestAccessibility instanceof Function) {
        await desktopPermissions.requestAccessibility();
      } else if (kind === 'screenRecording' && desktopPermissions.requestScreenRecording instanceof Function) {
        await desktopPermissions.requestScreenRecording();
      } else if (kind === 'openAccessibility' && desktopPermissions.openPrivacySettings instanceof Function) {
        await desktopPermissions.openPrivacySettings('accessibility');
      } else if (kind === 'openScreenRecording' && desktopPermissions.openPrivacySettings instanceof Function) {
        await desktopPermissions.openPrivacySettings('screenRecording');
      }
      const binaryInfo = discoverBinary();
      if (binaryInfo.found && binaryInfo.binaryPath) {
        const current = await probeDaemonStatus(binaryInfo.binaryPath, resolveEndpoint());
        if (current.running) {
          await restartDaemon().catch(() => null);
        }
      }
      return getStatus();
    }

    const binaryInfo = discoverBinary();
    if (binaryInfo.found && binaryInfo.binaryPath) {
      await execFileImpl(binaryInfo.binaryPath, ['permissions', 'grant'], {
        env: buildRuntimeEnv(),
        timeout: 20_000,
        windowsHide: true,
      }).catch(() => null);
    }
    return getStatus();
  };

  const installBinary = async () => {
    assertNotEnterprise();
    await installImpl({
      component: 'cua-driver',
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
    requestPermission,
    installBinary,
    syncMcp,
    removeMcp: (opts) => mcpBridge.removeCua(opts),
  };
};
