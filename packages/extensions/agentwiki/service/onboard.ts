import { randomUUID } from 'node:crypto';
import {
  asJsonArray,
  asJsonNumber,
  asJsonRow,
  asJsonString,
  parseJsonValue,
  type FetchLike,
} from '../shared/json.ts';
import {
  AGENT_ACCESS_ROLES,
  DEFAULT_AGENTWIKI_SERVER_URL,
  GATEWAY_MCP_NAME,
  GATEWAY_PACKAGE_VERSION,
  apiEndpoint,
  connectionIdForCode,
  hashServerPlan,
  normalizeServerBaseUrl,
  redactSecrets,
  type AgentAccessRole,
  type ServerPlan,
} from '../shared/protocol.ts';
import type {
  DoctorCheckItem,
  DoctorResultPayload,
  OnboardCompleteInput,
  OnboardSessionView,
} from '../shared/types.ts';
import { AgentWikiMcpClient } from './mcp-client.ts';
import {
  buildRecommendedMcpCommand,
  detectInstalledRuntime,
  inspectRuntimeStatus,
  localGatewayCommand,
} from './runtime.ts';
import {
  loadLocalConfig,
  loadLocalCredentials,
  resolveActiveConnection,
  saveConnectionAndCredential,
  toConnectionSummary,
  type LocalSyncConnection,
} from './store.ts';

interface InternalOnboardSession {
  sessionId: string;
  serverBaseUrl: string;
  stage: OnboardSessionView['stage'];
  deviceCode: string;
  authorizationUrl: string;
  userCode?: string;
  expiresAt: number;
  pollAfter: number;
  pollIntervalMs: number;
  onboardingToken?: string;
  tokenExpiresAt?: number;
  spaces?: Array<{ id: string; name: string }>;
  connection?: LocalSyncConnection;
  recommendedCommand?: string[] | null;
  error?: { code: string; message: string; retryable: boolean } | null;
}

export interface OnboardManagerDeps {
  home: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  detectRuntime?: (home: string) => Promise<{ nodePath: string; cliPath: string; version: string } | null>;
}

export class AgentWikiOnboardManager {
  private readonly sessions = new Map<string, InternalOnboardSession>();
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly detectRuntimeFn: (home: string) => Promise<{ nodePath: string; cliPath: string; version: string } | null>;

  constructor(private readonly deps: OnboardManagerDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
    this.detectRuntimeFn = deps.detectRuntime ?? ((home) => detectInstalledRuntime(home));
  }

  private toView(session: InternalOnboardSession, hasCredential = true): OnboardSessionView {
    const view: OnboardSessionView = {
      sessionId: session.sessionId,
      serverBaseUrl: session.serverBaseUrl,
      stage: session.stage,
      authorizationUrl: session.authorizationUrl,
      expiresAt: new Date(session.expiresAt).toISOString(),
      retryAfterMs: Math.max(0, session.pollAfter - this.now()),
      error: session.error ?? null,
    };
    if (session.userCode) view.userCode = session.userCode;
    if (session.spaces) view.spaces = session.spaces;
    if (session.connection) {
      view.connection = toConnectionSummary(session.connection, {
        version: 2,
        credentials: hasCredential ? { [session.connection.credentialId]: { apiKey: 'redacted' } } : {},
      });
    }
    if (session.recommendedCommand !== undefined) {
      view.recommendedCommand = session.recommendedCommand;
    }
    return view;
  }

  getSession(sessionId: string): OnboardSessionView | null {
    const session = this.sessions.get(sessionId);
    return session ? this.toView(session) : null;
  }

