import React from 'react';

export type CommitDraft = {
  commitMessage: string;
  generatedHighlights: string[];
};

const COMMIT_DRAFTS_CAP = 20;
const EMPTY_COMMIT_DRAFT: CommitDraft = { commitMessage: '', generatedHighlights: [] };

const draftsByOwner = new Map<string, CommitDraft>();
const listeners = new Set<() => void>();

const draftKey = (directory: string | null | undefined, runtimeKey: string): string | null => {
  const trimmed = directory?.trim();
  return trimmed ? JSON.stringify([runtimeKey, trimmed]) : null;
};

const notify = () => {
  for (const listener of listeners) listener();
};

const subscribeCommitDrafts = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const writeDraft = (key: string, next: CommitDraft) => {
  if (!next.commitMessage && next.generatedHighlights.length === 0) {
    if (draftsByOwner.delete(key)) notify();
    return;
  }
  const previous = draftsByOwner.get(key);
  if (
    previous
    && previous.commitMessage === next.commitMessage
    && previous.generatedHighlights.length === next.generatedHighlights.length
    && previous.generatedHighlights.every((item, index) => item === next.generatedHighlights[index])
  ) {
    return;
  }
  draftsByOwner.delete(key);
  draftsByOwner.set(key, next);
  if (draftsByOwner.size > COMMIT_DRAFTS_CAP) {
    const oldest = draftsByOwner.keys().next().value;
    if (oldest !== undefined) draftsByOwner.delete(oldest);
  }
  notify();
};

export const readCommitDraft = (directory: string | null | undefined, runtimeKey: string): CommitDraft => {
  const key = draftKey(directory, runtimeKey);
  return (key ? draftsByOwner.get(key) : undefined) ?? EMPTY_COMMIT_DRAFT;
};

export const setCommitDraftMessage = (
  directory: string | null | undefined,
  next: string | ((current: string) => string),
  runtimeKey: string,
): void => {
  const key = draftKey(directory, runtimeKey);
  if (!key) return;
  const current = draftsByOwner.get(key) ?? EMPTY_COMMIT_DRAFT;
  const commitMessage = next instanceof Function ? next(current.commitMessage) : next;
  writeDraft(key, { ...current, commitMessage });
};

export const setCommitDraftHighlights = (
  directory: string | null | undefined,
  generatedHighlights: string[],
  runtimeKey: string,
): void => {
  const key = draftKey(directory, runtimeKey);
  if (!key) return;
  const current = draftsByOwner.get(key) ?? EMPTY_COMMIT_DRAFT;
  writeDraft(key, { ...current, generatedHighlights });
};

export const clearCommitDraft = (directory: string | null | undefined, runtimeKey: string): void => {
  const key = draftKey(directory, runtimeKey);
  if (!key) return;
  if (draftsByOwner.delete(key)) notify();
};

export const resetCommitDraftsForTests = (): void => {
  draftsByOwner.clear();
  notify();
};

export function useCommitDraft(directory: string | null | undefined, runtimeKey: string): CommitDraft {
  return React.useSyncExternalStore(
    subscribeCommitDrafts,
    () => readCommitDraft(directory, runtimeKey),
    () => EMPTY_COMMIT_DRAFT,
  );
}
