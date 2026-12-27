import type React from 'react';
import { openSearchPanel, searchPanelOpen } from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import { isEditableEventTarget } from '@/hooks/keyboard-shortcut-dom';
import { useKeybinds } from '@/hooks/useKeybind';

export function useFileFindKeybinds({
  canvasWrapperRef,
  editorViewRef,
  editorWrapperRef,
  setIsSearchOpen,
  saveNow,
  mdPreviewContainerRef,
  setMdPreviewFindFocusNonce,
  setMdPreviewFindOpen,
  isMarkdownPreview,
  isMobile,
  hasFile,
  rootRef,
  visible,
}: {
  canvasWrapperRef: React.RefObject<HTMLElement | null>;
  editorViewRef: React.RefObject<EditorView | null>;
  editorWrapperRef: React.RefObject<HTMLElement | null>;
  setIsSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  saveNow: () => void;
  mdPreviewContainerRef: React.RefObject<HTMLElement | null>;
  setMdPreviewFindFocusNonce: React.Dispatch<React.SetStateAction<number>>;
  setMdPreviewFindOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isMarkdownPreview: () => boolean;
  isMobile: boolean;
  hasFile: boolean;
  rootRef: React.RefObject<HTMLDivElement | null>;
  visible: boolean;
}): void {
  useKeybinds({
    // An extension editor's frame never forwards key events here; it sends
    // its own save request (`GuestFileEditor` -> `saveNow`).
    save_file: (event) => {
      if (!(event.target instanceof Node)) return false;
      if (!editorWrapperRef.current?.contains(event.target) && !canvasWrapperRef.current?.contains(event.target)) return false;
      saveNow();
    },
    find_in_file: (event) => {
      if (!(event.target instanceof Node)) return false;
      const target = event.target;
      const inPreview = Boolean(mdPreviewContainerRef.current?.contains(target));
      const inEditor = Boolean(editorWrapperRef.current?.contains(target));
      const panel = rootRef.current?.closest('[data-context-panel]');
      const inFilePanel = visible && hasFile && Boolean(panel?.contains(target)) && !isEditableEventTarget(target);
      if (!inPreview && !inEditor && !inFilePanel) return false;

      if (isMarkdownPreview()) {
        if (isMobile) return false;
        if (!inPreview && !mdPreviewContainerRef.current) return false;
        setMdPreviewFindOpen(true);
        setMdPreviewFindFocusNonce((value) => value + 1);
        return;
      }

      if (!inEditor && !editorWrapperRef.current) return false;
      setIsSearchOpen(true);
      const view = editorViewRef.current;
      if (view && searchPanelOpen(view.state)) openSearchPanel(view);
    },
  });
}
