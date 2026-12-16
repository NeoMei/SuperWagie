// Team-message delivery loop. The panel only runs while open, so the background
// entry polls `/deliveries` on its own timer, injects each message into its
// session in order, then acks. Old CLIs, missing daemons and ack failures stay
// quiet: the server's lease either expires or the next tick claims fresh work.
import { jsonRow, jsonText, type JsonRow } from '../shared/json.ts';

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

const NON_RETRYABLE_CODES = new Set(['NOT_FOUND', 'NO_MODEL', 'LOCATION_MISSING']);
const FALLBACK_ERROR = 'prompt failed';
const MALFORMED_ERROR = 'malformed delivery';
const BACKOFF_AFTER = 3;
const BACKOFF_MS = 60_000;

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
  const deliveries: Delivery[] = [];
  for (const raw of rows) {
    const row = jsonRow(raw);
    const messageId = jsonText(row?.messageId)?.trim() ?? '';
    const workspaceId = jsonText(row?.workspaceId)?.trim() ?? '';
    const leaseToken = jsonText(row?.leaseToken)?.trim() ?? '';
    if (!messageId || !workspaceId || !leaseToken) continue;
    const sessionId = jsonText(row?.sessionId)?.trim() || null;
    const injectText = jsonText(row?.injectText) || null;
    deliveries.push({ messageId, workspaceId, leaseToken, sessionId, injectText });
  }
  return { kind: 'ok', deliveries };
};

export type Deliveries = { runOnce: () => Promise<void> };

export const createDeliveries = (
  effects: DeliveryEffects,
  now: () => number = Date.now,
): Deliveries => {
  let running = false;
  let consecutiveBackoffs = 0;
  let cooldownUntil = 0;

  const deliver = async (delivery: Delivery): Promise<void> => {
    const identity = {
      messageId: delivery.messageId,
      workspaceId: delivery.workspaceId,
      leaseToken: delivery.leaseToken,
    };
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
        ack = { ...identity, status: 'delivered' };
      } else {
        ack = {
          ...identity,
          status: 'failed',
          code: result.code,
          retryable: !NON_RETRYABLE_CODES.has(result.code),
        };
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).trim();
      ack = { ...identity, status: 'failed', error: message || FALLBACK_ERROR, retryable: true };
    }
    // Ack failures (409 lease gone, 404, network) are final for this round:
    // do not retry or re-inject; the server's lease expiry owns redelivery.
    await effects.ack(ack).catch(() => {});
  };

  const runOnce = async (): Promise<void> => {
    if (running) return;
    if (now() < cooldownUntil) return;
    running = true;
    try {
      const read = await effects.readDeliveries().catch((): DeliveryRead => ({ kind: 'skip' }));
      if (read.kind === 'backoff') {
        consecutiveBackoffs += 1;
        if (consecutiveBackoffs >= BACKOFF_AFTER) cooldownUntil = now() + BACKOFF_MS;
        return;
      }
      if (read.kind === 'skip') return;
      consecutiveBackoffs = 0;
      cooldownUntil = 0;
      for (const delivery of read.deliveries) await deliver(delivery);
    } finally {
      running = false;
    }
  };

  return { runOnce };
};
