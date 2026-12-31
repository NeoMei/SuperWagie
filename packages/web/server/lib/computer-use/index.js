import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { extensionsPersistPath, readExtensionStore } from '../guests/persist.js';
import { createBrowserSkillRuntime } from './browserskill-runtime.js';
import { createCuaRuntime } from './cua-runtime.js';
import { createComputerUseMcpBridge } from './mcp-bridge.js';
import { createSuperPilotRuntime } from './superpilot-runtime.js';
import {
  BROWSERSKILL_GUEST_ID,
  CUA_GUEST_ID,
  SUPERPILOT_GUEST_ID,
  syncComputerUseCliShims,
} from './paths.js';

const mcpToggleSchema = z.object({
  enabled: z.boolean().optional(),
}).passthrough();

const permissionRequestSchema = z.object({
  kind: z.enum(['accessibility', 'screenRecording', 'openAccessibility', 'openScreenRecording']),
});

const stopSessionSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});

const pilotModeSchema = z.object({
  mode: z.enum(['smart_hybrid', 'background', 'drive', 'guide', 'dry_run']),
});

const pilotRoutingPolicySchema = z.object({
  policy: z.enum(['local_first', 'cloud_only']),
});

const pilotToggleSchema = z.object({
  enable: z.boolean(),
});

const parseJsonBody = (body) => {
  if (!body) return {};
  let parsed;
  try {
    parsed = JSON.parse(String(body));
  } catch {
    const error = new Error('INVALID_JSON_BODY');
    error.statusCode = 400;
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('INVALID_JSON_OBJECT');
    error.statusCode = 400;
    throw error;
  }
  return parsed;
};

