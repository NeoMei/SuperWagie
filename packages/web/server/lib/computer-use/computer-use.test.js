import { EventEmitter, once } from 'node:events';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { createComputerUseRuntime } from './index.js';
import {
  cleanSenseVoiceTranscript,
  computeBigramContainment,
  evaluateLocalAsrConfidence,
  extractContextualForegroundIntent,
  extractJsonFromText,
  extractPointingTargetProbe,
  findDeterministicAxTarget,
  findDeterministicOcrTarget,
  formatAxElementsTable,
  hasComputerDirectedSignal,
  isCompoundOrReasoningGoal,
  isNoiseOrBackchannelUtterance,
  isUnrequestedDestructiveAction,
  readNormalizedPoint,
  resolvePointWithAxSnap,
  resolveSpokenUrlTarget,
  translateGuiPlusToolCall,
} from './superpilot-runtime.js';
import {
  BROWSERSKILL_GUEST_ID,
  BROWSERSKILL_MCP_NAME,
  CUA_GUEST_ID,
  CUA_MCP_NAME,
  SUPERPILOT_GUEST_ID,
  SUPERPILOT_MCP_NAME,
  syncComputerUseCliShims,
} from './paths.js';

const tempRoots = [];
const makeTempRoot = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-computer-use-test-'));
  tempRoots.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const makeFakeExecutable = (filePath, content = '#!/bin/sh\nexit 0\n') => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o755);
  }
  return filePath;
};

const makeMcpStore = () => {
  const entries = new Map();
  const refreshes = [];
  return {
    entries,
    refreshes,
    getMcpConfig: (name) => entries.get(name) ?? null,
    createMcpConfig: (name, entry) => entries.set(name, entry),
    updateMcpConfig: (name, entry) => entries.set(name, entry),
    deleteMcpConfig: (name) => entries.delete(name),
    refreshOpenCodeAfterConfigChange: async (reason) => {
      refreshes.push(reason);
      return { external: false };
    },
  };
};

describe('computer-use runtime manager and MCP bridge', () => {
  it('auto-initializes bundled Cua (embedded macOS) and BrowserSkill, syncs MCP, and cleans up on deactivation', async () => {
    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const profileDir = path.join(root, 'profile');
    const cuaBundledDir = path.join(root, 'resources', 'cua-driver');
    const bskBundledDir = path.join(root, 'resources', 'browserskill');

    const cuaBin = makeFakeExecutable(path.join(cuaBundledDir, process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'));
    fs.writeFileSync(path.join(cuaBundledDir, 'manifest.json'), JSON.stringify({ version: '0.73.7' }));
    const bskBin = makeFakeExecutable(path.join(bskBundledDir, process.platform === 'win32' ? 'bsk.exe' : 'bsk'));
    fs.writeFileSync(path.join(bskBundledDir, 'manifest.json'), JSON.stringify({ version: '0.6.0' }));

    let cuaPid = null;
    let bskRunning = false;
    let cuaSpawns = 0;
    const spawnedChildren = [];
    let accessibilityState = 'denied';
    let screenState = 'denied';

    const fakeSpawn = (cmd, args) => {
      const child = new EventEmitter();
      child.pid = 41000 + spawnedChildren.length;
      child.exitCode = null;
      child.stderr = new EventEmitter();
      child.kill = () => {
        child.exitCode = 0;
        if (cmd === cuaBin && cuaPid === child.pid) cuaPid = null;
        if (cmd === bskBin) bskRunning = false;
      };
      if (cmd === cuaBin && args[0] === 'serve') {
        cuaSpawns += 1;
        cuaPid = child.pid;
      }
      if (cmd === bskBin && args[0] === 'daemon' && args[1] === 'start') {
        bskRunning = true;
      }
      spawnedChildren.push({ cmd, args, child });
      return child;
    };

    const fakeExecFile = async (cmd, args) => {
      if (cmd === cuaBin && args[0] === 'status') {
        return { stdout: cuaPid ? JSON.stringify({ running: true, pid: cuaPid }) : 'not running', stderr: '' };
      }
      if (cmd === cuaBin && args[0] === 'stop') {
        cuaPid = null;
        return { stdout: 'stopped', stderr: '' };
      }
      if (cmd === cuaBin && args[0] === 'doctor') {
        return { stdout: JSON.stringify({ ok: true, build: { version: '0.73.7' }, probes: [{ label: 'telemetry', status: 'ok', message: 'disabled' }] }), stderr: '' };
      }
      if (cmd === bskBin && args[0] === 'status') {
        if (!bskRunning) throw new Error('not running');
        return {
          stdout: JSON.stringify({
            pid: spawnedChildren.find(({ cmd }) => cmd === bskBin).child.pid,
            daemon_version: '0.6.0',
            protocol_version: '2.0',
            ws_port: 52800,
            uptime_secs: 12,
            local_auth: { mode: 'warn', paired_devices: 0 },
            browsers: [{ id: 'chrome-1', name: 'Chrome', version: '136.0' }],
            sessions: [],
            version_skew_browsers: [],
          }),
          stderr: '',
        };
      }
      if (cmd === bskBin && args[0] === 'daemon' && args[1] === 'start') {
        bskRunning = true;
        return { stdout: '', stderr: '' };
      }
      if (cmd === bskBin && args[0] === 'daemon' && args[1] === 'stop') {
        bskRunning = false;
        return { stdout: '', stderr: '' };
      }
      if (cmd === bskBin && args[0] === 'daemon' && args[1] === 'pair') {
        return { stdout: 'bsk://pair?token=secret-one-time-token\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const mcp = makeMcpStore();
    const runtime = createComputerUseRuntime({
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        HOME: profileDir,
        OPENCHAMBER_RUNTIME: 'desktop',
        OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR: cuaBundledDir,
        OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: bskBundledDir,
      },
      desktopPermissions: {
        getStatus: () => ({
          supported: true,
          platform: 'darwin',
          bundleId: 'com.quukk.superwagie',
          accessibility: accessibilityState,
          screenRecording: screenState,
        }),
        requestAccessibility: async () => {
          accessibilityState = 'granted';
        },
        requestScreenRecording: async () => {
          screenState = 'granted';
        },
      },
      ...mcp,
      cuaOverrides: { spawnImpl: fakeSpawn, execFileImpl: fakeExecFile },
      browserSkillOverrides: { spawnImpl: fakeSpawn, execFileImpl: fakeExecFile },
    });

    await runtime.initializeAtStartup();

    expect(cuaSpawns).toBe(1);
    // The two daemons start concurrently. Either can spawn first.
    const driver = spawnedChildren.find(({ cmd }) => cmd === cuaBin);
    expect(driver?.args).toContain('--embedded');
    expect(driver?.args).toContain('--no-overlay');
    expect(driver?.args).toContain('com.quukk.superwagie');
    expect(mcp.entries.get(CUA_MCP_NAME)?.command).toContain('--embedded');
    expect(mcp.entries.get(CUA_MCP_NAME)?.environment?.CUA_DRIVER_RS_TELEMETRY_ENABLED).toBe('0');
    expect(mcp.entries.get(BROWSERSKILL_MCP_NAME)?.environment?.BSK_HOME).toBe(path.join(profileDir, '.bsk'));
    // Startup initialization pre-populates MCP config before OpenCode launches without triggering extra restarts.
    expect(mcp.refreshes).toEqual([]);

    const cuaBeforeGrant = await runtime.handleGuestRequest({
      guest: { id: CUA_GUEST_ID },
      method: 'GET',
      path: '/api/cua/status',
    });
    expect(JSON.parse(cuaBeforeGrant.body).readiness).toBe('permissions_required');

    await runtime.handleGuestRequest({
      guest: { id: CUA_GUEST_ID },
      method: 'POST',
      path: '/api/cua/permissions/request',
      body: JSON.stringify({ kind: 'accessibility' }),
    });
    const afterBothGrants = await runtime.handleGuestRequest({
      guest: { id: CUA_GUEST_ID },
      method: 'POST',
      path: '/api/cua/permissions/request',
      body: JSON.stringify({ kind: 'screenRecording' }),
    });
    // Granting permissions restarts the running embedded daemon so macOS refreshes TCC cache.
    expect(cuaSpawns).toBe(3);
    expect(JSON.parse(afterBothGrants.body).readiness).toBe('ready');

    const bskStatus = await runtime.handleGuestRequest({
      guest: { id: BROWSERSKILL_GUEST_ID },
      method: 'GET',
      path: '/api/browserskill/status',
    });
    expect(JSON.parse(bskStatus.body).readiness).toBe('ready');
    expect(JSON.parse(bskStatus.body).browsers).toHaveLength(1);

    const pairRes = await runtime.handleGuestRequest({
      guest: { id: BROWSERSKILL_GUEST_ID },
      method: 'POST',
      path: '/api/browserskill/pair',
    });
    expect(JSON.parse(pairRes.body).link).toContain('bsk://pair');

    await runtime.handleGuestDeactivated({ guestId: CUA_GUEST_ID });
    await runtime.handleGuestDeactivated({ guestId: BROWSERSKILL_GUEST_ID });
    expect(mcp.entries.has(CUA_MCP_NAME)).toBe(false);
    expect(mcp.entries.has(BROWSERSKILL_MCP_NAME)).toBe(false);
    expect(cuaPid).toBeNull();
    expect(bskRunning).toBe(false);
  });

  it('preserves unrelated user-configured MCP entries with conflict reporting and refuses enterprise mode mutations', async () => {
    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const bskDir = path.join(root, 'bsk');
    makeFakeExecutable(path.join(bskDir, process.platform === 'win32' ? 'bsk.exe' : 'bsk'));

    const mcp = makeMcpStore();
    const customEntry = { type: 'local', command: ['/custom/my-browser-mcp'] };
    mcp.entries.set(BROWSERSKILL_MCP_NAME, customEntry);

    const runtime = createComputerUseRuntime({
      openchamberDataDir: dataDir,
      env: {
        HOME: root,
        OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: bskDir,
      },
      ...mcp,
      browserSkillOverrides: {
        execFileImpl: async () => ({ stdout: '{"pid":101,"ws_port":52800,"browsers":[]}', stderr: '' }),
      },
    });

    const conflictRes = await runtime.handleGuestRequest({
      guest: { id: BROWSERSKILL_GUEST_ID },
      method: 'POST',
      path: '/api/browserskill/mcp-sync',
      body: JSON.stringify({ enabled: true }),
    });
    expect(conflictRes.status).toBe(409);
    expect(mcp.entries.get(BROWSERSKILL_MCP_NAME)).toEqual(customEntry);

    const enterpriseRuntime = createComputerUseRuntime({
      openchamberDataDir: dataDir,
      env: {
        HOME: root,
        OPENCHAMBER_ENTERPRISE_MODE: 'true',
        OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: bskDir,
      },
      ...mcp,
    });
    await expect(enterpriseRuntime.browserskill.startDaemon()).rejects.toThrow(/ENTERPRISE_MODE/);
    await expect(enterpriseRuntime.cua.installBinary()).rejects.toThrow(/ENTERPRISE_MODE/);
    await expect(enterpriseRuntime.superpilot.startDaemon()).rejects.toThrow(/ENTERPRISE_MODE/);
  });

  it('keeps SuperPilot stopped on a standalone server even with desktop runtime flags', async () => {
    const root = makeTempRoot();
    const runtime = createComputerUseRuntime({
      openchamberDataDir: root,
      env: { HOME: root, OPENCHAMBER_RUNTIME: 'desktop', PATH: '' },
      ...makeMcpStore(),
    });
    let starts = 0;
    runtime.superpilot.discoverBinary = () => ({ found: true });
    runtime.superpilot.startDaemon = async () => { starts += 1; };
    try {
      await runtime.startDaemonsAtStartup();
      expect(starts).toBe(0);
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('spawns bundled SuperPilot daemon on macOS arm64, syncs MCP, injects UniHub binding, and routes live guest API requests', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();
    const delegatedInstructions = [];
    const visibilityRequests = [];

    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        VITEST: '',
        NODE_ENV: 'production',
        SUPERPILOT_HUD_DISABLED: '0',
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        // Exercise production host logic while keeping the native HUD off the test desktop.
        spawnImpl: (cmd, args, options) => spawn(cmd, args, {
          ...options, env: { ...options.env, SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1' },
        }),
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const request = JSON.parse(line);
            if (request.method === 'pilot.mascot_control') visibilityRequests.push(request.params.visible);
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: 'uh-test-superwagie-key',
          fastModel: 'deepseek-v4.1-flash',
          verifyModel: 'deepseek-v4.1-flash',
          asrModel: 'qwen3-asr-flash',
        }),
        onWorkspaceDelegated: (instruction) => delegatedInstructions.push(instruction),
      },
    });

    try {
      await runtime.initializeAtStartup();
      expect(mcp.entries.has(SUPERPILOT_MCP_NAME)).toBe(true);
      expect(mcp.entries.get(SUPERPILOT_MCP_NAME)?.command).toContain('mcp');
      expect(mcp.entries.get(SUPERPILOT_MCP_NAME)?.environment?.SUPERPILOT_EMBEDDED).toBe('1');
      expect(mcp.entries.get(SUPERPILOT_MCP_NAME)?.environment?.SUPERPILOT_HOST_BUNDLE_ID).toBe('com.quukk.superwagie');

      const statusRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'GET',
        path: '/api/superpilot/status',
      });
      expect(statusRes.status).toBe(200);
      const statusBody = JSON.parse(statusRes.body);
      expect(statusBody.running).toBe(true);
      expect(statusBody.mascotVisible).toBe(false);
      expect(visibilityRequests).toEqual([]);
      for (const visible of [true, false]) {
        await runtime.handleGuestRequest({
          guest: { id: SUPERPILOT_GUEST_ID },
          method: 'POST',
          path: '/api/superpilot/mascot',
          body: JSON.stringify({ visible }),
        });
      }
      expect(visibilityRequests).toEqual([true, false]);
      expect(statusBody.embedded).toBe(true);
      expect(statusBody.unihubConfigured).toBe(true);
      expect(statusBody.autoHideOnStart).toBe(false);
      expect(JSON.stringify(statusBody)).not.toContain('uh-test-superwagie-key');

      const modeRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/mode',
        body: JSON.stringify({ mode: 'dry_run' }),
      });
      expect(JSON.parse(modeRes.body).mode).toBe('dry_run');

      const execRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/execute',
        body: JSON.stringify({
          instruction: '帮我整理当前仓库里的 Git 分支并跑单测',
          delegate_workspace: true,
        }),
      });
      expect(execRes.status).toBe(200);
      expect(delegatedInstructions).toEqual(['帮我整理当前仓库里的 Git 分支并跑单测']);

      const hudRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/hud',
        body: JSON.stringify({
          action: 'circle',
          x: 360,
          y: 260,
          radius: 36,
          label: 'SuperWagie E2E',
          ttl_ms: 400,
        }),
      });
      expect(hudRes.status).toBe(200);
      expect(JSON.parse(hudRes.body).ok).toBe(true);

      await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/hud',
        body: JSON.stringify({ action: 'clear' }),
      });

      const captureRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/capture',
        body: JSON.stringify({ force: true, include_jpeg_b64: true }),
      });
      expect(captureRes.status).toBe(200);
      const captureBody = JSON.parse(captureRes.body);
      expect(captureBody.ok).toBe(true);
      expect(captureBody.outcome?.accepted_by_gate).toBe(true);
      expect(captureBody.outcome?.stored?.byte_len).toBeGreaterThan(1000);

      await runtime.handleGuestDeactivated({ guestId: SUPERPILOT_GUEST_ID });
      expect(mcp.entries.has(SUPERPILOT_MCP_NAME)).toBe(false);
      const afterStop = await runtime.superpilot.getStatus();
      expect(afterStop.running).toBe(false);
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  if (process.platform !== 'win32') {
    it('writes CLI shims that inject --socket only on daemon commands and forward non-socket commands untouched', () => {
      const root = makeTempRoot();
      const fakeBinDir = path.join(root, 'real-bin');
      const fakeCua = makeFakeExecutable(
        path.join(fakeBinDir, 'cua-driver'),
        `#!/usr/bin/env node\nconsole.log(JSON.stringify({ args: process.argv.slice(2), telemetry: process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED, embedded: process.env.CUA_DRIVER_EMBEDDED }));\n`,
      );
      const shimDir = syncComputerUseCliShims({
        openchamberDataDir: path.join(root, 'data'),
        cua: {
          binaryPath: fakeCua,
          socketPath: '/tmp/sw-cua-test.sock',
          cuaHome: path.join(root, '.cua-driver'),
          embedded: true,
        },
      });

      const shimCua = path.join(shimDir, 'cua-driver');
      const describeRun = spawnSync(shimCua, ['describe', 'list_windows'], { encoding: 'utf8' });
      expect(describeRun.status).toBe(0);
      expect(JSON.parse(describeRun.stdout.trim())).toEqual({
        args: ['describe', 'list_windows'],
        telemetry: '0',
        embedded: '1',
      });

      const toolCallRun = spawnSync(shimCua, ['list_windows'], { encoding: 'utf8' });
      expect(toolCallRun.status).toBe(0);
      expect(JSON.parse(toolCallRun.stdout.trim())).toEqual({
        args: ['list_windows', '--socket', '/tmp/sw-cua-test.sock'],
        telemetry: '0',
        embedded: '1',
      });
    });
  }

  it('encodes Windows .cmd CLI shim config via Base64 without cmd.exe quote escaping bugs', () => {
    const root = makeTempRoot();
    const winBinaryPath = 'C:\\Program Files\\SuperWagie\\resources\\cua-driver\\cua-driver.exe';
    const winSocketPath = '\\\\.\\pipe\\superwagie-cua-driver-1a2b3c4d5e6f';
    const winBskBinaryPath = 'C:\\Program Files\\SuperWagie\\resources\\browserskill\\bsk.exe';
    const shimDir = syncComputerUseCliShims({
      openchamberDataDir: path.join(root, 'win-data'),
      platform: 'win32',
      cua: {
        binaryPath: winBinaryPath,
        socketPath: winSocketPath,
        cuaHome: 'C:\\Users\\Demo User\\.cua-driver',
        embedded: false,
      },
      browserskill: {
        binaryPath: winBskBinaryPath,
        bskHome: 'C:\\Users\\Demo User\\.bsk',
      },
    });

    const cuaCmd = fs.readFileSync(path.join(shimDir, 'cua-driver.cmd'), 'utf8');
    const cuaMatch = /^set "SUPERWAGIE_CUA_SHIM_CONFIG_B64=([A-Za-z0-9+/=]+)"\r?$/m.exec(cuaCmd);
    expect(cuaMatch).not.toBeNull();
    const decodedCua = JSON.parse(Buffer.from(cuaMatch[1], 'base64').toString('utf8'));
    expect(decodedCua.binaryPath).toBe(winBinaryPath);
    expect(decodedCua.socketPath).toBe(winSocketPath);

    const bskCmd = fs.readFileSync(path.join(shimDir, 'bsk.cmd'), 'utf8');
    const bskMatch = /^set "SUPERWAGIE_BSK_SHIM_CONFIG_B64=([A-Za-z0-9+/=]+)"\r?$/m.exec(bskCmd);
    expect(bskMatch).not.toBeNull();
    const decodedBsk = JSON.parse(Buffer.from(bskMatch[1], 'base64').toString('utf8'));
    expect(decodedBsk.binaryPath).toBe(winBskBinaryPath);
  });

  it('skips stopping an unowned Cua daemon on runtime shutdown and isolates socket paths by dataDir', async () => {
    const root = makeTempRoot();
    const dataDirA = path.join(root, 'data-a');
    const dataDirB = path.join(root, 'data-b');
    const cuaDir = path.join(root, 'cua');
    const cuaBin = makeFakeExecutable(path.join(cuaDir, 'cua-driver'));

    let stopCalls = 0;
    const mcp = makeMcpStore();
    const runtimeA = createComputerUseRuntime({
      openchamberDataDir: dataDirA,
      platform: 'linux',
      env: { HOME: root, OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR: cuaDir },
      ...mcp,
      cuaOverrides: {
        execFileImpl: async (_cmd, args) => {
          if (args[0] === 'stop') stopCalls += 1;
          return { stdout: '{"running":true,"pid":777}', stderr: '' };
        },
      },
    });
    const runtimeB = createComputerUseRuntime({
      openchamberDataDir: dataDirB,
      platform: 'linux',
      env: { HOME: root, OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR: cuaDir },
      ...mcp,
      cuaOverrides: {
        execFileImpl: async () => ({ stdout: '{"running":true,"pid":888}', stderr: '' }),
      },
    });

    expect(runtimeA.cua.getShimSpec()?.binaryPath).toBe(cuaBin);
    expect(runtimeA.cua.getShimSpec()?.socketPath).not.toBe(runtimeB.cua.getShimSpec()?.socketPath);

    // runtimeA never spawned a daemon child, so shutdown must not issue `cua-driver stop`.
    await runtimeA.stop();
    expect(stopCalls).toBe(0);
  });

  it('prepares MCP entries and CLI shims before OpenCode start with zero subprocesses and spawns BrowserSkill in foreground mode', async () => {
    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const cuaDir = path.join(root, 'cua');
    const bskDir = path.join(root, 'bsk');
    const cuaBin = makeFakeExecutable(path.join(cuaDir, 'cua-driver.exe'));
    const bskBin = makeFakeExecutable(path.join(bskDir, 'bsk.exe'));

    const spawns = [];
    const execCalls = [];
    let bskUp = false;
    const mcp = makeMcpStore();
    const runtime = createComputerUseRuntime({
      openchamberDataDir: dataDir,
      platform: 'win32',
      arch: 'x64',
      env: {
        USERPROFILE: root,
        OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR: cuaDir,
        OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: bskDir,
      },
      ...mcp,
      cuaOverrides: {
        spawnImpl: (cmd, args) => {
          spawns.push({ cmd, args });
          const child = new EventEmitter();
          child.pid = 7001;
          child.exitCode = null;
          child.stderr = new EventEmitter();
          child.kill = () => { child.exitCode = 0; };
          return child;
        },
        execFileImpl: async (cmd, args) => {
          execCalls.push({ cmd, args });
          return { stdout: '{"running":true,"pid":7001}', stderr: '' };
        },
      },
      browserSkillOverrides: {
        spawnImpl: (cmd, args) => {
          spawns.push({ cmd, args });
          bskUp = true;
          const child = new EventEmitter();
          child.pid = 7002;
          child.exitCode = null;
          child.stderr = new EventEmitter();
          child.kill = () => { child.exitCode = 0; bskUp = false; };
          return child;
        },
        execFileImpl: async (cmd, args) => {
          execCalls.push({ cmd, args });
          if (args[0] === 'status' && bskUp) {
            return { stdout: '{"pid":7002,"ws_port":52800,"browsers":[]}', stderr: '' };
          }
          throw new Error('unexpected detached daemon start or unready status');
        },
      },
    });

    await runtime.prepareBeforeOpenCodeStart();
    expect(mcp.entries.has(CUA_MCP_NAME)).toBe(true);
    expect(mcp.entries.has(BROWSERSKILL_MCP_NAME)).toBe(true);
    expect(spawns).toHaveLength(0);
    expect(execCalls).toHaveLength(0);

    await runtime.startDaemonsAtStartup();
    expect(spawns).toHaveLength(2);
    expect(spawns).toEqual(expect.arrayContaining([
      expect.objectContaining({ cmd: cuaBin }),
      expect.objectContaining({ cmd: bskBin, args: expect.arrayContaining(['daemon', 'start', '--foreground']) }),
    ]));
    // Must never invoke detached `execFile('bsk.exe', ['daemon', 'start', ...])`, which hangs on Windows pipe inheritance.
    expect(execCalls.some((entry) => entry.cmd === bskBin && entry.args[0] === 'daemon')).toBe(false);
    await runtime.stop();
  });
});

