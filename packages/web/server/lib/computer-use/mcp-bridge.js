import path from 'node:path';
import { z } from 'zod';
import {
  BROWSERSKILL_MCP_NAME,
  CUA_MCP_NAME,
  CUA_SILENT_ENV,
  SUPERWAGIE_MACOS_BUNDLE_ID,
} from './paths.js';

const EXECUTION_TIMEOUT_MS = 30 * 60 * 1_000;

const mcpEntrySchema = z.object({
  type: z.string().optional(),
  command: z.array(z.string()).optional(),
  environment: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
}).passthrough();

const basenameNormalized = (filePath) => path.basename(String(filePath || '')).toLowerCase();

const isOwnedCuaMcpEntry = (entry) => {
  const parsed = mcpEntrySchema.safeParse(entry);
  if (!parsed.success || !Array.isArray(parsed.data.command) || parsed.data.command.length < 2) {
    return false;
  }
  const [executable, subcommand] = parsed.data.command;
  const base = basenameNormalized(executable);
  return (base === 'cua-driver' || base === 'cua-driver.exe')
    && subcommand === 'mcp'
    && parsed.data.environment?.CUA_DRIVER_RS_TELEMETRY_ENABLED === '0';
};

const isOwnedBrowserSkillMcpEntry = (entry) => {
  const parsed = mcpEntrySchema.safeParse(entry);
  if (!parsed.success || !Array.isArray(parsed.data.command) || parsed.data.command.length < 2) {
    return false;
  }
  const [executable, subcommand] = parsed.data.command;
  const base = basenameNormalized(executable);
  return (base === 'bsk' || base === 'bsk.exe')
    && subcommand === 'mcp'
    && Boolean(parsed.data.environment?.BSK_HOME);
};

const entriesMatch = (existing, desired) => {
  const parsed = mcpEntrySchema.safeParse(existing);
  if (!parsed.success) return false;
  return parsed.data.type === desired.type
    && Boolean(parsed.data.disabled) === Boolean(desired.disabled)
    && JSON.stringify(parsed.data.command ?? []) === JSON.stringify(desired.command)
    && JSON.stringify(parsed.data.environment ?? {}) === JSON.stringify(desired.environment);
};

export const createComputerUseMcpBridge = ({
  getMcpConfig,
  createMcpConfig,
  updateMcpConfig,
  deleteMcpConfig,
  refreshOpenCodeAfterConfigChange,
  opencodeConfigDir = '',
}) => {
  const inspectEntry = (mcpName, isOwnedFn) => {
    const raw = getMcpConfig(mcpName);
    const parsed = mcpEntrySchema.safeParse(raw);
    const existing = parsed.success ? parsed.data : null;
    const owned = existing ? isOwnedFn(existing) : false;
    return {
      name: mcpName,
      registered: Boolean(existing),
      enabled: Boolean(existing && existing.disabled !== true),
      disabled: existing?.disabled === true,
      owned,
      conflict: Boolean(existing && !owned),
      command: existing?.command ?? null,
      environment: existing?.environment ?? null,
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

  const applySync = async ({
    mcpName,
    isOwnedFn,
    desired,
    reason,
    refresh = true,
    respectExistingDisabled = false,
  }) => {
    const existing = getMcpConfig(mcpName);
    if (existing && !isOwnedFn(existing)) {
      return {
        ok: false,
        conflict: true,
        changed: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName, isOwnedFn),
      };
    }

    const effectiveDesired = respectExistingDisabled && existing?.disabled === true
      ? { ...desired, disabled: true }
      : desired;

    if (existing && entriesMatch(existing, effectiveDesired)) {
      return {
        ok: true,
        conflict: false,
        changed: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName, isOwnedFn),
      };
    }

    if (existing) {
      updateMcpConfig(mcpName, effectiveDesired);
    } else {
      createMcpConfig(mcpName, effectiveDesired);
    }

    const refreshResult = refresh
      ? await refreshOpenCodeAfterConfigChange?.(reason).catch(() => null)
      : null;

    return {
      ok: true,
      conflict: false,
      changed: true,
      requiresManualRestart: refreshResult?.external === true,
      status: inspectEntry(mcpName, isOwnedFn),
    };
  };

  const applyRemove = async ({ mcpName, isOwnedFn, reason, refresh = true }) => {
    const existing = getMcpConfig(mcpName);
    if (!existing) {
      return {
        ok: true,
        removed: false,
        conflict: false,
        requiresManualRestart: false,
        status: inspectEntry(mcpName, isOwnedFn),
      };
    }
    if (!isOwnedFn(existing)) {
      return {
        ok: false,
        removed: false,
        conflict: true,
        requiresManualRestart: false,
        status: inspectEntry(mcpName, isOwnedFn),
      };
    }
    deleteMcpConfig(mcpName);
    const refreshResult = refresh
      ? await refreshOpenCodeAfterConfigChange?.(reason).catch(() => null)
      : null;
    return {
      ok: true,
      removed: true,
      conflict: false,
      requiresManualRestart: refreshResult?.external === true,
      status: inspectEntry(mcpName, isOwnedFn),
    };
  };

  return {
    cuaStatus: () => inspectEntry(CUA_MCP_NAME, isOwnedCuaMcpEntry),
    browserSkillStatus: () => inspectEntry(BROWSERSKILL_MCP_NAME, isOwnedBrowserSkillMcpEntry),
    syncCua: ({ binaryPath, embedded, socketPath, cuaHome, disabled = false, refresh = true, respectExistingDisabled = false }) => (
      applySync({
        mcpName: CUA_MCP_NAME,
        isOwnedFn: isOwnedCuaMcpEntry,
        desired: buildCuaDesiredEntry({ binaryPath, embedded, socketPath, cuaHome, disabled }),
        reason: 'cua-driver mcp sync',
        refresh,
        respectExistingDisabled,
      })
    ),
    removeCua: ({ refresh = true } = {}) => (
      applyRemove({
        mcpName: CUA_MCP_NAME,
        isOwnedFn: isOwnedCuaMcpEntry,
        reason: 'cua-driver mcp remove',
        refresh,
      })
    ),
    syncBrowserSkill: ({ binaryPath, bskHome, disabled = false, refresh = true, respectExistingDisabled = false }) => (
      applySync({
        mcpName: BROWSERSKILL_MCP_NAME,
        isOwnedFn: isOwnedBrowserSkillMcpEntry,
        desired: buildBrowserSkillDesiredEntry({ binaryPath, bskHome, disabled }),
        reason: 'browser-skill mcp sync',
        refresh,
        respectExistingDisabled,
      })
    ),
    removeBrowserSkill: ({ refresh = true } = {}) => (
      applyRemove({
        mcpName: BROWSERSKILL_MCP_NAME,
        isOwnedFn: isOwnedBrowserSkillMcpEntry,
        reason: 'browser-skill mcp remove',
        refresh,
      })
    ),
  };
};
