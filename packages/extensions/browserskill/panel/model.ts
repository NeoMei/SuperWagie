import { jsonArray, jsonBool, jsonNumber, jsonRow, jsonText, parseJson } from './json.ts';

export type BskReadiness =
  | 'ready'
  | 'extension_needed'
  | 'daemon_stopped'
  | 'binary_missing'
  | 'enterprise_blocked';

export type BskBrowserRow = {
  id: string;
  label: string;
  detail: string;
};

export type BskSessionRow = {
  id: string;
  label: string;
};

export type BskStatusView = {
  readiness: BskReadiness;
  enterpriseBlocked: boolean;
  bskHome: string | null;
  chromeUrl: string;
  edgeUrl: string;
  firefoxDocsUrl: string;
  binaryFound: boolean;
  binarySource: 'bundled' | 'local' | 'path' | 'missing';
  binaryPath: string | null;
  binaryVersion: string | null;
  daemonRunning: boolean;
  daemonPid: number | null;
  daemonWsPort: number | null;
  pairedDevices: number;
  daemonError: string | null;
  browsers: BskBrowserRow[];
  sessions: BskSessionRow[];
  mcpRegistered: boolean;
  mcpEnabled: boolean;
  mcpConflict: boolean;
};

export type BskDoctorCheck = {
  name: string;
  ok: boolean;
  detail: string | null;
  hint: string | null;
};

export type BskDoctorView = {
  ok: boolean;
  checks: BskDoctorCheck[];
  rawOutput: string | null;
};

const parseReadiness = (raw: string | null): BskReadiness => {
  if (
    raw === 'ready'
    || raw === 'extension_needed'
    || raw === 'daemon_stopped'
    || raw === 'binary_missing'
    || raw === 'enterprise_blocked'
  ) {
    return raw;
  }
  return 'binary_missing';
};

const parseSource = (raw: string | null): BskStatusView['binarySource'] => {
  if (raw === 'bundled' || raw === 'local' || raw === 'path') return raw;
  return 'missing';
};

export const normalizeBskStatus = (rawBody: string): BskStatusView | null => {
  const parsed = jsonRow(parseJson(rawBody) ?? undefined);
  if (!parsed) return null;
  const root = jsonRow(parsed.runtime) ?? parsed;
  if (!('readiness' in root) && !('binary' in root) && !('daemon' in root) && !('mcp' in root)) {
    return null;
  }
  const urls = jsonRow(root.extensionUrls);
  const binary = jsonRow(root.binary);
  const daemon = jsonRow(root.daemon);
  const localAuth = jsonRow(daemon?.localAuth);
  const mcp = jsonRow(root.mcp);

  const browsers: BskBrowserRow[] = [];
  for (const item of jsonArray(root.browsers) ?? []) {
    const row = jsonRow(item);
    if (!row) continue;
    const id = jsonText(row.id) ?? jsonText(row.browser_id) ?? `browser-${browsers.length + 1}`;
    const name = jsonText(row.label) ?? jsonText(row.browser_name) ?? jsonText(row.name) ?? id;
    const ver = jsonText(row.browser_version) ?? jsonText(row.version);
    const verified = jsonBool(row.verified);
    const parts: string[] = [];
    if (ver) parts.push(ver);
    if (verified === true) parts.push('Verified');
    browsers.push({
      id,
      label: name,
      detail: parts.join(' · ') || id,
    });
  }

  const sessions: BskSessionRow[] = [];
  for (const item of jsonArray(root.sessions) ?? []) {
    const row = jsonRow(item);
    if (!row) continue;
    const id = jsonText(row.id) ?? jsonText(row.session_id);
    if (!id) continue;
    const scope = jsonText(row.scope) ?? jsonText(row.browser_id) ?? id;
    sessions.push({ id, label: scope });
  }

  return {
    readiness: parseReadiness(jsonText(root.readiness)),
    enterpriseBlocked: jsonBool(root.enterpriseBlocked) === true,
    bskHome: jsonText(root.bskHome),
    chromeUrl: jsonText(urls?.chrome) ?? 'https://chromewebstore.google.com/detail/hhcmgoofomhgciiibhipgmgkgnoenaoi',
    edgeUrl: jsonText(urls?.edge) ?? 'https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg',
    firefoxDocsUrl: jsonText(urls?.firefoxDocs) ?? 'https://github.com/Tencent/BrowserSkill#browser-extension',
    binaryFound: jsonBool(binary?.found) === true,
    binarySource: parseSource(jsonText(binary?.source)),
    binaryPath: jsonText(binary?.path),
    binaryVersion: jsonText(binary?.version),
    daemonRunning: jsonBool(daemon?.running) === true,
    daemonPid: jsonNumber(daemon?.pid),
    daemonWsPort: jsonNumber(daemon?.wsPort),
    pairedDevices: jsonNumber(localAuth?.pairedDevices) ?? 0,
    daemonError: jsonText(daemon?.lastError),
    browsers,
    sessions,
    mcpRegistered: jsonBool(mcp?.registered) === true,
    mcpEnabled: jsonBool(mcp?.enabled) === true,
    mcpConflict: jsonBool(mcp?.conflict) === true,
  };
};

export const normalizeBskDoctor = (rawBody: string): BskDoctorView | null => {
  const root = jsonRow(parseJson(rawBody) ?? undefined);
  if (!root) return null;
  const checks: BskDoctorCheck[] = [];
  for (const item of jsonArray(root.checks) ?? []) {
    const row = jsonRow(item);
    if (!row) continue;
    const name = jsonText(row.name);
    if (!name) continue;
    checks.push({
      name,
      ok: jsonBool(row.ok) === true,
      detail: jsonText(row.detail),
      hint: jsonText(row.hint),
    });
  }
  return {
    ok: jsonBool(root.ok) === true,
    checks,
    rawOutput: jsonText(root.rawOutput),
  };
};

export const normalizePairingLink = (rawBody: string): string | null => {
  const root = jsonRow(parseJson(rawBody) ?? undefined);
  return jsonText(root?.link);
};

export const extractErrorMessage = (rawBody: string): string | null => {
  const root = jsonRow(parseJson(rawBody) ?? undefined);
  return jsonText(root?.error);
};
