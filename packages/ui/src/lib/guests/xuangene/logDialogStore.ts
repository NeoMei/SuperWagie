import { create } from 'zustand';

type XuangeneLogDialogState = {
  isOpen: boolean;
  open: () => void;
  close: () => void;
};

/**
 * Whether the CLI log window is up. The text and the polling live inside the
 * dialog: closing unmounts them, and a second open never shows a stale tail.
 */
export const useXuangeneLogDialogStore = create<XuangeneLogDialogState>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));
