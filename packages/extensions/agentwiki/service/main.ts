import http from 'node:http';
import os from 'node:os';
import {
  asJsonRow,
  asJsonString,
  isJsonText,
  parseJsonValue,
  type JsonRow,
} from '../shared/json.ts';
import {
  AGENT_ACCESS_ROLES,
  DEFAULT_AGENTWIKI_SERVER_URL,
  redactSecrets,
  type AgentAccessRole,
} from '../shared/protocol.ts';
import type { ServiceStatusPayload } from '../shared/types.ts';
import { AgentWikiMcpClient, AgentWikiMcpError } from './mcp-client.ts';
import { AgentWikiOnboardManager } from './onboard.ts';
import {
  buildRecommendedMcpCommand,
  ensureGatewayRuntime,
  inspectRuntimeStatus,
  localGatewayCommand,
} from './runtime.ts';
import {
  loadLocalConfig,
  loadLocalCredentials,
  removeLocalConnection,
  resolveActiveConnection,
  resolveAgentWikiHome,
  setDefaultConnection,
  toConnectionSummary,
} from './store.ts';

// Stay out of the package directory so Windows upgrades can replace it cleanly.
process.chdir(os.tmpdir());

interface OutboundProxyConfig {
  NO_PROXY: string;
  HTTP_PROXY?: string;
  HTTPS_PROXY?: string;
}

function applyOutboundProxyFromEnv(env: NodeJS.ProcessEnv = process.env): void {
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
}

applyOutboundProxyFromEnv();

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const HOME = resolveAgentWikiHome(process.env);
const onboard = new AgentWikiOnboardManager({ home: HOME });

interface RuntimeInstallJob {
  running: boolean;
  ok: boolean | null;
  error: string | null;
  version: string | null;
  command: string[] | null;
  electronRunAsNode: boolean;
}

let installJob: RuntimeInstallJob = {
  running: false,
  ok: null,
  error: null,
  version: null,
  command: null,
  electronRunAsNode: false,
};

function parseRole(raw: string): AgentAccessRole {
  for (const role of AGENT_ACCESS_ROLES) {
    if (role === raw) return role;
  }
  return 'editor';
}

function sendJson<T>(res: http.ServerResponse, status: number, body: T): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage): Promise<JsonRow> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return asJsonRow(parseJsonValue(text) ?? undefined);
}

async function buildStatus(requestedConnectionId?: string): Promise<ServiceStatusPayload> {
  const [config, credentials] = await Promise.all([
    loadLocalConfig(HOME),
    loadLocalCredentials(HOME),
  ]);
  const summaries = Object.values(config.connections).map((conn) => toConnectionSummary(conn, credentials));
  const selectedId = requestedConnectionId || config.defaultConnectionId;
  const active = summaries.find((c) => c.id === selectedId) ?? summaries[0] ?? null;
  const runtime = await inspectRuntimeStatus(HOME, active?.id);
  return {
    connected: Boolean(active && active.hasCredential),
    defaultServerUrl: DEFAULT_AGENTWIKI_SERVER_URL,
    agentWikiHome: HOME,
    connection: active,
    connections: summaries,
    runtime,
    recommendedCommand: active ? buildRecommendedMcpCommand(runtime, active.id) : null,
  };
}

async function requireMcpClient(connectionId?: string): Promise<{ client: AgentWikiMcpClient; connectionId: string; serverUrl: string }> {
  const active = await resolveActiveConnection(HOME, connectionId);
  if (!active) {
    throw new AgentWikiMcpError('NOT_CONNECTED', 'No active AgentWiki connection configured', 409);
  }
  return {
    client: new AgentWikiMcpClient(active.connection.serverUrl, active.apiKey),
    connectionId: active.connection.id,
    serverUrl: active.connection.serverUrl,
  };
}

