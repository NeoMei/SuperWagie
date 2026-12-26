export type PilotExecutionMode =
  | 'smart_hybrid'
  | 'background'
  | 'drive'
  | 'guide'
  | 'dry_run';

export type PilotReadiness =
  | 'ready'
  | 'daemon_stopped'
  | 'permissions_required'
  | 'binary_missing'
  | 'enterprise_blocked';

export interface PilotProbeItem {
  label: string;
  status: 'ok' | 'warn' | 'err';
  message: string;
  detail?: string;
}

export interface PilotStatusView {
  readiness: PilotReadiness;
  running: boolean;
  embedded: boolean;
  binaryFound: boolean;
  version: string | null;
  mode: PilotExecutionMode;
  unihubConfigured: boolean;
  fastModel: string;
  memoryTurns: number;
  memoryTokens: number;
  memoryBudget: number;
  storedFrames: number;
  maskedWindows: number;
  watchActive: boolean;
  micActive: boolean;
  mcpEnabled: boolean;
  probes: PilotProbeItem[];
}

export const ALL_PILOT_MODES: readonly PilotExecutionMode[] = [
  'smart_hybrid',
  'background',
  'drive',
  'guide',
  'dry_run',
];

export const parsePilotStatus = (rawBody?: string | null): PilotStatusView | null => {
  if (!rawBody) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return null;
  }
  const mem = (obj.memory as Record<string, unknown> | undefined) ?? {};
  const frames = (obj.frames as Record<string, unknown> | undefined) ?? {};
  const streams = (obj.liveStreams as Record<string, unknown> | undefined) ?? {};
  const display = (obj.display as Record<string, unknown> | undefined) ?? {};
  const mcp = (obj.mcp as Record<string, unknown> | undefined) ?? {};
  const rawProbes = Array.isArray(obj.probes) ? obj.probes : [];

  const modeCandidate = String(obj.mode ?? 'smart_hybrid');
  const mode: PilotExecutionMode = (ALL_PILOT_MODES as readonly string[]).includes(modeCandidate)
    ? (modeCandidate as PilotExecutionMode)
    : 'smart_hybrid';

  const r = String(obj.readiness ?? 'daemon_stopped');
  const readiness: PilotReadiness =
    r === 'ready' || r === 'permissions_required' || r === 'binary_missing' || r === 'enterprise_blocked'
      ? r
      : 'daemon_stopped';

  return {
    readiness,
    running: Boolean(obj.running),
    embedded: Boolean(obj.embedded ?? true),
    binaryFound: Boolean(obj.binaryFound),
    version: typeof obj.version === 'string' ? obj.version : null,
    mode,
    unihubConfigured: Boolean(obj.unihubConfigured),
    fastModel: typeof obj.fastModel === 'string' ? obj.fastModel : 'deepseek-v4.1-flash',
    memoryTurns: Number(mem.turns ?? 0),
    memoryTokens: Number(mem.estimated_tokens ?? 0),
    memoryBudget: Number(mem.budget_tokens ?? 126976),
    storedFrames: Number(frames.stored_count ?? 0),
    maskedWindows: Number(display.protected_windows_masked_now ?? 0),
    watchActive: Boolean(streams.screen_watch_active),
    micActive: Boolean(streams.microphone_active),
    mcpEnabled: Boolean(mcp.enabled),
    probes: rawProbes.map((item) => {
      const p = (item ?? {}) as Record<string, unknown>;
      return {
        label: String(p.label ?? 'probe'),
        status: p.status === 'ok' ? 'ok' : p.status === 'err' ? 'err' : 'warn',
        message: String(p.message ?? ''),
        detail: typeof p.detail === 'string' ? p.detail : undefined,
      };
    }),
  };
};
