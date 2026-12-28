import { describe, expect, test } from 'bun:test';

import type { I18nContextValue } from '@/lib/i18n/react-context';

import { findXuangeneTaskForSession, newArrivals, parseXuangeneTasks, pendingTaskIds, withoutDismissedTasks, xuangeneDefaultCollapsedFolders, xuangeneFolderDeletable, xuangeneFolderKey, xuangeneFolders, xuangeneGroupTasks, xuangeneStopTargets, xuangeneTaskMeta, xuangeneTickPlan, xuangeneVisibleSection, type XgSidebarGroup, type XgSidebarSection, type XgSidebarTask } from './xuangeneSidebarModel';

type RawTask = {
  taskId: string;
  issueId?: string | null;
  issueTitle?: string | null;
  issueNumber?: number | string | null;
  status?: string | null;
  sessionId?: string | null;
  directory?: string | null;
  createdAt?: string | null;
  claimedAt?: string | null;
  lastAgentCommentAt?: string | null;
  completedAt?: string | null;
  attempt?: number | null;
  runUrl?: string | null;
  project?: { id?: string | null; title?: string | null } | null;
};

type RawBuckets = {
  daemon?: { status: string };
  pending?: RawTask[];
  claimed?: RawTask[];
  running?: RawTask[];
  completed?: RawTask[];
};

type RawWorkspace = RawBuckets & {
  workspaceId?: string | null;
  workspaceName?: string | null;
  workspaceSlug?: string | null;
  error?: string | null;
};

const envelope = (payload: RawBuckets & { workspaces?: RawWorkspace[] }): string => JSON.stringify({ ok: true, payload });

const task = (overrides: Partial<RawTask>): RawTask => ({
  taskId: 'tsk_1',
  issueTitle: 'Task',
  directory: '/repo',
  createdAt: '2026-12-02T00:00:00Z',
  ...overrides,
});

const allTasks = (group: XgSidebarGroup): XgSidebarTask[] => xuangeneGroupTasks(group);

