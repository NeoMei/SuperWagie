// Team-message delivery loop. The panel only runs while open, so the background
// entry polls `/deliveries` on its own timer, injects each message into its
// session in order, then acks. Old CLIs, missing daemons and ack failures stay
// quiet: the server's lease either expires or the next tick claims fresh work.
// Event-loop items are already claimed by the daemon; they join the same FIFO
// and single-flight worker without another claim.
import { jsonRow, jsonText, type JsonRow, type JsonValue } from '../shared/json.ts';

export type Delivery = {
  messageId: string;
  workspaceId: string;
  leaseToken: string;
  /** null when the row is missing a field; the loop acks it failed instead of dropping it. */
  sessionId: string | null;
  injectText: string | null;
};

export type DeliveryRead =
  | { kind: 'ok'; deliveries: Delivery[] }
  | { kind: 'backoff' }
  | { kind: 'skip' };

export type DeliveryAck = {
  messageId: string;
  workspaceId: string;
  leaseToken: string;
  status: 'delivered' | 'failed';
  code?: string;
  error?: string;
  retryable?: boolean;
};

export type DeliveryPromptResult =
  | { sent: 'sent' }
  | { sent: 'failed'; code: string };

export type DeliveryEffects = {
  readDeliveries: () => Promise<DeliveryRead>;
  prompt: (sessionId: string, text: string) => Promise<DeliveryPromptResult>;
  ack: (input: DeliveryAck) => Promise<void>;
};

type ProcessedAck =
  | { status: 'delivered' }
  | { status: 'failed'; code?: string; error?: string; retryable: false };

const NON_RETRYABLE_CODES = new Set(['NOT_OWNED', 'NO_MODEL', 'LOCATION_MISSING']);
const FALLBACK_ERROR = 'prompt failed';
const MALFORMED_ERROR = 'malformed delivery';
const BACKOFF_AFTER = 3;
const BACKOFF_MS = 60_000;
const PROCESSED_TTL_MS = 30 * 60_000;

export const deliveryFromRow = (raw: JsonValue | undefined): Delivery | null => {
  const row = jsonRow(raw);
  const messageId = jsonText(row?.messageId)?.trim() ?? '';
  const workspaceId = jsonText(row?.workspaceId)?.trim() ?? '';
  const leaseToken = jsonText(row?.leaseToken)?.trim() ?? '';
  if (!messageId || !workspaceId || !leaseToken) return null;
  const sessionId = jsonText(row?.sessionId)?.trim() || null;
  const injectText = jsonText(row?.injectText) || null;
  return { messageId, workspaceId, leaseToken, sessionId, injectText };
};

export const deliveriesFromRows = (rows: JsonValue[]): Delivery[] => {
  const deliveries: Delivery[] = [];
  for (const raw of rows) {
    const delivery = deliveryFromRow(raw);
    if (delivery) deliveries.push(delivery);
  }
  return deliveries;
};

/**
 * Reads the service's `{ ok, payload: { deliveries } }` shape. A failed read is
 * either a backoff (daemon not ready / timeout) or silence. A row whose
 * identity is complete is kept even when sessionId/injectText is missing, so
 * the lease is answered with a failed ack instead of being redelivered forever.
 */
export const deliveriesFromReply = (reply: JsonRow | null): DeliveryRead => {
  if (!reply || reply.ok !== true) {
    const code = jsonText(reply?.code);
    return code === 'daemon-unavailable' || code === 'cli-timeout' ? { kind: 'backoff' } : { kind: 'skip' };
  }
  const payload = jsonRow(reply.payload);
  const rows = Array.isArray(payload?.deliveries) ? payload.deliveries : [];
  return { kind: 'ok', deliveries: deliveriesFromRows(rows) };
};

export type Deliveries = {
  runOnce: () => Promise<void>;
  wake: (events: Delivery[]) => Promise<void>;
};

