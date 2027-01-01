import type { Message, Part } from '@/lib/opencode/model';
import { partIds } from '@/lib/opencode/model';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import type { JsonValue } from '@openchamber/sdk';
import { z } from 'zod';

/**
 * 犇马输入框 → 虾说智能体 直连转发。
 *
 * 一次发送可以引用多个智能体：按引用顺序依次请求，后一个智能体收到的消息
 * 带原始问题与前面智能体的回复。每个智能体的回复是独立的助手消息（带各自
 * 的思考与正文），中间插入不可见的 synthetic 分隔消息，让对话时间线把每个
 * 智能体的回复渲染成独立回合，而不是合并成一条。
 */

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';
const STORAGE_KEY = 'openchamber.xiashuoRelay.v1';
const MAX_STORED_EXCHANGES = 120;

export type XiashuoAgentReference = {
  target: string;
  title: string;
};

type RelaySegmentStatus = 'waiting' | 'pending' | 'done' | 'error';
export type RelayExchangeStatus = 'pending' | 'done' | 'error';

export type RelaySegment = {
  target: string;
  title: string;
  replyText: string;
  reasoning?: string;
  /** 虾说 chat_stream 的最近状态（streaming/completed/failed/cancelled）。 */
  streamStatus?: string;
  streamErrorCode?: string;
  status: RelaySegmentStatus;
  error?: string;
  streamId?: string;
  createdAt?: number;
  completedAt?: number;
};

export type RelayExchange = {
  id: string;
  sessionId: string;
  directory: string;
  userMessageId: string;
  assistantMessageId: string;
  userText: string;
  /** 多智能体批次的有序段落；新的记录只写这个结构。 */
  segments?: RelaySegment[];
  /** 兼容旧版单智能体记录。 */
  target?: string;
  title?: string;
  replyText?: string;
  reasoning?: string;
  status: RelayExchangeStatus;
  error?: string;
  streaming?: boolean;
  streamId?: string;
  userMessageCreatedAt?: number;
  createdAt: number;
  updatedAt: number;
};

export type RelayTranscriptSink = {
  add: (input: { sessionID: string; directory: string; message: Message; parts: Part[] }) => void;
  remove?: (input: { sessionID: string; directory: string; messageID: string }) => void;
};

const guestDataSchema = z.object({
  source: z.string().optional(),
  benmaKind: z.string().optional(),
});
const guestReferenceSchema = z.object({
  key: z.string().optional(),
  kind: z.string().optional(),
  providerId: z.string().optional(),
  id: z.string().optional(),
  title: z.string().optional(),
  data: guestDataSchema.optional(),
});
type ReferenceWithKey = z.infer<typeof guestReferenceSchema>;
type GuestReferenceInput = {
  key?: string;
  kind?: string;
  providerId?: string;
  id?: string;
  title?: string;
  data?: JsonValue;
};

const isXiashuoGuestData = (data: z.infer<typeof guestDataSchema> | undefined, id: string): boolean => {
  return data?.source === 'xiashuo'
    || data?.benmaKind === 'agent'
    || id.startsWith('agent:')
    || id.startsWith('conversation:single-');
};

export function isXiashuoGuestReference(reference: GuestReferenceInput | null | undefined): boolean {
  const parsed = guestReferenceSchema.safeParse(reference);
  if (!parsed.success) return false;
  const entry = parsed.data;
  if (entry.kind !== 'guest' || entry.providerId !== CLAW_GUEST_ID) return false;
  return isXiashuoGuestData(entry.data, entry.id ?? '');
}

/** 找出全部可直达的虾说智能体引用，按引用顺序返回并去重（同一个智能体只保留一次）。 */
export function findXiashuoAgentReferences(
  references: readonly GuestReferenceInput[],
): Array<XiashuoAgentReference & { reference: ReferenceWithKey }> {
  const matches: Array<XiashuoAgentReference & { reference: ReferenceWithKey }> = [];
  const seen = new Set<string>();
  for (const raw of references) {
    const parsed = guestReferenceSchema.safeParse(raw);
    if (!parsed.success) continue;
    const reference = parsed.data;
    if (reference.kind !== 'guest' || reference.providerId !== CLAW_GUEST_ID) continue;
    const data = reference.data ?? {};
    const id = reference.id ?? '';
    if (!isXiashuoGuestData(data, id)) continue;
    let target = '';
    if (id.startsWith('conversation:single-')) target = id.slice('conversation:single-'.length).trim();
    else if (id.startsWith('agent:')) target = id.slice('agent:'.length).trim();
    else if (data.benmaKind === 'agent') target = id.trim();
    if (!target) continue;
    const title = reference.title?.trim() ? reference.title.trim() : target;
    if (seen.has(target)) continue;
    seen.add(target);
    matches.push({ target, title, reference });
  }
  return matches;
}

