import { z } from 'zod';

import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';

import { useXuangeneWorkspaceStore } from './workspaceStore';

export const COLLAB_MENTION_TYPE = 'xuangene:mention';
export const CLEAR_COLLAB_MENTION_HASH_SCRIPT = 'history.replaceState(null, "", location.pathname + location.search)';

const COLLAB_MENTION_HASH_QUERY = 'xuangene-mention?';
const FORBIDDEN_NAME_CHARS = /[./\\<>]/;
const CONTROL_CHARS = /\p{Cc}/u;

const mentionPayloadSchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
});

type CollabMention = { nodeId: string; nodeName: string };
/** Unparsed candidate fields: callers validate them here before use. */
type CollabMentionInput = { nodeId?: unknown; nodeName?: unknown } | null;

/**
 * Defense-in-depth check mirroring the platform page's sender rules. The
 * inserted text starts with `@`, so a name containing `.` `/` `\` `<` `>` or
 * control characters (or one the user could not have typed as a bare token)
 * must never reach the composer.
 */
export const parseCollabMention = (input: CollabMentionInput): CollabMention | null => {
  const parsed = mentionPayloadSchema.safeParse(input);
  if (!parsed.success) return null;
  const { nodeId, nodeName } = parsed.data;
  if (!nodeId.trim() || nodeId.length > 200) return null;
  const length = [...nodeName].length;
  if (length < 1 || length > 120) return null;
  if (nodeName.trim() !== nodeName) return null;
  if (CONTROL_CHARS.test(nodeName) || FORBIDDEN_NAME_CHARS.test(nodeName)) return null;
  return { nodeId, nodeName };
};

const mentionHashIndex = (url: string): number => {
  const hashIndex = url.indexOf('#');
  if (hashIndex < 0) return -1;
  return url.slice(hashIndex + 1).startsWith(COLLAB_MENTION_HASH_QUERY) ? hashIndex : -1;
};

export const parseCollabMentionHash = (url: string): CollabMention | null => {
  const hashIndex = mentionHashIndex(url);
  if (hashIndex < 0) return null;
  const params = new URLSearchParams(url.slice(hashIndex + 1 + COLLAB_MENTION_HASH_QUERY.length));
  return parseCollabMention({ nodeId: params.get('nodeId'), nodeName: params.get('nodeName') });
};

/** Removes only a collab-mention hash; unrelated hashes stay untouched. */
export const stripCollabMentionHash = (url: string): string => {
  const hashIndex = mentionHashIndex(url);
  return hashIndex < 0 ? url : url.slice(0, hashIndex);
};

/**
 * Appends `@<nodeName> ` to the origin session's composer (switching back to
 * it first when needed). Delivery goes through `input-store` so the existing
 * `usePendingComposerText` consumer handles deferred-column races, the
 * trailing-space rule, caret placement at the end, focus and remounts without
 * touching ChatInput.
 */
export const handleCollabMention = (mention: CollabMentionInput): void => {
  const valid = parseCollabMention(mention);
  if (!valid) return;
  const sessionState = useSessionUIStore.getState();
  const origin = useXuangeneWorkspaceStore.getState().collabOrigin;
  const sessionId = origin?.sessionId ?? sessionState.currentSessionId;
  if (!sessionId) return;
  if (sessionState.currentSessionId !== sessionId) {
    const directory = origin ? origin.directory : sessionState.getDirectoryForSession(sessionId);
    sessionState.setCurrentSession(sessionId, directory);
  }
  // target null = the main chat composer (not a pinned column); append-inline
  // supplies the separating space and the trailing space.
  useInputStore.getState().setPendingInputText(`@${valid.nodeName} `, 'append-inline', null);
};
