import type { GuestSessionPromptRequest, GuestSessionPromptResult, JsonValue } from '@openchamber/sdk';
import { clampSessionPromptRequest } from '@openchamber/sdk';

import { OpencodeApiError } from '@/lib/opencode/client';

/** A JSON object (not an array) from a session record; `{}` is still an object. */
const isDataRow = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => (
  value !== null && value !== undefined && Object.getPrototypeOf(value) === Object.prototype
);

/** What the host needs from the session it is about to continue. */
export type SessionPromptSession = {
  id: string;
  directory: string;
  model?: { providerID: string; id: string; variant?: string | null } | null;
  agent?: string | null;
  metadata?: Record<string, JsonValue>;
};

export type SessionPromptSend = {
  sessionId: string;
  directory: string;
  providerID: string;
  modelID: string;
  agent?: string;
  variant?: string | null;
  runtimeKey: string;
  text: string;
};

type PromptExistingSessionDeps = {
  /** The host's runtime now; `request.runtimeKey` must match it. */
  runtimeKey: string;
  getSession: (sessionId: string) => Promise<SessionPromptSession>;
  send: (input: SessionPromptSend) => Promise<void>;
};

/**
 * The host's only admission check is this marker. Any caller can put
 * `openchamber.xuangene` on a session it creates, and the guest channel cannot
 * rewrite an existing session's metadata. A session without the marker — the
 * user's own conversations included — is refused.
 */
const ownedByExtension = (metadata: Record<string, JsonValue> | undefined): boolean => {
  const openchamber = metadata?.openchamber;
  return isDataRow(openchamber) && isDataRow(openchamber.xuangene);
};

const sessionMissing = (error: unknown): boolean => (
  error instanceof OpencodeApiError && (error.status === 404 || error.tag === 'SessionNotFoundError')
);

const locationMissing = (error: unknown): boolean => (
  error instanceof OpencodeApiError
  && (error.tag === 'LocationNotFoundError' || /location not found/i.test(error.detail))
);

const failed = (code: Extract<GuestSessionPromptResult, { sent: 'failed' }>['code']): GuestSessionPromptResult => (
  { sent: 'failed', code }
);

/**
 * Continue an existing session on its own model. A failure the caller can act
 * on comes back as `sent: 'failed'`; any other error is a host error and is
 * thrown rather than flattened into a misleading code.
 */
export const promptExistingSession = async (
  request: GuestSessionPromptRequest,
  deps: PromptExistingSessionDeps,
): Promise<GuestSessionPromptResult> => {
  const clamped = clampSessionPromptRequest(request);
  if (clamped.runtimeKey && clamped.runtimeKey !== deps.runtimeKey) {
    return failed('NOT_OWNED');
  }

  let session: SessionPromptSession;
  try {
    session = await deps.getSession(clamped.sessionId);
  } catch (error) {
    if (sessionMissing(error)) return failed('NOT_FOUND');
    throw error;
  }

  if (!ownedByExtension(session.metadata)) return failed('NOT_OWNED');

  const model = session.model;
  if (!model?.providerID || !model.id) return failed('NO_MODEL');

  const directory = session.directory?.trim();
  if (!directory) return failed('LOCATION_MISSING');

  try {
    await deps.send({
      sessionId: session.id,
      directory,
      providerID: model.providerID,
      modelID: model.id,
      agent: session.agent ?? undefined,
      variant: model.variant,
      runtimeKey: deps.runtimeKey,
      text: clamped.text,
    });
  } catch (error) {
    if (locationMissing(error)) return failed('LOCATION_MISSING');
    throw error;
  }

  return { sent: 'sent' };
};
