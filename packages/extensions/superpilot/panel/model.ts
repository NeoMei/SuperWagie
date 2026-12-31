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

export interface DetectedWindowInfo {
  pid: number;
  owner_name: string;
  window_title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  masked: boolean;
}

export interface PilotPerceptionView {
  capturedAt: string;
  thumbnailDataUrl: string | null;
  width: number;
  height: number;
  maskedWindows: number;
  frontmostWindow: DetectedWindowInfo | null;
  activeWindows: DetectedWindowInfo[];
  summary: string;
  source: string;
}

export interface PilotVoiceTelemetry {
  speechActive: boolean;
  speechSegments: number;
  lastSpeechDurationMs: number;
  lastRms: number;
  transcribing: boolean;
  partialTranscript: string | null;
}

export type PilotRoutingPolicy = 'local_first' | 'cloud_only';

export interface PilotLocalEnginesView {
  visionAneReady: boolean;
  asrEngine: string;
  tinyAsrReady: boolean;
  sherpaDylibFound: boolean;
  senseVoiceReady: boolean;
  senseVoiceDownloading: boolean;
  senseVoiceProgress: number | null;
  kokoroTtsReady: boolean;
  kokoroTtsDownloading: boolean;
  kokoroTtsProgress: number | null;
}

export interface PilotFeedItem {
  id: string;
  timestamp: string;
  kind: 'user' | 'recognition' | 'action' | 'approval' | 'workspace' | 'voice_event';
  role: 'user' | 'assistant';
  title?: string;
  text: string;
  lane?: string;
  tierBadge?: string;
  ok?: boolean;
  viaVoice?: boolean;
  attachedScreen?: boolean;
  thumbnailDataUrl?: string | null;
  windows?: DetectedWindowInfo[];
  resolution?: string;
  maskedWindows?: number;
  ticketId?: string;
  approvalState?: 'pending' | 'approved' | 'rejected' | 'expired';
  composeText?: string;
}

export type PilotMascotPersona = 'male' | 'female';

export interface PilotDiagnosticEntry {
  id: string;
  at: string;
  lane: string;
  target: string;
  frameAgeMs: number | null;
  durationMs: number;
  ok: boolean;
  code: string;
}

export interface PilotGovernanceView {
  neverTouchApps: string[];
  appPolicies: Record<string, string>;
  sharedDisplayId: string | number | null;
  displayCount: number;
}

export interface PilotStatusView {
  readiness: PilotReadiness;
  running: boolean;
  embedded: boolean;
  binaryFound: boolean;
  version: string | null;
  mode: PilotExecutionMode;
  routingPolicy: PilotRoutingPolicy;
  localEngines: PilotLocalEnginesView;
  unihubConfigured: boolean;
  unihubMode: string;
  fastModel: string;
  verifyModel: string;
  asrModel: string;
  ttsModel: string;
  memoryTurns: number;
  memoryTokens: number;
  memoryBudget: number;
  storedFrames: number;
  maskedWindows: number;
  watchActive: boolean;
  micActive: boolean;
  ttsEnabled: boolean;
  ttsSpeaking: boolean;
  agentLoopStep: string | null;
  mascotVisible: boolean;
  mascotPersona: PilotMascotPersona;
  autoHideOnStart: boolean;
  mcpEnabled: boolean;
  probes: PilotProbeItem[];
  perception: PilotPerceptionView | null;
  voiceTelemetry: PilotVoiceTelemetry;
  voiceSessionStartedAt: string | null;
  governance: PilotGovernanceView;
  mediumRiskCountdownSec: number;
  canUndo: boolean;
  lastUndoSummary: string | null;
  diagnostics: PilotDiagnosticEntry[];
  feed: PilotFeedItem[];
}

export const ALL_PILOT_MODES: readonly PilotExecutionMode[] = [
  'smart_hybrid',
  'background',
  'drive',
  'guide',
  'dry_run',
];

const parseWindowInfo = (raw: unknown): DetectedWindowInfo | null => {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const owner = String(w.owner_name ?? '').trim();
  if (!owner) return null;
  return {
    pid: Number(w.pid ?? 0),
    owner_name: owner,
    window_title: String(w.window_title ?? ''),
    x: Number(w.x ?? 0),
    y: Number(w.y ?? 0),
    width: Number(w.width ?? 0),
    height: Number(w.height ?? 0),
    masked: Boolean(w.masked),
  };
};

