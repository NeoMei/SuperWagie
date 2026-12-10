import { createHash } from 'node:crypto';
import { isJsonBool, isJsonNumber, isJsonRow, isJsonText, type JsonValue } from './json.ts';

export const GATEWAY_PACKAGE_NAME = '@neomei/agentwiki-local-sync';
export const GATEWAY_PACKAGE_VERSION = '0.13.8';
export const DEFAULT_AGENTWIKI_SERVER_URL = 'https://agentwiki.quukk.com/api';
export const GATEWAY_MCP_NAME = 'agentwiki';

export const AGENT_ACCESS_ROLES = ['reader', 'editor', 'publisher'] as const;
export type AgentAccessRole = (typeof AGENT_ACCESS_ROLES)[number];

const READER_SCOPES = [
  'collaboration:read',
  'folders:read',
  'graph:read',
  'pages:read',
  'review:read',
  'runs:read',
  'sources:read',
  'spaces:read',
] as const;

const EDITOR_SCOPES = [
  ...READER_SCOPES,
  'folders:write',
  'collaboration:execute',
  'graph:write',
  'pages:write',
  'runs:write',
  'sources:write',
].sort();

const PUBLISHER_SCOPES = [
  ...EDITOR_SCOPES,
  'folders:delete',
  'review:auto-publish',
].sort();

export const AGENT_ACCESS_ROLE_SCOPES = {
  reader: [...READER_SCOPES].sort(),
  editor: EDITOR_SCOPES,
  publisher: PUBLISHER_SCOPES,
} as const satisfies Readonly<Record<AgentAccessRole, readonly string[]>>;

export function scopesForAgentAccessRole(role: AgentAccessRole): string[] {
  return [...AGENT_ACCESS_ROLE_SCOPES[role]];
}

export interface ServerPlan {
  space: { mode: 'create'; name: string } | { mode: 'existing'; id: string };
  agentName: string;
  role: AgentAccessRole;
  packageVersion: string;
}

const encoder = new TextEncoder();

function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, (char) => char.codePointAt(0) ?? 0);
  const b = Array.from(right, (char) => char.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);
  }
  return a.length - b.length;
}

function assertScalarString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError('String contains an unpaired surrogate');
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError('String contains an unpaired surrogate');
    }
  }
}

function quote(value: string): string {
  assertScalarString(value);
  let result = '"';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '"') result += '\\"';
    else if (char === '\\') result += '\\\\';
    else if (char === '\b') result += '\\b';
    else if (char === '\t') result += '\\t';
    else if (char === '\n') result += '\\n';
    else if (char === '\f') result += '\\f';
    else if (char === '\r') result += '\\r';
    else if (code <= 0x1f) result += `\\u${code.toString(16).padStart(4, '0')}`;
    else result += char;
  }
  return `${result}"`;
}

function serialize(value: JsonValue, seen: Set<JsonValue>): string {
  if (value === null) return 'null';
  if (isJsonText(value)) return quote(value);
  if (isJsonBool(value)) return value ? 'true' : 'false';
  if (isJsonNumber(value)) {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError('Protocol numbers must be safe integers');
    }
    return String(value);
  }
  if (seen.has(value)) throw new TypeError('Protocol values cannot be cyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => serialize(item, seen)).join(',')}]`;
    }
    if (isJsonRow(value)) {
      const entries = Object.keys(value)
        .sort(compareCodePoints)
        .map((key) => `${quote(key)}:${serialize(value[key], seen)}`);
      return `{${entries.join(',')}}`;
    }
    throw new TypeError('Unsupported protocol value');
  } finally {
    seen.delete(value);
  }
}

export function canonicalBytes(value: JsonValue): Uint8Array {
  return encoder.encode(serialize(value, new Set()));
}

export function hashServerPlan(plan: ServerPlan): string {
  const spaceValue: JsonValue = plan.space.mode === 'create'
    ? { mode: 'create', name: plan.space.name }
    : { mode: 'existing', id: plan.space.id };
  const normalized: JsonValue = {
    space: spaceValue,
    agentName: plan.agentName,
    role: plan.role,
    packageVersion: plan.packageVersion,
    scopes: scopesForAgentAccessRole(plan.role),
  };
  return createHash('sha256').update(canonicalBytes(normalized)).digest('hex');
}

export function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:agk|awk)_[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\bAW-[A-Z0-9-]{4,64}\b/gi, '[REDACTED]');
}

export function normalizeServerBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('SERVER_INVALID: server URL is required');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('SERVER_INVALID: invalid server URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username
    || url.password
    || url.search
    || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
  ) {
    throw new Error('SERVER_INVALID: HTTPS or loopback HTTP required');
  }
  const href = url.href.replace(/\/+$/, '');
  return href.endsWith('/api') ? href : `${href}/api`;
}

export function webOriginOfServerUrl(serverBaseUrl: string): string {
  try {
    return new URL(serverBaseUrl).origin;
  } catch {
    return 'https://agentwiki.quukk.com';
  }
}

export function connectionIdForCode(code: string): string {
  return `conn_${createHash('sha256').update(code.trim()).digest('hex').slice(0, 24)}`;
}

export function apiEndpoint(serverUrl: string, apiPath: string): string {
  const base = serverUrl.replace(/\/+$/, '');
  const baseWithApi = base.endsWith('/api') ? base : `${base}/api`;
  return apiPath.startsWith('/api') ? `${baseWithApi}${apiPath.slice(4)}` : `${baseWithApi}${apiPath}`;
}