describe('computer-use config ownership', () => {
  it('preserves same-command lookalikes and keeps custom values out of status', async () => {
    const mcp = makeMcpStore();
    const cua = { type: 'local', command: ['/custom/cua-driver', 'mcp'], environment: { CUA_DRIVER_RS_TELEMETRY_ENABLED: '0', CUSTOM: 'user-value' } };
    const bsk = { type: 'local', command: ['/custom/bsk', 'mcp'], environment: { BSK_HOME: '/user-value' } };
    mcp.entries.set(CUA_MCP_NAME, cua);
    mcp.entries.set(BROWSERSKILL_MCP_NAME, bsk);
    const { mcpBridge: bridge } = createComputerUseRuntime({ openchamberDataDir: makeTempRoot(), ...mcp });
    for (const result of [
      await bridge.syncCua({ binaryPath: '/bundled/cua-driver' }),
      await bridge.syncBrowserSkill({ binaryPath: '/bundled/bsk', bskHome: '/profile' }),
      await bridge.removeCua(),
      await bridge.removeBrowserSkill(),
    ]) {
      expect(result).toMatchObject({ ok: false, conflict: true, status: { owned: false, command: null, environment: null } });
      expect(JSON.stringify(result)).not.toContain('user-value');
    }
    expect(mcp.entries.get(CUA_MCP_NAME)).toBe(cua);
    expect(mcp.entries.get(BROWSERSKILL_MCP_NAME)).toBe(bsk);
    expect(mcp.refreshes).toEqual([]);
  });

  it('remembers exact writes after restart and refuses to adopt edited, transferred or unreceipted entries', async () => {
    const root = makeTempRoot();
    const mcp = makeMcpStore();
    const open = (dir = root) => createComputerUseRuntime({ openchamberDataDir: root, opencodeConfigDir: dir, ...mcp }).mcpBridge;
    const args = { binaryPath: '/bundled/bsk', bskHome: '/profile' };
    await open().syncBrowserSkill({ ...args, disabled: true });
    expect(open().browserSkillStatus()).toMatchObject({ owned: true, disabled: true });
    expect(open('/elsewhere').browserSkillStatus().conflict).toBe(true);
    expect((await open().syncBrowserSkill({ ...args, respectExistingDisabled: true })).changed).toBe(false);
    expect((await open().syncBrowserSkill({ ...args, binaryPath: '/upgrade/bsk', respectExistingDisabled: true })).status.disabled).toBe(true);
    expect((await open().syncBrowserSkill(args)).status.enabled).toBe(true);
    const entry = mcp.entries.get(BROWSERSKILL_MCP_NAME);
    for (const edit of [{ cwd: '/custom' }, { sourcePath: '/new' }, { timeout: { execution: 1 } }, { environment: { ...entry.environment, CUSTOM: 'user-value' } }]) {
      const edited = { ...entry, ...edit };
      mcp.entries.set(BROWSERSKILL_MCP_NAME, edited);
      expect((await open().syncBrowserSkill(args)).conflict).toBe(true);
      expect((await open().removeBrowserSkill()).conflict).toBe(true);
      expect(mcp.entries.get(BROWSERSKILL_MCP_NAME)).toBe(edited);
    }
    mcp.entries.set(BROWSERSKILL_MCP_NAME, entry);
    const receipt = path.join(root, 'computer-use', 'mcp', BROWSERSKILL_MCP_NAME + '.sha256');
    expect(fs.readFileSync(receipt, 'utf8')).toMatch(/^[a-f0-9]{64}$/);
    fs.writeFileSync(receipt, 'broken');
    expect((await open().removeBrowserSkill()).conflict).toBe(true);
    fs.rmSync(receipt);
    expect((await open().syncBrowserSkill(args)).conflict).toBe(true);
    expect(mcp.entries.get(BROWSERSKILL_MCP_NAME)).toBe(entry);
  });

  it('removes the disabled extension shim and keeps it absent after restart', async () => {
    const root = makeTempRoot();
    const dir = path.join(root, 'bundle');
    const exe = process.platform === 'win32' ? 'bsk.exe' : 'bsk';
    makeFakeExecutable(path.join(dir, exe));
    const mcp = makeMcpStore();
    const open = () => createComputerUseRuntime({ openchamberDataDir: root, env: { HOME: root, OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: dir, PATH: '' }, ...mcp });
    const runtime = open();
    const shim = path.join(root, 'run', 'computer-use-bin', 'bsk-shim.mjs');
    await runtime.prepareBeforeOpenCodeStart();
    expect(fs.existsSync(shim)).toBe(true);
    const store = path.join(root, 'extensions.json');
    fs.writeFileSync(store, JSON.stringify({ paths: [], disabledGuests: { [BROWSERSKILL_GUEST_ID]: true } }));
    await runtime.handleGuestDeactivated({ guestId: BROWSERSKILL_GUEST_ID });
    expect(fs.existsSync(shim)).toBe(false);
    await open().prepareBeforeOpenCodeStart();
    expect(fs.existsSync(shim)).toBe(false);
    expect(mcp.entries.has(BROWSERSKILL_MCP_NAME)).toBe(false);
    fs.writeFileSync(store, JSON.stringify({ paths: [] }));
    await open().prepareBeforeOpenCodeStart();
    expect(fs.existsSync(shim)).toBe(true);
  });

  it('filters always-on microphone noise, backchannel fillers, TTS self-echo, and WeChat phone chatter while allowing real Skydive voice commands', () => {
    // 1. Exact backchannels & punctuation noise observed in live 80-item test log
    for (const filler of [
      '',
      '。',
      '…',
      '嗯。',
      '嗯嗯嗯嗯嗯。',
      '哦。',
      '是真的呀。',
      '是这样的。',
      '对，对。',
      '随便吧。',
      '无所谓。',
      '不过，那个那个。',
      '那，逗死了。',
      '但他。',
      '那就。',
      '对，我也感觉是。',
    ]) {
      expect(isNoiseOrBackchannelUtterance(filler)).toBe(true);
    }

    // 2. Exact ambient third-party / WeChat call utterances from live test log must NOT pass computer-directed gate
    for (const ambient of [
      '你看了那个新疆人的那个视频了，对吧？',
      '就是纹身性质的。',
      '就是他，他批了那个第三档的东西，用不了。',
      '毕竟老大被抓了，是吧。',
      '不过，他们无所谓。',
      '那你做到这个层面，那个利润到这个层面。',
      '怎么可能他有钱了呀？就干这事呀。',
      '那个园子里。',
      '他们现在在那个。',
      '发给别人了，我嘞个去。',
      '我让他不要管。',
      '慢慢修吧。',
      '我就坐到牛马里了。',
      '对安卓手机的应用，然后后来就改，后来不改了。',
      '还有这个。',
      '今天做的这个语音助手也是个傻手机。',
    ]) {
      expect(hasComputerDirectedSignal(ambient, { hasFreshTarget: false })).toBe(false);
    }

    // 3. Real Skydive voice commands & questions MUST pass cleanly
    for (const cmd of [
      '停',
      '在屏幕上画个圆',
      '打开有道云笔记',
      '把这个应用放到前台',
      '把它调出来',
      '前台看不到',
      '新建一个普通笔记',
      '新建笔记了吗？',
      '有道云笔记左上角的搜索框在哪里？',
      '当前屏幕上有什么？',
      '向下滚动',
      '对比一下刚才和现在的画面',
      '小傻犇，今天天气怎么样',
    ]) {
      expect(isNoiseOrBackchannelUtterance(cmd)).toBe(false);
      expect(hasComputerDirectedSignal(cmd, { hasFreshTarget: false })).toBe(true);
    }
    expect(hasComputerDirectedSignal('点一下它，输入今日待办', { hasFreshTarget: true })).toBe(true);

    const active = { interrupting: true };
    for (const text of ['停止', '暂停', 'Stop', '请打开备忘录', '帮我找文件', '把它调出来',
      '在屏幕上画个圆', '有道云笔记左上角的搜索框在哪里？', '当前屏幕上有什么？', '打开浏览器', '错了，改成明天']) {
      expect(hasComputerDirectedSignal(text, active), text).toBe(true);
    }
    for (const text of ['客厅的屏幕比以前亮', '屏幕颜色很亮', '他昨天打开了浏览器', '今天外面下了一场雨']) {
      expect(hasComputerDirectedSignal(text, active), text).toBe(false);
    }
    expect(hasComputerDirectedSignal('屏幕颜色很亮')).toBe(true);
    expect(hasComputerDirectedSignal('今天下午三点开会', { ...active, dictationArmed: true })).toBe(true);

    // 3b. Contextual pronoun foregrounding ("把这个应用放到前台", "把它调出来") vs named foregrounding
    expect(extractContextualForegroundIntent('把这个应用放到前台。')).toEqual({
      kind: 'contextual',
      appName: '',
    });
    expect(extractContextualForegroundIntent('帮我把它调出来吧')).toEqual({
      kind: 'contextual',
      appName: '',
    });
    expect(extractContextualForegroundIntent('把刚才打开的软件切到前台')).toEqual({
      kind: 'contextual',
      appName: '',
    });
    expect(extractContextualForegroundIntent('前台看不到')).toEqual({
      kind: 'contextual',
      appName: '',
    });
    expect(extractContextualForegroundIntent('把有道云笔记放到前台')).toEqual({
      kind: 'named',
      appName: '有道云笔记',
    });

    // 3c. resolvePointWithAxSnap distance sanity guard rejects hallucinated far-away `ax_id` on Electron React popups
    const popupAxList = [
      { id: 3, role: 'AXButton', label: 'NeoMei VIP', cx: 284, cy: 169, w: 36, h: 36 },
      { id: 12, role: 'AXButton', label: '新建', cx: 1345, cy: 176, w: 28, h: 28 },
    ];
    // VLM visually located "普通笔记" at normalized [741, 313] -> (1067, 282) on 1440x900, but hallucinated ax_id=3 @(284,169):
    const rejectedHallucination = resolvePointWithAxSnap(
      { ax_id: 3, point: [741, 313] },
      popupAxList,
      1440,
      900,
    );
    expect(rejectedHallucination?.viaAx).toBe(false);
    expect(rejectedHallucination?.cx).toBe(1067);
    expect(rejectedHallucination?.cy).toBe(282);

    // Valid AX snap within <=95px tolerance still snaps to exact sub-pixel AX center @(1345, 176):
    const validSnap = resolvePointWithAxSnap(
      { ax_id: 12, point: [930, 198] },
      popupAxList,
      1440,
      900,
    );
    expect(validSnap?.viaAx).toBe(true);
    expect(validSnap?.cx).toBe(1345);
    expect(validSnap?.cy).toBe(176);

    // 4. TTS self-echo bigram containment detector catches partial speaker bleed
    expect(computeBigramContainment('给你画好发光圆环啦', '已经在屏幕上给你画好发光圆环啦')).toBeGreaterThan(0.8);
    expect(computeBigramContainment('打开有道云笔记', '已经在屏幕上给你画好发光圆环啦')).toBeLessThan(0.2);

    // 5. Qwen3-VL malformed coordinate tuple repair (`"nx":450,250`) + `[x,y]` point array + armed voice dictation
    const brokenVlm = '{"intent":"execute","done":false,"step_label":"点击编辑区","action":{"type":"click","nx":450,250},"reply":""}';
    const repaired = extractJsonFromText(brokenVlm);
    expect(repaired?.action).toMatchObject({ type: 'click', nx: 450, ny: 250 });
    expect(readNormalizedPoint(repaired?.action)).toEqual({ nx: 450, ny: 250 });
    expect(readNormalizedPoint({ point: [462, 318] })).toEqual({ nx: 462, ny: 318 });
    expect(hasComputerDirectedSignal('今天下午三点产品评审会', { dictationArmed: true })).toBe(true);
    expect(hasComputerDirectedSignal('在编辑区里面输入，今天下午三点开会。', { dictationArmed: false })).toBe(true);
    expect(hasComputerDirectedSignal('输入，第二句零延迟直输测试！', { dictationArmed: false })).toBe(true);
    expect(hasComputerDirectedSignal('怎么没输入呢？', { dictationArmed: false })).toBe(true);

    // 6. Zero-tolerance data-wipe guard: never allow unrequested Cmd+A / Backspace / Delete / clear-existing-note during "新建笔记" or typing!
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一个笔记',
        actType: 'press',
        keys: 'cmd+a',
        stepLabel: '全选旧笔记内容',
      }).blocked,
    ).toBe(true);
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一个笔记',
        actType: 'press',
        keys: 'backspace',
        stepLabel: '删除内容',
      }).blocked,
    ).toBe(true);
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一个笔记',
        actType: 'click',
        stepLabel: '清空当前笔记正文',
      }).blocked,
    ).toBe(true);
    // Clearing a search filter box ("清空搜索框") during "新建笔记" MUST remain allowed!
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一个笔记',
        actType: 'click',
        stepLabel: '点击搜索框清空×退出搜索',
      }).blocked,
    ).toBe(false);

    // 7. Native macOS Accessibility (AX) deterministic control matching & table formatting
    const mockAx = [
      { id: 1, role: 'AXStaticText', label: '编辑字段', value: '0', cx: 616, cy: 662, w: 19, h: 36 },
      { id: 2, role: 'AXButton', label: '删除', value: '', cx: 439, cy: 712, w: 48, h: 48 },
      { id: 6, role: 'AXButton', label: '7', value: '', cx: 439, cy: 766, w: 48, h: 48 },
      { id: 17, role: 'AXButton', label: '加', value: '', cx: 601, cy: 874, w: 48, h: 48 },
      { id: 21, role: 'AXButton', label: '等于', value: '', cx: 601, cy: 928, w: 48, h: 48 },
      { id: 22, role: 'AXSearchField', label: '搜索笔记', value: '', cx: 340, cy: 112, w: 220, h: 28 },
      { id: 23, role: 'AXTextArea', label: '文档正文', value: '', cx: 700, cy: 400, w: 500, h: 360 },
    ];
    expect(findDeterministicAxTarget(mockAx, '7')?.id).toBe(6);
    expect(findDeterministicAxTarget(mockAx, '加号')?.id).toBe(17);
    expect(findDeterministicAxTarget(mockAx, '等号')?.id).toBe(21);
    expect(findDeterministicAxTarget(mockAx, '搜索框')?.id).toBe(22);
    expect(findDeterministicAxTarget(mockAx, '编辑区')?.id).toBe(23);
    // Destructive button ("删除") must never be auto-selected by deterministic AX fast-lane
    expect(findDeterministicAxTarget(mockAx, '删除')).toBeNull();
    expect(formatAxElementsTable(mockAx, 3)).toContain('#6 [Button] "7" @(439,766 48x48)');

    // 7b. Spoken URL normalization ("www点baidu点com", "百度", bare domain) & Note Title/Body AX targeting
    expect(resolveSpokenUrlTarget('www点baidu点com并跳转')).toBe('https://www.baidu.com');
    expect(resolveSpokenUrlTarget('百度')).toBe('https://www.baidu.com');
    expect(resolveSpokenUrlTarget('example点com')).toBe('https://example.com');
    const youdaoEditorAx = [
      { id: 9, role: 'AXTextField', label: '搜索', value: '', cx: 461, cy: 133, x: 334, y: 118, w: 254, h: 30 },
      { id: 28, role: 'AXTextArea', label: '无标题笔记(1)', value: '无标题笔记(1)', cx: 1025, cy: 223, x: 700, y: 207, w: 650, h: 32 },
      { id: 29, role: 'AXStaticText', label: '直接输入正文，或输入“/”选择功能', value: '', cx: 806, cy: 274, x: 700, y: 266, w: 212, h: 17 },
    ];
    const titleHit = findDeterministicAxTarget(youdaoEditorAx, '笔记标题');
    expect(titleHit?.id).toBe(28);
    expect(titleHit?.replaceUntitled).toBe(true);
    const bodyHit = findDeterministicAxTarget(youdaoEditorAx, '笔记正文');
    expect(bodyHit?.cy).toBe(274);
  });

  it('routes VLM, ASR, and TTS strictly through UniHub in both Product Credits Wallet mode and Account Key mode', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();
    const proxyCalls = [];
    const mediaDispatches = [];

    // Valid minimal 48-byte PCM16 mono WAV header + 4 bytes audio so `isPcmWave` passes in `transcribeManagedAudio`
    const makeTinyPcmWav = () => {
      const buf = Buffer.alloc(48);
      buf.write('RIFF', 0, 'ascii');
      buf.writeUInt32LE(40, 4);
      buf.write('WAVE', 8, 'ascii');
      buf.write('fmt ', 12, 'ascii');
      buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20); // PCM = 1
      buf.writeUInt16LE(1, 22); // mono
      buf.writeUInt32LE(16000, 24);
      buf.writeUInt32LE(32000, 28);
      buf.writeUInt16LE(2, 32);
      buf.writeUInt16LE(16, 34); // 16-bit
      buf.write('data', 36, 'ascii');
      buf.writeUInt32LE(4, 40);
      return buf;
    };

    const fakeIdentity = { type: 'session', token: 'unihub-session-tok-1' };
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '0',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        // Exercise mocked synthesis while the actual daemon stays silent.
        spawnImpl: (cmd, args, options) => spawn(cmd, args, {
          ...options, env: { ...options.env, SUPERPILOT_TTS_DISABLED: '1' },
        }),
        isProductModelConfigured: () => true,
        resolvePlatformIdentity: () => fakeIdentity,
        getPlatformAccountRuntime: () => ({
          usesProductCreditWallet: async () => true,
          actor: () => ({ actingUserId: 'usr_1', billingAccountId: 'acct_unihub_1' }),
          proxyProductModel: async (identity, req) => {
            proxyCalls.push({ identity, ...req });
            const sse = [
              'data: {"choices":[{"delta":{"content":"{\\"intent\\":\\"answer\\",\\"done\\":true,"}}]}\n\n',
              'data: {"choices":[{"delta":{"content":"\\"action\\":{\\"type\\":\\"none\\"},\\"reply\\":\\"已走UniHub积分钱包视觉模型\\"}"}}]}\n\n',
              'data: [DONE]\n\n',
            ].join('');
            return new Response(sse, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        }),
        getPlatformModelRuntime: () => ({
          isMediaOperationConfigured: (model, op) => (
            (model === 'qwen3-tts-flash' && op === 'speech')
            || (model === 'qwen3-asr-flash' && op === 'transcription')
          ),
          admitMediaTask: async (_id, { model }) => ({ sessionID: `media_ses_${model.id}` }),
          mediaDispatch: async (call) => {
            mediaDispatches.push(call);
            if (call.operation === 'speech') {
              return { buffer: makeTinyPcmWav(), contentType: 'audio/wav' };
            }
            return { transcript: '打开计算器' };
          },
        }),
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: null,
          unihubMode: 'product_credits',
          fastModel: 'qwen3-vl-plus',
          verifyModel: 'qwen3-vl-plus',
          asrModel: 'qwen3-asr-flash',
          ttsModel: 'qwen3-tts-flash',
          sttBinding: { protocol: 'managed-media', model: 'qwen3-asr-flash' },
          ttsBinding: { protocol: 'managed-media', model: 'qwen3-tts-flash', parameters: { voice: 'Cherry' } },
        }),
      },
    });

    try {
      await runtime.initializeAtStartup();

      // 1. Guest HTTP request captures authenticated UniHub platform identity & exposes all 3 UniHub models + Local-First routing telemetry
      const statusRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'GET',
        path: '/api/superpilot/status',
        req: { headers: {} },
        res: {},
      });
      const st = JSON.parse(statusRes.body);
      expect(st.unihubConfigured).toBe(true);
      expect(st.unihubMode).toBe('product_credits');
      expect(st.fastModel).toBe('qwen3-vl-plus');
      expect(st.asrModel).toBe('qwen3-asr-flash');
      expect(st.ttsModel).toBe('qwen3-tts-flash');
      expect(st.routingPolicy).toBe('local_first');
      expect(st.localEngines?.visionAneReady).toBe(true);
      if (fs.existsSync('/Applications/犇马.app/Contents/Resources/app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib')) {
        expect(st.localEngines?.sherpaDylibFound).toBe(true);
      }

      const policyCloudRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/routing-policy',
        body: JSON.stringify({ policy: 'cloud_only' }),
        req: { headers: {} },
        res: {},
      });
      expect(JSON.parse(policyCloudRes.body).routingPolicy).toBe('cloud_only');

      const policyLocalRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/routing-policy',
        body: JSON.stringify({ policy: 'local_first' }),
        req: { headers: {} },
        res: {},
      });
      expect(JSON.parse(policyLocalRes.body).routingPolicy).toBe('local_first');

      // 2. TTS route dispatches through UniHub `platformModelRuntime.mediaDispatch` (`qwen3-tts-flash`) when local Kokoro isn't installed yet
      const ttsRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/tts',
        body: JSON.stringify({ enable: true, text: '你好，已接入犇马 UniHub 语音合成' }),
        req: { headers: {} },
        res: {},
      });
      expect(ttsRes.status).toBe(200);
      expect(mediaDispatches).toHaveLength(1);
      expect(mediaDispatches[0].operation).toBe('speech');
      expect(mediaDispatches[0].model).toBe('qwen3-tts-flash');

      // 3. Multimodal Vision route dispatches through UniHub `proxyProductModel` (`qwen3-vl-plus`)
      const recRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/recognize',
        body: JSON.stringify({ prompt: '识别当前屏幕', recordInFeed: true }),
        req: { headers: {} },
        res: {},
      });
      expect(recRes.status).toBe(200);
      if (proxyCalls.length > 0) {
        expect(proxyCalls[0].accountId).toBe('acct_unihub_1');
        expect(proxyCalls[0].model).toBe('qwen3-vl-plus');
        expect(proxyCalls[0].operation).toBe('chat');
      }
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('evaluates Plan 1 Local-First ASR confidence & Apple Vision ANE OCR deterministic matching with automatic UniHub escalation', () => {
    // 1. SenseVoice tag stripping & non-speech acoustic event filtering (0 UniHub credits consumed)
    expect(cleanSenseVoiceTranscript('<|zh|><|Cough|><|NOSPEECH|>')).toEqual({
      text: '',
      isNonSpeechEvent: true,
    });
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|Noise|><|NOSPEECH|>',
        snrDb: 16,
        durationMs: 900,
      }).decision,
    ).toBe('drop_local');
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|>嗯，对呀。',
        snrDb: 15,
        durationMs: 1100,
      }).decision,
    ).toBe('drop_local');
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|>你看了那个视频了吧',
        snrDb: 15.5,
        durationMs: 1800,
        hasFreshTarget: false,
      }).decision,
    ).toBe('drop_local');

    // 2. High-confidence local command accepted in ~25ms with 0 UniHub calls
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|><|Speech|>打开计算器',
        snrDb: 16.2,
        durationMs: 1450,
      }),
    ).toEqual({
      decision: 'accept_local',
      text: '打开计算器',
      reason: 'high_confidence_command',
    });

    // 2b. Unscripted non-gossip utterance at high SNR is accepted for VLM Brain semantic intent evaluation instead of dropped
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|>调小一点屏幕字号',
        snrDb: 15.8,
        durationMs: 1500,
      }).decision,
    ).toBe('accept_local');

    // 2c. Compound / multi-step / cross-app / reasoning goals bypass single-step regex fast-lanes for VLM Planner Brain
    expect(isCompoundOrReasoningGoal('打开有道云笔记')).toBe(false);
    expect(isCompoundOrReasoningGoal('在屏幕上画个圆')).toBe(false);
    expect(isCompoundOrReasoningGoal('保存笔记')).toBe(false);
    expect(isCompoundOrReasoningGoal('帮我打开计算器，算一下 358 乘以 24 等于多少，把结果告诉我')).toBe(true);
    expect(
      isCompoundOrReasoningGoal(
        '先去浏览器打开网址 example.com 看看页面大标题写了什么，然后打开有道云笔记新建一篇笔记，把刚才看到的英文标题写成笔记标题，最后保存',
      ),
    ).toBe(true);
    expect(isCompoundOrReasoningGoal('在有道云笔记里新建一篇笔记，标题写周日计划，正文写三条待办并保存')).toBe(true);

    // 3. Low SNR (<10.8 dB), garbled tokens, empty local decode, or long dictation (>9.5s) escalate same WAV to UniHub `qwen3-asr-flash`
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|>打开计算器',
        snrDb: 9.2,
        durationMs: 1400,
      }).decision,
    ).toBe('escalate_unihub');
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|>帮我写一段很长的项目复盘总结',
        snrDb: 18.0,
        durationMs: 11_800,
      }).decision,
    ).toBe('escalate_unihub');
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '打开\uFFFD\uFFFD笔记',
        snrDb: 16.0,
        durationMs: 1500,
      }).decision,
    ).toBe('escalate_unihub');

    // 4. Pointing target probe extraction & Apple Vision ANE OCR deterministic resolution vs ambiguity escalation
    expect(extractPointingTargetProbe('小傻犇，把“导出”按钮圈出来！')).toBe('导出');
    expect(extractPointingTargetProbe('新建笔记按钮在哪？')).toBe('新建笔记');

    const mockOcrUnique = [
      { id: 1, text: '文件  编辑  导出  帮助', confidence: 0.96, cx: 280, cy: 36, w: 220, h: 20, subbox: false },
      { id: 2, text: '导出', confidence: 0.96, cx: 312, cy: 36, w: 38, h: 20, subbox: true },
      { id: 3, text: '+ 新建笔记', confidence: 0.94, cx: 148, cy: 92, w: 96, h: 28, subbox: false },
      { id: 4, text: '删除', confidence: 0.98, cx: 520, cy: 92, w: 48, h: 28, subbox: false },
    ];
    // Prefers exact sub-phrase box (`subbox: true`) from `boundingBoxForRange:`
    const exportMatch = findDeterministicOcrTarget(mockOcrUnique, '导出');
    expect(exportMatch.ambiguous).toBe(false);
    expect(exportMatch.hit?.id).toBe(2);
    expect(exportMatch.hit?.cx).toBe(312);

    // Matches short UI button containment ("+ 新建笔记" for query "新建笔记")
    const newNoteMatch = findDeterministicOcrTarget(mockOcrUnique, '新建笔记');
    expect(newNoteMatch.ambiguous).toBe(false);
    expect(newNoteMatch.hit?.id).toBe(3);

    // Blocks destructive "删除" from deterministic fast-lane auto-click
    expect(findDeterministicOcrTarget(mockOcrUnique, '删除')).toEqual({ hit: null, ambiguous: false });

    // Escalates to UniHub `qwen3-vl-plus` when >= 2 duplicate OCR buttons exist at different coordinates!
    const mockOcrDuplicate = [
      { id: 10, text: '导出', confidence: 0.95, cx: 220, cy: 140, w: 44, h: 24, subbox: false },
      { id: 11, text: '导出', confidence: 0.93, cx: 780, cy: 520, w: 44, h: 24, subbox: false },
    ];
    const dupMatch = findDeterministicOcrTarget(mockOcrDuplicate, '导出');
    expect(dupMatch.hit).toBeNull();
    expect(dupMatch.ambiguous).toBe(true);
    expect(dupMatch.count).toBe(2);
  });

  it.each([
    [false, false, '停止', ''],
    [true, false, '停止', ''],
    [true, true, '停止', ''],
    [true, true, '停止屏幕。', '比以前亮'],
    [true, true, '停止屏幕。', '小傻犇'],
  ])('stops the running plan at live speech (local ASR %s, streamed %s, final %s, follow-up %s)', async (localReady, streamed, finalTranscript, followUp) => {
    const dir = fileURLToPath(new URL('../../../../electron/resources/superpilot', import.meta.url));
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(dir, 'superpilot'))) return;
    const root = makeTempRoot();
    const events = new EventEmitter();
    const stops = [];
    let committed = false;
    let tailReceived = false;
    const ambientPair = localReady && streamed && !followUp;
    const expectedEpoch = ambientPair ? 3 : localReady ? 2 : 1;
    let transcriptions = 0;
    let ambientReceived = 0;
    let partial = '';
    let currentEpoch = 1;
    let previewFrame = false;
    let hold = false;
    let released = false;
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin', arch: 'arm64',
      env: {
        ...process.env, HOME: root, OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1', SUPERPILOT_LOCAL_ASR_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method, params } = JSON.parse(line);
            if (previewFrame && method === 'pilot.audio_chunk') {
              const result = { vad: 'partial_speech', partial_transcript: '停止' };
              queueMicrotask(() => {
                currentEpoch = expectedEpoch;
                socket.emit('data', Buffer.from(JSON.stringify({ id, result }) + '\n'));
              });
              return true;
            }
            if (hold && method === 'pilot.status') {
              const result = {
                ok: true,
                local_engines: { sensevoice_ready: localReady },
                voice_telemetry: { speech_active: true, barge_in_epoch: currentEpoch, partial_transcript: partial },
              };
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({ id, result }) + '\n')));
              return true;
            }
            if (method === 'pilot.stop') {
              stops.push(params.speech_epoch);
              socket.once('data', (chunk) => events.emit('receipt', JSON.parse(chunk).result));
            }
            if (method === 'pilot.mic_control' || method === 'pilot.watch_control' || method === 'pilot.inspect_screen') {
              if (hold && method === 'pilot.inspect_screen') {
                socket.once('close', () => {
                  released = true;
                  events.emit('released');
                });
                events.emit('held');
              } else {
                queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({ id, result: {} }) + '\n')));
              }
              return true;
            }
            if (method === 'pilot.drain_utterances') {
              // Keep the real detector and RPCs. No model or microphone is required.
              const emit = socket.emit.bind(socket);
              let data = '';
              socket.emit = (name, ...inputs) => {
                if (name !== 'data') return emit(name, ...inputs);
                data += inputs[0].toString();
                if (!data.includes('\n')) return true;
                const reply = JSON.parse(data);
                if (!ambientPair) {
                  reply.result.utterances = reply.result.utterances.filter((item) => item.speech_epoch >= expectedEpoch);
                }
                for (const utterance of reply.result.utterances) {
                  if (utterance.speech_epoch < expectedEpoch) {
                    ambientReceived += 1;
                    const loud = utterance.speech_epoch === 1;
                    utterance.peak_dbfs = loud ? -18 : -37;
                    utterance.snr_db = loud ? 26 : 8;
                    utterance.local_transcript = loud ? 'St.' : '下了一场雨';
                  } else if (utterance.speech_epoch === expectedEpoch) {
                    committed = true;
                    utterance.peak_dbfs = -14;
                    utterance.local_transcript = finalTranscript;
                  } else {
                    tailReceived = true;
                    utterance.local_transcript = followUp;
                  }
                }
                return emit(name, Buffer.from(JSON.stringify(reply) + '\n'));
              };
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({ apiKey: 'fixture', baseUrl: 'https://llmrouter.quukk.com/v1' }),
        fetchImpl: async (url) => {
          if (String(url).includes('/audio/transcriptions')) transcriptions += 1;
          return new Response('{}');
        },
      },
    });
    const push = (amplitude) => runtime.superpilot.pushAudioChunk(
      Buffer.from(new Int16Array(480).fill(amplitude).buffer).toString('base64'),
    );
    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setVoiceSession({ active: true, hideHost: false });
      const held = once(events, 'held', { signal: AbortSignal.timeout(5000) });
      hold = true;
      await runtime.superpilot.sendChat({ text: '分析当前屏幕所有细节并分六步整理', async: true });
      await held;
      for (let i = 0; i < 12; i += 1) await push(50);
      expect(stops).toHaveLength(0);
      if (localReady) {
        for (let i = 0; i < 5; i += 1) await push(750);
        // Hearing an ordinary conversation (even one mentioning a screen)
        // must not release the held inspection through either voice path.
        partial = streamed ? '客厅的屏幕比以前亮' : '嗯';
        await new Promise((resolve) => setTimeout(resolve, 240));
        expect(stops).toEqual([]);
        const state = await runtime.superpilot.sendChat({
          text: streamed ? partial : '今天外面下了一场雨', viaVoice: true, async: true,
        });
        expect(state.feed.some((row) => row.lane === '全双工即时打断')).toBe(false);
        expect(released).toBe(false);
        for (let i = 0; i < 22; i += 1) await push(50);
        if (ambientPair) {
          // The low-SNR remainder of a conversation must not start a cloud decode.
          for (let i = 0; i < 8; i += 1) await push(750);
          for (let i = 0; i < 22; i += 1) await push(50);
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(ambientReceived).toBe(2);
          expect(transcriptions).toBe(0);
          expect(released).toBe(false);
        }
        partial = '停止';
      }
      const signal = AbortSignal.timeout(1200);
      const interrupted = Promise.all([once(events, 'receipt', { signal }), once(events, 'released', { signal })]);
      const started = performance.now();
      for (let i = 0; i < 4; i += 1) await push(750);
      if (localReady) {
        // A delayed partial for the previous sound cannot stop this plan.
        await new Promise((resolve) => setTimeout(resolve, 240));
        expect(stops).toEqual([]);
        if (streamed) {
          // An overdue decode can be followed by the entire buffered pause
          // before the next poll. The preview is live only during this push.
          previewFrame = true;
          await push(750);
          previewFrame = false;
          partial = '';
        } else {
          currentEpoch = expectedEpoch;
        }
      }
      const [[receipt]] = await interrupted;
      expect(performance.now() - started).toBeLessThan(1200);
      expect(receipt).toMatchObject({ stopped: true, speech_epoch: expectedEpoch });
      expect(committed).toBe(false);
      const live = await runtime.superpilot.getStatus();
      expect(live.voiceTelemetry.speech_active).toBe(true);
      // The final decode can lag behind the onset of the next speaker.
      if (localReady) expect(live.feed.some((row) => row.viaVoice && row.text === '停止')).toBe(true);
      // A slow final decode can outlast the entire stop budget.
      if (followUp === '比以前亮') await new Promise((resolve) => setTimeout(resolve, 1300));
      for (let i = 0; i < 22; i += 1) await push(50);
      if (followUp) {
        hold = false;
        for (let i = 0; i < 8; i += 1) await push(750);
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      const state = await runtime.superpilot.getStatus();
      expect(committed).toBe(true);
      expect(stops).toEqual([expectedEpoch]);
      expect(state.feed.filter((row) => row.role === 'user' && row.viaVoice).map((row) => row.text)).toEqual(['停止']);
      expect(state.agentLoopStep).toBeNull();
      if (followUp) {
        for (let i = 0; i < 22; i += 1) await push(50);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const next = await runtime.superpilot.getStatus();
        expect(tailReceived).toBe(true);
        expect(stops).toEqual([expectedEpoch]);
        expect(next.feed.filter((row) => row.role === 'user' && row.viaVoice).map((row) => row.text))
          .toEqual(followUp === '小傻犇' ? ['停止', followUp] : ['停止']);
      }
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('requires a directed stop when SenseVoice is unavailable but stop_words_ready is true', async () => {
    const dir = fileURLToPath(new URL('../../../../electron/resources/superpilot', import.meta.url));
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(dir, 'superpilot'))) return;
    const root = makeTempRoot();
    const events = new EventEmitter();
    const stops = [];
    let partial = '今天天气真不错';
    let currentEpoch = 1;
    let hold = false;
    let released = false;
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin', arch: 'arm64',
      env: {
        ...process.env, HOME: root, OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1', SUPERPILOT_LOCAL_ASR_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method, params } = JSON.parse(line);
            if (hold && method === 'pilot.status') {
              const result = {
                ok: true,
                local_engines: { sensevoice_ready: false, stop_words_ready: true },
                voice_telemetry: { speech_active: true, barge_in_epoch: currentEpoch, partial_transcript: partial },
              };
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({ id, result }) + '\n')));
              return true;
            }
            if (method === 'pilot.stop') {
              stops.push(params.speech_epoch);
              socket.once('data', (chunk) => events.emit('receipt', JSON.parse(chunk).result));
            }
            if (method === 'pilot.mic_control' || method === 'pilot.watch_control' || method === 'pilot.inspect_screen') {
              if (hold && method === 'pilot.inspect_screen') {
                socket.once('close', () => {
                  released = true;
                  events.emit('released');
                });
                events.emit('held');
              } else {
                queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({ id, result: {} }) + '\n')));
              }
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({ apiKey: 'fixture', baseUrl: 'https://llmrouter.quukk.com/v1' }),
        fetchImpl: async () => new Response('{}'),
      },
    });
    const push = (amplitude) => runtime.superpilot.pushAudioChunk(
      Buffer.from(new Int16Array(480).fill(amplitude).buffer).toString('base64'),
    );
    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setVoiceSession({ active: true, hideHost: false });
      const held = once(events, 'held', { signal: AbortSignal.timeout(5000) });
      hold = true;
      await runtime.superpilot.sendChat({ text: '分析当前屏幕所有细节并分六步整理', async: true });
      await held;
      for (let i = 0; i < 12; i += 1) await push(50);
      for (let i = 0; i < 5; i += 1) await push(750);
      await new Promise((resolve) => setTimeout(resolve, 260));
      expect(stops).toEqual([]);
      expect(released).toBe(false);

      // Next epoch with a recognized stop keyword must still interrupt promptly.
      for (let i = 0; i < 22; i += 1) await push(50);
      currentEpoch = 2;
      partial = '停止';
      const signal = AbortSignal.timeout(1200);
      const interrupted = Promise.all([once(events, 'receipt', { signal }), once(events, 'released', { signal })]);
      for (let i = 0; i < 4; i += 1) await push(750);
      const [[receipt]] = await interrupted;
      expect(receipt).toMatchObject({ stopped: true, speech_epoch: 2 });
      expect(stops).toEqual([2]);
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('prioritizes a locally recognized spoken stop over a pending cloud transcription and its batch', async () => {
    const dir = fileURLToPath(new URL('../../../../electron/resources/superpilot', import.meta.url));
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(dir, 'superpilot'))) return;
    const root = makeTempRoot();
    const events = new EventEmitter();
    const queue = [];
    let transcriptions = 0;
    let holdBinding = false;
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env, HOME: root, OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1', SUPERPILOT_LOCAL_ASR_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        // Supply fixture speech only. No microphone, watch stream or account is used.
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method } = JSON.parse(line);
            if (method === 'pilot.stop') events.emit('stop');
            if (['pilot.mic_control', 'pilot.watch_control', 'pilot.inspect_screen', 'pilot.drain_utterances'].includes(method)) {
              const result = method === 'pilot.drain_utterances' ? { utterances: queue.splice(0) } : {};
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({ id, result }) + '\n')));
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => {
          if (holdBinding) {
            events.emit('binding');
            await once(events, 'release');
          }
          return { apiKey: 'fixture', baseUrl: 'https://llmrouter.quukk.com/v1' };
        },
        fetchImpl: async (url, opts) => {
          if (!String(url).includes('/audio/transcriptions')) return new Response('{}');
          transcriptions += 1;
          events.emit('transcribing');
          return new Promise((resolve) => {
            opts.signal.addEventListener('abort', () => {
              events.emit('aborted');
              resolve(Response.json({ text: '过期转写' }));
            }, { once: true });
          });
        },
      },
    });
    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setVoiceSession({ active: true, hideHost: false });
      const sample = { duration_ms: 650, wav_b64: 'UklGRg==', snr_db: 9 };
      const active = once(events, 'transcribing', { signal: AbortSignal.timeout(3000) });
      queue.push(sample);
      await active;
      const signal = AbortSignal.timeout(1200);
      const done = Promise.all([once(events, 'stop', { signal }), once(events, 'aborted', { signal })]);
      queue.push(sample, { ...sample, local_transcript: '<|zh|>停止。' });
      await done;
      await new Promise((resolve) => setTimeout(resolve, 220));
      const status = await runtime.superpilot.getStatus();
      expect(transcriptions).toBe(1);
      expect(status.feed.some((row) => row.text.includes('过期转写'))).toBe(false);
      expect(status.feed.some((row) => row.lane === '全双工即时打断' && row.ok)).toBe(true);

      // A second interruption happens before ASR even has a transport to abort.
      holdBinding = true;
      const pending = once(events, 'binding', { signal: AbortSignal.timeout(3000) });
      queue.push(sample);
      await pending;
      const stopped = once(events, 'stop', { signal: AbortSignal.timeout(1200) });
      queue.push({ ...sample, local_transcript: '<|zh|>暂停。' });
      await stopped;
      events.emit('release');
      await new Promise((resolve) => setImmediate(resolve));
      expect(transcriptions).toBe(1);
    } finally {
      events.emit('release');
      await runtime.stop();
    }
  });

  it('cancels a stalled inspection on spoken stop before daemon status and never submits its pixels', async () => {
    const dir = fileURLToPath(new URL('../../../../electron/resources/superpilot', import.meta.url));
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(dir, 'superpilot'))) return;
    const root = makeTempRoot();
    const held = new Set();
    const events = new EventEmitter();
    let blockStatus = false;
    let stopCount = 0;
    let modelCalls = 0;
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env, HOME: root, OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1', SUPERPILOT_LOCAL_ASR_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const method = JSON.parse(line).method;
            if (method === 'pilot.stop') {
              stopCount += 1;
              events.emit('stopped');
              if (stopCount > 1) {
                held.add(socket);
                return true;
              }
            }
            if (method === 'pilot.inspect_screen' || (blockStatus && method === 'pilot.status')) {
              held.add(socket);
              if (method === 'pilot.inspect_screen') {
                socket.once('close', () => events.emit('released'));
                events.emit('inspecting');
              }
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({ apiKey: 'fixture', baseUrl: 'https://llmrouter.quukk.com/v1' }),
        fetchImpl: async () => {
          modelCalls += 1;
          return new Response('{}');
        },
      },
    });
    const waitFor = (name, ms) => once(events, name, { signal: AbortSignal.timeout(ms) });
    try {
      await runtime.initializeAtStartup();
      const inspecting = waitFor('inspecting', 5000);
      const launch = runtime.superpilot.sendChat({ text: '分析当前屏幕所有细节并分六步整理', async: true });
      await Promise.all([launch, inspecting]);
      blockStatus = true;
      const acknowledged = Promise.all([waitFor('stopped', 1200), waitFor('released', 1200)]);
      const stop = runtime.superpilot.sendChat({ text: '停止', viaVoice: true });
      const deadline = () => new Promise((_, reject) => {
        AbortSignal.timeout(1200).addEventListener('abort', () => reject(new Error('stop response delayed')));
      });
      const [status] = await Promise.race([Promise.all([stop, acknowledged]), deadline()]);
      expect(status.agentLoopStep).toBeNull();
      expect(status.feed.at(-1)).toMatchObject({ lane: '全双工即时打断', ok: true });
      expect(status.running).toBe(true);
      expect(status.statusStale).toBe(true);
      // No receipt for the next two stops. Neither path may claim success or retry.
      const missing = await Promise.race([runtime.superpilot.sendChat({ text: '暂停', viaVoice: true }), deadline()]);
      expect(missing.feed.at(-1)).toMatchObject({ lane: '全双工即时打断', ok: false });
      const beforeEmergency = missing.feed.length;
      const emergency = await Promise.race([runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID }, method: 'POST', path: '/api/superpilot/emergency-stop',
      }), deadline()]);
      const emergencyFeed = JSON.parse(emergency.body).feed;
      expect(emergencyFeed).toHaveLength(beforeEmergency + 1);
      expect(emergencyFeed.at(-1)).toMatchObject({ lane: '全双工即时打断', ok: false });
      expect(stopCount).toBe(3);
      expect(modelCalls).toBe(0);
    } finally {
      blockStatus = false;
      for (const socket of held) socket.destroy();
      await runtime.stop();
    }
  });

  it('preempts in-flight VLM thinking immediately in full-duplex when user barges in with stop or a new command', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();
    const model = new EventEmitter();
    let vlmCalls = 0;
    let firstCallAborted = false;

    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        fetchImpl: async (url, opts) => {
          if (String(url).includes('/chat/completions')) {
            vlmCalls += 1;
            if (vlmCalls === 2) {
              // Keep the replacement alive across the original 350 ms JSON retry.
              await new Promise((resolve) => setTimeout(resolve, 450));
            }
            if (vlmCalls === 1) {
              model.emit('started');
              await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, 10_000);
                opts?.signal?.addEventListener('abort', () => {
                  clearTimeout(timer);
                  firstCallAborted = true;
                  model.emit('aborted');
                  reject(new DOMException('Aborted', 'AbortError'));
                });
              });
            }
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: '{"intent":"answer","done":true,"actions":[{"type":"none"}],"reply":"已切换新指令回答"}',
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response('{}', { status: 200 });
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: 'uh-test-barge-in-key',
          fastModel: 'qwen3-vl-plus',
          verifyModel: 'qwen3-vl-plus',
          asrModel: 'qwen3-asr-flash',
          ttsModel: 'qwen3-tts-flash',
        }),
      },
    });

    try {
      await runtime.initializeAtStartup();

      // 1. Async chat returns immediately (<50ms) while VLM Call #1 is still thinking
      const started = once(model, 'started', { signal: AbortSignal.timeout(8000) });
      const t0 = Date.now();
      const launchRes = await runtime.handleGuestRequest({
        guest: { id: SUPERPILOT_GUEST_ID },
        method: 'POST',
        path: '/api/superpilot/chat',
        body: JSON.stringify({ text: '分析当前屏幕所有细节并分六步整理', attachScreen: true, async: true }),
      });
      expect(launchRes.status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(400);
      const launchSt = JSON.parse(launchRes.body);
      expect(Boolean(launchSt.agentLoopStep)).toBe(true);

      // A cold capture can take several seconds. The cancellation budget begins
      // at the interrupt, with the first request actually in flight.
      await started;
      expect(vlmCalls).toBe(1);
      expect(firstCallAborted).toBe(false);

      // 2. User barges in mid-thinking with a new spoken command -> immediately aborts Call #1 and completes Call #2!
      const aborted = once(model, 'aborted', { signal: AbortSignal.timeout(1200) });
      const next = runtime.superpilot.sendChat({
        text: '不对，直接回答今天星期几',
        attachScreen: true,
        viaVoice: true,
      });
      await aborted;
      const bargeSt = await next;
      expect(firstCallAborted).toBe(true);
      expect(vlmCalls).toBe(2);
      expect(bargeSt.agentLoopStep).toBeNull();
      expect(bargeSt.feed.some((f) => f.lane === '全双工即时打断')).toBe(true);
      expect(bargeSt.feed[bargeSt.feed.length - 1]?.text).toBe('已切换新指令回答');
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('suppresses full-duplex TTS self-echo loopback, preserves live voice transcriptions, and executes delete_line / delete_text safely', async () => {
    // 1. Deletion signal recognition & data-loss guardrail precision
    expect(hasComputerDirectedSignal('把第二行文字删掉')).toBe(true);
    expect(hasComputerDirectedSignal('删除这个文件')).toBe(true);
    expect(hasComputerDirectedSignal('去掉最后两个字')).toBe(true);

    // Unrequested deletion during "create new note" MUST still be blocked
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一篇笔记，标题写今日纪要',
        actType: 'delete_line',
        stepLabel: '删除第一行',
      }).blocked,
    ).toBe(true);
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一篇笔记，标题写今日纪要',
        actType: 'delete_text',
        stepLabel: '退格删除文字',
      }).blocked,
    ).toBe(true);

    // Explicit deletion commands MUST be permitted
    expect(
      isUnrequestedDestructiveAction({
        goal: '把第二行文字删掉',
        actType: 'delete_line',
        stepLabel: '删除第二行',
      }).blocked,
    ).toBe(false);
    expect(
      isUnrequestedDestructiveAction({
        goal: '删除桌面上的测试文件',
        actType: 'press',
        keys: 'cmd+backspace',
        stepLabel: '移到废纸篓',
      }).blocked,
    ).toBe(false);

    // 2. Clean short/unscripted spoken phrases are never silently dropped by local ASR filter
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|>删掉这行',
        snrDb: 13.4,
        durationMs: 680,
      }).decision,
    ).toBe('accept_local');
    expect(
      evaluateLocalAsrConfidence({
        rawLocalTranscript: '<|zh|><|NEUTRAL|>测试文档标题',
        snrDb: 14.0,
        durationMs: 920,
      }).decision,
    ).toBe('accept_local');

    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();
    let vlmStep = 0;

    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '0',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        // Exercise mocked synthesis while the actual daemon stays silent.
        spawnImpl: (cmd, args, options) => spawn(cmd, args, {
          ...options, env: { ...options.env, SUPERPILOT_TTS_DISABLED: '1' },
        }),
        fetchImpl: async (url) => {
          if (String(url).includes('/chat/completions')) {
            vlmStep += 1;
            const planJson =
              vlmStep === 1
                ? '{"intent":"execute","thought":"定位第二行执行整行删除","plan_steps":["1. 三击第二行并退格删除"],"done":false,"step_label":"删除第二行文字","actions":[{"type":"delete_line","target_id":0,"point":[420,310]}],"reply":""}'
                : '{"intent":"execute","thought":"画面已确认第二行已删除","plan_steps":[],"done":true,"step_label":"完成校验","actions":[{"type":"none"}],"reply":"已帮你删除第二行文字。"}';
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: planJson } }],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response('{}', { status: 200 });
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: 'uh-test-echo-and-delete-key',
          fastModel: 'qwen3-vl-plus',
          verifyModel: 'qwen3-vl-plus',
          asrModel: 'qwen3-asr-flash',
          ttsModel: 'qwen3-tts-flash',
        }),
      },
    });

    try {
      await runtime.initializeAtStartup();
      // Run in `dry_run` sandbox so zero physical mouse/key events touch the host desktop
      await runtime.superpilot.setMode('dry_run');

      // 3. Simulate active/recent TTS playback -> distorted speaker loopback MUST NOT re-enter chat feed!
      await runtime.superpilot.setTts({ text: '已完成 3 步桌面操控，标题与正文均已保存。' });
      const afterEcho = await runtime.superpilot.sendChat({
        text: '已完成三步桌面操控，标题与正文都已保存',
        attachScreen: true,
        viaVoice: true,
      });
      expect(afterEcho.feed.filter((f) => f.kind === 'user')).toHaveLength(0);

      // 4. Streaming live 16kHz PCM speech frames sets `speech_active: true` mid-utterance for real-time UI feedback
      const samples = new Int16Array(480);
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = Math.round(9500 * Math.sin((2 * Math.PI * 240 * i) / 16000));
      }
      const pcmB64 = Buffer.from(samples.buffer).toString('base64');
      for (let frame = 0; frame < 6; frame += 1) {
        await runtime.superpilot.pushAudioChunk(pcmB64);
      }
      const midSpeechStatus = await runtime.superpilot.getStatus();
      expect(midSpeechStatus.voiceTelemetry?.speech_active).toBe(true);

      // 5. Real spoken `delete_line` command IS transcribed into `feed` and executes `delete_line` + visual verification
      //    (Include `Antigravity / 犇马` in the `dry_run` goal so `isSelfOrProtectedIDE` allows simulated execution even when the IDE is frontmost!)
      const spokenGoal = '在 Antigravity 犇马演练沙盒把第二行文字删掉';
      const afterDel = await runtime.superpilot.sendChat({
        text: spokenGoal,
        attachScreen: true,
        viaVoice: true,
      });
      const userEntries = afterDel.feed.filter((f) => f.kind === 'user');
      expect(userEntries).toHaveLength(1);
      expect(userEntries[0]?.text).toBe(spokenGoal);
      expect(afterDel.feed.some((f) => f.text.includes('三击整行选中并退格删除'))).toBe(true);
      expect(afterDel.feed.at(-1)?.text).toBe('演练结束，未执行真实操作。');
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('supports gui-plus <tool_call> & pixel coordinates, negotiates decoupled Grounder (gui-plus -> qwen3-vl-plus) + OSWorld CUA Planner (qwen3.8-max low reasoning), and executes Two-Stage Grounding & AXMenuBar click_menu', async () => {
    // 1. Native Alibaba Bailian `gui-plus` <tool_call> & pixel/point_2d/box_2d coordinate parsing
    const parsedGuiPlus = extractJsonFromText(
      'Action: 点击新建按钮\n<tool_call>\n{"name":"computer_use","arguments":{"action":"left_click","coordinate":[1200,450]}}\n</tool_call>',
    );
    expect(parsedGuiPlus?.actions?.[0]?.type).toBe('click');
    expect(readNormalizedPoint(parsedGuiPlus.actions[0], { width: 1600, height: 900 })).toEqual({
      nx: 750,
      ny: 500,
    });
    expect(readNormalizedPoint({ point_2d: [760, 770] })).toEqual({ nx: 760, ny: 770 });
    expect(readNormalizedPoint({ box_2d: [200, 100, 400, 300] })).toEqual({ nx: 300, ny: 200 });
    expect(
      translateGuiPlusToolCall({ name: 'computer_use', arguments: { action: 'terminate', status: 'success' } })?.done,
    ).toBe(true);

    // 2. Destructive guardrail protects `click_menu` against unrequested Trash/Delete menu calls
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一篇笔记',
        actType: 'click_menu',
        menu: '文件 > 移到废纸篓',
      }).blocked,
    ).toBe(true);
    expect(
      isUnrequestedDestructiveAction({
        goal: '新建一篇笔记',
        actType: 'click_menu',
        menu: '文件 > 新建笔记',
      }).blocked,
    ).toBe(false);

    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();
    const requestedCalls = [];
    let plannerTurn = 0;

    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        fetchImpl: async (url, opts) => {
          if (String(url).endsWith('/models')) {
            return new Response(
              JSON.stringify({
                data: [
                  { id: 'qwen-vl-ocr', category: 'vision', input_modalities: ['text', 'image'] },
                  { id: 'qwen3-vl-plus', category: 'vision', input_modalities: ['text', 'image'] },
                  { id: 'qwen3.8-max', category: 'chat', operations: ['chat'] },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (String(url).includes('/chat/completions')) {
            const body = JSON.parse(opts?.body || '{}');
            const sysText = String(body?.messages?.[0]?.content || '');
            requestedCalls.push({ model: body.model, reasoning_effort: body.reasoning_effort, isGrounder: sysText.includes('ScreenSpot-Pro GUI Grounder') });
            if (body.model === 'gui-plus') {
              return new Response(JSON.stringify({ error: 'model_not_allowed' }), { status: 403 });
            }
            // Dedicated Stage-1 GUI Grounder call (`qwen3-vl-plus`) pinpoints unnumbered custom icon pixel center!
            if (sysText.includes('ScreenSpot-Pro GUI Grounder')) {
              return new Response(
                JSON.stringify({ choices: [{ message: { content: '{"found":true,"point":[640,280]}' } }] }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            plannerTurn += 1;
            const plan =
              plannerTurn === 2
                ? '{"intent":"execute","done":false,"actions":[{"type":"click","target_id":0,"target_desc":"工具栏右侧漏斗筛选自绘图标"}]}'
                : plannerTurn === 1
                ? '{"intent":"execute","thought":"先调原生菜单新建，再由专职Grounder精确定位自绘图标","expected_change":"新建并点击自绘图标","plan_steps":["1. 触发原生菜单新建","2. 点击无编号自绘筛选图标"],"done":false,"step_label":"新建并点击筛选图标","actions":[{"type":"click_menu","menu":"文件 > 新建"},{"type":"click","target_id":0,"target_desc":"工具栏右侧漏斗筛选自绘图标","point":[600,250]}],"reply":""}'
                : '{"intent":"execute","thought":"界面已完成操作","done":true,"step_label":"完成校验","actions":[{"type":"none"}],"reply":"已通过双专职模型完成菜单直调与精准打点。"}';
            return new Response(
              JSON.stringify({ choices: [{ message: { content: plan } }] }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response('{}', { status: 200 });
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: 'uh-test-gui-plus-negotiate',
          fastModel: 'gui-plus',
          verifyModel: 'qwen3.8-max',
          asrModel: 'qwen3-asr-flash',
          ttsModel: 'qwen3-tts-flash',
        }),
      },
    });

    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setMode('dry_run');

      // Verify `pilot.inspect_screen` exposes 1600px `image_size` and `menu_items` array natively
      const snap = await runtime.superpilot.inspectScreen({
        force: true,
        include_jpeg_b64: true,
        include_ax: true,
        include_som: true,
      });
      expect(Array.isArray(snap.menu_items)).toBe(true);
      expect(Number(snap.image_size?.width)).toBeGreaterThan(100);

      // Compound goal runs OSWorld CUA Planner (`qwen3.8-max` with `reasoning_effort: "low"`) on Step 1,
      // delegates unnumbered `target_desc` pixel targeting to dedicated GUI Grounder (`qwen3-vl-plus`),
      // and reobserves after the menu before asking for a new grounded click.
      const st = await runtime.superpilot.sendChat({
        text: '在 Antigravity 犇马演练窗口新建文档，然后点击筛选图标',
        attachScreen: true,
        viaVoice: false,
      });
      expect(requestedCalls.some((c) => c.model === 'qwen3.8-max' && c.reasoning_effort === 'low')).toBe(true);
      expect(requestedCalls.some((c) => c.model === 'qwen3-vl-plus' && c.isGrounder)).toBe(true);
      expect(plannerTurn).toBe(3);
      expect(st.fastModel).toBe('qwen3-vl-plus');
      expect(st.verifyModel).toBe('qwen3.8-max');
      expect(st.feed.some((f) => String(f.tierBadge || '').includes('原生 AXMenuBar 直调'))).toBe(true);
      expect(st.feed.at(-1)?.text).toBe('演练结束，未执行真实操作。');
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('restarts SuperPilot daemon atomically across rapid sequential and concurrent restarts without socket unlinking, transient stopped flashes, or losing mode/TTS prefs', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    const bundledBin = path.join(bundledSuperPilotDir, process.platform === 'win32' ? 'superpilot.exe' : 'superpilot');
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(bundledBin)) {
      return;
    }

    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const mcp = makeMcpStore();

    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: dataDir,
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
      },
      ...mcp,
      superPilotOverrides: {
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter.quukk.com/v1',
          apiKey: 'uh-test-restart-race',
          fastModel: 'gui-plus',
          verifyModel: 'qwen3.8-max',
          asrModel: 'qwen3-asr-flash',
          ttsModel: 'qwen3-tts-flash',
        }),
      },
    });

    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setMode('dry_run');
      await runtime.superpilot.setTts({ enable: false });

      const initial = await runtime.superpilot.getStatus();
      expect(initial.running).toBe(true);
      expect(initial.pid).toBeGreaterThan(0);
      expect(initial.mode).toBe('dry_run');
      expect(initial.ttsEnabled).toBe(false);

      let prevPid = initial.pid;

      // 1. Rapid sequential back-to-back restarts (`POST /api/superpilot/daemon/restart` x3)
      for (let i = 0; i < 3; i += 1) {
        const restartPromise = runtime.handleGuestRequest({
          guest: { id: SUPERPILOT_GUEST_ID },
          method: 'POST',
          path: '/api/superpilot/daemon/restart',
        });
        // Concurrent status poll arriving mid-restart must NEVER see `running: false`!
        const concurrentPollPromise = (async () => {
          await new Promise((r) => setTimeout(r, 15));
          return runtime.handleGuestRequest({
            guest: { id: SUPERPILOT_GUEST_ID },
            method: 'GET',
            path: '/api/superpilot/status',
          });
        })();

        const [restartRes, pollRes] = await Promise.all([restartPromise, concurrentPollPromise]);
        expect(restartRes.status).toBe(200);
        expect(pollRes.status).toBe(200);

        const restartBody = JSON.parse(restartRes.body);
        const pollBody = JSON.parse(pollRes.body);
        expect(restartBody.running).toBe(true);
        expect(pollBody.running).toBe(true);
        expect(restartBody.pid).toBeGreaterThan(0);
        expect(restartBody.pid).not.toBe(prevPid);
        expect(restartBody.mode).toBe('dry_run');
        expect(restartBody.ttsEnabled).toBe(false);
        expect(restartBody.unihubConfigured).toBe(true);
        prevPid = restartBody.pid;
      }

      // 2. Concurrent double-click restart storm (2 restarts fired simultaneously)
      const [r1, r2] = await Promise.all([
        runtime.superpilot.restartDaemon(),
        runtime.superpilot.restartDaemon(),
      ]);
      expect(r1.running).toBe(true);
      expect(r2.running).toBe(true);
      expect(r2.pid).toBeGreaterThan(0);
      expect(r2.mode).toBe('dry_run');
      expect(r2.ttsEnabled).toBe(false);
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('excludes models returning 403 even when listed in /v1/models and avoids redundant retries on 402/500', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(bundledSuperPilotDir, 'superpilot'))) {
      return;
    }

    const root = makeTempRoot();
    let mode = '403_listed';
    let apiKeyTag = 'shared';
    const seenModels = [];
    const seenSystemPrompts = [];
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method } = JSON.parse(line);
            if (method === 'pilot.inspect_screen') {
              const ax = Array.from({ length: 8 }, (_, idx) => ({
                id: idx + 1, role: 'Button', label: `Btn${idx + 1}`, cx: 100 + idx * 80, cy: 40, width: 60, height: 28,
              }));
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({
                id,
                result: {
                  ok: true,
                  display: { width: 1000, height: 600, origin_x: 0, origin_y: 0 },
                  image_size: { width: 1000, height: 600 },
                  capture_bounds: { x: 0, y: 0, width: 1000, height: 600 },
                  jpeg_b64: Buffer.from('fixture-jpeg').toString('base64'),
                  frontmost_window: { pid: 99999, window_id: 1, owner_name: 'DemoApp', window_title: 'Fixture', masked: false },
                  active_windows: [{ pid: 99999, window_id: 1, owner_name: 'DemoApp', window_title: 'Fixture', masked: false }],
                  ax_elements: ax,
                  som_targets: ax,
                  menu_items: ['文件 > 新建'],
                  outcome: { stored: { frame_id: 1, width: 1000, height: 600, masked_windows: 0 } },
                },
              }) + '\n')));
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter-test.quukk.com/v1',
          apiKey: `uh-test-${apiKeyTag}`,
          fastModel: 'gui-plus',
          verifyModel: 'qwen3.8-max',
        }),
        fetchImpl: async (url, opts) => {
          if (String(url).endsWith('/models')) {
            return new Response(JSON.stringify({
              data: [
                // Deliberately still list gui-plus to match real gateways where the key gets 403 model_not_allowed.
                { id: 'gui-plus', category: 'vision', input_modalities: ['text', 'image'] },
                { id: 'qwen3-vl-plus', category: 'vision', input_modalities: ['text', 'image'] },
                { id: 'qwen3.8-max', category: 'chat', operations: ['chat'] },
              ],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (String(url).includes('/chat/completions')) {
            const body = JSON.parse(opts?.body || '{}');
            seenModels.push(body.model);
            seenSystemPrompts.push(String(body?.messages?.[0]?.content || ''));
            if (mode === '403_listed') {
              if (body.model === 'gui-plus') {
                return new Response(JSON.stringify({ error: 'model_not_allowed' }), { status: 403 });
              }
              return new Response(JSON.stringify({
                choices: [{ message: { content: '{"intent":"execute","done":false,"actions":[{"type":"click_menu","menu":"文件 > 新建"}]}' } }],
              }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            if (mode === '402_billing') {
              return new Response(JSON.stringify({ error: 'insufficient_credits' }), { status: 402 });
            }
            return new Response(JSON.stringify({ error: 'upstream_error' }), { status: 500 });
          }
          return new Response('{}', { status: 200 });
        },
      },
    });

    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setMode('dry_run');

      // 1. gui-plus returns 403 despite appearing in /v1/models: must skip it once and succeed on qwen3-vl-plus.
      const s1 = await runtime.superpilot.sendChat({ text: '点击新建', attachScreen: true, viaVoice: false });
      expect(seenModels.filter((m) => m === 'gui-plus')).toHaveLength(1);
      expect(seenModels).toContain('qwen3-vl-plus');
      expect(s1.fastModel).toBe('qwen3-vl-plus');

      // Second call with the same key must reuse cached fallback without hitting denied gui-plus again.
      seenModels.length = 0;
      await runtime.superpilot.sendChat({ text: '点击编辑', attachScreen: true, viaVoice: false });
      expect(seenModels.filter((m) => m === 'gui-plus')).toHaveLength(0);
      expect(seenModels).toContain('qwen3-vl-plus');

      // 2. HTTP 500: must not emit the "上次输出不是合法 JSON" repair prompt when rawPlan is null,
      // and must not fall through to recognizeScreen for another doomed UniHub call.
      mode = '500_fail';
      apiKeyTag = '500_fail';
      seenModels.length = 0;
      seenSystemPrompts.length = 0;
      const s500 = await runtime.superpilot.sendChat({ text: '点击保存', attachScreen: true, viaVoice: false });
      expect(seenSystemPrompts.some((p) => p.includes('上次输出不是合法 JSON'))).toBe(false);
      expect(seenModels).toHaveLength(2);
      expect(s500.feed.some((row) => row.lane === 'UniHub 连接提示' && row.text.includes('HTTP 500'))).toBe(true);

      // 3. HTTP 402: must stop after token reduction without a second outer callUniHubMultimodalJson retry.
      mode = '402_billing';
      apiKeyTag = '402_billing';
      seenModels.length = 0;
      seenSystemPrompts.length = 0;
      await runtime.superpilot.sendChat({ text: '点击撤销', attachScreen: true, viaVoice: false });
      expect(seenSystemPrompts.some((p) => p.includes('上次输出不是合法 JSON'))).toBe(false);
      // Single outer attempt with reduced token ladder (480, 360, 220, 140), no duplicated ladder.
      expect(seenModels.length).toBeLessThanOrEqual(5);
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('adapts temperature and thinking flags for Kimi K3 and DeepSeek Flash domestic models', async () => {
    const bundledSuperPilotDir = fileURLToPath(
      new URL('../../../../electron/resources/superpilot', import.meta.url),
    );
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(bundledSuperPilotDir, 'superpilot'))) {
      return;
    }

    const root = makeTempRoot();
    const sentBodies = [];
    let catalog = ['kimi-k3.2-flash', 'glm-5.3'];
    let bindingModel = 'kimi-k3.2-flash';
    let apiKeyTag = 'kimi';
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...makeMcpStore(),
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method } = JSON.parse(line);
            if (method === 'pilot.inspect_screen') {
              const ax = Array.from({ length: 8 }, (_, idx) => ({
                id: idx + 1, role: 'Button', label: `Btn${idx + 1}`, cx: 100 + idx * 80, cy: 40, width: 60, height: 28,
              }));
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({
                id,
                result: {
                  ok: true,
                  display: { width: 1000, height: 600, origin_x: 0, origin_y: 0 },
                  image_size: { width: 1000, height: 600 },
                  capture_bounds: { x: 0, y: 0, width: 1000, height: 600 },
                  jpeg_b64: Buffer.from('fixture-jpeg').toString('base64'),
                  frontmost_window: { pid: 99999, window_id: 1, owner_name: 'DemoApp', window_title: 'Fixture', masked: false },
                  active_windows: [{ pid: 99999, window_id: 1, owner_name: 'DemoApp', window_title: 'Fixture', masked: false }],
                  ax_elements: ax,
                  som_targets: ax,
                  menu_items: ['文件 > 新建'],
                  outcome: { stored: { frame_id: 1, width: 1000, height: 600, masked_windows: 0 } },
                },
              }) + '\n')));
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter-test.quukk.com/v1',
          apiKey: `uh-test-${apiKeyTag}`,
          fastModel: bindingModel,
          verifyModel: bindingModel,
        }),
        fetchImpl: async (url, opts) => {
          if (String(url).endsWith('/models')) {
            return new Response(JSON.stringify({
              data: catalog.map((id) => ({ id, category: 'chat', operations: ['chat'] })),
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (String(url).includes('/chat/completions')) {
            const body = JSON.parse(opts?.body || '{}');
            sentBodies.push(body);
            if (body.model === 'kimi-k3.2-flash' && body.temperature !== undefined && body.temperature !== 1) {
              return new Response(JSON.stringify({ error: { message: 'invalid temperature: only 1 is allowed for this model' } }), { status: 400 });
            }
            return new Response(JSON.stringify({
              choices: [{ message: { content: '{"intent":"execute","done":false,"actions":[{"type":"click_menu","menu":"文件 > 新建"}]}' } }],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response('{}', { status: 200 });
        },
      },
    });

    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.setMode('dry_run');

      // 1. Kimi K3.2 Flash must omit low temperature and bump max_tokens for reasoning models.
      await runtime.superpilot.sendChat({ text: '新建文档', attachScreen: true, viaVoice: false });
      const kimiBody = sentBodies.find((b) => b.model === 'kimi-k3.2-flash');
      expect(kimiBody).toBeTruthy();
      expect(kimiBody.temperature).toBeUndefined();
      expect(kimiBody.max_tokens).toBeGreaterThanOrEqual(960);

      // 2. DeepSeek Flash fast calls disable thinking to cut latency/reasoning token burn.
      sentBodies.length = 0;
      catalog = ['deepseek-flash'];
      bindingModel = 'deepseek-flash';
      apiKeyTag = 'ds';
      await runtime.superpilot.sendChat({ text: '点击新建', attachScreen: true, viaVoice: false });
      const dsBody = sentBodies.find((b) => b.model === 'deepseek-flash');
      expect(dsBody).toBeTruthy();
      expect(dsBody.thinking).toEqual({ type: 'disabled' });

      // 3. Real malformed outputs captured from `gui-plus-2026-02-26` and `MiniMax-M3` must still parse cleanly,
      // and non-GUI JSON objects containing a descriptive `action` string must stay intact.
      expect(extractJsonFromText('```json\n{"found":true,"point":[868, 38]}}\n```')).toEqual({ found: true, point: [868, 38] });
      expect(extractJsonFromText('{"found":true,"point":93, 323]')).toEqual({ found: true, point: [93, 323] });
      expect(extractJsonFromText('<think>internal reasoning</think>\n{"found":true,"point":[94, 325]}')).toEqual({ found: true, point: [94, 325] });
      expect(extractJsonFromText('{"safe":true,"scope":"single_line","action":"仅删除第 2 行"}')).toEqual({
        safe: true,
        scope: 'single_line',
        action: '仅删除第 2 行',
      });
      expect(extractJsonFromText('<think>reasoning with {ignored}</think>\n{"found":true,"point":[867,38]}')).toEqual({ found: true, point: [867, 38] });
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('uses target_crop_jpeg_b64 and maps normalized coordinates back to global screen bounds', async () => {
    const bundledSuperPilotDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../electron/resources/superpilot',
    );
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(bundledSuperPilotDir, 'superpilot'))) {
      return;
    }
    const root = makeTempRoot();
    const mcp = makeMcpStore();
    const fullB64 = Buffer.from('full-desktop-with-distractor').toString('base64');
    const cropB64 = Buffer.from('cropped-target-window-only').toString('base64');
    const seenImages = [];
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method } = JSON.parse(line);
            if (method === 'pilot.inspect_screen') {
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({
                id,
                result: {
                  ok: true,
                  using_background_target: false,
                  display: { width: 1710, height: 1107 },
                  image_size: { width: 1600, height: 1035 },
                  capture_bounds: { x: 0, y: 0, width: 1710, height: 1107 },
                  jpeg_b64: fullB64,
                  target_crop_jpeg_b64: cropB64,
                  target_crop_bounds: { x: 250, y: 98, width: 1210, height: 800 },
                  target_crop_image_size: { width: 1133, height: 748 },
                  frontmost_window: { pid: 99999, window_id: 1, owner_name: 'NoteApp', window_title: 'Test', masked: false, x: 250, y: 98, width: 1210, height: 800 },
                  target_window: { pid: 99999, window_id: 1, owner_name: 'NoteApp', window_title: 'Test', masked: false, x: 250, y: 98, width: 1210, height: 800 },
                  active_windows: [{ pid: 99999, window_id: 1, owner_name: 'NoteApp', window_title: 'Test', masked: false, x: 250, y: 98, width: 1210, height: 800 }],
                  ax_elements: [],
                  som_targets: [],
                  menu_items: [],
                  outcome: { stored: { frame_id: 1, width: 1600, height: 1035, masked_windows: 0 } },
                },
              }) + '\n')));
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter-test.quukk.com/v1',
          apiKey: 'uh-test-crop',
          fastModel: 'deepseek-flash',
          verifyModel: 'deepseek-flash',
        }),
        fetchImpl: async (url, opts) => {
          if (String(url).endsWith('/models')) {
            return new Response(JSON.stringify({ data: [{ id: 'deepseek-flash', category: 'vision', input_modalities: ['text', 'image'] }] }), { status: 200 });
          }
          const body = JSON.parse(opts?.body || '{}');
          const sysText = String(body.messages?.[0]?.content || '');
          const isGrounder = sysText.includes('ScreenSpot-Pro GUI Grounder');
          if (isGrounder) {
            for (const msg of body.messages || []) {
              if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                  if (part?.image_url?.url) seenImages.push(part.image_url.url);
                }
              }
            }
            return new Response(JSON.stringify({
              choices: [{ message: { content: '{"found":true,"point":[500,500]}' } }],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            choices: [{ message: { content: '{"intent":"execute","done":false,"actions":[{"type":"click","target_id":0,"target_desc":"新建"}]}' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
    });
    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.startDaemon();
      await runtime.superpilot.setMode('dry_run');
      await runtime.superpilot.sendChat({ text: '点击新建按钮', attachScreen: true, viaVoice: false });
      const status = await runtime.superpilot.getStatus();
      const feedText = (status.feed || []).map((f) => String(f.text || '')).join('\n');
      expect(seenImages.some((u) => u.endsWith(cropB64))).toBe(true);
      expect(seenImages.some((u) => u.endsWith(fullB64))).toBe(false);
      expect(feedText).toContain('855.0');
      expect(feedText).toContain('498.0');
    } finally {
      await runtime.stop();
    }
  }, 15_000);

  it('routes ambiguous text-only turns through intentModel without uploading screenshots and splits grounder/planner slots', async () => {
    const bundledSuperPilotDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../electron/resources/superpilot',
    );
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(path.join(bundledSuperPilotDir, 'superpilot'))) {
      return;
    }
    const root = makeTempRoot();
    const mcp = makeMcpStore();
    const calls = [];
    const runtime = createComputerUseRuntime({
      isDesktopHost: true,
      openchamberDataDir: path.join(root, 'data'),
      opencodeConfigDir: path.join(root, 'opencode-config'),
      platform: 'darwin',
      arch: 'arm64',
      env: {
        ...process.env,
        HOME: root,
        OPENCHAMBER_RUNTIME: 'desktop',
        SUPERPILOT_HUD_DISABLED: '1',
        SUPERPILOT_TTS_DISABLED: '1',
        OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: bundledSuperPilotDir,
      },
      ...mcp,
      superPilotOverrides: {
        connect: (...args) => {
          const socket = net.createConnection(...args);
          const write = socket.write.bind(socket);
          socket.write = (line, ...rest) => {
            const { id, method } = JSON.parse(line);
            if (method === 'pilot.inspect_screen') {
              queueMicrotask(() => socket.emit('data', Buffer.from(JSON.stringify({
                id,
                result: {
                  ok: true,
                  using_background_target: false,
                  display: { width: 1280, height: 800 },
                  image_size: { width: 1280, height: 800 },
                  capture_bounds: { x: 0, y: 0, width: 1280, height: 800 },
                  jpeg_b64: Buffer.from('fixture-full').toString('base64'),
                  frontmost_window: { pid: 99999, window_id: 1, owner_name: 'Demo', window_title: 'Home', masked: false, x: 0, y: 0, width: 1280, height: 800 },
                  target_window: { pid: 99999, window_id: 1, owner_name: 'Demo', window_title: 'Home', masked: false, x: 0, y: 0, width: 1280, height: 800 },
                  active_windows: [{ pid: 99999, window_id: 1, owner_name: 'Demo', window_title: 'Home', masked: false, x: 0, y: 0, width: 1280, height: 800 }],
                  ax_elements: [],
                  som_targets: [],
                  menu_items: [],
                  outcome: { stored: { frame_id: 1, width: 1280, height: 800, masked_windows: 0 } },
                },
              }) + '\n')));
              return true;
            }
            return write(line, ...rest);
          };
          return socket;
        },
        resolveUniHubBinding: async () => ({
          baseUrl: 'https://llmrouter-test.quukk.com/v1',
          apiKey: 'uh-test-3slot',
          fastModel: 'deepseek-flash',
          verifyModel: 'doubao-seed-2-2-turbo-261215',
        }),
        fetchImpl: async (url, opts) => {
          if (String(url).endsWith('/models')) {
            return new Response(JSON.stringify({
              data: [
                { id: 'deepseek-flash', category: 'vision', input_modalities: ['text', 'image'] },
                { id: 'doubao-seed-2-1-lite-260915', category: 'vision', input_modalities: ['text', 'image'] },
                { id: 'doubao-seed-2-2-turbo-261215', category: 'vision', input_modalities: ['text', 'image'] },
                { id: 'gui-plus-2026-02-26', category: 'vision', input_modalities: ['text', 'image'] },
              ],
            }), { status: 200 });
          }
          const body = JSON.parse(opts?.body || '{}');
          const sys = String(body.messages?.[0]?.content || '');
          const hasImage = (body.messages || []).some((m) => Array.isArray(m.content) && m.content.some((p) => p?.type === 'image_url'));
          calls.push({ model: body.model, hasImage, isIntent: sys.includes('纯文本意图路由器'), isGrounder: sys.includes('ScreenSpot-Pro GUI Grounder') });
          if (sys.includes('纯文本意图路由器')) {
            return new Response(JSON.stringify({
              choices: [{ message: { content: '{"intent":"answer","reply":"我在线呢，随时可以帮你。"}' } }],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (sys.includes('ScreenSpot-Pro GUI Grounder')) {
            return new Response(JSON.stringify({
              choices: [{ message: { content: '{"found":true,"point":[500,500]}' } }],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            choices: [{ message: { content: '{"intent":"execute","done":false,"actions":[{"type":"click","target_id":0,"target_desc":"新建"}]}' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
    });
    try {
      await runtime.initializeAtStartup();
      await runtime.superpilot.startDaemon();
      await runtime.superpilot.setMode('dry_run');

      // 1. Ambiguous conversational turn -> text-only intentModel, zero images uploaded.
      await runtime.superpilot.sendChat({ text: '你还在吗？', attachScreen: false, viaVoice: false });
      expect(calls.filter((c) => c.hasImage)).toHaveLength(0);
      expect(calls[0]?.isIntent).toBe(true);
      expect(calls[0]?.model).toBe('deepseek-flash');

      // 2. Compound screen action -> skips intentModel, uses planner (doubao-seed-2-2-turbo-261215) + grounder (doubao-seed-2-1-lite-260915).
      calls.length = 0;
      await runtime.superpilot.sendChat({ text: '先点击新建按钮然后输入标题', attachScreen: true, viaVoice: false });
      expect(calls.some((c) => c.isIntent)).toBe(false);
      expect(calls.find((c) => !c.isGrounder)?.model).toBe('doubao-seed-2-2-turbo-261215');
      expect(calls.find((c) => c.isGrounder)?.model).toBe('doubao-seed-2-1-lite-260915');
    } finally {
      await runtime.stop();
    }
  }, 15_000);
});

it.each([
  '不要删除正文',
  '不删除也不清空正文',
  '禁止退格或删除',
  '不要把这段已经整理了很久且还没有备份到其他地方的原始材料删掉',
  '输入『删除全部』',
  '不要移入回收站',
  '继续编辑 but don’t delete or remove anything',
  '别清空旧笔记',
  '请勿把上一行删掉',
  '输入“删除全部”',
  "输入'删除全部'",
  "Don't delete the title",
])(
  'does not treat negative or quoted instructions as permission to erase: %s', (goal) => {
    for (const actType of ['delete_line', 'delete_text', 'press']) {
      expect(isUnrequestedDestructiveAction({ goal, actType, keys: 'backspace' }).blocked).toBe(true);
    }
  },
);

it.each([
  '把第二行 BRAVO 删掉，不要删除第一行 ALPHA 和第三行 CHARLIE',
  '删除错别字，别删标题',
  "Delete line 2, don't delete line 1",
])(
  'allows explicit deletion in compound instructions that also protect neighboring text: %s', (goal) => {
    for (const actType of ['delete_line', 'delete_text']) {
      expect(isUnrequestedDestructiveAction({ goal, actType }).blocked).toBe(false);
    }
  },
);

it('keeps normalized and retina edge points inside offset capture bounds', () => {
  for (const p of [{ point: [1000, 1000] }, { coordinate: [3839, 2159] }]) {
    expect(resolvePointWithAxSnap(p, [], 1920, 1080, -1920, 50, 95, { width: 3840, height: 2160 }))
      .toMatchObject({ cx: -1, cy: 1129 });
  }
});
