import React from 'react';
import { useStore } from 'zustand';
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
import {
  changeCommentFields,
  createUnfinishedCommentStore,
  fileCommentKey,
  trackUnfinishedComments,
  type CommentFields,
  type CommentImages,
  type FileCommentPlace,
  type UnfinishedComment,
  type UnfinishedCommentStore,
} from '@/lib/unfinishedComments';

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
  kept?: { store: UnfinishedCommentStore<TRange>; place: FileCommentPlace };
  getCodeForRange: (range: TRange) => string;
  toStoreRange: (range: TRange) => StoreRange;
  fromDraftRange: (draft: InlineCommentDraft) => TRange;
  /** The diff these comments are written on; absent for uncommitted changes. */
  origin?: DiffCommentOrigin;
  staged?: boolean;
  repositoryDirectory?: string;
}

const findShownEdit = <TRange extends LineRangeBase>(
  fields: CommentFields<TRange> | undefined,
  targetKey: string | null,
  drafts: InlineCommentDraft[],
): UnfinishedComment<TRange> | undefined => {
  const edit = targetKey ? fields?.edits[targetKey] : undefined;
  return edit && drafts.some((draft) => draft.id === edit.editing?.draftId) ? edit : undefined;
};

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
  const { source, fileLabel, language, kept, getCodeForRange, toStoreRange, fromDraftRange, origin, staged, repositoryDirectory } = options;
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

  const [ownStore] = React.useState(() => createUnfinishedCommentStore<TRange>());
  React.useEffect(() => trackUnfinishedComments(ownStore), [ownStore]);
  const store = kept?.store ?? ownStore;
  const place = kept?.place;
  const fieldsKey = place ? fileCommentKey(place) : '';
  const fields = useStore(store, (state) => state.fields[fieldsKey]);
  const shownEdit = findShownEdit(fields, targetKey, drafts);
  const shown = shownEdit ?? fields?.fresh;
  const selection = shown?.selection ?? null;
  const commentText = shown?.text ?? '';
  const editingDraftId = shownEdit?.editing?.draftId ?? null;
  const hasUnfinished = Boolean(fields && (fields.fresh?.text || Object.keys(fields.edits).length > 0));

  const latestRef = React.useRef({ options, store, place, fieldsKey, target, targetKey, drafts });
  latestRef.current = { options, store, place, fieldsKey, target, targetKey, drafts };

  React.useEffect(() => {
    if (!fieldsKey) return undefined;
    return () => changeCommentFields(store, fieldsKey, (current) => (
      current.fresh && !current.fresh.text.trim() ? { ...current, fresh: undefined } : current
    ));
  }, [fieldsKey, store]);

  const updateShown = React.useCallback((update: (comment: UnfinishedComment<TRange>) => UnfinishedComment<TRange> | undefined) => {
    const { store: currentStore, place: currentPlace, fieldsKey: currentFieldsKey, targetKey: currentTargetKey, drafts: currentDrafts } = latestRef.current;
    changeCommentFields(currentStore, currentFieldsKey, (current) => {
      const edit = findShownEdit(current, currentTargetKey, currentDrafts);
      if (edit && currentTargetKey) {
        const edits = { ...current.edits };
        const next = update(edit);
        if (next) edits[currentTargetKey] = next;
        else delete edits[currentTargetKey];
        return { ...current, place: currentPlace, edits };
      }
      const fresh = update(current.fresh ?? { selection: null, text: '' });
      return { ...current, place: currentPlace, fresh: fresh && (fresh.selection || fresh.text) ? fresh : undefined };
    });
  }, []);

  const setSelection = React.useCallback((value: TRange | null) => {
    updateShown((comment) => ({ ...comment, selection: value }));
  }, [updateShown]);

  const setCommentText = React.useCallback((text: string, images?: CommentImages) => {
    updateShown((comment) => ({ ...comment, text, images }));
  }, [updateShown]);

  const cancel = React.useCallback(() => {
    updateShown(() => undefined);
  }, [updateShown]);

  const reset = React.useCallback(() => {
    const { store: currentStore, fieldsKey: currentFieldsKey } = latestRef.current;
    changeCommentFields(currentStore, currentFieldsKey, () => ({ edits: {} }));
  }, []);

  const startEdit = React.useCallback((draft: InlineCommentDraft) => {
    const { options: { fromDraftRange: rangeOf }, store: currentStore, place: currentPlace, fieldsKey: currentFieldsKey, target: currentTarget, targetKey: currentTargetKey } = latestRef.current;
    if (!currentTarget || !currentTargetKey) return;
    const range = normalizeLineRange(rangeOf(draft));
    const edit: UnfinishedComment<TRange> = {
      selection: range,
      text: draft.text,
      editing: { draftId: draft.id, target: currentTarget, savedText: draft.text },
    };
    changeCommentFields(currentStore, currentFieldsKey, (current) => ({
      place: currentPlace,
      fresh: current.fresh?.text.trim() ? current.fresh : undefined,
      edits: { ...current.edits, [currentTargetKey]: edit },
    }));
  }, []);

  const deleteDraft = React.useCallback((draft: InlineCommentDraft) => {
    if (target) removeDraft(target, draft.id);
  }, [removeDraft, target]);

  const saveComment = React.useCallback((textToSave: string, rangeOverride?: TRange): boolean => {
    const targetRange = rangeOverride ?? selection;
    const trimmedText = textToSave.trim();
    if (!targetRange || !trimmedText || !fileLabel) return false;

    if (!target) {
      toast.error(t('inlineComment.toast.selectSessionToSave'));
      return false;
    }

    const openEdit = findShownEdit(store.getState().fields[fieldsKey], targetKey, drafts)?.editing?.draftId;
    if (editingDraftId && openEdit !== editingDraftId) return true;

    const normalizedRange = normalizeLineRange(targetRange);
    const normalizedStoreRange = normalizeStoreRange(toStoreRange(normalizedRange));
    const code = getCodeForRange(normalizedRange);

    const isNewComment = !openEdit;
    const saved = openEdit
      ? updateDraft(target, openEdit, {
        fileLabel,
        diffFileKey,
        startLine: normalizedStoreRange.startLine,
        endLine: normalizedStoreRange.endLine,
        side: normalizedStoreRange.side,
        code,
        language,
        text: trimmedText,
        origin: drafts.find((draft) => draft.id === openEdit)?.origin ?? origin,
        staged,
        repositoryPath,
      })
      : addDraft(target, {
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

    if (!saved) {
      toast.error(t('inlineComment.toast.noRoom'));
      return false;
    }

    cancel();
    if (isNewComment) {
      requestAnimationFrame(focusChatInput);
    }
    return true;
  }, [addDraft, cancel, diffFileKey, drafts, editingDraftId, fieldsKey, fileLabel, getCodeForRange, language, origin, repositoryPath, selection, source, staged, store, t, target, targetKey, toStoreRange, updateDraft]);

  return {
    sessionKey,
    drafts,
    selection,
    setSelection,
    commentText,
    commentImages: shown?.images,
    setCommentText,
    editingDraftId,
    hasUnfinished,
    reset,
    cancel,
    startEdit,
    deleteDraft,
    saveComment,
    fromDraftRange,
  };
}
