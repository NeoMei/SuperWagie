import React from 'react';
import { toast } from '@/components/ui';
import {
  diffDraftFileKey,
  EMPTY_INLINE_COMMENT_DRAFTS,
  getInlineCommentDraftKey,
  isUnresolvedDiffDraft,
  useInlineCommentDraftStore,
  type InlineCommentDraft,
  type InlineCommentSource,
} from '@/stores/useInlineCommentDraftStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useI18n } from '@/lib/i18n';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { focusChatInput } from '@/components/chat/composer/editor/dom';
import { diffCommentOriginKey, type DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import { getRelativeFilePath, isFilePathWithinDirectory } from '@/lib/path-utils';

type LineRangeBase = {
  start: number;
  end: number;
};

type StoreRange = {
  startLine: number;
  endLine: number;
  side?: 'original' | 'modified';
};

export const WalkthroughCommentFileContext = React.createContext<string | null | undefined>(undefined);

interface UseInlineCommentControllerOptions<TRange extends LineRangeBase> {
  source: InlineCommentSource;
  fileLabel: string | null;
  language: string;
  getCodeForRange: (range: TRange) => string;
  toStoreRange: (range: TRange) => StoreRange;
  fromDraftRange: (draft: InlineCommentDraft) => TRange;
  /** The diff these comments are written on; absent for uncommitted changes. */
  origin?: DiffCommentOrigin;
  staged?: boolean;
  repositoryDirectory?: string;
}

const normalizeStoreRange = (range: StoreRange): StoreRange => {
  const startLine = Math.min(range.startLine, range.endLine);
  const endLine = Math.max(range.startLine, range.endLine);
  return {
    ...range,
    startLine,
    endLine,
  };
};

export const normalizeLineRange = <TRange extends LineRangeBase>(range: TRange): TRange => {
  const start = Math.min(range.start, range.end);
  const end = Math.max(range.start, range.end);
  return {
    ...range,
    start,
    end,
  };
};

export function useInlineCommentController<TRange extends LineRangeBase>(
  options: UseInlineCommentControllerOptions<TRange>
) {
  const { t } = useI18n();
  const { source, fileLabel, language, getCodeForRange, toStoreRange, fromDraftRange, origin, staged, repositoryDirectory } = options;
  // The same path in a pull request and on disk are different lines, so a
  // comment shows only on the diff it was written on.
  const originKey = diffCommentOriginKey(origin);

  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const newSessionDraftOpen = useSessionUIStore((state) => state.newSessionDraft?.open);
  const effectiveDirectory = useEffectiveDirectory();
  const sessionDirectory = useSessionUIStore(
    React.useCallback(
      (state) => currentSessionId ? state.getDirectoryForSession(currentSessionId) : null,
      [currentSessionId],
    ),
  );

  const addDraft = useInlineCommentDraftStore((state) => state.addDraft);
  const updateDraft = useInlineCommentDraftStore((state) => state.updateDraft);
  const removeDraft = useInlineCommentDraftStore((state) => state.removeDraft);

  const [selection, setSelection] = React.useState<TRange | null>(null);
  const [commentText, setCommentText] = React.useState('');
  const [editingDraftId, setEditingDraftId] = React.useState<string | null>(null);

  const sessionKey = currentSessionId ?? (newSessionDraftOpen ? 'draft' : null);
  const draftDirectory = sessionDirectory ?? effectiveDirectory;
  const relativeRepository = repositoryDirectory && draftDirectory && isFilePathWithinDirectory(repositoryDirectory, draftDirectory)
    ? getRelativeFilePath(repositoryDirectory, draftDirectory) : '';
  const repositoryPath = relativeRepository && relativeRepository !== '.' ? relativeRepository : undefined;
  const target = React.useMemo(() => {
    if (!sessionKey || !draftDirectory) return null;
    return { directory: draftDirectory, sessionKey };
  }, [draftDirectory, sessionKey]);
  const walkthroughFileKey = React.useContext(WalkthroughCommentFileContext);
  const diffDirectory = origin?.directory ?? target?.directory;
  const diffFileKey = source === 'diff'
    ? walkthroughFileKey === undefined && fileLabel && diffDirectory
      ? diffDraftFileKey(diffDirectory, fileLabel)
      : walkthroughFileKey ?? undefined
    : undefined;
  const targetKey = target
    ? getInlineCommentDraftKey(getRuntimeKey(), target.directory, target.sessionKey)
    : null;
  const sessionDrafts = useInlineCommentDraftStore(
    React.useCallback(
      (state) => targetKey ? state.drafts[targetKey] ?? EMPTY_INLINE_COMMENT_DRAFTS : EMPTY_INLINE_COMMENT_DRAFTS,
      [targetKey],
    ),
  );

  const drafts = React.useMemo(() => {
    if (!target || !fileLabel) return [];
    return sessionDrafts.filter((draft) => (
      draft.source === source && (
        draft.diffFileKey !== undefined
          ? draft.diffFileKey === diffFileKey
          : draft.fileLabel === fileLabel && !isUnresolvedDiffDraft(draft)
      ) && diffCommentOriginKey(draft.origin) === originKey
      && (draft.staged === undefined || draft.staged === Boolean(staged))
      && (draft.repositoryPath === undefined || draft.repositoryPath === repositoryPath)
    ));
  }, [diffFileKey, fileLabel, originKey, repositoryPath, sessionDrafts, source, staged, target]);

  const reset = React.useCallback(() => {
    setSelection(null);
    setCommentText('');
    setEditingDraftId(null);
  }, []);

  const cancel = React.useCallback(() => {
    reset();
  }, [reset]);

  const startEdit = React.useCallback((draft: InlineCommentDraft) => {
    const draftRange = normalizeLineRange(fromDraftRange(draft));
    setSelection(draftRange);
    setCommentText(draft.text);
    setEditingDraftId(draft.id);
  }, [fromDraftRange]);

  const deleteDraft = React.useCallback((draft: InlineCommentDraft) => {
    if (!target) return;
    removeDraft(target, draft.id);
    if (editingDraftId === draft.id) {
      reset();
    }
  }, [editingDraftId, removeDraft, reset, target]);

  const saveComment = React.useCallback((textToSave: string, rangeOverride?: TRange) => {
    const targetRange = rangeOverride ?? selection;
    const trimmedText = textToSave.trim();
    if (!targetRange || !trimmedText || !fileLabel) return;

    if (!target) {
      toast.error(t('inlineComment.toast.selectSessionToSave'));
      return;
    }

    if (editingDraftId && (!drafts.some((draft) => draft.id === editingDraftId)
      || !useInlineCommentDraftStore.getState().getDrafts(target).some((draft) => draft.id === editingDraftId))) {
      reset();
      return;
    }

    const normalizedRange = normalizeLineRange(targetRange);
    const normalizedStoreRange = normalizeStoreRange(toStoreRange(normalizedRange));
    const code = getCodeForRange(normalizedRange);

    const isNewComment = !editingDraftId;
    if (editingDraftId) {
      updateDraft(target, editingDraftId, {
        fileLabel,
        diffFileKey,
        startLine: normalizedStoreRange.startLine,
        endLine: normalizedStoreRange.endLine,
        side: normalizedStoreRange.side,
        code,
        language,
        text: trimmedText,
        origin,
        staged,
        repositoryPath,
      });
    } else {
      addDraft(target, {
        source,
        fileLabel,
        diffFileKey,
        startLine: normalizedStoreRange.startLine,
        endLine: normalizedStoreRange.endLine,
        side: normalizedStoreRange.side,
        code,
        language,
        text: trimmedText,
        origin,
        staged,
        repositoryPath,
      });
    }

    reset();
    if (isNewComment) {
      requestAnimationFrame(focusChatInput);
    }
  }, [addDraft, diffFileKey, drafts, editingDraftId, fileLabel, getCodeForRange, language, origin, repositoryPath, reset, selection, source, staged, t, target, toStoreRange, updateDraft]);

  return {
    sessionKey,
    drafts,
    selection,
    setSelection,
    commentText,
    setCommentText,
    editingDraftId,
    setEditingDraftId,
    reset,
    cancel,
    startEdit,
    deleteDraft,
    saveComment,
    fromDraftRange,
  };
}