const legacyToSegment = (entry: RelayExchange): RelaySegment => ({
  target: entry.target || '',
  title: entry.title || entry.target || '智能体',
  replyText: entry.replyText || '',
  reasoning: entry.reasoning,
  status: entry.status === 'pending' ? 'pending' : entry.status === 'error' ? 'error' : 'done',
  error: entry.error,
  streamId: entry.streamId,
  createdAt: entry.createdAt,
  completedAt: entry.status === 'pending' ? undefined : entry.updatedAt,
});

const normalizeStoredEntries = (rawEntries: RelayExchange[]): RelayExchange[] => {
  const out: RelayExchange[] = [];
  const legacyByUser = new Map<string, RelayExchange>();
  for (const entry of rawEntries) {
    if (entry.segments && entry.segments.length > 0) {
      out.push(entry);
      continue;
    }
    const segment = legacyToSegment(entry);
    const key = `${entry.sessionId}\n${entry.userMessageId}`;
    const existing = legacyByUser.get(key);
    if (existing && existing.segments) {
      existing.segments.push(segment);
      existing.segments.sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0));
      existing.status = existing.segments.every((item) => item.status === 'done')
        ? 'done'
        : existing.segments.some((item) => item.status === 'error') ? 'error' : 'pending';
      existing.updatedAt = Math.max(existing.updatedAt, entry.updatedAt || 0);
      continue;
    }
    const merged: RelayExchange = {
      id: entry.id,
      sessionId: entry.sessionId,
      directory: entry.directory,
      userMessageId: entry.userMessageId,
      assistantMessageId: entry.assistantMessageId,
      userText: entry.userText,
      segments: [segment],
      status: entry.status,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      userMessageCreatedAt: entry.userMessageCreatedAt,
    };
    legacyByUser.set(key, merged);
    out.push(merged);
  }
  return out.sort((left, right) => left.createdAt - right.createdAt);
};

const readAll = (): RelayExchange[] => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const parsedEntries = z.array(z.object({
      id: z.string(),
      sessionId: z.string(),
    }).passthrough()).safeParse(parsed);
    if (!parsedEntries.success) return [];
    // SAFETY: the schema verified the required id/sessionId strings; normalizeStoredEntries fills or reads the remaining optional persisted fields.
    return normalizeStoredEntries(parsedEntries.data as RelayExchange[]);
  } catch {
    return [];
  }
};

const writeAll = (entries: RelayExchange[]): void => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_STORED_EXCHANGES)));
  } catch {
    // Storage unavailable: keep the in-memory transcript exchange only.
  }
};

export function saveRelayExchange(entry: RelayExchange): void {
  const entries = readAll();
  const index = entries.findIndex((candidate) => candidate.id === entry.id);
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);
  writeAll(entries);
}

export function readSessionRelayExchanges(sessionId: string): RelayExchange[] {
  if (!sessionId) return [];
  return readAll().filter((entry) => entry.sessionId === sessionId);
}

const ensureSegments = (entry: RelayExchange): RelaySegment[] => {
  if (!entry.segments || entry.segments.length === 0) {
    entry.segments = [legacyToSegment(entry)];
  }
  return entry.segments;
};

type ActiveRelay = { entry: RelayExchange; sink: RelayTranscriptSink; activeTarget: string };
const activeRelays = new Map<string, ActiveRelay>();

export function registerActiveRelay(entry: RelayExchange, sink: RelayTranscriptSink, activeTarget = ''): void {
  activeRelays.set(entry.id, { entry, sink, activeTarget });
}

export function setActiveRelayTarget(id: string, target: string): void {
  const active = activeRelays.get(id);
  if (active) active.activeTarget = target;
}

export function unregisterActiveRelay(id: string): void {
  activeRelays.delete(id);
}