describe('parseXuangeneTasks', () => {
  test('four buckets become 待办 / 运行中 / 已完成, with claimed counted as running', () => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      pending: [task({ taskId: 'p1', directory: null })],
      claimed: [task({ taskId: 'c1', claimedAt: '2026-12-02T01:00:00Z' })],
      running: [task({ taskId: 'r1', claimedAt: '2026-12-02T02:00:00Z' })],
      completed: [task({ taskId: 'd1', completedAt: '2026-12-02T03:00:00Z' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.total).toBe(4);
    expect(section.groups.map((group) => [group.id, group.count])).toEqual([
      ['pending', 1], ['running', 2], ['completed', 1],
    ]);
    expect(section.groups[0].projects[0].tasks[0].taskId).toBe('p1');
    expect(allTasks(section.groups[1]).map((entry) => entry.taskId).sort())
      .toEqual(['c1', 'r1']);
  });

  test('runUrl passes through, and a missing one is null', () => {
    const section = parseXuangeneTasks(envelope({
      completed: [
        task({ taskId: 'with-link', runUrl: 'https://kf.example/wf/1?run=2' }),
        task({ taskId: 'without-link', runUrl: null }),
      ],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const rows = allTasks(section.groups[2]);
    const withLink = rows.find((row) => row.taskId === 'with-link');
    const withoutLink = rows.find((row) => row.taskId === 'without-link');
    expect(withLink?.runUrl).toBe('https://kf.example/wf/1?run=2');
    expect(withoutLink?.runUrl).toBeNull();
  });

  test('workspaces aggregate: tasks carry their workspace, identical issue numbers stay apart', () => {
    const section = parseXuangeneTasks(envelope({
      workspaces: [
        { workspaceId: 'ws_1', workspaceName: '崔强的空间', daemon: { status: 'online' }, pending: [task({ taskId: 'p1', issueNumber: 2 })] },
        { workspaceId: 'ws_2', workspaceName: 'inceribali', daemon: { status: 'offline' }, pending: [task({ taskId: 'p2', issueNumber: 2 })] },
      ],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const pending = section.groups[0].projects[0].tasks;
    expect(pending.map((entry) => [entry.taskId, entry.workspaceId, entry.workspaceName])).toEqual([
      ['p1', 'ws_1', '崔强的空间'],
      ['p2', 'ws_2', 'inceribali'],
    ]);
  });

  test('a task listed as both waiting and in flight keeps only the running row', () => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      pending: [task({ taskId: 'tsk_dup', directory: null })],
      claimed: [task({ taskId: 'tsk_dup', claimedAt: '2026-12-02T01:00:00Z' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].count).toBe(0);
    expect(allTasks(section.groups[1]).map((entry) => entry.taskId))
      .toEqual(['tsk_dup']);
  });

  test('a task listed as both claimed and running keeps one running row', () => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      claimed: [task({ taskId: 'tsk_dup', claimedAt: '2026-12-02T01:00:00Z' })],
      running: [task({ taskId: 'tsk_dup', claimedAt: '2026-12-02T02:00:00Z' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const rows = allTasks(section.groups[1]);
    expect(rows.map((entry) => entry.taskId)).toEqual(['tsk_dup']);
    expect(section.groups[1].count).toBe(1);
    // The running copy wins, so the row is ordered by its own time.
    expect(rows[0].time).toBe('2026-12-02T02:00:00Z');
  });

  test('directories keep the most recently active first and tasks inside are newest first', () => {    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      completed: [
        task({ taskId: 'old-a', directory: 'D:\\a', completedAt: '2026-12-01T00:00:00Z' }),
        task({ taskId: 'new-b', directory: 'D:\\b', completedAt: '2026-12-02T00:00:00Z' }),
        task({ taskId: 'new-a', directory: 'D:\\a', completedAt: '2026-12-03T00:00:00Z' }),
      ],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[2].projects.flatMap((project) => project.directories).map((directory) => directory.directory)).toEqual(['D:\\a', 'D:\\b']);
    expect(section.groups[2].projects[0].directories[0].tasks.map((entry) => entry.taskId)).toEqual(['new-a', 'old-a']);
  });

  test('a bare title falls back to the task id', () => {
    const section = parseXuangeneTasks(envelope({
      pending: [task({ taskId: 'p2', issueTitle: '' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks.map((entry) => entry.title)).toEqual(['p2']);
  });

  test('a numbered task leads with its issue number', () => {
    const section = parseXuangeneTasks(envelope({
      pending: [task({ taskId: 'p1', issueTitle: '模块', issueNumber: 89 })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks[0]?.title).toBe('#89 模块');
  });

  test('a task without a number keeps its title', () => {
    const section = parseXuangeneTasks(envelope({
      pending: [task({ taskId: 'p3', issueTitle: '模块' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks[0]?.title).toBe('模块');
  });

  test('a numbered task without a title keeps the number alone', () => {
    const section = parseXuangeneTasks(envelope({
      pending: [task({ taskId: 'p4', issueTitle: '', issueNumber: 66 })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks[0]?.title).toBe('#66');
  });

  test('an empty list is a message, and unbound wins over empty', () => {
    const empty = parseXuangeneTasks(envelope({ daemon: { status: 'online' } }));
    expect(empty).toEqual({ kind: 'message', total: 0, messageId: 'empty' });
    const unbound = parseXuangeneTasks(envelope({ daemon: { status: 'unbound' } }));
    expect(unbound).toEqual({ kind: 'message', total: 0, messageId: 'unbound' });
  });

  test('a CLI failure is not-installed when the binary is absent, unbound when the daemon is missing, unreachable otherwise', () => {
    expect(parseXuangeneTasks(JSON.stringify({ ok: false, code: 'cli-not-installed' })))
      .toEqual({ kind: 'not-installed' });
    expect(parseXuangeneTasks(JSON.stringify({ ok: false, code: 'daemon-unavailable' })))
      .toEqual({ kind: 'message', total: 0, messageId: 'unbound' });
    expect(parseXuangeneTasks(JSON.stringify({ ok: false, code: 'cli-too-old' })))
      .toEqual({ kind: 'message', total: 0, messageId: 'unreachable' });
  });

  test('malformed answers are null so the caller can keep its snapshot', () => {
    expect(parseXuangeneTasks(null)).toBe(null);
    expect(parseXuangeneTasks('not json')).toBe(null);
    expect(parseXuangeneTasks('{}')).toBe(null);
    expect(parseXuangeneTasks(JSON.stringify({ ok: true }))).toBe(null);
  });

  test('rows without a task id are dropped, not rendered blank', () => {
    const section = parseXuangeneTasks(envelope({ pending: [task({ taskId: '' }), task({ taskId: 'ok' })] }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks.map((entry) => entry.taskId)).toEqual(['ok']);
  });

  test('the round and issue number are on every row', () => {
    const section = parseXuangeneTasks(envelope({
      pending: [task({ taskId: 'p', issueNumber: 91, attempt: 2 })],
      running: [task({ taskId: 'r', issueNumber: 91, attempt: 2 })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[0].projects[0].tasks[0]?.attempt).toBe(2);
    expect(section.groups[0].projects[0].tasks[0]?.issueNumber).toBe('91');
    expect(section.groups[1].projects[0].directories[0]?.tasks[0]?.attempt).toBe(2);
    expect(section.groups[1].projects[0].directories[0]?.tasks[0]?.issueNumber).toBe('91');
  });
});

describe('project grouping', () => {
  const groups = (body: string): Extract<XgSidebarSection, { kind: 'groups' }> => {
    const section = parseXuangeneTasks(body);
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    return section;
  };

  test('a project object fills id and title; a missing or blank project stays unattached', () => {
    const section = groups(envelope({
      pending: [
        task({ taskId: 'a', project: { id: 'prj_1', title: '前端' } }),
        task({ taskId: 'b', project: null }),
        task({ taskId: 'c' }),
        task({ taskId: 'd', project: { id: 'prj_2', title: '   ' } }),
        task({ taskId: 'e', project: { id: '  ', title: '空 id' } }),
      ],
    }));
    const rows = section.groups[0].projects.flatMap((project) => project.tasks);
    const byId = new Map(rows.map((row) => [row.taskId, [row.projectId, row.projectTitle]]));
    expect(byId.get('a')).toEqual(['prj_1', '前端']);
    expect(byId.get('b')).toEqual([null, null]);
    expect(byId.get('c')).toEqual([null, null]);
    expect(byId.get('d')).toEqual(['prj_2', null]);
    expect(byId.get('e')).toEqual([null, '空 id']);
  });

  test('projects keep the order they first appear in and the unattached project goes last', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'u1', project: null, completedAt: '2026-12-02T06:00:00Z' }),
        task({ taskId: 'a1', project: { id: 'prj_a', title: 'A' }, completedAt: '2026-12-02T05:00:00Z' }),
        task({ taskId: 'b1', project: { id: 'prj_b', title: 'B' }, completedAt: '2026-12-02T04:00:00Z' }),
        task({ taskId: 'a2', project: { id: 'prj_a', title: 'A' }, completedAt: '2026-12-02T03:00:00Z' }),
      ],
    }));
    const completed = section.groups[2];
    expect(completed.projects.map((project) => project.projectId)).toEqual(['prj_a', 'prj_b', null]);
    expect(completed.projects[0].directories[0].tasks.map((entry) => entry.taskId)).toEqual(['a1', 'a2']);
  });

  test('a same-titled project with another id is a different project', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'a', project: { id: 'prj_1', title: '前端' }, completedAt: '2026-12-02T02:00:00Z' }),
        task({ taskId: 'b', project: { id: 'prj_2', title: '前端' }, completedAt: '2026-12-02T01:00:00Z' }),
      ],
    }));
    expect(section.groups[2].projects.map((project) => project.projectId)).toEqual(['prj_1', 'prj_2']);
  });

  test('pending rows sit in project.tasks while running and completed rows sit in directories', () => {
    const section = groups(envelope({
      pending: [task({ taskId: 'p', project: { id: 'prj_p', title: 'P' }, directory: null })],
      running: [task({ taskId: 'r', project: { id: 'prj_r', title: 'R' }, claimedAt: '2026-12-02T01:00:00Z' })],
      completed: [task({ taskId: 'c', project: { id: 'prj_c', title: 'C' }, completedAt: '2026-12-02T02:00:00Z' })],
    }));
    const [pending, running, completed] = section.groups;
    expect(pending.projects[0].tasks.map((entry) => entry.taskId)).toEqual(['p']);
    expect(pending.projects[0].directories).toEqual([]);
    expect(running.projects[0].tasks).toEqual([]);
    expect(running.projects[0].directories.map((directory) => directory.directory)).toEqual(['/repo']);
    expect(completed.projects[0].directories[0].tasks.map((entry) => entry.taskId)).toEqual(['c']);
  });
});

describe('xuangeneVisibleSection', () => {
  const groups = (body: string): Extract<XgSidebarSection, { kind: 'groups' }> => {
    const section = parseXuangeneTasks(body);
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    return section;
  };
  const completedTasks = (section: XgSidebarSection): XgSidebarTask[] => {
    if (section.kind !== 'groups') throw new Error('expected groups');
    const group = section.groups[2];
    return group ? xuangeneGroupTasks(group) : [];
  };

  test('three rounds of one session are one completed row: the newest, and total shrinks', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'a1', issueNumber: 109, attempt: 1, sessionId: 'ses_x', completedAt: '2026-12-02T01:00:00Z' }),
        task({ taskId: 'a2', issueNumber: 109, attempt: 2, sessionId: 'ses_x', completedAt: '2026-12-02T02:00:00Z' }),
        task({ taskId: 'a3', issueNumber: 109, attempt: 3, sessionId: 'ses_x', completedAt: '2026-12-02T03:00:00Z' }),
      ],
    }));
    const visible = xuangeneVisibleSection(section);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(visible.groups[2]?.count).toBe(1);
    expect(completedTasks(visible).map((entry) => entry.taskId)).toEqual(['a3']);
    expect(visible.total).toBe(1);
  });

  test('a running session hides its completed rows and keeps the running one', () => {
    const section = groups(envelope({
      pending: [task({ taskId: 'p1', directory: null })],
      completed: [task({ taskId: 'done', issueNumber: 109, attempt: 1, sessionId: 'ses_x', completedAt: '2026-12-02T01:00:00Z' })],
      running: [task({ taskId: 'now', issueNumber: 109, attempt: 2, sessionId: 'ses_x', claimedAt: '2026-12-02T02:00:00Z' })],
    }));
    const visible = xuangeneVisibleSection(section);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(completedTasks(visible)).toEqual([]);
    expect(visible.groups[1]?.projects.flatMap((project) => project.directories).flatMap((directory) => directory.tasks).map((entry) => entry.taskId)).toEqual(['now']);
    expect(visible.total).toBe(2);
  });

  test('a claimed round without a session yet hides the round it answers', () => {
    // Claim runs before bind, so the new round has no session to match on; pair
    // it with the round it answers by issue and attempt instead.
    const section = groups(envelope({
      claimed: [task({ taskId: 'a2', issueNumber: 109, attempt: 2, claimedAt: '2026-12-02T02:00:00Z' })],
      completed: [task({ taskId: 'a1', issueNumber: 109, attempt: 1, sessionId: 'ses_old', completedAt: '2026-12-02T01:00:00Z' })],
    }));
    const visible = xuangeneVisibleSection(section);
    expect(completedTasks(visible)).toEqual([]);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(visible.groups[1]?.projects.flatMap((project) => project.directories).flatMap((directory) => directory.tasks).map((entry) => entry.taskId)).toEqual(['a2']);
    expect(visible.total).toBe(1);
  });

  test('a claimed round hides every older round of the session it answers', () => {
    const section = groups(envelope({
      claimed: [task({ taskId: 'a3', issueNumber: 109, attempt: 3, claimedAt: '2026-12-02T03:00:00Z' })],
      completed: [
        task({ taskId: 'a1', issueNumber: 109, attempt: 1, sessionId: 'ses_old', completedAt: '2026-12-02T01:00:00Z' }),
        task({ taskId: 'a2', issueNumber: 109, attempt: 2, sessionId: 'ses_old', completedAt: '2026-12-02T02:00:00Z' }),
      ],
    }));
    expect(completedTasks(xuangeneVisibleSection(section))).toEqual([]);
  });

  test('a claimed round leaves another issue alone', () => {
    const section = groups(envelope({
      claimed: [task({ taskId: 'a2', issueNumber: 109, attempt: 2, claimedAt: '2026-12-02T02:00:00Z' })],
      completed: [task({ taskId: 'other', issueNumber: 95, attempt: 1, sessionId: 'ses_other', completedAt: '2026-12-02T01:00:00Z' })],
    }));
    expect(completedTasks(xuangeneVisibleSection(section)).map((entry) => entry.taskId)).toEqual(['other']);
  });

  test('a claimed round in one workspace does not hide another workspace with the same issue', () => {
    const section = groups(envelope({
      workspaces: [
        { workspaceId: 'ws_1', claimed: [task({ taskId: 'a2', issueNumber: 109, attempt: 2, claimedAt: '2026-12-02T02:00:00Z' })] },
        { workspaceId: 'ws_2', completed: [task({ taskId: 'other', issueNumber: 109, attempt: 1, sessionId: 'ses_2', completedAt: '2026-12-02T01:00:00Z' })] },
      ],
    }));
    expect(completedTasks(xuangeneVisibleSection(section)).map((entry) => entry.taskId)).toEqual(['other']);
  });

  test('one issue in two sessions stays two rows', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'a1', issueNumber: 93, attempt: 1, sessionId: 'ses_a', completedAt: '2026-12-02T01:00:00Z' }),
        task({ taskId: 'a4', issueNumber: 93, attempt: 4, sessionId: 'ses_b', completedAt: '2026-12-02T02:00:00Z' }),
      ],
    }));
    const visible = xuangeneVisibleSection(section);
    expect(completedTasks(visible).map((entry) => entry.taskId)).toEqual(['a4', 'a1']);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(visible.groups[2]?.count).toBe(2);
  });

  test('completed rows without a session stay out of the visible section, while the raw section keeps them', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'stopped', status: 'stopped', sessionId: null, completedAt: '2026-12-02T03:00:00Z' }),
        task({ taskId: 'failed', status: 'failed', sessionId: null, completedAt: '2026-12-02T02:00:00Z' }),
        task({ taskId: 'cancelled', status: 'cancelled', sessionId: null, completedAt: '2026-12-02T01:00:00Z' }),
        task({ taskId: 'kept', sessionId: 'ses_kept', completedAt: '2026-12-02T00:00:00Z' }),
      ],
    }));
    // The raw feed still lists every task; only the sidebar section filters them.
    expect(completedTasks(section).map((entry) => entry.taskId)).toEqual(['stopped', 'failed', 'cancelled', 'kept']);
    const visible = xuangeneVisibleSection(section);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(completedTasks(visible).map((entry) => entry.taskId)).toEqual(['kept']);
    expect(visible.groups[2]?.count).toBe(1);
    expect(visible.total).toBe(1);
  });

  test('a folder whose completed rows all have no session disappears from the visible section', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 't3-stopped', sessionId: null, directory: 'D:\\Downloads\\t3', completedAt: '2026-12-02T01:00:00Z' }),
        task({ taskId: 't4-done', sessionId: 'ses_t4', directory: 'D:\\Downloads\\t4', completedAt: '2026-12-02T02:00:00Z' }),
      ],
    }));
    const visible = xuangeneVisibleSection(section);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(visible.groups[2].projects.flatMap((project) => project.directories).map((directory) => directory.directory))
      .toEqual(['D:\\Downloads\\t4']);
    expect(xuangeneFolders(visible).map((folder) => folder.directory)).toEqual(['D:\\Downloads\\t4']);
  });

  test('a message section is returned unchanged', () => {
    const section = { kind: 'message' as const, total: 0 as const, messageId: 'empty' as const };
    expect(xuangeneVisibleSection(section)).toBe(section);
  });

  test('one session finished in two projects still merges to one row, and no project is left empty', () => {
    const section = groups(envelope({
      completed: [
        task({ taskId: 'a1', sessionId: 'ses_x', attempt: 1, completedAt: '2026-12-02T01:00:00Z', project: { id: 'prj_1', title: 'P1' } }),
        task({ taskId: 'a2', sessionId: 'ses_x', attempt: 2, completedAt: '2026-12-02T02:00:00Z', project: { id: 'prj_2', title: 'P2' } }),
      ],
    }));
    const visible = xuangeneVisibleSection(section);
    if (visible.kind !== 'groups') throw new Error('expected groups');
    expect(xuangeneGroupTasks(visible.groups[2]).map((entry) => entry.taskId)).toEqual(['a2']);
    expect(visible.groups[2].projects.map((project) => project.projectId)).toEqual(['prj_2']);
  });
});

