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
  browserVersion: string | null;
  extensionVersion: string | null;
  verified: boolean;
  state: 'connected' | 'unresponsive' | 'versionSkew';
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
  status: 'ok' | 'na' | 'warn';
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
    const id = jsonText(row.id)?.trim() || jsonText(row.browser_id)?.trim() || `browser-${browsers.length + 1}`;
    const name = jsonText(row.browser_name)?.trim() || jsonText(row.name)?.trim();
    const brand = name && ['chrome', 'edge', 'firefox'].includes(name)
      ? name.charAt(0).toUpperCase() + name.slice(1)
      : name;
    browsers.push({
      id,
      label: jsonText(row.label)?.trim() || brand || id,
      browserVersion: jsonText(row.browser_version)?.trim() || jsonText(row.version)?.trim() || null,
      extensionVersion: jsonText(row.extension_version)?.trim() || null,
      verified: row.verified === true,
      state: row.unresponsive === true ? 'unresponsive' : row.version_skew === true ? 'versionSkew' : 'connected',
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
    // bsk sets ok=true even when a check did not apply. Older agents only send ok.
    const status = jsonText(row.status);
    checks.push({
      name,
      status: status === 'na' ? 'na' : row.ok === true && (!status || status === 'ok') ? 'ok' : 'warn',
      detail: jsonText(row.detail),
      hint: jsonText(row.hint),
    });
  }
  return {
    ok: root.ok === true && checks.length > 0 && checks.every((check) => check.status !== 'warn'),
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
