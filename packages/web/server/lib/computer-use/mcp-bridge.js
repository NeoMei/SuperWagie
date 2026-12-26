import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  BROWSERSKILL_MCP_NAME,
  CUA_MCP_NAME,
  CUA_SILENT_ENV,
  SUPERPILOT_MCP_NAME,
  SUPERWAGIE_MACOS_BUNDLE_ID,
} from './paths.js';

const EXECUTION_TIMEOUT_MS = 30 * 60 * 1_000;

const mcpEntrySchema = z.object({
  type: z.string().optional(),
  command: z.array(z.string()).optional(),
  environment: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
}).passthrough();

// Object key order can change on a config rewrite. Argument order matters.
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value, (_key, item) => {
  if (!item || Array.isArray(item) || !(item instanceof Object)) return item;
  return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
})).digest('hex');

const matchesWrite = (entry, desired) => {
  if (!entry) return false;
  const { sourcePath: _path, sectionKey: _key, legacySibling, ...contents } = entry;
  return legacySibling === undefined && fingerprint(contents) === fingerprint(desired);
};

export const createComputerUseMcpBridge = ({
  openchamberDataDir,
  getMcpConfig,
  createMcpConfig,
  updateMcpConfig,
  deleteMcpConfig,
  refreshOpenCodeAfterConfigChange,
  opencodeConfigDir = '',
}) => {
  const receipts = path.join(openchamberDataDir, 'computer-use', 'mcp');
  const receiptPath = (name) => path.join(receipts, name + '.sha256');
  const digest = (name, entry) => fingerprint({ name, opencodeConfigDir, entry });

  const isOwned = (name, entry) => {
    if (!entry) return false;
    try {
      return fs.readFileSync(receiptPath(name), 'utf8') === digest(name, entry);
    } catch {
      return false;
    }
  };

  const recordWrite = (name, desired) => {
    const written = getMcpConfig(name);
    if (!matchesWrite(written, desired)) throw new Error('MCP configuration changed during sync');
    const target = receiptPath(name);
    const temporary = target + '.' + randomUUID();
    try {
      fs.writeFileSync(temporary, digest(name, written), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, target);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  };

  const inspectEntry = (mcpName) => {
    const raw = getMcpConfig(mcpName);
    const parsed = mcpEntrySchema.safeParse(raw);
    const existing = parsed.success ? parsed.data : null;
    const owned = isOwned(mcpName, raw);
    return {
      name: mcpName,
      registered: raw != null,
      enabled: Boolean(existing && existing.disabled !== true),
      disabled: existing?.disabled === true,
      owned,
      conflict: raw != null && !owned,
      command: owned ? existing?.command : null,
      environment: owned ? existing?.environment : null,
      opencodeConfigDir,
    };
  };

  const buildCuaDesiredEntry = ({ binaryPath, embedded, socketPath, cuaHome, disabled = false }) => {
    const command = [
      binaryPath,
      'mcp',
      ...(embedded ? ['--embedded'] : []),
      ...(socketPath ? ['--socket', socketPath] : []),
    ];
    const environment = { ...CUA_SILENT_ENV };
    if (cuaHome) {
      environment.CUA_DRIVER_RS_HOME = cuaHome;
    }
    if (embedded) {
      environment.CUA_DRIVER_EMBEDDED = '1';
      environment.CUA_DRIVER_HOST_BUNDLE_ID = SUPERWAGIE_MACOS_BUNDLE_ID;
    }
    return {
      type: 'local',
      command,
      environment,
      disabled: Boolean(disabled),
      timeout: { execution: EXECUTION_TIMEOUT_MS },
    };
  };

  const buildBrowserSkillDesiredEntry = ({ binaryPath, bskHome, disabled = false }) => ({
    type: 'local',
    command: [binaryPath, 'mcp'],
    environment: { BSK_HOME: bskHome },
    disabled: Boolean(disabled),
    timeout: { execution: EXECUTION_TIMEOUT_MS },
  });

  const buildSuperPilotDesiredEntry = ({ binaryPath, embedded, socketPath, rpcToken, resourcesPath, disabled = false }) => {
    const command = [
      binaryPath,
      'mcp',
      ...(socketPath ? ['--socket', socketPath] : []),
    ];
    const environment = { ...CUA_SILENT_ENV };
    if (embedded) {
      environment.SUPERPILOT_EMBEDDED = '1';
      environment.SUPERPILOT_HOST_BUNDLE_ID = SUPERWAGIE_MACOS_BUNDLE_ID;
    }
    if (socketPath) {
      environment.SUPERPILOT_SOCKET = socketPath;
    }
    if (rpcToken) {
      environment.SUPERPILOT_RPC_TOKEN = rpcToken;
    }
    if (resourcesPath) {
      environment.SUPERPILOT_RESOURCES_PATH = resourcesPath;
    }
    return {
      type: 'local',
      command,
      environment,
      disabled: Boolean(disabled),
      timeout: { execution: EXECUTION_TIMEOUT_MS },
    };
  };

  const applySync = async ({
    mcpName,
    desired,
    reason,
    refresh = true,
    respectExistingDisabled = false,
  }) => {
    const existing = getMcpConfig(mcpName);
    if (existing != null && !isOwned(mcpName, existing)) {
      return {
        ok: false,
        conflict: true,
        changed: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName),
      };
    }

    const effectiveDesired = respectExistingDisabled && existing?.disabled === true
      ? { ...desired, disabled: true }
      : desired;

    if (existing && matchesWrite(existing, effectiveDesired)) {
      return {
        ok: true,
        conflict: false,
        changed: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName),
      };
    }

    fs.mkdirSync(receipts, { recursive: true, mode: 0o700 });
    if (existing) {
      updateMcpConfig(mcpName, effectiveDesired);
    } else {
      createMcpConfig(mcpName, effectiveDesired);
    }
    recordWrite(mcpName, effectiveDesired);

    const refreshResult = refresh
      ? await refreshOpenCodeAfterConfigChange?.(reason).catch(() => null)
      : null;

    return {
      ok: true,
      conflict: false,
      changed: true,
      requiresManualRestart: refreshResult?.external === true,
      status: inspectEntry(mcpName),
    };
  };

  const applyRemove = async ({ mcpName, reason, refresh = true }) => {
    const existing = getMcpConfig(mcpName);
    if (!existing) {
      return {
        ok: true,
        removed: false,
        conflict: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName),
      };
    }
    if (!isOwned(mcpName, existing)) {
      return {
        ok: false,
        removed: false,
        conflict: true,
        requiresManualRestart: false,
        status: inspectEntry(mcpName),
      };
    }
    fs.rmSync(receiptPath(mcpName), { force: true });
    deleteMcpConfig(mcpName);
    const refreshResult = refresh
      ? await refreshOpenCodeAfterConfigChange?.(reason).catch(() => null)
      : null;
    return {
      ok: true,
      removed: true,
      conflict: false,
      requiresManualRestart: refreshResult?.external === true,
      status: inspectEntry(mcpName),
    };
  };

  return {
    cuaStatus: () => inspectEntry(CUA_MCP_NAME),
    browserSkillStatus: () => inspectEntry(BROWSERSKILL_MCP_NAME),
    syncCua: ({ binaryPath, embedded, socketPath, cuaHome, disabled = false, refresh = true, respectExistingDisabled = false }) => (
      applySync({
        mcpName: CUA_MCP_NAME,
        desired: buildCuaDesiredEntry({ binaryPath, embedded, socketPath, cuaHome, disabled }),
        reason: 'cua-driver mcp sync',
        refresh,
        respectExistingDisabled,
      })
    ),
    removeCua: ({ refresh = true } = {}) => (
      applyRemove({
        mcpName: CUA_MCP_NAME,
        reason: 'cua-driver mcp remove',
        refresh,
      })
    ),
    syncBrowserSkill: ({ binaryPath, bskHome, disabled = false, refresh = true, respectExistingDisabled = false }) => (
      applySync({
        mcpName: BROWSERSKILL_MCP_NAME,
        desired: buildBrowserSkillDesiredEntry({ binaryPath, bskHome, disabled }),
        reason: 'browser-skill mcp sync',
        refresh,
        respectExistingDisabled,
      })
    ),
    removeBrowserSkill: ({ refresh = true } = {}) => (
      applyRemove({
        mcpName: BROWSERSKILL_MCP_NAME,
        reason: 'browser-skill mcp remove',
        refresh,
      })
    ),
    superPilotStatus: () => inspectEntry(SUPERPILOT_MCP_NAME),
    syncSuperPilot: ({ binaryPath, embedded, socketPath, rpcToken, resourcesPath, disabled = false, refresh = true, respectExistingDisabled = false }) => (
      applySync({
        mcpName: SUPERPILOT_MCP_NAME,
        desired: buildSuperPilotDesiredEntry({ binaryPath, embedded, socketPath, rpcToken, resourcesPath, disabled }),
        reason: 'superpilot mcp sync',
        refresh,
        respectExistingDisabled,
      })
    ),
    removeSuperPilot: ({ refresh = true } = {}) => (
      applyRemove({
        mcpName: SUPERPILOT_MCP_NAME,
        reason: 'superpilot mcp remove',
        refresh,
      })
    ),
  };
};
