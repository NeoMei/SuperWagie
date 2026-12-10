import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { asJsonRow, asJsonString, isJsonRow, parseJsonValue } from '../shared/json.ts';
import { webOriginOfServerUrl } from '../shared/protocol.ts';
import type { ConnectionClient, ConnectionSummary } from '../shared/types.ts';

export interface LocalSyncConnection {
  id: string;
  serverUrl: string;
  agentId: string;
  credentialId: string;
  pluginVersion: string;
  client: ConnectionClient;
  mcpName: string;
  spaceId?: string;
}

export interface LocalSyncConfig {
  version: 1;
  defaultConnectionId?: string;
  connections: Record<string, LocalSyncConnection>;
}

export interface CredentialEntry {
  apiKey: string;
  syncDeviceCredential?: string;
}

export interface CredentialFile {
  version: 2;
  credentials: Record<string, CredentialEntry>;
}

const VALID_CLIENTS: ReadonlySet<string> = new Set(['codex', 'claude', 'opencode', 'workbuddy', 'generic']);

function parseClient(value: string): ConnectionClient {
  if (VALID_CLIENTS.has(value)) {
    // SAFETY: VALID_CLIENTS contains exactly the ConnectionClient union literals.
    return value as ConnectionClient;
  }
  return 'opencode';
}

export function resolveAgentWikiHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.AGENTWIKI_HOME?.trim();
  if (configured && isAbsolute(configured)) return resolve(configured);
  return homedir();
}

export function configFilePath(home: string): string {
  return join(home, '.agentwiki', 'local-sync.json');
}

export function credentialsFilePath(home: string): string {
  return join(home, '.agentwiki', 'credentials.json');
}

