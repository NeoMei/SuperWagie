import { z } from 'zod';

import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';

import { useXuangeneWorkspaceStore } from './workspaceStore';

export const COLLAB_MENTION_TYPE = 'xuangene:mention';
export const CLEAR_COLLAB_MENTION_HASH_SCRIPT = 'history.replaceState(null, "", location.pathname + location.search)';

const COLLAB_MENTION_HASH_QUERY = 'xuangene-mention?';
const FORBIDDEN_NAME_CHARS = /[./\\<>]/;
const CONTROL_CHARS = /\p{Cc}/u;
/** nodeId/memberId are echoed into the model hint and CLI args, so keep them a strict token (UUID or slug-like id). */
const NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
const GROUP_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mentionPayloadSchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
});
const mentionKindSchema = z.object({ kind: z.string() });
const projectGroupPayloadSchema = z.object({
  kind: z.literal('project_group'),
  groupId: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  workspaceId: z.string(),
});
const sessionMetadataSchema = z.object({
  openchamber: z.object({
    xuangene: z.object({
      projectGroup: z.object({
        groupId: z.string(),
        memberId: z.string(),
        workspaceId: z.string(),
      }),
    }),
  }),
});

export type CollabMention =
  | { kind: 'node'; nodeId: string; nodeName: string }
  | { kind: 'project_group'; groupId: string; memberId: string; memberName: string; workspaceId: string };
type NodeMention = Extract<CollabMention, { kind: 'node' }>;
type ProjectGroupMention = Extract<CollabMention, { kind: 'project_group' }>;
type GroupIdentity = { groupId: string; memberId: string; workspaceId: string };
/** Unparsed candidate fields: callers validate them here before use. */
type CollabMentionInput = {
  kind?: unknown;
  nodeId?: unknown;
  nodeName?: unknown;
  groupId?: unknown;
  memberId?: unknown;
  memberName?: unknown;
  workspaceId?: unknown;
} | null;

const isValidMentionName = (name: string): boolean => {
  const length = [...name].length;
  if (length < 1 || length > 120) return false;
  if (name.trim() !== name) return false;
  return !CONTROL_CHARS.test(name) && !FORBIDDEN_NAME_CHARS.test(name);
};

const isValidGroupId = (value: string): boolean => GROUP_UUID_PATTERN.test(value);
const isValidMemberId = (value: string): boolean => NODE_ID_PATTERN.test(value);
const isValidGroupIdentity = (identity: GroupIdentity): boolean => (
  isValidGroupId(identity.groupId) && isValidGroupId(identity.workspaceId) && isValidMemberId(identity.memberId)
);

/**
 * Defense-in-depth check mirroring the platform page's sender rules. The
 * inserted text starts with `@`, so a name containing `.` `/` `\` `<` `>` or
 * control characters (or one the user could not have typed as a bare token)
 * must never reach the composer.
 */
export const parseCollabMention = (input: CollabMentionInput): CollabMention | null => {
  const kind = mentionKindSchema.safeParse(input);
  if (kind.success && kind.data.kind === 'project_group') {
    const parsed = projectGroupPayloadSchema.safeParse(input);
    if (!parsed.success) return null;
    const { groupId, memberId, memberName, workspaceId } = parsed.data;
    if (!isValidGroupId(groupId) || !isValidGroupId(workspaceId)) return null;
    if (!isValidMemberId(memberId) || !isValidMentionName(memberName)) return null;
    return { kind: 'project_group', groupId, memberId, memberName, workspaceId };
  }
  const parsed = mentionPayloadSchema.safeParse(input);
  if (!parsed.success) return null;
  const { nodeId, nodeName } = parsed.data;
  if (!isValidMemberId(nodeId)) return null;
  if (!isValidMentionName(nodeName)) return null;
  return { kind: 'node', nodeId, nodeName };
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
  if (params.get('kind') === 'project_group') {
    return parseCollabMention({
      kind: 'project_group',
      groupId: params.get('groupId'),
      memberId: params.get('memberId'),
      memberName: params.get('memberName'),
      workspaceId: params.get('workspaceId'),
    });
  }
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
  if (valid.kind === 'project_group') {
    handleProjectGroupMention(valid);
    return;
  }
  const nodeMention = valid;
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
  inputStore.setPendingInputText(`@${nodeMention.nodeName} `, 'append-inline', null);
  // Model-only guidance for this mention; the visible composer gets only @nodeName.
  // Not filtered by message text at send time: the guard line covers a user who
  // deletes the mention or sends unrelated text next.
  const hint = buildCollabMentionHint(nodeMention, origin?.issueId ?? null, origin?.workspaceId ?? null);
  inputStore.setPendingSyntheticParts([
    ...(inputStore.getPendingSyntheticParts(null) ?? []),
    { text: hint, synthetic: true },
  ], null);
};