describe('findXuangeneTaskForSession', () => {
  const section = parseXuangeneTasks(JSON.stringify({
    ok: true,
    payload: {
      workspaceId: 'ws_1',
      pending: [{ taskId: 'p1', issueId: 'iss_p1', sessionId: 'ses_p', createdAt: '2026-12-02T01:00:00Z' }],
      claimed: [{ taskId: 'c1', issueId: 'iss_c1', sessionId: 'ses_c', claimedAt: '2026-12-02T02:00:00Z' }],
      running: [{ taskId: 'r1', issueId: 'iss_r1', sessionId: 'ses_r', claimedAt: '2026-12-02T03:00:00Z' }],
      completed: [
        { taskId: 'd1', issueId: 'iss_d1', sessionId: 'ses_d', completedAt: '2026-12-02T04:00:00Z' },
        { taskId: 'no-issue', issueId: '', sessionId: 'ses_no_issue', completedAt: '2026-12-02T05:00:00Z' },
      ],
    },
  }));
  if (!section || section.kind !== 'groups') throw new Error('expected groups');

  test('maps raw issueId onto the task and finds tasks across buckets', () => {
    expect(findXuangeneTaskForSession(section, 'ses_p')?.taskId).toBe('p1');
    expect(findXuangeneTaskForSession(section, 'ses_p')?.issueId).toBe('iss_p1');
    expect(findXuangeneTaskForSession(section, 'ses_c')?.taskId).toBe('c1');
    expect(findXuangeneTaskForSession(section, 'ses_c')?.issueId).toBe('iss_c1');
    expect(findXuangeneTaskForSession(section, 'ses_r')?.taskId).toBe('r1');
    const completed = findXuangeneTaskForSession(section, 'ses_d');
    expect(completed?.taskId).toBe('d1');
    expect(completed?.issueId).toBe('iss_d1');
    expect(completed?.workspaceId).toBe('ws_1');
    expect(findXuangeneTaskForSession(section, 'ses_no_issue')?.issueId).toBeNull();
  });

  test('prefers an unfinished match over completed, then the newest activity with createdAt fallback', () => {
    const base = findXuangeneTaskForSession(section, 'ses_d')!;
    const olderOpen = { ...base, taskId: 'open-old', bucket: 'running' as const, time: '2026-12-01T01:00:00Z', createdAt: null };
    const newerOpen = { ...base, taskId: 'open-new', bucket: 'running' as const, time: null, createdAt: '2026-12-01T03:00:00Z' };
    const newerStill = { ...base, taskId: 'open-newer', bucket: 'pending' as const, time: '2026-12-01T04:00:00Z', createdAt: null };
    const custom: XgSidebarSection = {
      kind: 'groups',
      total: 4,
      groups: [{ id: 'running', count: 4, projects: [{ projectId: null, projectTitle: null, tasks: [base, olderOpen, newerOpen, newerStill], directories: [] }] }],
    };
    expect(findXuangeneTaskForSession(custom, 'ses_d')?.taskId).toBe('open-newer');
    const withoutPending: XgSidebarSection = {
      ...custom,
      groups: [{ ...custom.groups[0], projects: [{ projectId: null, projectTitle: null, tasks: [base, olderOpen, newerOpen], directories: [] }] }],
    };
    expect(findXuangeneTaskForSession(withoutPending, 'ses_d')?.taskId).toBe('open-new');
  });

  test('returns null for null, message or non-matching sections and null session id', () => {
    expect(findXuangeneTaskForSession(null, 'ses_p')).toBeNull();
    expect(findXuangeneTaskForSession({ kind: 'message', total: 0, messageId: 'empty' }, 'ses_p')).toBeNull();
    expect(findXuangeneTaskForSession(section, 'ses_missing')).toBeNull();
    expect(findXuangeneTaskForSession(section, null)).toBeNull();
  });
});

