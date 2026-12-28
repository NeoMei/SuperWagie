import React from 'react';
import type { DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import type { FileCommentPlace, UnfinishedCommentStore } from '@/lib/unfinishedComments';
import { InlineCommentCard } from './InlineCommentCard';
import { InlineCommentInput } from './InlineCommentInput';
import { useInlineCommentController } from './useInlineCommentController';
import { isWholeFileComment } from './wholeFileComment';

const WHOLE_FILE_RANGE = { start: 0, end: 0 };

/**
 * Comments on a file as a whole, written from its header. The header shows the
 * trigger; the editor and the saved comments render under the header, where
 * the line comments' editor would, so the file's own diff never moves.
 */
export function useWholeFileComment({
  fileLabel,
  origin,
  staged,
  repositoryDirectory,
  source = 'diff',
  kept,
}: {
  fileLabel: string;
  origin?: DiffCommentOrigin;
  staged?: boolean;
  repositoryDirectory?: string;
  source?: 'diff' | 'file';
  kept?: { store: UnfinishedCommentStore; place: FileCommentPlace };
}) {
  const controller = useInlineCommentController<{ start: number; end: number }>({
    source,
    fileLabel,
    language: '',
    kept,
    origin,
    staged,
    repositoryDirectory,
    getCodeForRange: () => '',
    toStoreRange: () => ({ startLine: 0, endLine: 0 }),
    fromDraftRange: () => WHOLE_FILE_RANGE,
  });
  const {
    drafts,
    selection,
    setSelection,
    commentText,
    commentImages,
    setCommentText,
    editingDraftId,
    hasUnfinished,
    saveComment,
    cancel,
    reset,
    startEdit,
    deleteDraft,
  } = controller;
  const fileDrafts = React.useMemo(() => drafts.filter(isWholeFileComment), [drafts]);

  const keepsPerFile = kept !== undefined;
  React.useEffect(() => {
    if (!keepsPerFile) reset();
  }, [fileLabel, keepsPerFile, reset]);

  // The header button opens the editor and, pressed again, closes it unsaved.
  const toggle = React.useCallback(() => {
    if (selection) cancel();
    else setSelection(WHOLE_FILE_RANGE);
  }, [selection, cancel, setSelection]);

  const body = selection || fileDrafts.length > 0 ? (
    <div className="flex flex-col gap-2 px-3 py-2">
      {fileDrafts.filter((draft) => draft.id !== editingDraftId).map((draft) => (
        <InlineCommentCard
          key={draft.id}
          draft={draft}
          onEdit={() => startEdit(draft)}
          onDelete={() => deleteDraft(draft)}
        />
      ))}
      {selection ? (
        <InlineCommentInput
          key={`${fileLabel}:${editingDraftId ?? ''}`}
          initialText={commentText}
          initialImages={commentImages}
          onTextChange={setCommentText}
          onSave={(text) => saveComment(text, WHOLE_FILE_RANGE)}
          onCancel={cancel}
          fileLabel={fileLabel}
          isEditing={editingDraftId !== null}
        />
      ) : null}
    </div>
  ) : null;

  return { toggle, isOpen: selection !== null, hasUnfinished, body };
}
