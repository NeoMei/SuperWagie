import type { AgentAccessRole } from './protocol.ts';

export type ConnectionClient = 'codex' | 'claude' | 'opencode' | 'workbuddy' | 'generic';

export interface ConnectionSummary {
  id: string;
  serverUrl: string;
  webUrl: string;
  agentId: string;
  credentialId: string;
  pluginVersion: string;
  client: ConnectionClient;
  mcpName: string;
  spaceId?: string;
  hasCredential: boolean;
}

export interface RuntimeStatus {
  installed: boolean;
  version: string | null;
  nodePath: string | null;
  cliPath: string | null;
  command: string[] | null;
  electronRunAsNode?: boolean;
}

export interface ServiceStatusPayload {
  connected: boolean;
  defaultServerUrl: string;
  agentWikiHome: string;
  connection: ConnectionSummary | null;
  connections: ConnectionSummary[];
  runtime: RuntimeStatus;
  recommendedCommand: string[] | null;
}

export interface HostMcpStatusPayload {
  registered: boolean;
  disabled: boolean;
  ownedByAgentWiki: boolean;
  conflict: boolean;
  command: string[] | null;
  environment: Record<string, string> | null;
  opencodeConfigDir: string;
  agentWikiHome: string;
}

export interface WikiSpace {
  id: string;
  name: string;
  description?: string | null;
  role?: string | null;
  slug?: string | null;
}

export interface WikiFolder {
  id: string;
  parentId: string | null;
  name: string;
  path?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface WikiPageSummary {
  id: string;
  spaceId: string;
  folderId?: string | null;
  title: string;
  slug?: string | null;
  excerpt?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
  sourceStatus?: string | null;
  similarity?: number | null;
}

export interface WikiPageDetail extends WikiPageSummary {
  content: string;
  format?: string | null;
  sources?: Array<{
    sourceId?: string;
    sourceVersionId?: string;
    name?: string;
    status?: string;
    excerpt?: string;
  }>;
}

export interface WikiSource {
  id: string;
  name: string;
  type?: string;
  status?: string;
  updatedAt?: string | null;
  lastRunAt?: string | null;
}

export interface WikiReviewItem {
  id: string;
  spaceId?: string;
  status: string;
  summary?: string;
  title?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  itemCount?: number;
}

export interface OnboardSessionView {
  sessionId: string;
  serverBaseUrl: string;
  stage: 'authorization' | 'input' | 'completing' | 'completed' | 'failed';
  authorizationUrl: string;
  userCode?: string;
  expiresAt: string;
  retryAfterMs: number;
  spaces?: Array<{ id: string; name: string }>;
  connection?: ConnectionSummary;
  recommendedCommand?: string[] | null;
  error?: { code: string; message: string; retryable: boolean } | null;
}

export interface OnboardCompleteInput {
  sessionId: string;
  spaceMode: 'existing' | 'create';
  spaceId?: string;
  spaceName?: string;
  agentName: string;
  role: AgentAccessRole;
}

export interface DoctorCheckItem {
  name: string;
  status: 'pass' | 'fail' | 'warn';
  detail: string;
}

export interface DoctorResultPayload {
  ok: boolean;
  checkedAt: string;
  checks: DoctorCheckItem[];
  spacesCount: number;
}