describe('xuangeneFolderKey', () => {
  test('case and separator differences point at one folder', () => {
    expect(xuangeneFolderKey('D:\\Repo\\')).toBe(xuangeneFolderKey('d:/repo'));
  });

  test('a task without a directory still has a key', () => {
    expect(xuangeneFolderKey('')).toBe('xuangene:folder:');
  });
});

describe('xuangeneTickPlan', () => {
  test('only a ready runtime reads /tasks; every other state shows a line', () => {
    expect(xuangeneTickPlan('ready')).toEqual({ readTasks: true, messageId: null });
    for (const service of ['stopped', 'starting', 'failed', null] as const) {
      expect(xuangeneTickPlan(service).readTasks).toBe(false);
    }
    expect(xuangeneTickPlan('failed').messageId).toBe('failed');
    expect(xuangeneTickPlan('stopped').messageId).toBe('stopped');
    expect(xuangeneTickPlan(null).messageId).toBe('stopped');
  });
});

describe('xuangeneTaskMeta', () => {
  const t: I18nContextValue['t'] = (key, params) => (params?.time ? `${key}|${params.time}` : String(key));
  const row = (overrides: Partial<XgSidebarTask> = {}): XgSidebarTask => ({
    taskId: 'tsk_meta',
    issueId: null,
    workspaceId: null,
    workspaceName: null,
    title: 'Task',
    issueNumber: null,
    sessionId: null,
    directory: null,
    time: null,
    createdAt: null,
    status: null,
    attempt: null,
    projectId: null,
    projectTitle: null,
    runUrl: null,
    bucket: 'completed',
    ...overrides,
  });
  const daysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1_000).toISOString();

  test('a finished stopped row says stopped before the time', () => {
    expect(xuangeneTaskMeta(row({ status: 'stopped', time: daysAgo }), t))
      .toBe('sessions.sidebar.xuangene.stoppedAt|sessions.sidebar.xuangene.daysAgo');
    expect(xuangeneTaskMeta(row({ status: 'stopped' }), t))
      .toBe('sessions.sidebar.xuangene.stoppedStatus');
  });

  test('a finished row keeps its own time', () => {
    expect(xuangeneTaskMeta(row({ status: 'completed', time: daysAgo }), t))
      .toBe('sessions.sidebar.xuangene.daysAgo');
    expect(xuangeneTaskMeta(row({ time: null }), t)).toBe('');
  });

  test('a completed row exposes the platform status', () => {
    const section = parseXuangeneTasks(envelope({
      completed: [task({ taskId: 'c1', status: 'stopped', completedAt: '2026-12-02T00:00:00Z' })],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    expect(section.groups[2].projects[0].directories[0]?.tasks[0]?.status).toBe('stopped');
  });
});

describe('arrival diff', () => {
  // The wire helper above builds raw CLI rows; these functions work on the
  // already-parsed row the sidebar renders.
  const arrivalTask = (taskId: string): XgSidebarTask => ({
    taskId, issueId: null, workspaceId: null, workspaceName: null, title: taskId, issueNumber: null, sessionId: null, directory: null, time: null, createdAt: null, status: null, attempt: null, projectId: null, projectTitle: null, runUrl: null, bucket: 'pending',
  });

  test('newArrivals returns only ids the caller has not seen', () => {
    const tasks = [arrivalTask('a'), arrivalTask('b'), arrivalTask('c')];
    expect(newArrivals(new Set(['a', 'c']), tasks).map((t) => t.taskId)).toEqual(['b']);
    expect(newArrivals(new Set(), tasks)).toHaveLength(3);
  });

  test('pendingTaskIds keeps order and drops nothing', () => {
    expect(pendingTaskIds([arrivalTask('a'), arrivalTask('b')])).toEqual(['a', 'b']);
  });
});

describe('xuangeneStopTargets', () => {
  const sectionOf = (buckets: RawBuckets): XgSidebarSection => {
    const section = parseXuangeneTasks(envelope({ daemon: { status: 'online' }, ...buckets }));
    if (!section || section.kind === 'not-installed') throw new Error('expected a section');
    return section;
  };
  const stopped = (overrides: Partial<RawTask> = {}): RawTask => task({
    taskId: 't1', status: 'stopped', sessionId: 'ses_1', createdAt: '2026-12-02T01:00:00Z', ...overrides,
  });
  const newer = (status: string, overrides: Partial<RawTask> = {}): RawTask => task({
    taskId: 'n1', status, sessionId: 'ses_1', createdAt: '2026-12-02T02:00:00Z', ...overrides,
  });

  test('a stopped task with no newer round is a stop target', () => {
    const section = sectionOf({ completed: [stopped({ directory: '/repo/one' })] });
    expect(xuangeneStopTargets(section)).toEqual([
      { taskId: 't1', sessionId: 'ses_1', directory: '/repo/one' },
    ]);
  });

  test('a newer round that is claimed, running or completed is left alone', () => {
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped()], claimed: [newer('claimed')] }))).toEqual([]);
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped()], running: [newer('running')] }))).toEqual([]);
    expect(xuangeneStopTargets(sectionOf({
      completed: [stopped(), newer('completed', { completedAt: '2026-12-02T02:05:00Z' })],
    }))).toEqual([]);
  });

  test('a newer round that is still pending is interrupted too', () => {
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped()], pending: [newer('pending')] })))
      .toEqual([{ taskId: 't1', sessionId: 'ses_1', directory: '/repo' }]);
  });

  test('several terminal rounds of one session yield only the newest', () => {
    const section = sectionOf({
      completed: [
        stopped({ taskId: 't1', createdAt: '2026-12-02T01:00:00Z' }),
        stopped({ taskId: 't2', status: 'failed', createdAt: '2026-12-02T02:00:00Z' }),
        stopped({ taskId: 't3', createdAt: '2026-12-02T03:00:00Z' }),
      ],
    });
    expect(xuangeneStopTargets(section)).toEqual([
      { taskId: 't3', sessionId: 'ses_1', directory: '/repo' },
    ]);
  });

  test('a new run with a later createdAt but attempt=1 is a newer round', () => {
    // Ordering by attempt would read this new run as the older round and kill it.
    const section = sectionOf({
      completed: [stopped({ taskId: 'old', attempt: 2 })],
      running: [newer('running', { taskId: 'new', attempt: 1 })],
    });
    expect(xuangeneStopTargets(section)).toEqual([]);
  });

  test('only stopped/failed rounds with a session can be targets', () => {
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped({ sessionId: null })] }))).toEqual([]);
    const message: XgSidebarSection = { kind: 'message', total: 0, messageId: 'empty' };
    expect(xuangeneStopTargets(message)).toEqual([]);
  });

  test('a multi-round session with an unparseable createdAt is skipped', () => {
    const section = sectionOf({
      completed: [stopped({ createdAt: 'not a date' })],
      running: [newer('running')],
    });
    expect(xuangeneStopTargets(section)).toEqual([]);
    // One round cannot be compared against anything, so no clock is needed.
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped({ taskId: 'only', createdAt: null })] })))
      .toEqual([{ taskId: 'only', sessionId: 'ses_1', directory: '/repo' }]);
  });

  test('a stopped round without its own directory is not a target', () => {
    // Without the directory the interrupt would hit whatever instance the
    // client defaults to, not this session's.
    expect(xuangeneStopTargets(sectionOf({ completed: [stopped({ directory: null })] }))).toEqual([]);
  });

  test('a stopped round under a project directory is still found', () => {
    const section = sectionOf({
      completed: [
        stopped({ taskId: 'p1', directory: '/one', project: { id: 'prj_1', title: 'P1' } }),
        stopped({ taskId: 'p2', directory: '/two', sessionId: 'ses_2', project: { id: 'prj_2', title: 'P2' } }),
      ],
    });
    expect(xuangeneStopTargets(section)).toEqual([
      { taskId: 'p1', sessionId: 'ses_1', directory: '/one' },
      { taskId: 'p2', sessionId: 'ses_2', directory: '/two' },
    ]);
  });
});