  async start(rawServerUrl?: string): Promise<OnboardSessionView> {
    const serverBaseUrl = normalizeServerBaseUrl(rawServerUrl || DEFAULT_AGENTWIKI_SERVER_URL);
    const response = await this.fetchImpl(apiEndpoint(serverBaseUrl, '/onboard/device/start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageVersion: GATEWAY_PACKAGE_VERSION,
        clientType: 'opencode',
        purpose: 'agent-connect',
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      throw new Error(`ONBOARD_START_FAILED: HTTP ${response.status} ${redactSecrets(text).slice(0, 240)}`);
    }
    const payload = asJsonRow(parseJsonValue(text) ?? undefined);
    const deviceCode = asJsonString(payload.deviceCode);
    const verificationUriComplete = asJsonString(payload.verificationUriComplete) || asJsonString(payload.verificationUri);
    if (!deviceCode || !verificationUriComplete) {
      throw new Error('ONBOARD_START_FAILED: server returned incomplete device authorization payload');
    }
    const authUrl = new URL(verificationUriComplete);
    if (authUrl.origin !== new URL(serverBaseUrl).origin || authUrl.username || authUrl.password) {
      throw new Error('SERVER_INVALID: authorization URL origin mismatch');
    }
    const rawExpires = asJsonNumber(payload.expiresIn);
    const expiresIn = rawExpires !== null && rawExpires > 0 ? rawExpires : 600;
    const rawInterval = asJsonNumber(payload.interval);
    const interval = rawInterval !== null && rawInterval >= 2 ? rawInterval : 3;
    const now = this.now();
    const session: InternalOnboardSession = {
      sessionId: randomUUID(),
      serverBaseUrl,
      stage: 'authorization',
      deviceCode,
      authorizationUrl: authUrl.href,
      userCode: asJsonString(payload.userCode) || undefined,
      expiresAt: now + expiresIn * 1000,
      pollIntervalMs: interval * 1000,
      pollAfter: now + interval * 1000,
      error: null,
    };
    this.sessions.set(session.sessionId, session);
    return this.toView(session);
  }

  async poll(sessionId: string): Promise<OnboardSessionView> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error('SESSION_NOT_FOUND: onboarding session does not exist');
    }
    if (session.stage !== 'authorization') {
      return this.toView(session);
    }
    const now = this.now();
    if (now >= session.expiresAt) {
      session.stage = 'failed';
      session.error = { code: 'AUTH_EXPIRED', message: 'Authorization expired. Please start again.', retryable: true };
      return this.toView(session);
    }
    if (now < session.pollAfter) {
      return this.toView(session);
    }
    session.pollAfter = now + session.pollIntervalMs;

    const response = await this.fetchImpl(apiEndpoint(session.serverBaseUrl, '/onboard/device/poll'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceCode: session.deviceCode }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      session.error = {
        code: 'POLL_FAILED',
        message: redactSecrets(`HTTP ${response.status} ${text}`).slice(0, 200),
        retryable: response.status >= 500 || response.status === 429,
      };
      return this.toView(session);
    }
    const payload = asJsonRow(parseJsonValue(text) ?? undefined);
    const status = asJsonString(payload.status);
    const onboardingToken = asJsonString(payload.onboardingToken);

