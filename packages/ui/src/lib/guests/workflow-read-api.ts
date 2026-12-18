import {
  HostRequestError,
  OPENCHAMBER_SDK_API_VERSION,
  OPENCHAMBER_SDK_CHANNEL,
  type GuestWorkflowRunsSnapshot,
} from '@openchamber/sdk';
import { hostMessageSchema } from '@openchamber/sdk/schemas';
import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

export type WorkflowFrameIdentity = { guestId: string; storageId: string };

type WorkflowReadRequest = { sessionId: string } & (
  | { operation: 'list'; runsOffset?: number | undefined }
  | { operation: 'open'; runId: string; frameDirectory: string; visibleDirectory: string }
);

const refusalSchema = z.object({
  error: z.enum(['NOT_FOUND', 'NOT_GRANTED', 'UNSUPPORTED', 'HOST_REJECTED', 'HOST_UNAVAILABLE']),
  message: z.string(),
});
const allowedSchema = z.object({ allowed: z.literal(true) });

const requestWorkflowRead = async <T>(
  { guestId, storageId }: WorkflowFrameIdentity,
  request: WorkflowReadRequest,
  parse: (body: z.infer<typeof jsonBodySchema>) => T,
): Promise<T> => {
  const response = await runtimeFetch(`/api/guests/${encodeURIComponent(guestId)}/workflow-reads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, storageId }),
  });
  const body = jsonBodySchema.parse(await response.json());
  if (!response.ok) {
    const refusal = refusalSchema.safeParse(body);
    if (refusal.success) throw new HostRequestError(refusal.data.error, refusal.data.message);
    throw new HostRequestError('HOST_UNAVAILABLE', 'Could not read workflow runs.');
  }
  return parse(body);
};

const jsonBodySchema = z.json();

export const readFrameWorkflowRuns = (
  identity: WorkflowFrameIdentity,
  sessionId: string,
  runsOffset?: number,
): Promise<GuestWorkflowRunsSnapshot> => requestWorkflowRead(
  identity,
  { operation: 'list', sessionId, runsOffset },
  (body) => {
    const parsed = hostMessageSchema.safeParse({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'workflow-runs',
      payload: { subscriptionId: 'read', snapshot: body },
    });
    if (!parsed.success || parsed.data.type !== 'workflow-runs' || parsed.data.payload.snapshot.sessionId !== sessionId) {
      throw new HostRequestError('HOST_UNAVAILABLE', 'Invalid workflow summary.');
    }
    return parsed.data.payload.snapshot;
  },
);

export const authorizeFrameWorkflowOpen = (
  identity: WorkflowFrameIdentity,
  request: Extract<WorkflowReadRequest, { operation: 'open' }>,
): Promise<void> => requestWorkflowRead(
  identity,
  request,
  (body) => {
    if (!allowedSchema.safeParse(body).success) {
      throw new HostRequestError('HOST_UNAVAILABLE', 'Could not authorize this workflow run.');
    }
  },
);
