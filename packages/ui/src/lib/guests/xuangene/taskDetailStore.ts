import type { GuestTaskDetail } from '@openchamber/sdk';
import { create } from 'zustand';

/** The panel already caps what it sends; this is the boundary's own cap. */
export const XUANGENE_TASK_DETAIL_BODY_MAX = 40_000;

type XuangeneTaskDetailState = {
  detail: GuestTaskDetail | null;
  open: (detail: GuestTaskDetail) => void;
  close: () => void;
};

/**
 * What the host's full-size task reader shows. The panel hands over text and
 * the host renders it; nothing here interprets the description.
 */
export const useXuangeneTaskDetailStore = create<XuangeneTaskDetailState>((set) => ({
  detail: null,
  open: (detail) => set({
    detail: { ...detail, body: detail.body.slice(0, XUANGENE_TASK_DETAIL_BODY_MAX) },
  }),
  close: () => set({ detail: null }),
}));