    if (status === 'authorized' && onboardingToken) {
      session.onboardingToken = onboardingToken;
      const tokenExpiresIn = asJsonNumber(payload.expiresIn) ?? 900;
      session.tokenExpiresAt = this.now() + tokenExpiresIn * 1000;
      session.spaces = await this.fetchOnboardSpaces(session.serverBaseUrl, onboardingToken);
      session.stage = 'input';
      session.error = null;
      return this.toView(session);
    }
    if (status === 'slow_down') {
      const nextRaw = asJsonNumber(payload.interval);
      const nextInterval = nextRaw !== null && nextRaw >= 2 ? nextRaw : 5;
      session.pollIntervalMs = nextInterval * 1000;
      session.pollAfter = this.now() + session.pollIntervalMs;
      return this.toView(session);
    }
    if (status === 'denied' || status === 'expired' || status === 'authorization_consumed') {
      session.stage = 'failed';
      session.error = {
        code: status === 'denied' ? 'AUTH_DENIED' : 'AUTH_EXPIRED',
        message: status === 'denied' ? 'Authorization was denied in browser.' : 'Authorization expired. Please start again.',
        retryable: true,
      };
      return this.toView(session);
    }
    session.error = null;
    return this.toView(session);
  }

  private async fetchOnboardSpaces(serverBaseUrl: string, token: string): Promise<Array<{ id: string; name: string }>> {
    const response = await this.fetchImpl(apiEndpoint(serverBaseUrl, '/onboard/spaces'), {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`ONBOARD_SPACES_FAILED: HTTP ${response.status}`);
    }
    const text = await response.text().catch(() => '');
    const payload = asJsonRow(parseJsonValue(text) ?? undefined);
    const spaces: Array<{ id: string; name: string }> = [];
    for (const item of asJsonArray(payload.spaces)) {
      const row = asJsonRow(item);
      const id = asJsonString(row.id);
      const name = asJsonString(row.name) || id;
      if (id) spaces.push({ id, name });
    }
    return spaces;
  }

  async complete(input: OnboardCompleteInput): Promise<OnboardSessionView> {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new Error('SESSION_NOT_FOUND: onboarding session does not exist');
    }
    if (session.stage === 'completed') {
      return this.toView(session);
    }
    if (!session.onboardingToken || (session.tokenExpiresAt && this.now() >= session.tokenExpiresAt)) {
      session.stage = 'failed';
      session.error = { code: 'AUTH_EXPIRED', message: 'Onboarding token expired. Start again.', retryable: true };
      return this.toView(session);
    }
    const agentName = input.agentName.trim();
    if (!agentName) throw new Error('INVALID_INPUT: agentName is required');
    const role: AgentAccessRole = AGENT_ACCESS_ROLES.includes(input.role) ? input.role : 'editor';

    let space: ServerPlan['space'];
    if (input.spaceMode === 'create') {
      const spaceName = (input.spaceName ?? '').trim();
      if (!spaceName) throw new Error('INVALID_INPUT: spaceName is required');
      space = { mode: 'create', name: spaceName };
    } else {
      const spaceId = (input.spaceId ?? '').trim();
      if (!spaceId) throw new Error('INVALID_INPUT: spaceId is required');
      space = { mode: 'existing', id: spaceId };
    }

    session.stage = 'completing';
    try {
      const serverPlan: ServerPlan = {
        space,
        agentName,
        role,
        packageVersion: GATEWAY_PACKAGE_VERSION,
      };
      const serverPlanHash = hashServerPlan(serverPlan);

      const bootstrapResp = await this.fetchImpl(apiEndpoint(session.serverBaseUrl, '/onboard/bootstrap'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.onboardingToken}`,
          'Idempotency-Key': session.sessionId,
        },
        body: JSON.stringify({ serverPlan, serverPlanHash }),
        signal: AbortSignal.timeout(25_000),
      });
      const bootstrapText = await bootstrapResp.text().catch(() => '');
      if (!bootstrapResp.ok) {
        throw new Error(`BOOTSTRAP_FAILED: HTTP ${bootstrapResp.status} ${redactSecrets(bootstrapText).slice(0, 240)}`);
      }
      const bootstrap = asJsonRow(parseJsonValue(bootstrapText) ?? undefined);
      const installation = asJsonRow(bootstrap.installation);
      const installCode = asJsonString(installation.code);
      if (!installCode) {
        throw new Error('BOOTSTRAP_FAILED: missing installation code');
      }

      const attached = await this.attachByCode(session.serverBaseUrl, installCode);
      session.connection = attached.connection;
      session.recommendedCommand = attached.recommendedCommand;
      session.stage = 'completed';
      session.error = null;
      delete session.onboardingToken;
      return this.toView(session);
    } catch (error) {
      session.stage = 'input';
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      session.error = { code: 'COMPLETE_FAILED', message, retryable: true };
      throw error;
    }
  }

  async attachByCode(
    rawServerUrl: string | undefined,
    rawCode: string,
  ): Promise<{ connection: LocalSyncConnection; recommendedCommand: string[] | null; runtimeInstalled: boolean }> {
    const serverBaseUrl = normalizeServerBaseUrl(rawServerUrl || DEFAULT_AGENTWIKI_SERVER_URL);
    const code = rawCode.trim();
    if (!code) throw new Error('INVALID_CODE: installation code is required');

    const response = await this.fetchImpl(apiEndpoint(serverBaseUrl, '/integrations/local-sync/exchange'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      throw new Error(`EXCHANGE_FAILED: HTTP ${response.status} ${redactSecrets(text).slice(0, 240)}`);
    }
    const exchanged = asJsonRow(parseJsonValue(text) ?? undefined);
    const apiKey = asJsonString(exchanged.apiKey);
    const agentId = asJsonString(exchanged.agentId);
    const credentialId = asJsonString(exchanged.credentialId);
    if (!apiKey || !agentId || !credentialId) {
      throw new Error('EXCHANGE_FAILED: incomplete exchange response from server');
    }

    const connectionId = connectionIdForCode(code);
    const connection: LocalSyncConnection = {
      id: connectionId,
      serverUrl: normalizeServerBaseUrl(asJsonString(exchanged.serverUrl) || serverBaseUrl),
      agentId,
      credentialId,
      pluginVersion: asJsonString(exchanged.pluginVersion) || GATEWAY_PACKAGE_VERSION,
      client: 'opencode',
      mcpName: GATEWAY_MCP_NAME,
    };
    const spaceId = asJsonString(exchanged.spaceId);
    if (spaceId) connection.spaceId = spaceId;

    await saveConnectionAndCredential(this.deps.home, connection, apiKey);

    let recommendedCommand: string[] | null = null;
    let runtimeInstalled = false;
    const runtime = await this.detectRuntimeFn(this.deps.home);
    if (runtime) {
      recommendedCommand = localGatewayCommand(runtime, connection.id);
      runtimeInstalled = true;
    } else {
      const status = await inspectRuntimeStatus(this.deps.home, connection.id);
      recommendedCommand = buildRecommendedMcpCommand(status, connection.id);
      runtimeInstalled = status.installed;
    }

    return {
      connection,
      recommendedCommand,
      runtimeInstalled,
    };
  }

  async doctor(connectionId?: string): Promise<DoctorResultPayload> {
    const checks: DoctorCheckItem[] = [];
    const config = await loadLocalConfig(this.deps.home);
    const activeId = connectionId || config.defaultConnectionId;
    const active = await resolveActiveConnection(this.deps.home, activeId);

    if (!activeId || !config.connections[activeId]) {
      checks.push({ name: 'local-config', status: 'fail', detail: 'No AgentWiki connection configured in ~/.agentwiki/local-sync.json' });
      return { ok: false, checkedAt: new Date().toISOString(), checks, spacesCount: 0 };
    }
    checks.push({ name: 'local-config', status: 'pass', detail: `Connection ${activeId} (${config.connections[activeId].serverUrl})` });

    if (!active) {
      checks.push({ name: 'credential', status: 'fail', detail: 'Saved Agent API credential is missing in ~/.agentwiki/credentials.json' });
      return { ok: false, checkedAt: new Date().toISOString(), checks, spacesCount: 0 };
    }
    checks.push({ name: 'credential', status: 'pass', detail: `Credential ${active.connection.credentialId} present` });

    const runtime = await inspectRuntimeStatus(this.deps.home, active.connection.id);
    checks.push(
      runtime.installed
        ? { name: 'gateway-runtime', status: 'pass', detail: `Local gateway runtime v${runtime.version} ready` }
        : { name: 'gateway-runtime', status: 'warn', detail: 'Local gateway runtime not installed yet; install it to enable OpenCode MCP tools' },
    );

    let spacesCount = 0;
    try {
      const mcp = new AgentWikiMcpClient(active.connection.serverUrl, active.apiKey, this.fetchImpl);
      const spaces = await mcp.listSpaces();
      spacesCount = spaces.length;
      checks.push({
        name: 'remote-mcp',
        status: 'pass',
        detail: `Remote MCP reachable (${spaces.length} authorized space${spaces.length === 1 ? '' : 's'})`,
      });
    } catch (error) {
      checks.push({
        name: 'remote-mcp',
        status: 'fail',
        detail: redactSecrets(error instanceof Error ? error.message : String(error)),
      });
    }

    const credentials = await loadLocalCredentials(this.deps.home);
    const hasSecret = Boolean(credentials.credentials[active.connection.credentialId]?.apiKey);
    const ok = hasSecret && checks.every((item) => item.status !== 'fail');
    return { ok, checkedAt: new Date().toISOString(), checks, spacesCount };
  }
}