const xiashuoStreamUpdateSchema = z.object({
  target: z.string().optional(),
  streamId: z.string().optional(),
  requestMessageId: z.string().optional(),
  status: z.string().optional(),
  text: z.string().optional(),
  reasoning: z.string().optional(),
  seq: z.number().optional(),
  errorCode: z.string().optional(),
  sessionId: z.string().optional(),
});
type XiashuoStreamUpdate = z.infer<typeof xiashuoStreamUpdateSchema>;
export const parseXiashuoStreamUpdate = (value: JsonValue): XiashuoStreamUpdate | null => {
  const parsed = xiashuoStreamUpdateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const xiashuoAttachPayloadSchema = z.object({
  kind: z.enum(['conversation', 'agent']).optional(),
  id: z.string().min(1),
  title: z.string().min(1),
  url: z.string().optional(),
  text: z.string().optional(),
});
type XiashuoAttachPayload = z.infer<typeof xiashuoAttachPayloadSchema>;
export const parseXiashuoAttachPayload = (value: JsonValue): XiashuoAttachPayload | null => {
  const parsed = xiashuoAttachPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export const parseXiashuoUnreadCount = (value: JsonValue): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(999, Math.max(0, Math.floor(value)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const parsed = value.count;
    if (typeof parsed === 'number' && Number.isFinite(parsed)) {
      return Math.min(999, Math.max(0, Math.floor(parsed)));
    }
  }
  return null;
};

/**
 * 拼出发给某一成员的转发内容。多成员时把本轮全部成员和发言顺序告诉每个成员，
 * 让先发言的智能体也知道后面/前面还有哪些成员（例如 OpenCode 要能认出 Qwen 是队友）。
 */
export function buildXiashuoRelayPrompt({
  text,
  references,
  index,
  previousReplies = [],
}: {
  text: string;
  references: readonly XiashuoAgentReference[];
  index: number;
  previousReplies?: ReadonlyArray<{ title: string; reply: string }>;
}): string {
  const current = references[index];
  if (!current) return text;
  const replyContext = previousReplies.length > 0
    ? [
        '以下是前面智能体的回复，请结合这些上下文继续回复用户：',
        ...previousReplies.map((item) => `【${item.title}】\n${item.reply}`),
      ]
    : [];
  if (references.length <= 1 && replyContext.length === 0) return text;
  if (references.length <= 1) return [text, '', ...replyContext].join('\n');
  const members = references.map((reference, memberIndex) => {
    const state = memberIndex === index ? '当前轮到你回复' : memberIndex < index ? '已回复' : '稍后回复';
    const identity = reference.target && reference.target !== reference.title
      ? `；标识：${reference.target}`
      : '';
    return `- ${reference.title}${identity}（${state}）`;
  });
  return [
    text,
    '',
    '【本轮参与的智能体成员】',
    ...members,
    '以上都是本轮会话中真实参与的独立智能体成员，会按顺序依次发言。用户提到其中某个名字时，指的是该成员，不是同名模型或厂商产品。',
    ...(replyContext.length > 0 ? ['', ...replyContext] : []),
    '',
    `现在轮到你（${current.title}）回复用户。`,
  ].join('\n');
}

/** 虾说 webview 收到 chat_stream 帧后经 console 交给宿主：按当前激活的目标更新对应段落。 */
export function applyXiashuoStreamUpdate(update: XiashuoStreamUpdate): boolean {
  const target = (update.target || '').trim();
  if (!target) return false;
  let match: ActiveRelay | null = null;
  for (const candidate of activeRelays.values()) {
    const current = candidate.entry;
    if (current.status !== 'pending' || candidate.activeTarget !== target) continue;
    if (!match || current.createdAt >= match.entry.createdAt) match = candidate;
  }
  if (!match) return false;
  const entry = match.entry;
  const segments = ensureSegments(entry);
  const segment = segments.find((item) => item.target === target && item.status === 'pending');
  if (!segment) return false;
  const nextText = update.text && update.text.length > 0 ? update.text : segment.replyText;
  const nextReasoning = update.reasoning && update.reasoning.length > 0
    ? update.reasoning
    : segment.reasoning;
  const nextStreamId = update.streamId || segment.streamId;
  const nextStreamStatus = update.status && update.status.length > 0
    ? update.status
    : segment.streamStatus;
  const nextStreamErrorCode = update.errorCode && update.errorCode.length > 0
    ? update.errorCode
    : segment.streamErrorCode;
  if (
    nextText === segment.replyText
    && (nextReasoning || '') === (segment.reasoning || '')
    && (nextStreamId || '') === (segment.streamId || '')
    && (nextStreamStatus || '') === (segment.streamStatus || '')
    && (nextStreamErrorCode || '') === (segment.streamErrorCode || '')
    && entry.streaming === true
  ) {
    return false;
  }
  segment.replyText = nextText;
  if (nextReasoning !== undefined) segment.reasoning = nextReasoning;
  if (nextStreamId) segment.streamId = nextStreamId;
  if (nextStreamStatus) segment.streamStatus = nextStreamStatus;
  if (nextStreamErrorCode) segment.streamErrorCode = nextStreamErrorCode;
  entry.streaming = true;
  entry.updatedAt = Date.now();
  saveRelayExchange(entry);
  applyRelayExchange(match.sink, entry, { replaceExisting: true });
  return true;
}

/**
 * 宿主转发任务状态丢失（典型是服务重启）时的补偿：虾说 webview 的 chat_stream
 * 仍会推送该成员的正文/思考，等它到终态即可把这一轮回复收回，避免直接报 not-found。
 * 没有看到任何流时最多等 graceMs，避免目标实际未收到消息时长时间空等。
 */
export async function recoverXiashuoRelayStreamReply(
  entryId: string,
  target: string,
  { graceMs = 8_000, timeoutMs = 180_000 }: { graceMs?: number; timeoutMs?: number } = {},
): Promise<RelayRequestResult | null> {
  const startedAt = Date.now();
  let streamObserved = false;
  while (Date.now() - startedAt < timeoutMs) {
    const active = activeRelays.get(entryId);
    if (!active) return null;
    const segment = active.entry.segments?.find((item) => item.target === target && item.status === 'pending');
    if (!segment) return null;
    const status = segment.streamStatus || '';
    if (status || segment.replyText || segment.reasoning || segment.streamId) streamObserved = true;
    if (status === 'completed') {
      return segment.replyText
        ? { ok: true, reply: segment.replyText }
        : { ok: false, error: '智能体回复内容为空' };
    }
    if (status === 'failed' || status === 'cancelled') {
      return {
        ok: false,
        error: status === 'cancelled' ? '智能体回复已停止' : (segment.streamErrorCode || '智能体回复失败'),
      };
    }
    if (!streamObserved && Date.now() - startedAt >= graceMs) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

const segmentBody = (segment: RelaySegment): string => {
  if (segment.status === 'done') return segment.replyText || '（智能体回复为空）';
  if (segment.status === 'error') return `发送失败：${segment.error || '未知错误'}`;
  if (segment.replyText) return segment.replyText;
  if (segment.reasoning) return '';
  return `正在等待 ${segment.title} 回复…`;
};

const segmentMessageId = (entry: RelayExchange, index: number): string => (
  index === 0 ? entry.assistantMessageId : `${entry.assistantMessageId}-${index}`
);

const separatorMessageId = (entry: RelayExchange, index: number): string => (
  `${entry.assistantMessageId}-sep-${index}`
);

export function applyRelayExchange(
  sink: RelayTranscriptSink,
  entry: RelayExchange,
  options?: { replaceExisting?: boolean },
): void {
  const sessionID = entry.sessionId;
  const segments = ensureSegments(entry);
  if (options?.replaceExisting && sink.remove) {
    // 只重建助手消息与不可见分隔消息；用户消息在首次发送时已插入，流式更新
    // 不能反复删除/重插它。分段消息用确定 id，重放时按最新状态替换。
    for (let index = 0; index < segments.length; index += 1) {
      sink.remove({ sessionID, directory: entry.directory, messageID: segmentMessageId(entry, index) });
      if (index > 0) {
        sink.remove({ sessionID, directory: entry.directory, messageID: separatorMessageId(entry, index) });
      }
    }
  }
  const userCreatedAt = entry.userMessageCreatedAt ?? entry.createdAt;
  const userMessage: Message = {
    id: entry.userMessageId,
    sessionID,
    role: 'user',
    time: { created: userCreatedAt },
  };
  const userPart: Part = {
    id: partIds.userText(entry.userMessageId),
    sessionID,
    messageID: entry.userMessageId,
    type: 'text',
    text: entry.userText,
  };
  sink.add({ sessionID, directory: entry.directory, message: userMessage, parts: [userPart] });

  let cursor = userCreatedAt;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment.status === 'waiting') continue;
    const segmentCreatedAt = segment.createdAt
      ?? (entry.createdAt + index * 2 + (index === 0 ? 1 : 2));
    let separatorCreatedAt: number | null = null;
    let assistantCreatedAt: number;
    if (index === 0) {
      assistantCreatedAt = Math.max(segmentCreatedAt, cursor + 1);
    } else {
      separatorCreatedAt = Math.max(cursor + 1, segmentCreatedAt - 1);
      assistantCreatedAt = Math.max(segmentCreatedAt, separatorCreatedAt + 1);
    }
    cursor = assistantCreatedAt;
    if (index > 0 && separatorCreatedAt !== null) {
      const separator: Message = {
        id: separatorMessageId(entry, index),
        sessionID,
        role: 'synthetic',
        time: { created: separatorCreatedAt },
        text: '',
      };
      sink.add({ sessionID, directory: entry.directory, message: separator, parts: [] });
    }
    const settled = segment.status === 'done' || segment.status === 'error';
    const completedAt = segment.completedAt ?? entry.updatedAt;
    const assistantMessage: Message = {
      id: segmentMessageId(entry, index),
      sessionID,
      role: 'assistant',
      time: settled
        ? { created: assistantCreatedAt, completed: completedAt }
        : { created: assistantCreatedAt },
      agent: segment.title,
      providerID: 'xiashuo',
      modelID: segment.title,
    };
    if (settled) assistantMessage.finish = segment.status === 'error' ? 'error' : 'stop';
    const assistantParts: Part[] = [];
    const reasoning = (segment.reasoning || '').trim();
    if (reasoning) {
      const partTime = settled
        ? { start: assistantCreatedAt, end: completedAt }
        : { start: assistantCreatedAt };
      assistantParts.push({
        id: partIds.reasoning(assistantMessage.id, 0),
        sessionID,
        messageID: assistantMessage.id,
        type: 'reasoning',
        text: reasoning,
        time: partTime,
      });
    }
    const textTime = settled
      ? { start: assistantCreatedAt, end: completedAt }
      : { start: assistantCreatedAt };
    assistantParts.push({
      id: partIds.text(assistantMessage.id, 0),
      sessionID,
      messageID: assistantMessage.id,
      type: 'text',
      text: segmentBody(segment),
      time: textTime,
    });
    sink.add({ sessionID, directory: entry.directory, message: assistantMessage, parts: assistantParts });
  }
}

export type RelayRequestResult =
  | { ok: true; reply: string }
  | { ok: false; error: string };

const relayServiceResponseSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  detail: z.string().optional(),
  message: z.string().optional(),
  jobId: z.string().optional(),
  data: z.object({
    status: z.string().optional(),
    reply: z.string().optional(),
    error: z.string().optional(),
  }).optional(),
});
type RelayServiceResponse = z.infer<typeof relayServiceResponseSchema>;
type RelayServiceRequest = {
  to?: string;
  text?: string;
  timeoutSeconds?: number;
  sessionId?: string;
  id?: string;
};

