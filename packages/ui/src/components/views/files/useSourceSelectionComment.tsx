import React from 'react';
import { createPortal } from 'react-dom';
import type { EditorState } from '@codemirror/state';
import { showTooltip, type EditorView } from '@codemirror/view';
import { useStore } from 'zustand';
import { InlineCommentInput } from '@/components/comments/InlineCommentInput';
import { captureMainComposerDraftAttachment, type ComposerDraftAttachment } from '@/components/chat/composer/comment/mainComposerDraftTarget';
import { focusChatInput } from '@/components/chat/composer/editor/dom';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useDeviceInfo } from '@/lib/device';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { changeCommentFields, fileCommentKey, fileCommentStore, type CommentImages, type FileCommentPlace } from '@/lib/unfinishedComments';

export function sourceSelectionQuote(state: EditorState) {
  const { ranges, main } = state.selection;
  if (ranges.length !== 1 || main.empty) return null;
  return {
    code: state.doc.sliceString(main.from, main.to),
    startLine: state.doc.lineAt(main.from).number,
    endLine: state.doc.lineAt(main.to - 1).number,
  };
}

type KeptSourceQuote = NonNullable<ReturnType<typeof sourceSelectionQuote>> & { from: number };

const nearestCopyPos = (text: string, code: string, from: number): number | null => {
  if (!code) return null;
  let nearest: number | null = null;
  for (let at = text.indexOf(code); at !== -1; at = text.indexOf(code, at + 1)) {
    if (nearest === null || Math.abs(at - from) < Math.abs(nearest - from)) nearest = at;
  }
  return nearest;
};

const fallbackAnchorCoords = (view: EditorView | null, quote: { from: number; code: string; startLine: number }) => {
  if (!view) return { left: 24, top: 24 };
  const docText = view.state.doc.toString();
  const pos = nearestCopyPos(docText, quote.code, quote.from)
    ?? view.state.doc.line(Math.min(Math.max(quote.startLine, 1), view.state.doc.lines)).from;
  const coords = view.coordsAtPos(Math.min(pos, view.state.doc.length));
  if (coords) return { left: coords.left, top: coords.bottom };
  const box = view.scrollDOM.getBoundingClientRect();
  return { left: Math.max(12, (box.left + box.right) / 2 - 160), top: Math.max(12, box.bottom - 96) };
};