export const parsePilotStatus = (rawBody?: string | null): PilotStatusView | null => {
  if (!rawBody) return null;
  let parsedRoot: unknown;
  try {
    parsedRoot = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!parsedRoot || typeof parsedRoot !== 'object' || Array.isArray(parsedRoot)) {
    return null;
  }
  const rootObj = parsedRoot as Record<string, unknown>;
  const obj =
    rootObj.runtime && typeof rootObj.runtime === 'object' && !Array.isArray(rootObj.runtime)
      ? (rootObj.runtime as Record<string, unknown>)
      : rootObj;
  // Reject non-status payloads (e.g. `{ ok: true }` from /hud or error payloads) so callers
  // never overwrite live panel state or clobber localStorage persona with defaults.
  if (typeof obj.readiness !== 'string' || !('running' in obj)) {
    return null;
  }
  const mem = (obj.memory as Record<string, unknown> | undefined) ?? {};
  const frames = (obj.frames as Record<string, unknown> | undefined) ?? {};
  const streams = (obj.liveStreams as Record<string, unknown> | undefined) ?? {};
  const display = (obj.display as Record<string, unknown> | undefined) ?? {};
  const mcp = (obj.mcp as Record<string, unknown> | undefined) ?? {};
  const vt = (obj.voiceTelemetry as Record<string, unknown> | undefined) ?? {};
  const rawProbes = Array.isArray(obj.probes) ? obj.probes : [];
  const rawFeed = Array.isArray(obj.feed) ? obj.feed : [];

  const modeCandidate = String(obj.mode ?? 'smart_hybrid');
  const mode: PilotExecutionMode = (ALL_PILOT_MODES as readonly string[]).includes(modeCandidate)
    ? (modeCandidate as PilotExecutionMode)
    : 'smart_hybrid';

  const r = String(obj.readiness ?? 'daemon_stopped');
  const readiness: PilotReadiness =
    r === 'ready' || r === 'permissions_required' || r === 'binary_missing' || r === 'enterprise_blocked'
      ? r
      : 'daemon_stopped';

  let perception: PilotPerceptionView | null = null;
  if (obj.perception && typeof obj.perception === 'object') {
    const p = obj.perception as Record<string, unknown>;
    const wins = Array.isArray(p.activeWindows)
      ? p.activeWindows.map(parseWindowInfo).filter((x): x is DetectedWindowInfo => x !== null)
      : [];
    perception = {
      capturedAt: String(p.capturedAt ?? ''),
      thumbnailDataUrl: typeof p.thumbnailDataUrl === 'string' ? p.thumbnailDataUrl : null,
      width: Number(p.width ?? 1440),
      height: Number(p.height ?? 900),
      maskedWindows: Number(p.maskedWindows ?? 0),
      frontmostWindow: parseWindowInfo(p.frontmostWindow) ?? wins[0] ?? null,
      activeWindows: wins,
      summary: String(p.summary ?? ''),
      source: String(p.source ?? 'native_sck_cg'),
    };
  }

  const feed: PilotFeedItem[] = rawFeed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const k = String(item.kind ?? 'action');
      const kind: PilotFeedItem['kind'] =
        k === 'user' || k === 'recognition' || k === 'approval' || k === 'workspace' || k === 'voice_event'
          ? k
          : 'action';
      const wins = Array.isArray(item.windows)
        ? item.windows.map(parseWindowInfo).filter((x): x is DetectedWindowInfo => x !== null)
        : undefined;
      const aState = String(item.approvalState ?? 'pending');
      const approvalState: PilotFeedItem['approvalState'] =
        aState === 'approved' || aState === 'rejected' || aState === 'expired' ? aState : 'pending';
      return {
        id: String(item.id ?? `feed-${idx}`),
        timestamp: String(item.timestamp ?? ''),
        kind,
        role: item.role === 'user' ? 'user' : 'assistant',
        title: typeof item.title === 'string' ? item.title : undefined,
        text: String(item.text ?? ''),
        lane: typeof item.lane === 'string' ? item.lane : undefined,
        tierBadge: typeof item.tierBadge === 'string' ? item.tierBadge : undefined,
        ok: typeof item.ok === 'boolean' ? item.ok : undefined,
        viaVoice: Boolean(item.viaVoice),
        attachedScreen: Boolean(item.attachedScreen),
        thumbnailDataUrl: typeof item.thumbnailDataUrl === 'string' ? item.thumbnailDataUrl : null,
        windows: wins,
        resolution: typeof item.resolution === 'string' ? item.resolution : undefined,
        maskedWindows: typeof item.maskedWindows === 'number' ? item.maskedWindows : undefined,
        ticketId: typeof item.ticketId === 'string' ? item.ticketId : undefined,
        approvalState,
        composeText: typeof item.composeText === 'string' ? item.composeText : undefined,
      };
    });

  const le = (obj.localEngines as Record<string, unknown> | undefined) ?? {};
  const routingPolicy: PilotRoutingPolicy =
    obj.routingPolicy === 'cloud_only' ? 'cloud_only' : 'local_first';
  const gov = (obj.governance as Record<string, unknown> | undefined) ?? {};
  const rawDiag = Array.isArray(obj.diagnostics) ? obj.diagnostics : [];
  const diagnostics: PilotDiagnosticEntry[] = rawDiag
    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
    .slice(-20)
    .map((d, idx) => ({
      id: String(d.id ?? `diag-${idx}`),
      at: String(d.at ?? ''),
      lane: String(d.lane ?? 'unknown'),
      target: String(d.target ?? ''),
      frameAgeMs: typeof d.frameAgeMs === 'number' ? d.frameAgeMs : null,
      durationMs: Number(d.durationMs ?? 0),
      ok: Boolean(d.ok),
      code: String(d.code ?? (d.ok ? 'ok' : 'error')),
    }));
  const neverTouchApps = Array.isArray(gov.neverTouchApps)
    ? gov.neverTouchApps.map((x) => String(x)).filter(Boolean)
    : [];
  const rawPolicies = (gov.appPolicies as Record<string, unknown> | undefined) ?? {};
  const appPolicies: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawPolicies)) {
    if (k && typeof v === 'string') appPolicies[k] = v;
  }
  const sharedDisplayId =
    gov.sharedDisplayId === 'main' || typeof gov.sharedDisplayId === 'number'
      ? gov.sharedDisplayId
      : null;
  const lastRev = (obj.lastReversibleAction as Record<string, unknown> | undefined) ?? null;

  return {
    readiness,
    running: Boolean(obj.running),
    embedded: Boolean(obj.embedded ?? true),
    binaryFound: Boolean(obj.binaryFound),
    version: typeof obj.version === 'string' ? obj.version : null,
    mode,
    routingPolicy,
    localEngines: {
      visionAneReady: Boolean(le.visionAneReady ?? true),
      asrEngine: typeof le.asrEngine === 'string' ? le.asrEngine : 'none',
      tinyAsrReady: Boolean(le.tinyAsrReady),
      sherpaDylibFound: Boolean(le.sherpaDylibFound),
      senseVoiceReady: Boolean(le.senseVoiceReady),
      senseVoiceDownloading: Boolean(le.senseVoiceDownloading),
      senseVoiceProgress: typeof le.senseVoiceProgress === 'number' ? le.senseVoiceProgress : null,
      kokoroTtsReady: Boolean(le.kokoroTtsReady),
      kokoroTtsDownloading: Boolean(le.kokoroTtsDownloading),
      kokoroTtsProgress: typeof le.kokoroTtsProgress === 'number' ? le.kokoroTtsProgress : null,
    },
    unihubConfigured: Boolean(obj.unihubConfigured),
    unihubMode: typeof obj.unihubMode === 'string' ? obj.unihubMode : 'account_key',
    fastModel: typeof obj.fastModel === 'string' ? obj.fastModel : 'gui-plus',
    verifyModel: typeof obj.verifyModel === 'string' ? obj.verifyModel : 'qwen3.8-max',
    asrModel: typeof obj.asrModel === 'string' ? obj.asrModel : 'qwen3-asr-flash',
    ttsModel: typeof obj.ttsModel === 'string' ? obj.ttsModel : 'qwen3-tts-flash',
    memoryTurns: Number(mem.turns ?? 0),
    memoryTokens: Number(mem.estimated_tokens ?? 0),
    memoryBudget: Number(mem.budget_tokens ?? 126976),
    storedFrames: Number(frames.stored_count ?? 0),
    maskedWindows: Number(display.protected_windows_masked_now ?? 0),
    watchActive: Boolean(streams.screen_watch_active),
    micActive: Boolean(streams.microphone_active),
    ttsEnabled: obj.ttsEnabled !== undefined ? Boolean(obj.ttsEnabled) : Boolean(streams.tts_enabled ?? true),
    ttsSpeaking: Boolean(obj.ttsSpeaking ?? streams.tts_speaking),
    agentLoopStep: typeof obj.agentLoopStep === 'string' && obj.agentLoopStep ? obj.agentLoopStep : null,
    mascotVisible: Boolean(obj.mascotVisible ?? streams.mascot_visible),
    mascotPersona: obj.mascotPersona === 'female' ? 'female' : 'male',
    autoHideOnStart: obj.autoHideOnStart !== undefined ? Boolean(obj.autoHideOnStart) : false,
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
    perception,
    voiceTelemetry: {
      speechActive: Boolean(vt.speech_active),
      speechSegments: Number(vt.speech_segments ?? 0),
      lastSpeechDurationMs: Number(vt.last_speech_duration_ms ?? 0),
      lastRms: Number(vt.last_rms ?? 0),
      transcribing: Boolean(vt.transcribing),
      partialTranscript:
        typeof vt.partial_transcript === 'string' && vt.partial_transcript.trim()
          ? vt.partial_transcript.trim()
          : null,
    },
    voiceSessionStartedAt:
      typeof obj.voiceSessionStartedAt === 'string' ? obj.voiceSessionStartedAt : null,
    governance: {
      neverTouchApps,
      appPolicies,
      sharedDisplayId,
      displayCount: Number(gov.displayCount ?? 1),
    },
    mediumRiskCountdownSec: Number(obj.mediumRiskCountdownSec ?? 3),
    canUndo: Boolean(obj.canUndo),
    lastUndoSummary: typeof lastRev?.summary === 'string' ? lastRev.summary : null,
    diagnostics,
    feed,
  };
};
