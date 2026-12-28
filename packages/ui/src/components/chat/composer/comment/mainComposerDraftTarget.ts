import React from 'react';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { normalizePath } from '@/lib/pathNormalization';
import { getInlineCommentDraftKey, useInlineCommentDraftStore, type InlineCommentDraft, type InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';

type DraftInput = Omit<InlineCommentDraft, 'id' | 'createdAt' | 'sessionKey'>;
type PublishedTarget = { runtimeKey: string; target: InlineCommentDraftTarget; isCurrentRuntime: () => boolean };
let mainComposer: PublishedTarget | null = null;

/** ChatInput publishes the exact target it displays and consumes, including BTW. */
export function usePublishMainComposerDraftTarget(target: InlineCommentDraftTarget | null, runtimeKey: string, enabled: boolean): void {
  React.useLayoutEffect(() => {
    if (!enabled || !target || !runtimeKey || runtimeKey !== getRuntimeKey()) return;
    const published: PublishedTarget = { runtimeKey, target, isCurrentRuntime: captureRuntimeInstance() };
    mainComposer = published;
    return () => { if (mainComposer === published) mainComposer = null; };
  }, [enabled, runtimeKey, target]);
}

/** App-wide file actions target the main composer; pinned columns keep their own drafts. */
export function attachToMainComposerDraft(runtimeKey: string, directory: string, draft: DraftInput): boolean {
  return captureMainComposerDraftAttachment(runtimeKey, directory)?.attach(draft) ?? false;
}

export type ComposerDraftAttachment = {
  key: string;
  isCurrent: () => boolean;
  attach: (draft: DraftInput) => boolean;
};

/** A comment composed across renders stays bound to the composer that opened it. */
export function captureMainComposerDraftAttachment(runtimeKey: string, directory: string): ComposerDraftAttachment | null {
  const published = mainComposer;
  if (!published || !published.isCurrentRuntime() || runtimeKey !== published.runtimeKey
    || normalizePath(directory) !== normalizePath(published.target.directory)) return null;
  const { target } = published;
  const key = getInlineCommentDraftKey(runtimeKey, target.directory, target.sessionKey);
  if (!key) return null;
  const isCurrent = () => {
    if (!published.isCurrentRuntime() || !mainComposer?.isCurrentRuntime()) return false;
    if (published === mainComposer) return true;
    // Returning to a saved session can publish a new composer. Temporary keys
    // can instead be reused by an unrelated draft or a later BTW question.
    if (target.sessionKey === 'draft' || target.sessionKey.startsWith('btw-pending:')) return false;
    const active = mainComposer.target;
    return key === getInlineCommentDraftKey(mainComposer.runtimeKey, active.directory, active.sessionKey);
  };
  return {
    key, isCurrent,
    attach: (draft) => isCurrent() && useInlineCommentDraftStore.getState().addDraft(target, draft) !== null,
  };
}
