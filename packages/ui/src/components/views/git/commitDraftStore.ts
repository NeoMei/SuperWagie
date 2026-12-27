import React from 'react';

export type CommitDraft = {
  commitMessage: string;
  generatedHighlights: string[];
};

const COMMIT_DRAFTS_CAP = 20;
const EMPTY_COMMIT_DRAFT: CommitDraft = { commitMessage: '', generatedHighlights: [] };

const draftsByDirectory = new Map<string, CommitDraft>();
const listeners = new Set<() => void>();

const draftKey = (directory: string | null | undefined): string | null => {
  const trimmed = directory?.trim();
  return trimmed ? trimmed : null;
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
    if (draftsByDirectory.delete(key)) notify();
    return;
  }
  const previous = draftsByDirectory.get(key);
  if (
    previous
    && previous.commitMessage === next.commitMessage
    && previous.generatedHighlights.length === next.generatedHighlights.length
    && previous.generatedHighlights.every((item, index) => item === next.generatedHighlights[index])
  ) {
    return;
  }
  draftsByDirectory.delete(key);
  draftsByDirectory.set(key, next);
  if (draftsByDirectory.size > COMMIT_DRAFTS_CAP) {
    const oldest = draftsByDirectory.keys().next().value;
    if (oldest !== undefined) draftsByDirectory.delete(oldest);
  }
  notify();
};

export const readCommitDraft = (directory: string | null | undefined): CommitDraft => {
  const key = draftKey(directory);
  return (key ? draftsByDirectory.get(key) : undefined) ?? EMPTY_COMMIT_DRAFT;
};

export const setCommitDraftMessage = (
  directory: string | null | undefined,
  next: string | ((current: string) => string),
): void => {
  const key = draftKey(directory);
  if (!key) return;
  const current = draftsByDirectory.get(key) ?? EMPTY_COMMIT_DRAFT;
  const commitMessage = next instanceof Function ? next(current.commitMessage) : next;
  writeDraft(key, { ...current, commitMessage });
};

export const setCommitDraftHighlights = (
  directory: string | null | undefined,
  generatedHighlights: string[],
): void => {
  const key = draftKey(directory);
  if (!key) return;
  const current = draftsByDirectory.get(key) ?? EMPTY_COMMIT_DRAFT;
  writeDraft(key, { ...current, generatedHighlights });
};

export const clearCommitDraft = (directory: string | null | undefined): void => {
  const key = draftKey(directory);
  if (!key) return;
  if (draftsByDirectory.delete(key)) notify();
};

export const resetCommitDraftsForTests = (): void => {
  draftsByDirectory.clear();
  notify();
};

export function useCommitDraft(directory: string | null | undefined): CommitDraft {
  return React.useSyncExternalStore(
    subscribeCommitDrafts,
    () => readCommitDraft(directory),
    () => EMPTY_COMMIT_DRAFT,
  );
}