export const createDeliveries = (
  effects: DeliveryEffects,
  now: () => number = Date.now,
): Deliveries => {
  let busy = false;
  let consecutiveBackoffs = 0;
  let cooldownUntil = 0;
  const processed = new Map<string, { at: number; ack: ProcessedAck }>();
  const queue: Delivery[] = [];

  const enqueue = (deliveries: Delivery[]): void => {
    for (const delivery of deliveries) {
      if (queue.some((item) => item.messageId === delivery.messageId)) continue;
      queue.push(delivery);
    }
  };

  const rememberProcessed = (messageId: string, ack: ProcessedAck): void => {
    const cutoff = now() - PROCESSED_TTL_MS;
    for (const [id, entry] of processed) {
      if (entry.at <= cutoff) processed.delete(id);
    }
    processed.set(messageId, { at: now(), ack });
  };

  const processedAckOf = (messageId: string): ProcessedAck | null => {
    const entry = processed.get(messageId);
    if (!entry) return null;
    if (now() - entry.at >= PROCESSED_TTL_MS) {
      processed.delete(messageId);
      return null;
    }
    return entry.ack;
  };

  const ackFromProcessed = (
    identity: { messageId: string; workspaceId: string; leaseToken: string },
    template: ProcessedAck,
  ): DeliveryAck => {
    if (template.status === 'delivered') return { ...identity, status: 'delivered' };
    const ack: DeliveryAck = { ...identity, status: 'failed', retryable: false };
    if (template.code) ack.code = template.code;
    if (template.error) ack.error = template.error;
    return ack;
  };

  const deliver = async (delivery: Delivery): Promise<void> => {
    const identity = {
      messageId: delivery.messageId,
      workspaceId: delivery.workspaceId,
      leaseToken: delivery.leaseToken,
    };
    const prior = processedAckOf(delivery.messageId);
    if (prior) {
      await effects.ack(ackFromProcessed(identity, prior)).catch(() => {});
      return;
    }
    const sessionId = delivery.sessionId;
    const injectText = delivery.injectText;
    if (!sessionId || !injectText) {
      await effects.ack({
        ...identity, status: 'failed', error: MALFORMED_ERROR, retryable: true,
      }).catch(() => {});
      return;
    }
    let ack: DeliveryAck;
    try {
      const result = await effects.prompt(sessionId, injectText);
      if (result.sent === 'sent') {
        rememberProcessed(delivery.messageId, { status: 'delivered' });
        ack = { ...identity, status: 'delivered' };
      } else {
        const retryable = !NON_RETRYABLE_CODES.has(result.code);
        if (!retryable) {
          rememberProcessed(delivery.messageId, {
            status: 'failed', code: result.code, retryable: false,
          });
        }
        ack = { ...identity, status: 'failed', code: result.code, retryable };
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).trim();
      ack = { ...identity, status: 'failed', error: message || FALLBACK_ERROR, retryable: true };
    }
    // Ack failures (409 lease gone, 404, network) are final for this round:
    // do not retry or re-inject; the server's lease expiry owns redelivery.
    await effects.ack(ack).catch(() => {});
  };

  const drainQueue = async (): Promise<void> => {
    while (queue.length > 0) {
      const delivery = queue.shift();
      if (delivery) await deliver(delivery);
    }
  };

  type RoundOutcome = 'non-empty' | 'empty' | 'backoff' | 'skip';

  const pollRound = async (): Promise<RoundOutcome> => {
    const read = await effects.readDeliveries().catch((): DeliveryRead => ({ kind: 'skip' }));
    if (read.kind === 'backoff') {
      consecutiveBackoffs += 1;
      if (consecutiveBackoffs >= BACKOFF_AFTER) cooldownUntil = now() + BACKOFF_MS;
      return 'backoff';
    }
    if (read.kind === 'skip') return 'skip';
    consecutiveBackoffs = 0;
    cooldownUntil = 0;
    enqueue(read.deliveries);
    return read.deliveries.length > 0 ? 'non-empty' : 'empty';
  };

  const runOnce = async (): Promise<void> => {
    if (busy) return;
    if (now() < cooldownUntil) return;
    busy = true;
    try {
      await pollRound();
      await drainQueue();
    } finally {
      busy = false;
    }
  };

  const wake = async (events: Delivery[]): Promise<void> => {
    if (events.length === 0) return;
    enqueue(events);
    if (busy) return;
    busy = true;
    try {
      await drainQueue();
    } finally {
      busy = false;
    }
  };

  return { runOnce, wake };
};
