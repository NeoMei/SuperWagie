// Team-message delivery loop. The panel only runs while open, so the background
// entry polls `/deliveries` on its own timer, injects each message into its
// session in order, then acks. Old CLIs, missing daemons and ack failures stay
// quiet: the server's lease either expires or the next tick claims fresh work.
import { jsonRow, jsonText, type JsonRow } from '../shared/json.ts';

export type Delivery = {
  messageId: string;
  workspaceId: string;
  leaseToken: string;
  sessionId: string;
  injectText: string;
};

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
  /** null means the round is skipped (old CLI, daemon not ready, read failed). */
  readDeliveries: () => Promise<Delivery[] | null>;
  prompt: (sessionId: string, text: string) => Promise<DeliveryPromptResult>;
  ack: (input: DeliveryAck) => Promise<void>;
};

const NON_RETRYABLE_CODES = new Set(['NOT_FOUND', 'NO_MODEL', 'LOCATION_MISSING']);
const FALLBACK_ERROR = 'prompt failed';

/** Reads the service's `{ ok, payload: { deliveries } }` shape; a failed read is silence. */
export const deliveriesFromReply = (reply: JsonRow | null): Delivery[] | null => {
  if (!reply || reply.ok !== true) return null;
  const payload = jsonRow(reply.payload);
  const rows = Array.isArray(payload?.deliveries) ? payload.deliveries : [];
  const deliveries: Delivery[] = [];
  for (const raw of rows) {
    const row = jsonRow(raw);
    const messageId = jsonText(row?.messageId)?.trim() ?? '';
    const workspaceId = jsonText(row?.workspaceId)?.trim() ?? '';
    const leaseToken = jsonText(row?.leaseToken)?.trim() ?? '';
    const sessionId = jsonText(row?.sessionId)?.trim() ?? '';
    const injectText = jsonText(row?.injectText) ?? '';
    if (!messageId || !workspaceId || !leaseToken || !sessionId || !injectText) continue;
    deliveries.push({ messageId, workspaceId, leaseToken, sessionId, injectText });
  }
  return deliveries;
};

export type Deliveries = { runOnce: () => Promise<void> };

export const createDeliveries = (effects: DeliveryEffects): Deliveries => {
  let running = false;

  const deliver = async (delivery: Delivery): Promise<void> => {
    const identity = {
      messageId: delivery.messageId,
      workspaceId: delivery.workspaceId,
      leaseToken: delivery.leaseToken,
    };
    let ack: DeliveryAck;
    try {
      const result = await effects.prompt(delivery.sessionId, delivery.injectText);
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
    running = true;
    try {
      const deliveries = await effects.readDeliveries().catch(() => null);
      if (!deliveries) return;
      for (const delivery of deliveries) await deliver(delivery);
    } finally {
      running = false;
    }
  };

  return { runOnce };
};