const callClawService = async (
  path: string,
  body: RelayServiceRequest,
): Promise<{ ok: true; json: RelayServiceResponse } | { ok: false; error: string }> => {
  try {
    const response = await proxyGuestServiceRequest(CLAW_GUEST_ID, {
      method: 'POST',
      path,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      return { ok: false, error: response.message || response.code || '宿主服务不可用' };
    }
    let parsed: RelayServiceResponse = {};
    try {
      const raw = response.result.body ? JSON.parse(response.result.body) : {};
      const result = relayServiceResponseSchema.safeParse(raw);
      parsed = result.success ? result.data : {};
    } catch {
      parsed = {};
    }
    return { ok: true, json: parsed };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export async function requestXiashuoAgentMessage(target: string, text: string, callerSessionId = ''): Promise<RelayRequestResult> {
  const startRequest: RelayServiceRequest = {
    to: target,
    text,
    timeoutSeconds: 180,
  };
  if (callerSessionId) startRequest.sessionId = callerSessionId;
  const started = await callClawService('/xiashuo-agent-message', startRequest);
  if (!started.ok) return { ok: false, error: started.error };
  const startJson = started.json;
  if (startJson.ok !== true) {
    const code = startJson.code ?? '';
    const detail = startJson.detail ?? startJson.message ?? code;
    return { ok: false, error: detail || '发送失败' };
  }
  const jobId = startJson.jobId ?? '';
  if (!jobId) return { ok: false, error: '任务创建失败' };

  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const status = await callClawService('/xiashuo-agent-message-status', { id: jobId });
    if (!status.ok) return { ok: false, error: status.error };
    const outer = status.json;
    if (outer.ok !== true) {
      const code = outer.code ?? '';
      return { ok: false, error: code || '查询回复状态失败' };
    }
    const data = outer.data ?? {};
    const state = data.status ?? '';
    if (state === 'done') {
      const reply = data.reply ?? '';
      return { ok: true, reply: reply || '（智能体已回复，但内容为空）' };
    }
    if (state === 'error') {
      const error = data.error || '发送失败';
      return { ok: false, error };
    }
  }
  return { ok: false, error: '等待智能体回复超时' };
}

