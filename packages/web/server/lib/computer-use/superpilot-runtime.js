import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { isEnterpriseMode } from '../enterprise-mode.js';
import {
  CUA_SILENT_ENV,
  SUPERWAGIE_MACOS_BUNDLE_ID,
  discoverSuperPilotBinary,
  resolveComputerUseShimDir,
  resolveManagedSuperPilotEndpoint,
} from './paths.js';

const execFileAsync = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    } catch {}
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

export const createSuperPilotRuntime = ({
  openchamberDataDir,
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath || '',
  desktopPermissions = null,
  mcpBridge,
  resolveUniHubBinding = null,
  onWorkspaceDelegated = () => {},
  onConfigChanged = () => {},
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
}) => {
  const rpcToken = crypto.randomBytes(32).toString('hex');
  let daemonChild = null;
  let daemonPid = null;
  let daemonStartedAt = null;
  let daemonOwned = false;
  let lastError = null;
  let reqCounter = 1;
  let startPromise = null;

  const isEmbeddedMode = () => (
    platform === 'darwin'
    && (env.OPENCHAMBER_RUNTIME === 'desktop' || Boolean(desktopPermissions))
  );

  const shimDir = resolveComputerUseShimDir(openchamberDataDir);
  const resolveEndpoint = () => resolveManagedSuperPilotEndpoint({ platform, openchamberDataDir });

  const discoverBinary = () => discoverSuperPilotBinary({
    env,
    platform,
    resourcesPath,
    excludedDirs: [shimDir],
  });

  const buildRuntimeEnv = (socketPath) => {
    const runtimeEnv = {
      ...env,
      ...CUA_SILENT_ENV,
      SUPERPILOT_RPC_TOKEN: rpcToken,
    };
    if (socketPath) {
      runtimeEnv.SUPERPILOT_SOCKET = socketPath;
    }
    if (resourcesPath) {
      runtimeEnv.SUPERPILOT_RESOURCES_PATH = resourcesPath;
    }
    if (isEmbeddedMode()) {
      runtimeEnv.SUPERPILOT_EMBEDDED = '1';
      runtimeEnv.SUPERPILOT_HOST_BUNDLE_ID = SUPERWAGIE_MACOS_BUNDLE_ID;
    }
    return runtimeEnv;
  };

  const rpcCall = (method, params = {}, timeoutMs = 8_000) => new Promise((resolve, reject) => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      reject(error);
      return;
    }
    const { socketPath } = resolveEndpoint();
    const id = reqCounter++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { ...params, _token: rpcToken },
    }) + '\n';

    const client = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.destroy();
      reject(new Error(`SuperPilot RPC timeout (${method})`));
    }, timeoutMs);

    client.on('connect', () => {
      client.write(payload);
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1 && !settled) {
        settled = true;
        clearTimeout(timer);
        const line = buffer.slice(0, nl);
        client.end();
        try {
          const parsed = JSON.parse(line);
          if (parsed.error) {
            const err = new Error(parsed.error.message || 'SuperPilot RPC error');
            err.rpcCode = parsed.error.code;
            reject(err);
          } else {
            const notes = parsed.result?.notifications;
            if (Array.isArray(notes)) {
              for (const n of notes) {
                if (n?.event === 'workspace_delegated' && n.instruction) {
                  onWorkspaceDelegated(n.instruction);
                }
              }
            }
            resolve(parsed.result);
          }
        } catch (err) {
          reject(err);
        }
      }
    });

    client.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });

  const pushActiveUniHubBinding = async () => {
    try {
      const resolved = typeof resolveUniHubBinding === 'function'
        ? await resolveUniHubBinding()
        : null;
      await rpcCall('pilot.configure_unihub', {
        base_url: resolved?.baseUrl || 'https://llmrouter.quukk.com/v1',
        api_key: resolved?.apiKey || null,
        fast_model: resolved?.fastModel || 'deepseek-v4.1-flash',
        verify_model: resolved?.verifyModel || 'deepseek-v4.1-flash',
        asr_model: resolved?.asrModel || 'qwen3-asr-flash',
      });
    } catch (err) {
      lastError = err?.message || String(err);
    }
  };

  const startDaemon = async () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      throw error;
    }
    if (startPromise) return startPromise;

    startPromise = (async () => {
      const bin = discoverBinary();
      if (!bin.found || !bin.binaryPath) {
        throw new Error('SuperPilot binary not installed');
      }
      const { socketPath, directory } = resolveEndpoint();
      if (await canConnectEndpoint(socketPath)) {
        await pushActiveUniHubBinding();
        return getStatus();
      }

      const framesDir = path.join(openchamberDataDir, 'computer-use', 'superpilot-frames');
      fs.mkdirSync(framesDir, { recursive: true, mode: 0o700 });

      const args = [
        'serve',
        ...(isEmbeddedMode() ? ['--embedded'] : []),
        '--host-bundle-id',
        SUPERWAGIE_MACOS_BUNDLE_ID,
        '--socket',
        socketPath,
        '--frames-dir',
        framesDir,
      ];
      if (bin.configPath) {
        args.push('--config', bin.configPath);
      }

      const child = spawnImpl(bin.binaryPath, args, {
        env: buildRuntimeEnv(socketPath),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });

      daemonChild = child;
      daemonPid = child.pid || null;
      daemonStartedAt = new Date().toISOString();
      daemonOwned = true;

      child.stderr?.on?.('data', (chunk) => {
        const text = String(chunk || '').trim();
        if (text) {
          lastError = text.slice(-500);
        }
      });

      child.on('exit', () => {
        if (daemonChild === child) {
          daemonChild = null;
          daemonPid = null;
          daemonOwned = false;
        }
      });

      const deadline = Date.now() + 6_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (await canConnectEndpoint(socketPath, 150)) {
          ready = true;
          break;
        }
        await sleep(60);
      }
      if (!ready) {
        throw new Error(`SuperPilot daemon did not answer on ${directory}`);
      }

      await pushActiveUniHubBinding();
      lastError = null;
      onConfigChanged();
      return getStatus();
    })();

    try {
      return await startPromise;
    } finally {
      startPromise = null;
    }
  };

  const stopDaemon = async ({ onlyIfOwned = false } = {}) => {
    if (onlyIfOwned && !daemonOwned) return;
    const { socketPath } = resolveEndpoint();
    if (await canConnectEndpoint(socketPath, 150)) {
      await rpcCall('pilot.shutdown', {}, 2_000).catch(() => null);
    }
    if (daemonChild) {
      try {
        daemonChild.kill('SIGTERM');
      } catch {}
      daemonChild = null;
      daemonPid = null;
      daemonOwned = false;
    }
    onConfigChanged();
  };

  const restartDaemon = async () => {
    await stopDaemon({ onlyIfOwned: false });
    return startDaemon();
  };

  const runDoctor = async () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      throw error;
    }
    const { socketPath } = resolveEndpoint();
    if (await canConnectEndpoint(socketPath, 150)) {
      return rpcCall('pilot.doctor');
    }
    const bin = discoverBinary();
    if (!bin.found || !bin.binaryPath) {
      return { ok: false, error: 'binary_missing', probes: [] };
    }
    const args = ['doctor', '--json'];
    if (bin.configPath) {
      args.unshift('--config', bin.configPath);
    }
    const { stdout } = await execFileImpl(bin.binaryPath, args, {
      env: buildRuntimeEnv(socketPath),
      timeout: 8_000,
      windowsHide: true,
    });
    return JSON.parse(stdout);
  };

  const getStatus = async () => {
    if (isEnterpriseMode({ env })) {
      return {
        readiness: 'enterprise_blocked',
        running: false,
        binaryFound: false,
        binarySource: 'missing',
        mcp: mcpBridge?.superPilotStatus?.() || null,
      };
    }
    const bin = discoverBinary();
    const { socketPath } = resolveEndpoint();
    const running = bin.found ? await canConnectEndpoint(socketPath, 150) : false;
    let liveStatus = null;
    let doctorReport = null;
    if (running) {
      liveStatus = await rpcCall('pilot.status').catch(() => null);
      doctorReport = await rpcCall('pilot.doctor').catch(() => null);
    } else if (bin.found) {
      doctorReport = await runDoctor().catch(() => null);
    }

    const perms = doctorReport?.permissions || {};
    const permGranted = perms.accessibility !== false && perms.screen_recording !== false;
    let readiness = 'daemon_stopped';
    if (!bin.found) readiness = 'binary_missing';
    else if (!permGranted) readiness = 'permissions_required';
    else if (running && liveStatus?.ok) readiness = 'ready';

    return {
      readiness,
      running: Boolean(running && liveStatus?.ok),
      embedded: isEmbeddedMode(),
      binaryFound: bin.found,
      binarySource: bin.source,
      binaryPath: bin.binaryPath,
      version: liveStatus?.version || doctorReport?.build?.version || bin.manifestVersion || null,
      pid: daemonPid,
      startedAt: daemonStartedAt,
      socketPath,
      mode: liveStatus?.mode || doctorReport?.default_mode || 'smart_hybrid',
      unihubConfigured: Boolean(liveStatus?.unihub_key_configured),
      fastModel: liveStatus?.fast_model || 'deepseek-v4.1-flash',
      memory: liveStatus?.memory || null,
      frames: liveStatus?.frames || null,
      liveStreams: liveStatus?.live_streams || null,
      display: doctorReport?.display || null,
      probes: doctorReport?.probes || [],
      mcp: mcpBridge?.superPilotStatus?.() || null,
      lastError,
    };
  };

  const syncMcp = async ({ disabled = false, refresh = true, respectExistingDisabled = false } = {}) => {
    const bin = discoverBinary();
    if (!bin.found || !bin.binaryPath || !mcpBridge?.syncSuperPilot) {
      return { ok: false, conflict: false, changed: false };
    }
    const { socketPath } = resolveEndpoint();
    return mcpBridge.syncSuperPilot({
      binaryPath: bin.binaryPath,
      embedded: isEmbeddedMode(),
      socketPath,
      rpcToken,
      resourcesPath,
      disabled,
      refresh,
      respectExistingDisabled,
    });
  };

  const removeMcp = async ({ refresh = true } = {}) => {
    if (!mcpBridge?.removeSuperPilot) return { ok: true, removed: false, conflict: false };
    return mcpBridge.removeSuperPilot({ refresh });
  };

  return {
    discoverBinary,
    getStatus,
    runDoctor,
    startDaemon,
    stopDaemon,
    restartDaemon,
    setMode: (mode) => rpcCall('pilot.set_mode', { mode }),
    execute: (params = {}) => {
      const normalized = { ...params };
      if (normalized.delegate_workspace && normalized.instruction && !Array.isArray(normalized.commands)) {
        normalized.commands = [`delegate_workspace ${JSON.stringify(String(normalized.instruction))}`];
      } else if (normalized.instruction && !normalized.utterance) {
        normalized.utterance = String(normalized.instruction);
      }
      return rpcCall('pilot.execute', normalized);
    },
    captureFrame: (params = {}) => rpcCall('pilot.capture_frame', params),
    drawHud: (params = {}) => rpcCall('pilot.hud_draw', {
      ...params,
      ...(params.action && !params.op ? { op: params.action } : {}),
    }),
    setScreenWatch: (enable) => rpcCall('pilot.watch_control', { enable: Boolean(enable) }),
    setMicrophone: (enable) => rpcCall('pilot.mic_control', { enable: Boolean(enable) }),
    approve: (ticketId) => rpcCall('pilot.approve', { ticket_id: ticketId }),
    emergencyStop: () => rpcCall('pilot.stop'),
    syncMcp,
    removeMcp,
  };
};