function startRuntimeInstall(connectionId?: string): RuntimeInstallJob {
  if (installJob.running) return installJob;
  installJob = { running: true, ok: null, error: null, version: null, command: null, electronRunAsNode: false };
  void ensureGatewayRuntime(HOME)
    .then(async (runtime) => {
      const config = await loadLocalConfig(HOME);
      const id = connectionId || config.defaultConnectionId;
      installJob = {
        running: false,
        ok: true,
        error: null,
        version: runtime.version,
        command: id ? localGatewayCommand(runtime, id) : null,
        electronRunAsNode: runtime.electronRunAsNode === true,
      };
    })
    .catch((error: Error | string) => {
      installJob = {
        running: false,
        ok: false,
        error: redactSecrets(error instanceof Error ? error.message : String(error)),
        version: null,
        command: null,
        electronRunAsNode: false,
      };
    });
  return installJob;
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (req.headers.authorization !== `Bearer ${token}`) {
    sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = req.method ?? 'GET';
  const pathname = url.pathname;
  const connectionId = url.searchParams.get('connectionId') || undefined;

  if (method === 'GET' && pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'GET' && pathname === '/status') {
    sendJson(res, 200, await buildStatus(connectionId));
    return;
  }

  if (method === 'POST' && pathname === '/runtime/install') {
    const body = await readJsonBody(req);
    sendJson(res, 200, startRuntimeInstall(asJsonString(body.connectionId) || connectionId));
    return;
  }

  if (method === 'GET' && pathname === '/runtime/install-status') {
    sendJson(res, 200, installJob);
    return;
  }

  if (method === 'POST' && pathname === '/onboard/start') {
    const body = await readJsonBody(req);
    const session = await onboard.start(asJsonString(body.serverUrl) || undefined);
    sendJson(res, 200, session);
    return;
  }

  if (method === 'POST' && pathname === '/onboard/poll') {
    const body = await readJsonBody(req);
    const session = await onboard.poll(asJsonString(body.sessionId));
    sendJson(res, 200, session);
    return;
  }

  if (method === 'POST' && pathname === '/onboard/complete') {
    const body = await readJsonBody(req);
    const session = await onboard.complete({
      sessionId: asJsonString(body.sessionId),
      spaceMode: body.spaceMode === 'create' ? 'create' : 'existing',
      spaceId: asJsonString(body.spaceId) || undefined,
      spaceName: asJsonString(body.spaceName) || undefined,
      agentName: asJsonString(body.agentName),
      role: parseRole(asJsonString(body.role)),
    });
    sendJson(res, 200, session);
    return;
  }

  if (method === 'POST' && pathname === '/onboard/attach-code') {
    const body = await readJsonBody(req);
    const result = await onboard.attachByCode(asJsonString(body.serverUrl) || undefined, asJsonString(body.code));
    const credentials = await loadLocalCredentials(HOME);
    sendJson(res, 200, {
      ok: true,
      connection: toConnectionSummary(result.connection, credentials),
      recommendedCommand: result.recommendedCommand,
      runtimeInstalled: result.runtimeInstalled,
    });
    return;
  }

  if (method === 'POST' && pathname === '/connections/default') {
    const body = await readJsonBody(req);
    const updated = await setDefaultConnection(HOME, asJsonString(body.connectionId));
    if (!updated) {
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Connection not found' });
      return;
    }
    sendJson(res, 200, await buildStatus());
    return;
  }

  if (method === 'POST' && pathname === '/connections/disconnect') {
    const body = await readJsonBody(req);
    const targetId = asJsonString(body.connectionId) || (await loadLocalConfig(HOME)).defaultConnectionId;
    if (!targetId) {
      sendJson(res, 200, { ok: true, removed: false });
      return;
    }
    const result = await removeLocalConnection(HOME, targetId, body.deleteCredential === true);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  if (method === 'GET' && pathname === '/doctor') {
    sendJson(res, 200, await onboard.doctor(connectionId));
    return;
  }

  if (method === 'GET' && pathname === '/spaces') {
    const { client } = await requireMcpClient(connectionId);
    const spaces = await client.listSpaces();
    sendJson(res, 200, { spaces });
    return;
  }

  if (method === 'GET' && pathname === '/tree') {
    const spaceId = url.searchParams.get('spaceId') || '';
    if (!spaceId) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId is required' });
      return;
    }
    const skip = Number.parseInt(url.searchParams.get('skip') || '0', 10) || 0;
    const take = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('take') || '60', 10) || 60));
    const { client } = await requireMcpClient(connectionId);
    const [folderResult, pageResult] = await Promise.all([
      client.listFolders(spaceId),
      client.listPages(spaceId, skip, take),
    ]);
    sendJson(res, 200, {
      spaceId,
      treeRevision: folderResult.treeRevision,
      folders: folderResult.folders,
      pages: pageResult.pages,
      total: pageResult.total,
    });
    return;
  }

  if (method === 'GET' && pathname === '/search') {
    const query = (url.searchParams.get('q') || '').trim();
    const spaceId = url.searchParams.get('spaceId') || undefined;
    const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    if (!query) {
      sendJson(res, 200, { pages: [] });
      return;
    }
    const { client } = await requireMcpClient(connectionId);
    const pages = await client.searchPages(query, spaceId, limit);
    sendJson(res, 200, { pages });
    return;
  }

  if (method === 'GET' && pathname === '/page') {
    const spaceId = url.searchParams.get('spaceId') || '';
    const pageId = url.searchParams.get('pageId') || '';
    if (!spaceId || !pageId) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId and pageId are required' });
      return;
    }
    const { client } = await requireMcpClient(connectionId);
    const page = await client.getPage(spaceId, pageId);
    sendJson(res, 200, { page });
    return;
  }

  if (method === 'POST' && pathname === '/pages/propose') {
    const body = await readJsonBody(req);
    const spaceId = asJsonString(body.spaceId);
    const title = asJsonString(body.title).trim();
    const content = asJsonString(body.content);
    const folderId = body.folderId === null ? null : (asJsonString(body.folderId) || undefined);
    if (!spaceId || !title) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId and title are required' });
      return;
    }
    const { client } = await requireMcpClient(asJsonString(body.connectionId) || connectionId);
    const result = await client.proposePage({ spaceId, title, content, folderId });
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  if (method === 'POST' && pathname === '/pages/propose-update') {
    const body = await readJsonBody(req);
    const spaceId = asJsonString(body.spaceId);
    const pageId = asJsonString(body.pageId);
    const expectedUpdatedAt = asJsonString(body.expectedUpdatedAt);
    if (!spaceId || !pageId || !expectedUpdatedAt) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId, pageId, and expectedUpdatedAt are required' });
      return;
    }
    const { client } = await requireMcpClient(asJsonString(body.connectionId) || connectionId);
    const updateInput: Parameters<AgentWikiMcpClient['proposePageUpdate']>[0] = {
      spaceId,
      pageId,
      expectedUpdatedAt,
    };
    if (isJsonText(body.title)) updateInput.title = body.title;
    if (isJsonText(body.content)) updateInput.content = body.content;
    if (body.folderId === null) updateInput.folderId = null;
    else if (isJsonText(body.folderId)) updateInput.folderId = body.folderId;
    const result = await client.proposePageUpdate(updateInput);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  if (method === 'GET' && pathname === '/sources') {
    const spaceId = url.searchParams.get('spaceId') || '';
    if (!spaceId) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId is required' });
      return;
    }
    const { client } = await requireMcpClient(connectionId);
    const sources = await client.listSources(spaceId);
    sendJson(res, 200, { sources });
    return;
  }

  if (method === 'POST' && pathname === '/sources/run') {
    const body = await readJsonBody(req);
    const spaceId = asJsonString(body.spaceId);
    const sourceId = asJsonString(body.sourceId);
    if (!spaceId || !sourceId) {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'spaceId and sourceId are required' });
      return;
    }
    const { client } = await requireMcpClient(asJsonString(body.connectionId) || connectionId);
    const run = await client.startSourceRun(spaceId, sourceId);
    sendJson(res, 200, { ok: true, ...run });
    return;
  }

  if (method === 'GET' && pathname === '/reviews') {
    const spaceId = url.searchParams.get('spaceId') || undefined;
    const { client } = await requireMcpClient(connectionId);
    const reviews = await client.listReviews(spaceId);
    sendJson(res, 200, { reviews });
    return;
  }

  sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown route' });
}

const server = http.createServer((req, res) => {
  void handle(req, res).catch((error: Error | string) => {
    const status = error instanceof AgentWikiMcpError ? error.status : 500;
    const code = error instanceof AgentWikiMcpError ? error.code : 'INTERNAL_ERROR';
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    console.error('agentwiki service request failed:', message);
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, code, error: message });
    } else {
      res.end();
    }
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`agentwiki panel service listening on 127.0.0.1:${port}`);
});