export const createComputerUseRuntime = ({
  openchamberDataDir,
  opencodeConfigDir = '',
  env = process.env,
  isDesktopHost = process.type === 'browser' && Boolean(process.versions.electron),
  platform = process.platform,
  arch = process.arch,
  resourcesPath = process.resourcesPath || '',
  desktopPermissions = null,
  getMcpConfig,
  createMcpConfig,
  updateMcpConfig,
  deleteMcpConfig,
  refreshOpenCodeAfterConfigChange,
  cuaOverrides = {},
  browserSkillOverrides = {},
  superPilotOverrides = {},
}) => {
  const persistPath = extensionsPersistPath(openchamberDataDir);

  const mcpBridge = createComputerUseMcpBridge({
    openchamberDataDir,
    getMcpConfig,
    createMcpConfig,
    updateMcpConfig,
    deleteMcpConfig,
    refreshOpenCodeAfterConfigChange,
    opencodeConfigDir,
  });

  let cua;
  let browserskill;
  let superpilot;

  let shimRevision = 0;
  const refreshCliShims = async () => {
    if (!cua || !browserskill || isEnterpriseMode({ env })) return;
    try {
      const revision = ++shimRevision;
      const { disabledGuests } = await readExtensionStore(persistPath);
      if (revision !== shimRevision) return;
      syncComputerUseCliShims({
        openchamberDataDir,
        cua: disabledGuests[CUA_GUEST_ID] ? null : cua.getShimSpec(),
        browserskill: disabledGuests[BROWSERSKILL_GUEST_ID] ? null : browserskill.getShimSpec(),
      });
    } catch (error) {
      console.warn('[computer-use] failed to write CLI shims:', error?.message || error);
    }
  };

  cua = createCuaRuntime({
    openchamberDataDir,
    env,
    platform,
    arch,
    resourcesPath,
    desktopPermissions,
    mcpBridge,
    onConfigChanged: refreshCliShims,
    ...cuaOverrides,
  });

  browserskill = createBrowserSkillRuntime({
    openchamberDataDir,
    env,
    platform,
    arch,
    resourcesPath,
    mcpBridge,
    onConfigChanged: refreshCliShims,
    ...browserSkillOverrides,
  });

  superpilot = createSuperPilotRuntime({
    openchamberDataDir,
    env,
    platform,
    resourcesPath,
    desktopPermissions,
    mcpBridge,
    onConfigChanged: refreshCliShims,
    ...superPilotOverrides,
  });

  const isGuestDisabled = async (guestId) => {
    try {
      const store = await readExtensionStore(persistPath);
      return Boolean(store.disabledGuests?.[guestId]);
    } catch {
      return true;
    }
  };

  const syncGuestMcp = async (guestId, { refreshMcp = false } = {}) => {
    if (isEnterpriseMode({ env })) return;
    if (await isGuestDisabled(guestId)) return;

    if (guestId === CUA_GUEST_ID && cua.discoverBinary().found) {
      await cua.syncMcp({
        disabled: false,
        refresh: refreshMcp,
        respectExistingDisabled: true,
      }).catch((err) => {
        console.warn('[computer-use] cua-driver MCP sync warning:', err?.message || err);
      });
    }

    if (guestId === BROWSERSKILL_GUEST_ID && browserskill.discoverBinary().found) {
      await browserskill.syncMcp({
        disabled: false,
        refresh: refreshMcp,
        respectExistingDisabled: true,
      }).catch((err) => {
        console.warn('[computer-use] browser-skill MCP sync warning:', err?.message || err);
      });
    }

    if (guestId === SUPERPILOT_GUEST_ID && superpilot.discoverBinary().found) {
      await superpilot.syncMcp({
        disabled: false,
        refresh: refreshMcp,
        respectExistingDisabled: true,
      }).catch((err) => {
        console.warn('[computer-use] superpilot MCP sync warning:', err?.message || err);
      });
    }
  };

  const startGuestDaemon = async (guestId) => {
    if (isEnterpriseMode({ env })) return;
    if (await isGuestDisabled(guestId)) return;

    if (guestId === CUA_GUEST_ID && cua.discoverBinary().found) {
      await cua.startDaemon().catch((err) => {
        console.warn('[computer-use] cua-driver startup warning:', err?.message || err);
      });
    }

    if (guestId === BROWSERSKILL_GUEST_ID && browserskill.discoverBinary().found) {
      await browserskill.startDaemon().catch((err) => {
        console.warn('[computer-use] browser-skill daemon startup warning:', err?.message || err);
      });
    }

    if (guestId === SUPERPILOT_GUEST_ID && superpilot.discoverBinary().found) {
      await superpilot.startDaemon().catch((err) => {
        console.warn('[computer-use] superpilot daemon startup warning:', err?.message || err);
      });
    }
  };

  const initializeGuest = async (guestId, { refreshMcp = false } = {}) => {
    await syncGuestMcp(guestId, { refreshMcp });
    await startGuestDaemon(guestId);
  };

  const prepareBeforeOpenCodeStart = async () => {
    if (isEnterpriseMode({ env })) return;
    await refreshCliShims();
    await Promise.allSettled([
      syncGuestMcp(CUA_GUEST_ID, { refreshMcp: false }),
      syncGuestMcp(BROWSERSKILL_GUEST_ID, { refreshMcp: false }),
      syncGuestMcp(SUPERPILOT_GUEST_ID, { refreshMcp: false }),
    ]);
  };

  const startDaemonsAtStartup = async () => {
    if (isEnterpriseMode({ env })) return;
    await Promise.allSettled([
      startGuestDaemon(CUA_GUEST_ID),
      startGuestDaemon(BROWSERSKILL_GUEST_ID),
      // Standalone test servers can also set OPENCHAMBER_RUNTIME=desktop.
      ...(isDesktopHost ? [startGuestDaemon(SUPERPILOT_GUEST_ID)] : []),
    ]);
    await refreshCliShims();
  };

  const initializeAtStartup = async () => {
    await prepareBeforeOpenCodeStart();
    await startDaemonsAtStartup();
  };

  const handleGuestActivated = async ({ guestId } = {}) => {
    if (
      guestId !== CUA_GUEST_ID
      && guestId !== BROWSERSKILL_GUEST_ID
      && guestId !== SUPERPILOT_GUEST_ID
    ) return;
    await refreshCliShims();
    await initializeGuest(guestId, { refreshMcp: true });
    await refreshCliShims();
  };

  const handleGuestDeactivated = async ({ guestId } = {}) => {
    if (
      guestId !== CUA_GUEST_ID
      && guestId !== BROWSERSKILL_GUEST_ID
      && guestId !== SUPERPILOT_GUEST_ID
    ) return false;
    await refreshCliShims();
    if (guestId === CUA_GUEST_ID) {
      await cua.stopDaemon().catch(() => null);
      await cua.removeMcp({ refresh: true }).catch(() => null);
      return true;
    }
    if (guestId === BROWSERSKILL_GUEST_ID) {
      await browserskill.stopDaemon({ onlyIfOwned: true }).catch(() => null);
      await browserskill.removeMcp({ refresh: true }).catch(() => null);
      return true;
    }
    if (guestId === SUPERPILOT_GUEST_ID) {
      await superpilot.stopDaemon({ onlyIfOwned: true }).catch(() => null);
      await superpilot.removeMcp({ refresh: true }).catch(() => null);
      return true;
    }
    return false;
  };

  const stop = async () => {
    await Promise.allSettled([
      cua.stopDaemon({ onlyIfOwned: true }),
      browserskill.stopDaemon({ onlyIfOwned: true }),
      superpilot.stopDaemon({ onlyIfOwned: true }),
    ]);
  };

  const handleCuaRequest = async ({ method, path: rawPath, body }) => {
    if (method === 'GET' && rawPath === '/api/cua/status') {
      return { status: 200, body: JSON.stringify(await cua.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/doctor') {
      return { status: 200, body: JSON.stringify(await cua.runDoctor()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/daemon/start') {
      await cua.startDaemon();
      return { status: 200, body: JSON.stringify(await cua.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/daemon/stop') {
      await cua.stopDaemon();
      return { status: 200, body: JSON.stringify(await cua.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/daemon/restart') {
      await cua.restartDaemon();
      return { status: 200, body: JSON.stringify(await cua.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/permissions/request') {
      const parsed = permissionRequestSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_PERMISSION_KIND');
        error.statusCode = 400;
        throw error;
      }
      return { status: 200, body: JSON.stringify(await cua.requestPermission(parsed.data.kind)) };
    }
    if (method === 'POST' && rawPath === '/api/cua/install') {
      return { status: 200, body: JSON.stringify(await cua.installBinary()) };
    }
    if (method === 'POST' && rawPath === '/api/cua/mcp-sync') {
      const parsed = mcpToggleSchema.safeParse(parseJsonBody(body));
      const enabled = parsed.success && parsed.data.enabled !== undefined ? parsed.data.enabled : true;
      const syncResult = await cua.syncMcp({ disabled: !enabled, refresh: true });
      const status = await cua.getStatus();
      return {
        status: syncResult.conflict ? 409 : 200,
        body: JSON.stringify({ ...syncResult, runtime: status }),
      };
    }
    if (method === 'DELETE' && rawPath === '/api/cua/mcp-sync') {
      const removed = await cua.removeMcp({ refresh: true });
      const status = await cua.getStatus();
      return {
        status: removed.conflict ? 409 : 200,
        body: JSON.stringify({ ...removed, runtime: status }),
      };
    }
    return null;
  };

  const handleBrowserSkillRequest = async ({ method, path: rawPath, body }) => {
    if (method === 'GET' && rawPath === '/api/browserskill/status') {
      return { status: 200, body: JSON.stringify(await browserskill.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/doctor') {
      return { status: 200, body: JSON.stringify(await browserskill.runDoctor()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/daemon/start') {
      await browserskill.startDaemon();
      return { status: 200, body: JSON.stringify(await browserskill.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/daemon/stop') {
      await browserskill.stopDaemon({ onlyIfOwned: false });
      return { status: 200, body: JSON.stringify(await browserskill.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/daemon/restart') {
      await browserskill.restartDaemon();
      return { status: 200, body: JSON.stringify(await browserskill.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/pair') {
      return { status: 200, body: JSON.stringify(await browserskill.createPairingLink()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/sessions/stop') {
      const parsed = stopSessionSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_SESSION_ID');
        error.statusCode = 400;
        throw error;
      }
      return { status: 200, body: JSON.stringify(await browserskill.stopSession(parsed.data.sessionId)) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/install') {
      return { status: 200, body: JSON.stringify(await browserskill.installBinary()) };
    }
    if (method === 'POST' && rawPath === '/api/browserskill/mcp-sync') {
      const parsed = mcpToggleSchema.safeParse(parseJsonBody(body));
      const enabled = parsed.success && parsed.data.enabled !== undefined ? parsed.data.enabled : true;
      const syncResult = await browserskill.syncMcp({ disabled: !enabled, refresh: true });
      const status = await browserskill.getStatus();
      return {
        status: syncResult.conflict ? 409 : 200,
        body: JSON.stringify({ ...syncResult, runtime: status }),
      };
    }
    if (method === 'DELETE' && rawPath === '/api/browserskill/mcp-sync') {
      const removed = await browserskill.removeMcp({ refresh: true });
      const status = await browserskill.getStatus();
      return {
        status: removed.conflict ? 409 : 200,
        body: JSON.stringify({ ...removed, runtime: status }),
      };
    }
    return null;
  };

  const RESERVED_HUD_OPS = new Set(['review', 'review_close', 'quit', 'mascot']);

  const handleSuperPilotRequest = async ({ method, path: rawPath, body }) => {
    if (method === 'GET' && rawPath === '/api/superpilot/status') {
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      throw error;
    }
    if (method === 'POST' && rawPath === '/api/superpilot/doctor') {
      return { status: 200, body: JSON.stringify(await superpilot.runDoctor()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/daemon/start') {
      await superpilot.startDaemon();
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/daemon/stop') {
      await superpilot.stopDaemon({ onlyIfOwned: false });
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/daemon/restart') {
      await superpilot.restartDaemon();
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/emergency-stop') {
      await superpilot.emergencyStop();
      return { status: 200, body: JSON.stringify(await superpilot.getStatus({ afterStop: true })) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/mode') {
      const parsed = pilotModeSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_PILOT_MODE');
        error.statusCode = 400;
        throw error;
      }
      await superpilot.startDaemon();
      await superpilot.setMode(parsed.data.mode);
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/watch') {
      const parsed = pilotToggleSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_WATCH_TOGGLE');
        error.statusCode = 400;
        throw error;
      }
      await superpilot.startDaemon();
      await superpilot.setScreenWatch(parsed.data.enable);
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/mic') {
      const parsed = pilotToggleSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_MIC_TOGGLE');
        error.statusCode = 400;
        throw error;
      }
      await superpilot.startDaemon();
      await superpilot.setMicrophone(parsed.data.enable);
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/tts') {
      const payload = parseJsonBody(body);
      await superpilot.startDaemon();
      await superpilot.setTts(payload);
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/routing-policy') {
      const parsed = pilotRoutingPolicySchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_ROUTING_POLICY');
        error.statusCode = 400;
        throw error;
      }
      return { status: 200, body: JSON.stringify(await superpilot.setRoutingPolicy(parsed.data.policy)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/local-models/prepare') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.prepareLocalSpeechModels(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/capture') {
      await superpilot.startDaemon();
      return { status: 200, body: JSON.stringify(await superpilot.captureFrame(parseJsonBody(body))) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/recognize') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.recognizeScreen(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/chat') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.sendChat(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/voice-session') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.setVoiceSession(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/mascot') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.setMascotVisibility(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/host-window') {
      const payload = parseJsonBody(body);
      if (payload?.action === 'hide') {
        await superpilot.hideHostMainWindow();
      } else if (payload?.action === 'restore') {
        await superpilot.restoreHostMainWindow();
      }
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/highlight') {
      const payload = parseJsonBody(body);
      await superpilot.highlightTargetOnHud(payload);
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/approve') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.resolveApproval(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/feed/clear') {
      superpilot.clearFeed();
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/governance') {
      const payload = parseJsonBody(body);
      return { status: 200, body: JSON.stringify(await superpilot.setGovernance(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/undo') {
      const result = await superpilot.undoLastAction();
      return { status: 200, body: JSON.stringify({ ...result, runtime: await superpilot.getStatus() }) };
    }
    if (method === 'GET' && rawPath === '/api/superpilot/diagnostics') {
      return { status: 200, body: JSON.stringify({ diagnostics: superpilot.getDiagnostics() }) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/diagnostics/clear') {
      superpilot.clearDiagnostics();
      return { status: 200, body: JSON.stringify(await superpilot.getStatus()) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/hud') {
      const payload = parseJsonBody(body);
      const op = String(payload.op || payload.action || '').trim();
      if (!op || RESERVED_HUD_OPS.has(op)) {
        const error = new Error('INVALID_HUD_OP');
        error.statusCode = 400;
        throw error;
      }
      await superpilot.startDaemon();
      return { status: 200, body: JSON.stringify(await superpilot.drawHud(payload)) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/execute') {
      await superpilot.startDaemon();
      return { status: 200, body: JSON.stringify(await superpilot.execute(parseJsonBody(body))) };
    }
    if (method === 'POST' && rawPath === '/api/superpilot/mcp-sync') {
      const parsed = mcpToggleSchema.safeParse(parseJsonBody(body));
      if (!parsed.success) {
        const error = new Error('INVALID_MCP_TOGGLE');
        error.statusCode = 400;
        throw error;
      }
      const enabled = parsed.data.enabled !== undefined ? parsed.data.enabled : true;
      const syncResult = await superpilot.syncMcp({ disabled: !enabled, refresh: true });
      const status = await superpilot.getStatus();
      return {
        status: syncResult.conflict ? 409 : 200,
        body: JSON.stringify({ ...syncResult, runtime: status }),
      };
    }
    if (method === 'DELETE' && rawPath === '/api/superpilot/mcp-sync') {
      const removed = await superpilot.removeMcp({ refresh: true });
      const status = await superpilot.getStatus();
      return {
        status: removed.conflict ? 409 : 200,
        body: JSON.stringify({ ...removed, runtime: status }),
      };
    }
    return null;
  };

  const handleGuestRequest = async ({ guest, method, path: rawPath, body, req = null, res = null }) => {
    if (guest?.id === CUA_GUEST_ID) {
      return handleCuaRequest({ method, path: rawPath, body });
    }
    if (guest?.id === BROWSERSKILL_GUEST_ID) {
      return handleBrowserSkillRequest({ method, path: rawPath, body });
    }
    if (guest?.id === SUPERPILOT_GUEST_ID) {
      if (req && typeof superpilot.captureHttpContext === 'function') {
        await superpilot.captureHttpContext({ req, res }).catch(() => null);
      }
      return handleSuperPilotRequest({ method, path: rawPath, body });
    }
    return null;
  };

  return {
    cua,
    browserskill,
    superpilot,
    mcpBridge,
    refreshCliShims,
    prepareBeforeOpenCodeStart,
    startDaemonsAtStartup,
    initializeAtStartup,
    handleGuestActivated,
    handleGuestDeactivated,
    handleGuestRequest,
    stop,
  };
};