describe('withoutDismissedTasks', () => {
  const sectionOf = (): XgSidebarSection => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      pending: [task({ taskId: 'p1', directory: null })],
      running: [task({ taskId: 'r1', claimedAt: '2026-12-02T01:00:00Z', directory: '/a' })],
      completed: [
        task({ taskId: 'c1', directory: '/a', completedAt: '2026-12-02T03:00:00Z' }),
        task({ taskId: 'c2', directory: '/a', completedAt: '2026-12-02T02:00:00Z' }),
        task({ taskId: 'c3', directory: '/b', completedAt: '2026-12-02T01:00:00Z' }),
      ],
    }));
    if (!section || section.kind === 'not-installed') throw new Error('expected a section');
    return section;
  };

  test('drops hidden tasks, their empty directories, and recomputes counts', () => {
    const result = withoutDismissedTasks(sectionOf(), new Set(['p1', 'c1', 'c2']));
    if (result.kind !== 'groups') throw new Error('expected groups');
    expect(result.total).toBe(2);
    expect(result.groups.map((group) => [group.id, group.count])).toEqual([
      ['pending', 0], ['running', 1], ['completed', 1],
    ]);
    expect(result.groups[0].projects).toEqual([]);
    // '/a' only held the two dropped completed rows.
    expect(result.groups[2].projects[0].directories.map((directory) => directory.directory)).toEqual(['/b']);
    expect(result.groups[2].projects[0].directories[0].tasks.map((entry) => entry.taskId)).toEqual(['c3']);
  });

  test('a message section is returned as-is', () => {
    const message: XgSidebarSection = { kind: 'message', total: 0, messageId: 'empty' };
    expect(withoutDismissedTasks(message, new Set(['x']))).toBe(message);
  });

  test('a project left with no task disappears with its directory', () => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      completed: [
        task({ taskId: 'only', directory: '/a', completedAt: '2026-12-02T01:00:00Z', project: { id: 'prj_a', title: 'A' } }),
        task({ taskId: 'keep', directory: '/b', completedAt: '2026-12-02T02:00:00Z', project: { id: 'prj_b', title: 'B' } }),
      ],
    }));
    if (!section || section.kind === 'not-installed') throw new Error('expected a section');
    const result = withoutDismissedTasks(section, new Set(['only']));
    if (result.kind !== 'groups') throw new Error('expected groups');
    expect(result.groups[2].projects.map((project) => project.projectId)).toEqual(['prj_b']);
    expect(result.groups[2].count).toBe(1);
    expect(result.total).toBe(1);
  });
});