function isNotFound(error: Error | string | null | undefined): boolean {
  if (error instanceof Error && 'code' in error) {
    // SAFETY: checked `error instanceof Error && 'code' in error` immediately above.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  return false;
}

async function readJsonFile(filePath: string): Promise<ReturnType<typeof parseJsonValue>> {
  try {
    const raw = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
    return parseJsonValue(raw);
  } catch (error) {
    if (error instanceof Error && isNotFound(error)) return null;
    throw error;
  }
}

async function writeJsonAtomically(filePath: string, value: LocalSyncConfig | CredentialFile): Promise<void> {
  const dir = join(filePath, '..');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${randomUUID()}.tmp`);
  const content = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, filePath);
    await chmod(filePath, 0o600).catch(() => undefined);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export async function loadLocalConfig(home: string): Promise<LocalSyncConfig> {
  const parsed = await readJsonFile(configFilePath(home));
  if (!parsed || !isJsonRow(parsed)) {
    return { version: 1, connections: {} };
  }
  const rawConnections = asJsonRow(parsed.connections);
  const connections: Record<string, LocalSyncConnection> = {};
  for (const [id, entry] of Object.entries(rawConnections)) {
    if (!isJsonRow(entry)) continue;
    const entryId = asJsonString(entry.id);
    const serverUrl = asJsonString(entry.serverUrl);
    const agentId = asJsonString(entry.agentId);
    const credentialId = asJsonString(entry.credentialId);
    if (!entryId || !serverUrl || !agentId || !credentialId) continue;

    const conn: LocalSyncConnection = {
      id: entryId,
      serverUrl,
      agentId,
      credentialId,
      pluginVersion: asJsonString(entry.pluginVersion) || '0.13.8',
      client: parseClient(asJsonString(entry.client)),
      mcpName: asJsonString(entry.mcpName) || 'agentwiki',
    };
    const spaceId = asJsonString(entry.spaceId);
    if (spaceId) conn.spaceId = spaceId;
    connections[id] = conn;
  }
  const requestedDefault = asJsonString(parsed.defaultConnectionId);
  const defaultConnectionId = requestedDefault && connections[requestedDefault]
    ? requestedDefault
    : Object.keys(connections)[0];
  const result: LocalSyncConfig = { version: 1, connections };
  if (defaultConnectionId) result.defaultConnectionId = defaultConnectionId;
  return result;
}

export async function loadLocalCredentials(home: string): Promise<CredentialFile> {
  const parsed = await readJsonFile(credentialsFilePath(home));
  if (!parsed || !isJsonRow(parsed)) {
    return { version: 2, credentials: {} };
  }
  const rawCredentials = asJsonRow(parsed.credentials);
  const credentials: Record<string, CredentialEntry> = {};
  for (const [credId, entry] of Object.entries(rawCredentials)) {
    if (!isJsonRow(entry)) continue;
    const apiKey = asJsonString(entry.apiKey);
    if (!apiKey) continue;
    const item: CredentialEntry = { apiKey };
    const deviceCred = asJsonString(entry.syncDeviceCredential);
    if (deviceCred) item.syncDeviceCredential = deviceCred;
    credentials[credId] = item;
  }
  return { version: 2, credentials };
}

export async function saveConnectionAndCredential(
  home: string,
  connection: LocalSyncConnection,
  apiKey: string,
): Promise<void> {
  const [config, credentials] = await Promise.all([
    loadLocalConfig(home),
    loadLocalCredentials(home),
  ]);
  const prevSecret = credentials.credentials[connection.credentialId];
  const secretEntry: CredentialEntry = { apiKey };
  if (prevSecret?.apiKey === apiKey && prevSecret.syncDeviceCredential) {
    secretEntry.syncDeviceCredential = prevSecret.syncDeviceCredential;
  }
  const nextCredentials: CredentialFile = {
    version: 2,
    credentials: {
      ...credentials.credentials,
      [connection.credentialId]: secretEntry,
    },
  };
  const nextConfig: LocalSyncConfig = {
    version: 1,
    defaultConnectionId: connection.id,
    connections: {
      ...config.connections,
      [connection.id]: connection,
    },
  };
  await writeJsonAtomically(credentialsFilePath(home), nextCredentials);
  await writeJsonAtomically(configFilePath(home), nextConfig);
}

export async function removeLocalConnection(
  home: string,
  connectionId: string,
  deleteCredential = false,
): Promise<{ removed: boolean }> {
  const config = await loadLocalConfig(home);
  const existing = config.connections[connectionId];
  if (!existing) return { removed: false };
  delete config.connections[connectionId];
  const remainingIds = Object.keys(config.connections);
  if (config.defaultConnectionId === connectionId) {
    config.defaultConnectionId = remainingIds[0];
  }
  await writeJsonAtomically(configFilePath(home), config);
  if (deleteCredential) {
    const credentials = await loadLocalCredentials(home);
    const stillUsed = Object.values(config.connections).some((c) => c.credentialId === existing.credentialId);
    if (!stillUsed && credentials.credentials[existing.credentialId]) {
      delete credentials.credentials[existing.credentialId];
      await writeJsonAtomically(credentialsFilePath(home), credentials);
    }
  }
  return { removed: true };
}

export async function setDefaultConnection(home: string, connectionId: string): Promise<boolean> {
  const config = await loadLocalConfig(home);
  if (!config.connections[connectionId]) return false;
  config.defaultConnectionId = connectionId;
  await writeJsonAtomically(configFilePath(home), config);
  return true;
}

export async function resolveActiveConnection(
  home: string,
  connectionId?: string,
): Promise<{ connection: LocalSyncConnection; apiKey: string } | null> {
  const [config, credentials] = await Promise.all([
    loadLocalConfig(home),
    loadLocalCredentials(home),
  ]);
  const id = connectionId || config.defaultConnectionId;
  if (!id || !config.connections[id]) return null;
  const connection = config.connections[id];
  const secret = credentials.credentials[connection.credentialId];
  if (!secret?.apiKey) return null;
  return { connection, apiKey: secret.apiKey };
}

export function toConnectionSummary(
  connection: LocalSyncConnection,
  credentials: CredentialFile,
): ConnectionSummary {
  const summary: ConnectionSummary = {
    id: connection.id,
    serverUrl: connection.serverUrl,
    webUrl: webOriginOfServerUrl(connection.serverUrl),
    agentId: connection.agentId,
    credentialId: connection.credentialId,
    pluginVersion: connection.pluginVersion,
    client: connection.client,
    mcpName: connection.mcpName,
    hasCredential: Boolean(credentials.credentials[connection.credentialId]?.apiKey),
  };
  if (connection.spaceId) summary.spaceId = connection.spaceId;
  return summary;
}
