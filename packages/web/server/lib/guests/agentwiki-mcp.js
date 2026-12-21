import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const AGENTWIKI_GUEST_ID = 'openchamber-builtin-agentwiki';
export const AGENTWIKI_MCP_NAME = 'agentwiki';
const AGENTWIKI_MCP_EXECUTION_TIMEOUT_MS = 30 * 60 * 1_000;
const CONNECTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const syncPayloadSchema = z.object({
  command: z.array(z.string().min(1)).length(5),
  agentWikiHome: z.string().min(1).optional(),
  electronRunAsNode: z.boolean().optional(),
}).passthrough();

const isStandaloneNodeExecutable = (executablePath) => (
  /^node(?:\.exe)?$/i.test(path.posix.basename(String(executablePath).replace(/\\/g, '/')))
);

const mcpEntrySchema = z.object({
  command: z.array(z.string()).optional(),
  environment: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
}).passthrough();

const defaultResolveAgentWikiHome = () => {
  const configured = process.env.AGENTWIKI_HOME?.trim();
  if (configured && path.isAbsolute(configured)) return path.resolve(configured);
  return os.homedir();
};

export const isOwnedAgentWikiMcpEntry = (entry) => {
  const parsed = mcpEntrySchema.safeParse(entry);
  if (!parsed.success) return false;
  const serialized = JSON.stringify(parsed.data.command ?? parsed.data).toLowerCase();
  return serialized.includes('agentwiki-local-sync');
};

export const isValidAgentWikiGatewayCommand = (command) => {
  const parsed = z.array(z.string().min(1)).length(5).safeParse(command);
  if (!parsed.success) return false;
  const [nodePath, cliPath, subcommand, flag, connectionId] = parsed.data;
  if (!path.isAbsolute(nodePath) || !path.isAbsolute(cliPath)) return false;
  const normalizedCli = cliPath.split('\\').join('/');
  if (!normalizedCli.endsWith('/node_modules/@neomei/agentwiki-local-sync/dist/cli.js')) return false;
  if (subcommand !== 'gateway' || flag !== '--connection') return false;
  return CONNECTION_ID_RE.test(connectionId);
};

export const createAgentWikiMcpBridge = ({
  getMcpConfig,
  createMcpConfig,
  updateMcpConfig,
  deleteMcpConfig,
  refreshOpenCodeAfterConfigChange,
  opencodeConfigDir = '',
  resolveAgentWikiHome = defaultResolveAgentWikiHome,
}) => {
  const readStatus = () => {
    const raw = getMcpConfig(AGENTWIKI_MCP_NAME);
    const parsed = mcpEntrySchema.safeParse(raw);
    const existing = parsed.success ? parsed.data : null;
    const owned = existing ? isOwnedAgentWikiMcpEntry(existing) : false;
    return {
      registered: Boolean(existing),
      disabled: existing?.disabled === true,
      ownedByAgentWiki: owned,
      conflict: Boolean(existing && !owned),
      command: existing?.command ?? null,
      environment: existing?.environment ?? null,
      opencodeConfigDir,
      agentWikiHome: resolveAgentWikiHome(),
    };
  };

  const sync = async (payload = {}) => {
    const parsed = syncPayloadSchema.safeParse(payload);
    if (!parsed.success || !isValidAgentWikiGatewayCommand(parsed.data.command)) {
      const error = new Error('INVALID_COMMAND: expected [nodePath, cliPath, "gateway", "--connection", connectionId]');
      error.statusCode = 400;
      throw error;
    }

    const rawHome = parsed.data.agentWikiHome?.trim();
    const requestedHome = rawHome && path.isAbsolute(rawHome)
      ? path.resolve(rawHome)
      : resolveAgentWikiHome();

    const existing = getMcpConfig(AGENTWIKI_MCP_NAME);
    if (existing && !isOwnedAgentWikiMcpEntry(existing)) {
      const error = new Error('CONFIG_CONFLICT: an unrelated MCP server already uses the name "agentwiki"');
      error.statusCode = 409;
      throw error;
    }

    const environment = { AGENTWIKI_HOME: requestedHome };
    if (parsed.data.electronRunAsNode === true || !isStandaloneNodeExecutable(parsed.data.command[0])) {
      environment.ELECTRON_RUN_AS_NODE = '1';
    }

    const entry = {
      type: 'local',
      command: parsed.data.command,
      environment,
      disabled: false,
      timeout: { execution: AGENTWIKI_MCP_EXECUTION_TIMEOUT_MS },
    };

    if (existing) {
      updateMcpConfig(AGENTWIKI_MCP_NAME, entry);
    } else {
      createMcpConfig(AGENTWIKI_MCP_NAME, entry);
    }

    const refresh = await refreshOpenCodeAfterConfigChange?.('agentwiki mcp sync').catch(() => null);
    return {
      ok: true,
      requiresManualRestart: refresh?.external === true,
      status: readStatus(),
    };
  };

  const remove = async () => {
    const existing = getMcpConfig(AGENTWIKI_MCP_NAME);
    if (!existing) {
      return { ok: true, removed: false, status: readStatus() };
    }
    if (!isOwnedAgentWikiMcpEntry(existing)) {
      const error = new Error('CONFIG_CONFLICT: refusing to remove an unrelated "agentwiki" MCP server');
      error.statusCode = 409;
      throw error;
    }
    deleteMcpConfig(AGENTWIKI_MCP_NAME);
    const refresh = await refreshOpenCodeAfterConfigChange?.('agentwiki mcp remove').catch(() => null);
    return {
      ok: true,
      removed: true,
      requiresManualRestart: refresh?.external === true,
      status: readStatus(),
    };
  };

  return {
    status: readStatus,
    sync,
    remove,
  };
};
