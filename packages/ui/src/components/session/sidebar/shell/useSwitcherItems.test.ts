import { describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Session } from '@/lib/opencode/model';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { hideSessionsUntilSettled } from '@/sync/session-optimistic-edits';
import { installHookTestDom } from '../test-utils/testDom';

import {
  findSwitcherItemAncestorIds,
  selectSwitcherParents,
  useSwitcherItems,
  type SwitcherItem,
} from './useSwitcherItems';

const session = (id: string, options: { parentID?: string; archived?: boolean; projectId?: string } = {}): Session => ({
  id,
  parentID: options.parentID,
  time: options.archived ? { archived: Date.now() } : undefined,
  projectId: options.projectId ?? 'project-a',
} as unknown as Session);

const selectParents = (sessions: Session[], currentSessionId: string | null, scopeProjectId: string | null = null): Session[] => (
  selectSwitcherParents(sessions, new Set(), new Map(), scopeProjectId, currentSessionId, (item) => (item as Session & { projectId: string }).projectId)
);

describe('session switcher initial selection', () => {
  test('finds all local ancestors for a current child session', () => {
    const items: SwitcherItem[] = [{
      node: { session: session('root'), worktree: null, children: [{ session: session('parent', { parentID: 'root' }), worktree: null, children: [{ session: session('child', { parentID: 'parent' }), worktree: null, children: [] }] }] },
      projectId: 'project-a', groupDirectory: null, secondaryMeta: null,
    }];

    expect(findSwitcherItemAncestorIds(items, 'child')).toEqual(['root', 'parent']);
    expect(findSwitcherItemAncestorIds(items, 'missing')).toBeNull();
  });

  test('replaces the final recent slot with the current root and excludes invalid current sessions', () => {
    const roots = Array.from({ length: 8 }, (_, index) => session(`root-${index}`));
    const child = session('child', { parentID: 'root-7' });

    expect(selectParents([...roots, child], 'child').map((item) => item.id)).toEqual([
      'root-0', 'root-1', 'root-2', 'root-3', 'root-4', 'root-5', 'root-7',
    ]);
    expect(selectParents([...roots, child], 'missing').map((item) => item.id)).toEqual(roots.slice(0, 7).map((item) => item.id));
    expect(selectParents([...roots, child], 'child', 'project-b').map((item) => item.id)).toEqual([]);
    expect(selectParents([...roots.slice(0, 7), session('archived', { archived: true })], 'archived').map((item) => item.id)).toEqual(roots.slice(0, 7).map((item) => item.id));
    expect(selectParents([...roots, session('archived-child', { archived: true, parentID: 'root-7' })], 'archived-child').map((item) => item.id)).toEqual(roots.slice(0, 7).map((item) => item.id));
  });

  test('a session waiting on its delete cannot be opened until it is kept', async () => {
    const dom = installHookTestDom();
    const initialProjects = useProjectsStore.getState();
    const initialSessions = useGlobalSessionsStore.getState();
    const stored = (id: string, updated: number, parentID?: string): Session => ({
      id, parentID, directory: '/home/notes', projectID: 'opencode', title: id,
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: updated, updated },
    });
    useProjectsStore.setState({ projects: [{ id: 'home', path: '/home', label: 'Home' }] });
    useGlobalSessionsStore.getState().applySnapshot([stored('waiting', 3), stored('kept', 2), stored('child', 1, 'kept')], []);

    let items: SwitcherItem[] = [];
    const Probe = () => {
      items = useSwitcherItems(true);
      return null;
    };
    const shown = () => items.map((item) => [item.node.session.id, ...item.node.children.map((entry) => entry.session.id)]);
    const root = createRoot(dom.container);
    let release = () => {};
    try {
      await act(async () => root.render(React.createElement(Probe)));
      expect(shown()).toEqual([['waiting'], ['kept', 'child']]);
      await act(async () => { release = hideSessionsUntilSettled(['waiting', 'child']); });
      expect(shown()).toEqual([['kept']]);
      await act(async () => release());
      expect(shown()).toEqual([['waiting'], ['kept', 'child']]);
    } finally {
      release();
      await act(async () => root.unmount());
      useProjectsStore.setState(initialProjects, true);
      useGlobalSessionsStore.setState(initialSessions, true);
      dom.restore();
    }
  });
});
