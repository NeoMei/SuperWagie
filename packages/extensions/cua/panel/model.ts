import { jsonArray, jsonBool, jsonNumber, jsonRow, jsonText, parseJson } from './json.ts';

export type CuaReadiness =
  | 'ready'
  | 'permissions_required'
  | 'daemon_stopped'
  | 'binary_missing'
  | 'enterprise_blocked';

export type CuaGrantState = 'granted' | 'denied' | 'unknown' | 'not_applicable';

export type CuaStatusView = {
  readiness: CuaReadiness;
  enterpriseBlocked: boolean;
  platform: string;
  arch: string;
  mode: 'embedded' | 'standalone';
  socketPath: string | null;
  binaryFound: boolean;
  binarySource: 'bundled' | 'local' | 'path' | 'missing';
  binaryPath: string | null;
  binaryVersion: string | null;
  daemonRunning: boolean;
  daemonPid: number | null;
  daemonError: string | null;
  permissionsSupported: boolean;
  accessibility: CuaGrantState;
  screenRecording: CuaGrantState;
  mcpRegistered: boolean;
  mcpEnabled: boolean;
  mcpConflict: boolean;
};

export type CuaDoctorProbe = {
  label: string;
  status: string;
  message: string;
};

export type CuaDoctorView = {
  ok: boolean;
  version: string | null;
  probes: CuaDoctorProbe[];
  rawOutput: string | null;
};

const parseReadiness = (raw: string | null): CuaReadiness => {
  if (
    raw === 'ready'
    || raw === 'permissions_required'
    || raw === 'daemon_stopped'
    || raw === 'binary_missing'
    || raw === 'enterprise_blocked'
  ) {
    return raw;
  }
  return 'binary_missing';
};

const parseSource = (raw: string | null): CuaStatusView['binarySource'] => {
  if (raw === 'bundled' || raw === 'local' || raw === 'path') return raw;
  return 'missing';
};

const parseGrant = (raw: string | null): CuaGrantState => {
  if (raw === 'granted' || raw === 'denied' || raw === 'not_applicable') return raw;
  return 'unknown';
};

export const normalizeCuaStatus = (rawBody: string): CuaStatusView | null => {
  const parsed = jsonRow(parseJson(rawBody) ?? undefined);
  if (!parsed) return null;
  const root = jsonRow(parsed.runtime) ?? parsed;
  if (!('readiness' in root) && !('binary' in root) && !('daemon' in root) && !('mcp' in root)) {
    return null;
  }
  const binary = jsonRow(root.binary);
  const daemon = jsonRow(root.daemon);
  const permissions = jsonRow(root.permissions);
  const mcp = jsonRow(root.mcp);

  return {
    readiness: parseReadiness(jsonText(root.readiness)),
    enterpriseBlocked: jsonBool(root.enterpriseBlocked) === true,
    platform: jsonText(root.platform) ?? 'unknown',
    arch: jsonText(root.arch) ?? 'unknown',
    mode: jsonText(root.mode) === 'embedded' ? 'embedded' : 'standalone',
    socketPath: jsonText(root.socketPath),
    binaryFound: jsonBool(binary?.found) === true,
    binarySource: parseSource(jsonText(binary?.source)),
    binaryPath: jsonText(binary?.path),
    binaryVersion: jsonText(binary?.version),
    daemonRunning: jsonBool(daemon?.running) === true,
    daemonPid: jsonNumber(daemon?.pid),
    daemonError: jsonText(daemon?.lastError),
    permissionsSupported: jsonBool(permissions?.supported) === true,
    accessibility: parseGrant(jsonText(permissions?.accessibility)),
    screenRecording: parseGrant(jsonText(permissions?.screenRecording)),
    mcpRegistered: jsonBool(mcp?.registered) === true,
    mcpEnabled: jsonBool(mcp?.enabled) === true,
    mcpConflict: jsonBool(mcp?.conflict) === true,
  };
};

export const normalizeCuaDoctor = (rawBody: string): CuaDoctorView | null => {
  const root = jsonRow(parseJson(rawBody) ?? undefined);
  if (!root) return null;
  const build = jsonRow(root.build);
  const rawProbes = jsonArray(root.probes) ?? [];
  const probes: CuaDoctorProbe[] = [];
  for (const item of rawProbes) {
    const row = jsonRow(item);
    if (!row) continue;
    const label = jsonText(row.label);
    const message = jsonText(row.message);
    if (!label || !message) continue;
    probes.push({
      label,
      status: jsonText(row.status) ?? 'info',
      message,
    });
  }
  return {
    ok: jsonBool(root.ok) === true,
    version: jsonText(build?.version),
    probes,
    rawOutput: jsonText(root.rawOutput),
  };
};

export const extractErrorMessage = (rawBody: string): string | null => {
  const root = jsonRow(parseJson(rawBody) ?? undefined);
  return jsonText(root?.error);
};