const sessionGroupIdentity = (sessionId: string): GroupIdentity | null => {
  const metadata = useGlobalSessionsStore.getState().entityById.get(sessionId)?.metadata;
  const parsed = sessionMetadataSchema.safeParse(metadata);
  if (!parsed.success) return null;
  const identity = parsed.data.openchamber.xuangene.projectGroup;
  return isValidGroupIdentity(identity) ? identity : null;
};

const handleProjectGroupMention = (mention: ProjectGroupMention): void => {
  const sessionState = useSessionUIStore.getState();
  const origin = useXuangeneWorkspaceStore.getState().collabOrigin;
  const recorded = origin?.projectGroup ?? null;

  let sessionId: string;
  let selfMemberId: string;
  let directory: string | null;
  if (recorded) {
    if (!origin || !origin.sessionId || !isValidGroupIdentity(recorded)) return;
    if (recorded.groupId !== mention.groupId || recorded.workspaceId !== mention.workspaceId) return;
    sessionId = origin.sessionId;
    selfMemberId = recorded.memberId;
    directory = origin.directory;
  } else {
    // No origin or a stale task origin: never use origin.sessionId; the current
    // session's metadata is the only identity that can accept the mention.
    const currentSessionId = sessionState.currentSessionId;
    if (!currentSessionId) return;
    const identity = sessionGroupIdentity(currentSessionId);
    if (!identity || identity.groupId !== mention.groupId || identity.workspaceId !== mention.workspaceId) return;
    sessionId = currentSessionId;
    selfMemberId = identity.memberId;
    directory = sessionState.getDirectoryForSession(currentSessionId) ?? null;
  }

  if (sessionState.currentSessionId !== sessionId) {
    sessionState.setCurrentSession(sessionId, directory);
  }
  const inputStore = useInputStore.getState();
  inputStore.setPendingInputText(`@${mention.memberName} `, 'append-inline', null);
  const hint = buildGroupMentionHint(mention, selfMemberId);
  inputStore.setPendingSyntheticParts([
    ...(inputStore.getPendingSyntheticParts(null) ?? []),
    { text: hint, synthetic: true },
  ], null);
};

const buildGroupMentionHint = (mention: ProjectGroupMention, selfMemberId: string): string => {
  const { groupId, memberName, workspaceId } = mention;
  const members = `xuangene group members --group ${groupId} --member ${selfMemberId} --workspace-id ${workspaceId} --output json`;
  const send = `xuangene group message send --group ${groupId} --member ${selfMemberId} --to <目标成员 ID> --content "正文" --workspace-id ${workspaceId}`;
  return [
    `本条用户消息中出现 @${memberName} 时，表示用户要你以项目组成员身份向该成员发协作消息；处理前先确认当前会话属于项目组 ${groupId}：`,
    `- 用 \`${members}\` 找到 @${memberName} 对应的成员 ID；若 @ 后带 \` #<8位>\` 后缀（如 @开发工程师 #5fabe9ce），用该 8 位前缀匹配成员 ID；`,
    `- 去掉本条消息中所有 @ 标记后，将剩余文本原样作为 --content，执行 \`${send}\`；`,
    '- 剩余文本为空时先追问用户要说什么；多个 @ 分别发送；发送后简短告诉用户结果。',
    '若 @ 的是你自己，直接在本会话回答即可，不要发协作消息。',
    `若当前会话不是项目组 ${groupId} 的成员会话，忽略这条 @ 指令。`,
  ].join('\n');
};

const buildCollabMentionHint = (
  mention: NodeMention,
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