describe('xuangeneFolders', () => {
  const sectionOf = (buckets: RawBuckets): XgSidebarSection => {
    const section = parseXuangeneTasks(envelope({ daemon: { status: 'online' }, ...buckets }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    return section;
  };

  test('directories that differ only by case or slash are one folder', () => {
    const folders = xuangeneFolders(sectionOf({
      running: [task({ taskId: 'r1', directory: 'D:\\Repo', claimedAt: '2026-12-02T02:00:00Z' })],
      completed: [task({ taskId: 'c1', directory: 'd:/repo/', completedAt: '2026-12-02T01:00:00Z' })],
    }));
    expect(folders.length).toBe(1);
    // The label keeps the text of the task that listed first.
    expect(folders[0]?.directory).toBe('D:\\Repo');
    expect(folders[0]?.key).toBe(xuangeneFolderKey('D:\\Repo'));
    expect(folders[0]?.tasks.map((entry) => entry.taskId)).toEqual(['r1', 'c1']);
  });

  test('folders holding unfinished work come first, then by newest task time', () => {
    const folders = xuangeneFolders(sectionOf({
      running: [task({ taskId: 'b', directory: '/b', claimedAt: '2026-12-02T00:00:00Z' })],
      completed: [
        task({ taskId: 'a', directory: '/a', completedAt: '2026-12-01T00:00:00Z' }),
        task({ taskId: 'c', directory: '/c', completedAt: '2026-12-03T00:00:00Z' }),
      ],
    }));
    expect(folders.map((folder) => folder.directory)).toEqual(['/b', '/c', '/a']);
  });

  test('a folder with no readable time sorts after the folders that have one', () => {
    const folders = xuangeneFolders(sectionOf({
      completed: [
        task({ taskId: 'undated', directory: '/undated', createdAt: null }),
        task({ taskId: 'dated', directory: '/dated', completedAt: '2026-12-01T00:00:00Z' }),
      ],
    }));
    expect(folders.map((folder) => folder.directory)).toEqual(['/dated', '/undated']);
  });

  test('inside a folder unfinished tasks come before finished ones, newest first', () => {
    const folders = xuangeneFolders(sectionOf({
      running: [
        task({ taskId: 'running-newer', directory: '/repo', claimedAt: '2026-12-03T02:00:00Z' }),
        task({ taskId: 'claimed-older', directory: '/repo', claimedAt: '2026-12-02T02:00:00Z' }),
      ],
      completed: [task({ taskId: 'completed-newest', directory: '/repo', completedAt: '2026-12-03T03:00:00Z' })],
    }));
    // The finished row has the newest time of all three and still sits last.
    expect(folders[0]?.tasks.map((entry) => entry.taskId))
      .toEqual(['running-newer', 'claimed-older', 'completed-newest']);
  });

  test('inside a folder a task with no readable time sorts after a dated one', () => {
    const folders = xuangeneFolders(sectionOf({
      completed: [
        task({ taskId: 'undated', directory: '/repo', createdAt: null }),
        task({ taskId: 'dated', directory: '/repo', completedAt: '2026-12-01T00:00:00Z' }),
      ],
    }));
    expect(folders[0]?.tasks.map((entry) => entry.taskId)).toEqual(['dated', 'undated']);
  });

  test('the folder label lists its projects once each, first appearance first', () => {
    const folders = xuangeneFolders(sectionOf({
      running: [task({ taskId: 'r', directory: '/repo', claimedAt: '2026-12-02T03:00:00Z', project: { id: 'prj_1', title: 'ci项目' } })],
      completed: [
        task({ taskId: 'c1', directory: '/repo', completedAt: '2026-12-02T02:00:00Z', project: { id: 'prj_2', title: 'web' } }),
        task({ taskId: 'c2', directory: '/repo', completedAt: '2026-12-02T01:00:00Z', project: { id: 'prj_1', title: 'ci项目' } }),
      ],
    }));
    expect(folders[0]?.projectTitles).toEqual(['ci项目', 'web']);
  });

  test('an untitled project is kept as null, and no project at all is an empty list', () => {
    const untitled = xuangeneFolders(sectionOf({
      completed: [task({ taskId: 'u', directory: '/repo', completedAt: '2026-12-02T00:00:00Z', project: { id: 'prj_9' } })],
    }));
    expect(untitled[0]?.projectTitles).toEqual([null]);
    const unattached = xuangeneFolders(sectionOf({
      completed: [task({ taskId: 'n', directory: '/repo', completedAt: '2026-12-02T00:00:00Z' })],
    }));
    expect(unattached[0]?.projectTitles).toEqual([]);
  });

  test('one directory under two workspaces is one folder carrying both projects', () => {
    const section = parseXuangeneTasks(envelope({
      workspaces: [
        { workspaceId: 'ws_1', running: [task({ taskId: 'w1', directory: '/repo', claimedAt: '2026-12-02T02:00:00Z', project: { id: 'prj_a', title: 'A' } })] },
        { workspaceId: 'ws_2', completed: [task({ taskId: 'w2', directory: '/repo', completedAt: '2026-12-02T01:00:00Z', project: { id: 'prj_b', title: 'B' } })] },
      ],
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    const folders = xuangeneFolders(section);
    expect(folders.length).toBe(1);
    expect(folders[0]?.projectTitles).toEqual(['A', 'B']);
    expect(folders[0]?.tasks.map((entry) => [entry.taskId, entry.workspaceName])).toEqual([['w1', null], ['w2', null]]);
  });

  test('waiting tasks never appear in a folder', () => {
    const folders = xuangeneFolders(sectionOf({
      pending: [task({ taskId: 'p1', directory: null })],
      running: [task({ taskId: 'r1', directory: '/repo', claimedAt: '2026-12-02T01:00:00Z' })],
    }));
    expect(folders.flatMap((folder) => folder.tasks.map((entry) => entry.taskId))).toEqual(['r1']);
  });

  test('a message section has no folders', () => {
    expect(xuangeneFolders({ kind: 'message', total: 0, messageId: 'empty' })).toEqual([]);
  });
});

describe('xuangeneDefaultCollapsedFolders', () => {
  const foldersOf = (count: number): ReturnType<typeof xuangeneFolders> => {
    const section = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      completed: Array.from({ length: count }, (_, index) => task({
        taskId: `c${index}`,
        directory: `/d${index}`,
        completedAt: `2026-12-02T0${index}:00:00Z`,
      })),
    }));
    if (!section || section.kind !== 'groups') throw new Error('expected groups');
    return xuangeneFolders(section);
  };

  test('more than five folders collapse all but the first in display order', () => {
    const folders = foldersOf(7);
    expect(xuangeneDefaultCollapsedFolders(folders)).toEqual(folders.slice(1).map((folder) => folder.key));
  });

  test('five folders or fewer collapse nothing', () => {
    expect(xuangeneDefaultCollapsedFolders(foldersOf(5))).toEqual([]);
  });
});

describe('xuangeneFolderDeletable', () => {
  const row = (overrides: Partial<XgSidebarTask> = {}): XgSidebarTask => ({
    taskId: 'tsk',
    issueId: null,
    workspaceId: null,
    workspaceName: null,
    title: 'Task',
    issueNumber: null,
    sessionId: null,
    directory: '/repo',
    time: null,
    createdAt: null,
    status: null,
    attempt: null,
    projectId: null,
    projectTitle: null,
    runUrl: null,
    bucket: 'completed',
    ...overrides,
  });

  test('a folder of finished tasks with no session may leave the sidebar', () => {
    expect(xuangeneFolderDeletable([row(), row({ taskId: 'tsk_2' })])).toBe(true);
  });

  test('a task still waiting to be picked up blocks the whole folder', () => {
    expect(xuangeneFolderDeletable([row(), row({ taskId: 'tsk_2', bucket: 'running' })])).toBe(false);
  });

  test('a task still holding a session blocks the whole folder', () => {
    expect(xuangeneFolderDeletable([row({ sessionId: 'ses_1' })])).toBe(false);
    expect(xuangeneFolderDeletable([row({ bucket: 'running', sessionId: 'ses_1' })])).toBe(false);
  });
});
