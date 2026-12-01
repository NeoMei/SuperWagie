import { describe, expect, test } from 'bun:test';
import { groupUnownedSessionDirectories } from './list/sessionDirectoryGroups';
import { createSessionOwnershipIndex } from './sessions/sessionOwnership';
import type { SessionNode } from './types';
import type { ProjectSection } from './projects/sessionProjectRender';
import { buildSessionSidebarRowModel, type SessionSidebarRowModelArgs } from './sessionSidebarRowModel';

const views: NonNullable<SessionSidebarRowModelArgs['viewMode']>[] = ['projects', 'timeline'];

const project = (directory = '/workspace/repo'): ProjectSection => {
  const session: SessionNode = {
    session: {
      id: 'session-a', projectID: 'project-a', directory, title: 'Project task', cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1, updated: 1 },
    },
    children: [],
    worktree: null,
  };
  return {
    project: { id: 'project-a', label: 'repo', normalizedPath: directory },
    groups: [{
      id: 'main', label: 'main', branch: null, description: null, isMain: true,
      worktree: null, directory, folderScopeKey: directory, sessions: [session],
    }],
  };
};

const args = (sections: ProjectSection[], viewMode: SessionSidebarRowModelArgs['viewMode'] = 'projects'): SessionSidebarRowModelArgs => ({
  mode: 'normal', viewMode, listGrouping: 'project', sections, authoritativeSections: sections,
  chatGroup: null,
  timelineItems: sections.flatMap((section) => section.groups.flatMap((group) => group.sessions.map((node) => ({
    node, projectId: section.project.id, groupDirectory: group.directory,
    secondaryMeta: { projectLabel: section.project.label ?? 'repo', branchLabel: 'main' },
  })))),
  foldersMap: {}, groupSearchDataByGroup: new WeakMap(), normalizedQuery: '',
  collapsedProjects: new Set(), collapsedGroups: new Set(), collapsedFolders: new Set(),
  collapsedActivities: new Set(), collapsedCategories: new Set(), expandedParents: new Set(),
  visibleCountByContainer: new Map(), pinnedSessionIds: new Set(), sessionOrderIndex: new Map(),
  groupStatusByKey: new Map(),
  folderAuthorityByOwner: new Map(sections.map((section) => [section.project.id, {
    scopeKeys: [section.project.normalizedPath], complete: true,
  }])),
  activeProjectId: null, singleProjectMode: false, singleProjectId: null,
  showOnlyMainWorkspace: false, hideDirectoryControls: false,
});

