/**
 * Which sessions are subsessions, remembered so per-turn work can skip them
 * without asking OpenCode. Whether a session has a parent never changes, so an
 * answer never goes stale; it is learned from `session.created` events (the
 * translated event names the parent) and from any session record a runtime
 * read anyway. Bounded: the oldest entries go first, and a forgotten session
 * is simply unknown again.
 */
import { z } from 'zod';
import { isRecord } from './shared/guards.js';

const DEFAULT_LIMIT = 5000;

export const OPERATOR_CHILD_KIND = 'operator-child';

const remoteOwnerSchema = z.object({
  hub: z.string().min(1),
  hubLabel: z.string(),
  sessionId: z.string().min(1),
  chosenByAuto: z.literal(true).optional(),
});

const operatorChildSchema = z.object({
  metadata: z.object({
    openchamber: z.object({
      kind: z.literal(OPERATOR_CHILD_KIND),
      parentID: z.string().min(1).optional().catch(undefined),
      remoteOwner: remoteOwnerSchema.optional().catch(undefined),
    }),
  }),
});

export const childOwnerOf = (record) => {
  if (!isRecord(record) || !isRecord(record.metadata) || !isRecord(record.metadata.openchamber)) return null;
  if (record.metadata.openchamber.kind !== OPERATOR_CHILD_KIND) return null;
  const link = operatorChildSchema.safeParse(record).data?.metadata.openchamber;
  if (link?.remoteOwner) return { kind: 'remote', ...link.remoteOwner };
  return link?.parentID ? { kind: 'local', sessionId: link.parentID } : null;
};

const parentIdSchema = z.object({ parentID: z.string().min(1) });
const nestedParentSchema = z.object({ metadata: z.object({ openchamber: z.object({ parentID: z.string().min(1) }) }) });

export const sessionParentId = (record) => {
  const direct = parentIdSchema.safeParse(record);
  if (direct.success) return direct.data.parentID;
  const kind = isRecord(record) && isRecord(record.metadata) && isRecord(record.metadata.openchamber)
    ? record.metadata.openchamber.kind
    : null;
  if (kind !== 'workflow-agent' && kind !== OPERATOR_CHILD_KIND) return null;
  if (childOwnerOf(record)?.kind === 'remote') return null;
  const nested = nestedParentSchema.safeParse(record);
  return nested.success ? nested.data.metadata.openchamber.parentID : null;
};

export const isOperatorChildSession = (record) => childOwnerOf(record) !== null;

const createdSchema = z.object({
  type: z.literal('session.created'),
  properties: z.object({
    sessionID: z.string().min(1),
    info: z.object({ parentID: z.string().min(1).optional() }).optional(),
  }),
});

const deletedSchema = z.object({
  type: z.literal('session.deleted'),
  properties: z.object({ sessionID: z.string().min(1) }),
});

export function createSessionLineage({ limit = DEFAULT_LIMIT } = {}) {
  // sessionID → true for a subsession, false for a top-level session.
  const isChildById = new Map();

  const remember = (sessionId, parentId) => {
    if (!sessionId) return;
    isChildById.delete(sessionId);
    isChildById.set(sessionId, Boolean(parentId));
    while (isChildById.size > limit) isChildById.delete(isChildById.keys().next().value);
  };

  /** Learns from the server's translated event stream. */
  const observe = (payload) => {
    const created = createdSchema.safeParse(payload);
    if (created.success) {
      remember(created.data.properties.sessionID, created.data.properties.info?.parentID ?? null);
      return;
    }
    const deleted = deletedSchema.safeParse(payload);
    if (deleted.success) isChildById.delete(deleted.data.properties.sessionID);
  };

  /** True for a known subsession, false for a known top-level session, undefined when unknown. */
  const isChild = (sessionId) => isChildById.get(sessionId);

  return { observe, remember, isChild };
}
