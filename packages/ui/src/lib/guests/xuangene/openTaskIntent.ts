import { useXuangeneWorkspaceStore } from '@/lib/guests/xuangene/workspaceStore';

/**
 * One queued "open this task's handoff" request. The sidebar parks it; the
 * panel that is already listening claims it with `takeOpenTaskIntent`, so an
 * intent is delivered exactly once even if a frame re-readies afterwards.
 */
type XgOpenTaskIntent = { taskId: string; directory: string | null; workspaceId?: string | null };

let pending: XgOpenTaskIntent | null = null;
const listeners = new Set<() => void>();

/** Park an intent and wake any listening panel. Listeners claim it via take. */
export const setOpenTaskIntent = (intent: XgOpenTaskIntent): void => {
  // A task handoff is only consumed by the local workbench frame; showing the
  // embedded platform view at the same time would hide that frame.
  useXuangeneWorkspaceStore.getState().preferLocal();
  pending = intent;
  for (const listener of listeners) listener();
};

/** The only way to consume an intent: the first caller gets it, later ones null. */
export const takeOpenTaskIntent = (): XgOpenTaskIntent | null => {
  const intent = pending;
  pending = null;
  return intent;
};

/** Drop a parked intent: the directory and task belong to the old runtime. */
export const clearOpenTaskIntent = (): void => {
  pending = null;
};

/** Listen while a panel is ready; returns the way to stop. */
export const subscribeOpenTaskIntent = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
