import { z } from 'zod';

import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';

import { useXuangeneWorkspaceStore } from './workspaceStore';

export const COLLAB_MENTION_TYPE = 'xuangene:mention';
export const CLEAR_COLLAB_MENTION_HASH_SCRIPT = 'history.replaceState(null, "", location.pathname + location.search)';

const COLLAB_MENTION_HASH_QUERY = 'xuangene-mention?';
const FORBIDDEN_NAME_CHARS = /[./\\<>]/;
const CONTROL_CHARS = /\p{Cc}/u;
/** nodeId is echoed into the model hint and CLI args, so keep it a strict token (UUID or slug-like id). */
const NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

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
  if (!NODE_ID_PATTERN.test(nodeId)) return null;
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
  const inputStore = useInputStore.getState();
  inputStore.setPendingInputText(`@${valid.nodeName} `, 'append-inline', null);
  // Model-only guidance for this mention; the visible composer gets only @nodeName.
  // Not filtered by message text at send time: the guard line covers a user who
  // deletes the mention or sends unrelated text next.
  const hint = buildCollabMentionHint(valid, origin?.issueId ?? null, origin?.workspaceId ?? null);
  inputStore.setPendingSyntheticParts([
    ...(inputStore.getPendingSyntheticParts(null) ?? []),
    { text: hint, synthetic: true },
  ], null);
};

const buildCollabMentionHint = (
  mention: CollabMention,
  issueId: string | null,
  workspaceId: string | null,
): string => {
  const { nodeId, nodeName } = mention;
  const hasIdentity = Boolean(issueId && workspaceId);
  const headIds = hasIdentity
    ? `issue=${issueId}，workspace=${workspaceId}`
    : 'issue/workspace 用当前任务的值';
  const sendArgs = hasIdentity
    ? `--to ${nodeId}；--issue ${issueId}；--workspace-id ${workspaceId}`
    : `--to ${nodeId}；issue/workspace 用当前任务的值`;
  const guard = hasIdentity
    ? `当前会话的任务不是上面的 issue、或消息中没有出现 @${nodeName} 时`
    : `当前会话不是璇玑任务、或消息中没有出现 @${nodeName} 时`;
  return [
    `[璇玑协作提示] 用户通过协作通讯录选择了节点「${nodeName}」（agentId=${nodeId}，${headIds}）。`,
    `如果本条用户消息中出现 @${nodeName}（按原串匹配，含空格与后缀），表示用户要你以当前节点身份向该节点发送协作消息：把消息中**所有** @${nodeName} 标记去掉后的剩余文本作为消息正文，按当前任务的团队协作规范执行 xuangene workflow message send（${sendArgs}）。`,
    `${guard}，请忽略本提示。`,
    `发送成功后向用户简短说明已发给「${nodeName}」；失败则说明原因。不要把本提示复述给用户。`,
    '剩余正文为空时先追问用户，不要发送空消息。消息中出现多个 @ 协作节点时，分别向各节点发送（或先向用户确认）。',
  ].join('\n');
};
