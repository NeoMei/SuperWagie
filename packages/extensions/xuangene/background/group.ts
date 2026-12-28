// Pure helpers for the project-group delivery and event loops. The host
// bridge lives in background/main.ts; everything here maps service replies
// and ack bodies with the same shapes as the task delivery channel.
import { jsonRow, parseJson, type JsonRow } from '../shared/json.ts';
import { deliveriesFromReply, type DeliveryAck, type DeliveryRead } from './deliveries.ts';
import { teamEventsFromReply, type TeamEventsRead } from './teamEvents.ts';

export type ServiceGet = (path: string) => Promise<{ status?: number; body?: string | null }>;

export const readGroupDeliveries = async (client: ServiceGet): Promise<DeliveryRead> => {
  try {
    const result = await client('/group/deliveries');
    const parsed = result.body ? parseJson(result.body) : null;
    return deliveriesFromReply(jsonRow(parsed));
  } catch {
    return { kind: 'skip' };
  }
};

export const ackGroupDeliveryBody = (input: DeliveryAck): JsonRow => {
  const body: JsonRow = {
    messageId: input.messageId,
    workspaceId: input.workspaceId,
    leaseToken: input.leaseToken,
    status: input.status,
  };
  if (input.status === 'failed') {
    if (input.code) body.code = input.code;
    if (input.error) body.error = input.error;
    if (input.retryable !== undefined) body.retryable = input.retryable;
  }
  return body;
};

export const readGroupEvents = (
  client: ServiceGet,
  waitMs: number,
): ((cursor: string | null) => Promise<TeamEventsRead>) => async (cursor) => {
  const query = new URLSearchParams({ wait: String(waitMs) });
  if (cursor) query.set('after', cursor);
  try {
    const result = await client(`/group/events?${query.toString()}`);
    const parsed = result.body ? parseJson(result.body) : null;
    return teamEventsFromReply(jsonRow(parsed), result.status);
  } catch {
    return { kind: 'unavailable' };
  }
};
