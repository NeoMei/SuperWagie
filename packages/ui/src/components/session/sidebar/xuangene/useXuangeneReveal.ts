import React from 'react';

import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import type { Session } from '@/lib/opencode/model';
import { isXuangeneProjectGroupSession } from '@/lib/guests/xuangene/projectGroupSession';
import { useUIStore } from '@/stores/useUIStore';

import {
  getXuangeneReveal, subscribeXuangeneReveal, xuangeneRevealTarget,
} from './revealSession';
import {
  XUANGENE_HEADER_KEY, type XgSidebarSection,
} from './xuangeneSidebarModel';

/** How long a reveal may wait for its task to reach the feed snapshot. */
export const XUANGENE_REVEAL_PENDING_MS = 5000;

type XuangeneRevealRow = { rowKey: string; token: number };
type XuangeneHighlight = { taskId: string; token: number } | { sessionId: string; token: number };

type XuangeneRevealState = {
  xuangeneReveal: XuangeneRevealRow | null;
  xuangeneHighlight: XuangeneHighlight | null;
};

/**
 * The workbench's "show this session here". Each request is handled once,
 * whatever it could do: a sidebar that was closed or a phone layout must not
 * replay an old ask when it opens later. A request whose task is not in the
 * feed yet stays pending for a short window, since the task snapshot can trail
 * the session switch, and is dropped when that window closes.
 */
export const useXuangeneReveal = (
  xuangene: XgSidebarSection | null,
  showsXuangene: boolean,
  setCollapsedXuangene: React.Dispatch<React.SetStateAction<Set<string>>>,
  sessionById?: ReadonlyMap<string, Session>,
): XuangeneRevealState => {
  const revealRequest = React.useSyncExternalStore(subscribeXuangeneReveal, getXuangeneReveal, getXuangeneReveal);
  const isSidebarOpen = useUIStore((state) => state.isSidebarOpen);
  const [xuangeneReveal, setXuangeneReveal] = React.useState<XuangeneRevealRow | null>(null);
  const [xuangeneHighlight, setXuangeneHighlight] = React.useState<XuangeneHighlight | null>(null);
  const handledReveal = React.useRef(0);
  const pending = React.useRef<{ seq: number; timer: ReturnType<typeof globalThis.setTimeout> } | null>(null);

  const clearPending = React.useCallback(() => {
    if (pending.current === null) return;
    globalThis.clearTimeout(pending.current.timer);
    pending.current = null;
  }, []);

  React.useEffect(() => clearPending, [clearPending]);

  React.useEffect(() => {
    // One request is one pass: a new snapshot or a later open must not replay it.
    if (!revealRequest || handledReveal.current === revealRequest.seq) return;
    const abandon = (): void => {
      clearPending();
      handledReveal.current = revealRequest.seq;
    };
    if (!isSidebarOpen || isMobileSurfaceRuntime() || !showsXuangene) {
      abandon();
      return;
    }
    const session = sessionById?.get(revealRequest.sessionId);
    const target = xuangeneRevealTarget(xuangene, revealRequest.sessionId, session ? {
      directory: session.directory,
      projectGroup: isXuangeneProjectGroupSession(session),
    } : null);
    // Not a Xuangene session any more, or deleted locally: only the session opens.
    if (!target) {
      // The task or session snapshot can trail the session switch: retry as
      // snapshots arrive instead of dropping the ask on the first miss.
      if (pending.current?.seq !== revealRequest.seq) {
        clearPending();
        const timer = globalThis.setTimeout(() => {
          if (pending.current?.seq !== revealRequest.seq) return;
          pending.current = null;
          handledReveal.current = revealRequest.seq;
        }, XUANGENE_REVEAL_PENDING_MS);
        pending.current = { seq: revealRequest.seq, timer };
      }
      return;
    }
    clearPending();
    handledReveal.current = revealRequest.seq;
    // Expanding and remembering the row are one handler, so they are one update;
    // the list scrolls once the expanded rows reach it.
    setCollapsedXuangene((current) => {
      if (!current.has(XUANGENE_HEADER_KEY) && !current.has(target.folderKey)) return current;
      const next = new Set(current);
      next.delete(XUANGENE_HEADER_KEY);
      next.delete(target.folderKey);
      return next;
    });
    setXuangeneReveal({ rowKey: target.rowKey, token: revealRequest.seq });
    setXuangeneHighlight('taskId' in target
      ? { taskId: target.taskId, token: revealRequest.seq }
      : { sessionId: target.sessionId, token: revealRequest.seq });
  }, [revealRequest, isSidebarOpen, setCollapsedXuangene, showsXuangene, xuangene, sessionById, clearPending]);

  // Two seconds, restarted by a second ask for the same row.
  React.useEffect(() => {
    if (xuangeneHighlight === null) return;
    const timer = globalThis.setTimeout(() => setXuangeneHighlight(null), 2000);
    return () => globalThis.clearTimeout(timer);
  }, [xuangeneHighlight]);

  return { xuangeneReveal, xuangeneHighlight };
};