describe('sidebar project entry rows', () => {
  test('an external directory appears in Projects and the time list until a registered owner takes over', () => {
    const directory = '/external/design';
    const first = project(directory).groups[0].sessions[0].session;
    const next = { ...first, id: 'second', directory: directory + '/' };
    const child = { ...first, id: 'child', parentID: first.id, directory: '/child-only' };
    const archived = { ...first, id: 'archived', directory: '/archive-only', time: { ...first.time, archived: 2 } };
    const space = { ...first, id: 'space', directory: '/spaces/123456abcdef/project' };
    const roots = [first, next, child, archived, space];
    const children = new Map([[first.id, [child]]]);
    const groups = groupUnownedSessionDirectories(roots, new Map(), children);
    expect([...groups.keys()]).toEqual([directory]);
    const group = groups.get(directory)!;
    expect(group.sessions[0].children.map((node) => node.session.id)).toEqual(['child']);

    for (const view of views) {
      const input = { ...args([], view), sessionDirectoryGroups: groups };
      const model = buildSessionSidebarRowModel(input);
      expect(model.rows.some((row) => row.kind === 'group-header' && row.group.label === 'design')).toBe(true);
      expect(model.rows.filter((row) => row.kind === 'session').map((row) => row.groupDirectory)).toEqual([directory, directory]);
      const collapsed = buildSessionSidebarRowModel({ ...input, collapsedGroups: new Set([group.id]) });
      expect(collapsed.rows.some((row) => row.kind === 'session')).toBe(false);
    }
    const byTime = buildSessionSidebarRowModel({
      ...args([], 'timeline'), listGrouping: 'time', sessionDirectoryGroups: groups,
      timelineItems: group.sessions.map((node) => ({ node, groupDirectory: node.session.directory, projectId: null, secondaryMeta: null })),
    });
    expect(byTime.rows.filter((row) => row.kind === 'session').map((row) => row.secondaryMeta?.projectLabel)).toEqual(['design', 'design']);

    const configured = [{ id: 'work', normalizedPath: '/work' }];
    const ownership = createSessionOwnershipIndex([first, next], configured, new Map([['/work', [{ path: directory }]]]), false);
    expect(groupUnownedSessionDirectories(roots, ownership.bySessionId, children).size).toBe(0);
    expect(ownership.sessionsByProject.get('work')?.map((session) => session.id)).toEqual([first.id, next.id]);
  });

  for (const view of views) {
    test(`${view} keeps the Projects entry without any projects`, () => {
      const model = buildSessionSidebarRowModel(args([], view));
      expect(model.rows.find((row) => row.key === 'category:projects')).toMatchObject({
        kind: 'category-header', category: 'projects', collapsed: false,
      });
      expect(model.selectionEntries).toEqual([]);
    });

    test(`${view} keeps the general Projects entry with only creation projects`, () => {
      const creation = project('/Users/demo/Documents/SuperWagie/文档/report');
      const model = buildSessionSidebarRowModel(args([creation], view));
      expect(model.rows.filter((row) => row.key === 'category:projects')).toHaveLength(1);
      expect(model.rows.find((row) => row.kind === 'project-header')).toMatchObject({ section: creation });
    });

    test(`${view} expands and folds the project children while retaining the entry`, () => {
      const input = args([project()], view);
      const open = buildSessionSidebarRowModel(input);
      expect(open.rows.some((row) => row.kind === 'project-header')).toBe(true);
      expect(open.rows.some((row) => row.kind === 'session' && row.node.session.id === 'session-a')).toBe(true);

      input.collapsedCategories = new Set(['projects']);
      const closed = buildSessionSidebarRowModel(input);
      expect(closed.rows.find((row) => row.key === 'category:projects')).toMatchObject({ collapsed: true });
      expect(closed.rows.some((row) => row.kind === 'project-header' || row.kind === 'session')).toBe(false);
    });

    test(`${view} keeps the project entry during an empty search without inventing matches`, () => {
      const input = args([], view);
      input.authoritativeSections = [project()];
      input.mode = 'search';
      input.normalizedQuery = 'does not match';
      const model = buildSessionSidebarRowModel(input);
      expect(model.rows.find((row) => row.key === 'category:projects')).toMatchObject({ forceExpanded: true });
      expect(model.searchMatchCount).toBe(0);
      expect(model.selectionEntries).toEqual([]);
      expect(model.rows.some((row) => row.kind === 'session' || row.kind === 'project-header')).toBe(false);
    });

    test(`${view} does not create directory-backed rows when directory controls are hidden`, () => {
      const input = args([], view);
      input.hideDirectoryControls = true;
      const model = buildSessionSidebarRowModel(input);
      expect(model.rows.some((row) => row.kind === 'session' || row.kind === 'project-header' || row.kind === 'group-header')).toBe(false);
      expect(model.folderAuthorityByOwner.size).toBe(0);
      expect(model.selectionEntries).toEqual([]);
    });

    test(`${view} keeps the single-project view without an extra category`, () => {
      const selected = project();
      const input = args([selected], view);
      input.singleProjectMode = true;
      input.singleProjectId = selected.project.id;
      const model = buildSessionSidebarRowModel(input);
      expect(model.rows.some((row) => row.kind === 'category-header')).toBe(false);
      expect(model.rows.find((row) => row.kind === 'project-header')).toMatchObject({ section: selected });
    });

    test(`${view} leaves the workspace-only view without an extra category`, () => {
      const input = args([project()], view);
      input.showOnlyMainWorkspace = true;
      expect(buildSessionSidebarRowModel(input).rows.some((row) => row.kind === 'category-header')).toBe(false);
    });
  }

  test('the empty time list keeps its Projects header', () => {
    const input = args([], 'timeline');
    input.listGrouping = 'time';
    const model = buildSessionSidebarRowModel(input);
    expect(model.rows.find((row) => row.key === 'activity:timeline:header')).toMatchObject({
      kind: 'activity-header', activityKey: 'timeline', collapsed: false,
    });
    expect(model.selectionEntries).toEqual([]);
  });

  test('an empty time-list search does not force a Projects header or fabricate results', () => {
    const input = args([], 'timeline');
    input.listGrouping = 'time';
    input.mode = 'search';
    input.normalizedQuery = 'does not match';
    const model = buildSessionSidebarRowModel(input);
    expect(model.rows.some((row) => row.key === 'activity:timeline:header')).toBe(false);
    expect(model.searchMatchCount).toBe(0);
    expect(model.selectionEntries).toEqual([]);
  });
});