export function useSourceSelectionComment(filePath: string, directory: string, visible: boolean) {
  const { t } = useI18n();
  const { isMobile } = useDeviceInfo();
  const runtimeKey = getRuntimeKey();
  const place = React.useMemo<FileCommentPlace | null>(
    () => (filePath ? { runtimeKey, path: filePath, kind: 'quote' } : null),
    [filePath, runtimeKey],
  );
  const placeKey = place ? fileCommentKey(place) : '';
  const keptFresh = useStore(fileCommentStore, (state) => (placeKey ? state.fields[placeKey]?.fresh : undefined));

  const viewRef = React.useRef<EditorView | null>(null);
  const [comment, setComment] = React.useState<{
    filePath: string;
    owner: ComposerDraftAttachment;
    quote: KeptSourceQuote;
    left: number;
    top: number;
    initialText?: string;
    initialImages?: CommentImages;
  } | null>(null);
  const label = t('chat.textSelection.actions.comment');

  React.useEffect(() => {
    if (!visible || !filePath) {
      setComment(null);
      return;
    }
    if (comment?.filePath === filePath) return;
    if (keptFresh?.text.trim() && keptFresh.selection && keptFresh.anchor && keptFresh.quoteOwner) {
      const quote = {
        from: keptFresh.from ?? 0,
        code: keptFresh.anchor.code,
        startLine: keptFresh.selection.start,
        endLine: keptFresh.selection.end,
      };
      const coords = fallbackAnchorCoords(viewRef.current, quote);
      setComment({
        filePath,
        owner: keptFresh.quoteOwner,
        quote,
        left: coords.left,
        top: coords.top,
        initialText: keptFresh.text,
        initialImages: keptFresh.images,
      });
      return;
    }
    setComment(null);
  }, [comment?.filePath, filePath, keptFresh, visible]);

  const keepText = React.useCallback((
    quote: KeptSourceQuote,
    owner: ComposerDraftAttachment,
    text: string,
    images?: CommentImages,
  ) => {
    if (!place || !placeKey) return;
    const hasText = text.trim().length > 0;
    changeCommentFields(fileCommentStore, placeKey, (current) => ({
      ...current,
      place,
      fresh: hasText
        ? {
          selection: { start: quote.startLine, end: quote.endLine },
          text,
          images,
          anchor: { code: quote.code },
          quoteOwner: owner,
          from: quote.from,
        }
        : undefined,
    }));
  }, [place, placeKey]);

  const clearKept = React.useCallback(() => {
    if (!placeKey) return;
    changeCommentFields(fileCommentStore, placeKey, (current) => ({ ...current, fresh: undefined }));
  }, [placeKey]);

  const extension = React.useMemo(() => {
    const isCurrentRuntime = captureRuntimeInstance();
    const activeRuntimeKey = getRuntimeKey();
    return showTooltip.compute(['selection'], (state) => {
      if (!visible || !filePath || !directory || state.selection.ranges.length !== 1 || state.selection.main.empty) return null;
      return {
        pos: state.selection.main.from,
        above: true,
        create(view) {
          viewRef.current = view;
          const dom = document.createElement('button');
          dom.type = 'button';
          dom.className = 'rounded px-2 py-1 typography-ui text-foreground';
          dom.textContent = label;
          dom.addEventListener('mousedown', (event) => event.preventDefault());
          dom.addEventListener('click', () => {
            const quote = sourceSelectionQuote(view.state);
            if (!quote?.code.trim() || !isCurrentRuntime()) return;
            const owner = captureMainComposerDraftAttachment(activeRuntimeKey, directory);
            const pending = fileCommentStore.getState().fields[placeKey]?.fresh?.quoteOwner;
            if (!owner || (pending && !pending.isCurrent())) {
              toast.error(t('inlineComment.toast.selectSessionToSave'));
              return;
            }
            const rect = dom.getBoundingClientRect();
            setComment({ filePath, owner, quote: { ...quote, from: view.state.selection.main.from }, left: rect.left, top: rect.bottom });
          });
          return { dom };
        },
      };
    });
  }, [directory, filePath, label, placeKey, t, visible]);

  const field = visible && comment && comment.filePath === filePath && (
    <InlineCommentInput
      key={comment.filePath}
      floating
      initialText={comment.initialText}
      initialImages={comment.initialImages}
      imageOwner={comment.owner}
      fileLabel={comment.filePath}
      lineRange={{ start: comment.quote.startLine, end: comment.quote.endLine }}
      onTextChange={(text, images) => keepText(comment.quote, comment.owner, text, images)}
      onCancel={() => {
        clearKept();
        setComment(null);
      }}
      onSave={(text) => {
        if (!comment.owner.isCurrent()) {
          toast.error(t('inlineComment.toast.selectSessionToSave'));
          return false;
        }
        const { from: _from, ...quotePayload } = comment.quote;
        if (!comment.owner.attach({ source: 'file-quote', fileLabel: comment.filePath, language: '', text, ...quotePayload })) {
          toast.error(t('chat.textSelection.comment.attachFailed'));
          return false;
        }
        clearKept();
        setComment(null);
        queueMicrotask(focusChatInput);
        return true;
      }}
    />
  );
  const overlay = comment && field && createPortal(isMobile ? (
    <div className="oc-keyboard-inset-surface fixed inset-x-0 bottom-0 z-50 mx-auto max-w-[420px] px-3 pb-3">
      {field}
    </div>
  ) : (
    <div className="fixed z-50 w-[min(420px,calc(100vw-24px))]" style={{
      left: Math.max(12, Math.min(comment.left, window.innerWidth - 432)),
      top: Math.max(12, Math.min(comment.top + 4, window.innerHeight - 160)),
    }}>
      {field}
    </div>
  ), document.body);

  return { extension, overlay };
}
