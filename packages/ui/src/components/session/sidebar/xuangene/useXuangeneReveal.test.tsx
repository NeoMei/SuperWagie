import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { Session } from '@/lib/opencode/model';
import type { XgSidebarSection } from './xuangeneSidebarModel';

// React picks its renderer flavour from the document present when it loads.
const bootstrapWindow = new Window({ width: 900, height: 700 });
Object.assign(globalThis, {
  window: bootstrapWindow,
  document: bootstrapWindow.document,
  navigator: bootstrapWindow.navigator,
  HTMLElement: bootstrapWindow.HTMLElement,
  Element: bootstrapWindow.Element,
  Node: bootstrapWindow.Node,
  MouseEvent: bootstrapWindow.MouseEvent,
  MutationObserver: bootstrapWindow.MutationObserver,
  requestAnimationFrame: bootstrapWindow.requestAnimationFrame.bind(bootstrapWindow),
  cancelAnimationFrame: bootstrapWindow.cancelAnimationFrame.bind(bootstrapWindow),
  getComputedStyle: bootstrapWindow.getComputedStyle.bind(bootstrapWindow),
  IS_REACT_ACT_ENVIRONMENT: true,
});

let sidebarOpen = true;
const sidebarListeners = new Set<() => void>();
const setSidebarOpen = (open: boolean): void => {
  sidebarOpen = open;
  for (const listener of [...sidebarListeners]) listener();
};
const useUIStoreMock = <T,>(selector: (state: { isSidebarOpen: boolean }) => T): T => (
  React.useSyncExternalStore(
    (listener) => {
      sidebarListeners.add(listener);
      return () => {
        sidebarListeners.delete(listener);
      };
    },
    () => selector({ isSidebarOpen: sidebarOpen }),
    () => selector({ isSidebarOpen: sidebarOpen }),
  )
);
mock.module('@/stores/useUIStore', () => ({ useUIStore: useUIStoreMock }));

let mobileSurface = false;
mock.module('@/lib/runtimeSurface', () => ({
  isMobileSurfaceRuntime: () => mobileSurface,
}));

const { parseXuangeneTasks, xuangeneFolderKey, XUANGENE_HEADER_KEY } = await import('./xuangeneSidebarModel');
const { getXuangeneReveal, revealXuangeneSession } = await import('./revealSession');
const { useXuangeneReveal, XUANGENE_REVEAL_PENDING_MS } = await import('./useXuangeneReveal');

const sessionRecord = (id: string, directory: string, projectGroup = false): Session => {
  const record: Session = {
    id,
    projectID: 'project',
    directory,
    title: id,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  };
  if (projectGroup) {
    record.metadata = {
      openchamber: { xuangene: { projectGroup: { groupId: 'grp-1', memberId: 'mem-1', workspaceId: 'ws-1' } } },
    };
  }
  return record;
};

const FOLDER_T3 = xuangeneFolderKey('/repo/t3');
const FOLDER_T4 = xuangeneFolderKey('/repo/t4');

type RawTask = {
  taskId: string;
  sessionId?: string;
  directory: string;
  createdAt?: string;
  completedAt?: string;
};

const sectionWith = (tasks: {
  running?: RawTask[];
  pending?: RawTask[];
  completed?: RawTask[];
}): XgSidebarSection => {
  const parsed = parseXuangeneTasks(JSON.stringify({
    ok: true,
    payload: { daemon: { status: 'online' }, ...tasks },
  }));
  if (!parsed || parsed.kind === 'not-installed') throw new Error('expected a sidebar section');
  return parsed;
};

type ProbeState = { xuangene: XgSidebarSection | null; showsXuangene: boolean; sessions?: ReadonlyMap<string, Session> };
let initialState: ProbeState = { xuangene: null, showsXuangene: true };
let initialCollapsed: string[] = [];
let applyProbeState: ((patch: Partial<ProbeState>) => void) | null = null;
let collapsedNow: Set<string> = new Set();
let revealNow: { rowKey: string; token: number } | null = null;
let highlightNow: { taskId: string; token: number } | { sessionId: string; token: number } | null = null;

const Probe: React.FC = () => {
  const [state, setState] = React.useState<ProbeState>(() => initialState);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set(initialCollapsed));
  applyProbeState = (patch) => setState((current) => ({ ...current, ...patch }));
  collapsedNow = collapsed;
  const result = useXuangeneReveal(state.xuangene, state.showsXuangene, setCollapsed, state.sessions);
  revealNow = result.xuangeneReveal;
  highlightNow = result.xuangeneHighlight;
  return null;
};

let root: Root | null = null;
let container: HTMLElement | null = null;

const mount = async (
  state: ProbeState,
  collapsed: string[] = [XUANGENE_HEADER_KEY, FOLDER_T3],
): Promise<void> => {
  initialState = state;
  initialCollapsed = collapsed;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(Probe));
  });
};

const unmount = async (): Promise<void> => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
};

const update = async (patch: Partial<ProbeState>): Promise<void> => {
  await act(async () => {
    applyProbeState!(patch);
  });
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

const revealSession = async (sessionId: string): Promise<number> => {
  await act(async () => {
    revealXuangeneSession(sessionId);
  });
  const request = getXuangeneReveal();
  if (!request) throw new Error('expected a reveal request');
  return request.seq;
};

const setOpen = async (open: boolean): Promise<void> => {
  await act(async () => {
    setSidebarOpen(open);
  });
};

beforeEach(() => {
  sidebarOpen = true;
  mobileSurface = false;
  sidebarListeners.clear();
  applyProbeState = null;
  collapsedNow = new Set();
  revealNow = null;
  highlightNow = null;
  jest.useFakeTimers();
});

afterEach(async () => {
  await unmount();
  jest.useRealTimers();
});

describe('useXuangeneReveal', () => {
  test('a reveal whose task is not in the snapshot yet waits and applies once the task arrives', async () => {
    const other = sectionWith({
      completed: [{ taskId: 'tsk_other', sessionId: 'ses_other', directory: '/repo/t1', completedAt: '2026-12-02T01:00:00Z' }],
    });
    await mount({ xuangene: other, showsXuangene: true });
    const seq = await revealSession('ses_new');
    expect(revealNow).toBe(null);
    expect(highlightNow).toBe(null);
    expect(collapsedNow.has(XUANGENE_HEADER_KEY)).toBe(true);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);

    // The task snapshot trails the session switch: the request is still pending.
    await advance(XUANGENE_REVEAL_PENDING_MS - 1000);
    expect(revealNow).toBe(null);

    const arrived = sectionWith({
      running: [{ taskId: 'tsk_new', sessionId: 'ses_new', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
    });
    await update({ xuangene: arrived });
    expect([...collapsedNow]).not.toContain(XUANGENE_HEADER_KEY);
    expect([...collapsedNow]).not.toContain(FOLDER_T3);
    expect(revealNow).toEqual({ rowKey: 'xuangene:task:tsk_new', token: seq });
    expect(highlightNow).toEqual({ taskId: 'tsk_new', token: seq });
    const applied = revealNow;

    // A later snapshot for the same task does not re-apply the ask.
    await update({
      xuangene: sectionWith({
        completed: [{ taskId: 'tsk_new', sessionId: 'ses_new', directory: '/repo/t3', completedAt: '2026-12-02T01:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(applied);
    expect(highlightNow).toEqual({ taskId: 'tsk_new', token: seq });
  });

  test('a completed task with the session is revealed immediately', async () => {
    const section = sectionWith({
      completed: [{ taskId: 'tsk_done', sessionId: 'ses_done', directory: '/repo/t4', completedAt: '2026-12-02T01:00:00Z' }],
    });
    await mount({ xuangene: section, showsXuangene: true }, [XUANGENE_HEADER_KEY, FOLDER_T4]);
    const seq = await revealSession('ses_done');
    expect([...collapsedNow]).not.toContain(FOLDER_T4);
    expect(revealNow).toEqual({ rowKey: 'xuangene:task:tsk_done', token: seq });
    expect(highlightNow).toEqual({ taskId: 'tsk_done', token: seq });
  });

  test('a pending reveal is dropped after the timeout so a late snapshot does not replay it', async () => {
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_late');
    await advance(XUANGENE_REVEAL_PENDING_MS);
    await update({
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_late', sessionId: 'ses_late', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(null);
    expect(highlightNow).toBe(null);
    expect(collapsedNow.has(XUANGENE_HEADER_KEY)).toBe(true);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });

  test('a newer reveal replaces the pending one and the older ask never fires', async () => {
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_old');
    await advance(1000);
    const newSeq = await revealSession('ses_new');

    // Only the old task arrived; the newer ask still waits for its own task.
    await update({
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_old', sessionId: 'ses_old', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(null);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);

    // Past the old ask's deadline the newer one is still intact.
    await advance(4500);
    await update({
      xuangene: sectionWith({
        running: [
          { taskId: 'tsk_old', sessionId: 'ses_old', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' },
          { taskId: 'tsk_new', sessionId: 'ses_new', directory: '/repo/t4', createdAt: '2026-12-02T00:01:00Z' },
        ],
      }),
    });
    expect(revealNow).toEqual({ rowKey: 'xuangene:task:tsk_new', token: newSeq });
    expect(highlightNow).toEqual({ taskId: 'tsk_new', token: newSeq });
    expect(collapsedNow.has(FOLDER_T4)).toBe(false);
  });

  test('a request that arrives while the sidebar is closed is not replayed when it opens', async () => {
    await setOpen(false);
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_closed');
    await setOpen(true);
    await update({
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_closed', sessionId: 'ses_closed', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(null);
    expect(collapsedNow.has(XUANGENE_HEADER_KEY)).toBe(true);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });

  test('closing the sidebar while a reveal is pending discards it', async () => {
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_closing');
    await setOpen(false);
    await update({
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_closing', sessionId: 'ses_closing', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    await setOpen(true);
    expect(revealNow).toBe(null);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });

  test('a request on the mobile surface is not replayed later', async () => {
    mobileSurface = true;
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_mobile');
    mobileSurface = false;
    await update({
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_mobile', sessionId: 'ses_mobile', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(null);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });

  test('a request while the Xuangene block is hidden is not replayed when it shows', async () => {
    await mount({ xuangene: sectionWith({}), showsXuangene: false });
    await revealSession('ses_hidden');
    await update({
      showsXuangene: true,
      xuangene: sectionWith({
        running: [{ taskId: 'tsk_hidden', sessionId: 'ses_hidden', directory: '/repo/t3', createdAt: '2026-12-02T00:00:00Z' }],
      }),
    });
    expect(revealNow).toBe(null);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });

  test('unmounting clears the pending timer', async () => {
    await mount({ xuangene: sectionWith({}), showsXuangene: true });
    await revealSession('ses_unmount');
    const clearSpy = spyOn(globalThis, 'clearTimeout');
    try {
      await unmount();
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      clearSpy.mockRestore();
    }
    await advance(XUANGENE_REVEAL_PENDING_MS);
  });

  test('a project-group session reveal expands the header and folder, scrolls and highlights for two seconds', async () => {
    const folder = xuangeneFolderKey('/repo/pg');
    const section = sectionWith({
      completed: [{ taskId: 'tsk_other', sessionId: 'ses_other', directory: '/repo/other', completedAt: '2026-12-02T01:00:00Z' }],
    });
    await mount(
      { xuangene: section, showsXuangene: true, sessions: new Map([['ses_group', sessionRecord('ses_group', '/repo/pg', true)]]) },
      [XUANGENE_HEADER_KEY, folder],
    );
    const seq = await revealSession('ses_group');
    expect([...collapsedNow]).not.toContain(XUANGENE_HEADER_KEY);
    expect([...collapsedNow]).not.toContain(folder);
    expect(revealNow).toEqual({ rowKey: `${folder}:session:ses_group`, token: seq });
    expect(highlightNow).toEqual({ sessionId: 'ses_group', token: seq });

    await advance(2000);
    expect(highlightNow).toBe(null);
    expect(revealNow).toEqual({ rowKey: `${folder}:session:ses_group`, token: seq });
  });

  test('a session reveal waits for the session to reach the collection', async () => {
    const folder = xuangeneFolderKey('/repo/late');
    const section = sectionWith({
      completed: [{ taskId: 'tsk_other', sessionId: 'ses_other', directory: '/repo/other', completedAt: '2026-12-02T01:00:00Z' }],
    });
    await mount({ xuangene: section, showsXuangene: true }, [XUANGENE_HEADER_KEY, folder]);
    const seq = await revealSession('ses_late_group');
    expect(revealNow).toBe(null);
    expect(highlightNow).toBe(null);

    await advance(1000);
    await update({ sessions: new Map([['ses_late_group', sessionRecord('ses_late_group', '/repo/late', true)]]) });
    expect([...collapsedNow]).not.toContain(XUANGENE_HEADER_KEY);
    expect([...collapsedNow]).not.toContain(folder);
    expect(revealNow).toEqual({ rowKey: `${folder}:session:ses_late_group`, token: seq });
    expect(highlightNow).toEqual({ sessionId: 'ses_late_group', token: seq });
  });

  test('an ordinary session outside Xuangene folders has no reveal target', async () => {
    const section = sectionWith({
      completed: [{ taskId: 'tsk_other', sessionId: 'ses_other', directory: '/repo/other', completedAt: '2026-12-02T01:00:00Z' }],
    });
    await mount(
      { xuangene: section, showsXuangene: true, sessions: new Map([['ses_plain', sessionRecord('ses_plain', '/repo/plain')]]) },
      [XUANGENE_HEADER_KEY, FOLDER_T3],
    );
    await revealSession('ses_plain');
    await advance(XUANGENE_REVEAL_PENDING_MS);
    expect(revealNow).toBe(null);
    expect(highlightNow).toBe(null);
    expect(collapsedNow.has(XUANGENE_HEADER_KEY)).toBe(true);
    expect(collapsedNow.has(FOLDER_T3)).toBe(true);
  });
});
