import { describe, expect, it, vi } from 'vitest';
import { createWorkNamer } from './work-naming.js';

const createError = (message, status) => Object.assign(new Error(message), { status });

const setup = ({ sessions, worktrees = [{ path: '/repo' }] }) => {
  const records = new Map(sessions.map((session) => [session.id, structuredClone(session)]));
  const renameSession = vi.fn(async (sessionID, title) => {
    records.get(sessionID).title = title;
  });
  const updateMetadata = vi.fn(async (sessionID, decide) => {
    const record = records.get(sessionID);
    const patch = decide(record.metadata ?? {});
    if (patch) record.metadata = { ...record.metadata, openchamber: { ...record.metadata?.openchamber, ...patch.openchamber } };
  });
  const setWorktreeTaskTitle = vi.fn(async (_directory, { title }) => ({ applied: true, title, branch: 'feature/x', by: 'agent' }));
  const namer = createWorkNamer({
    getSession: async (sessionID) => records.get(sessionID) ?? null,
    listWorktrees: async () => worktrees,
    setWorktreeTaskTitle,
    renameSession,
    updateMetadata,
    createError,
  });
  return { namer, records, renameSession, updateMetadata, setWorktreeTaskTitle };
};

describe('work.name', () => {
  it('names a linked worktree through its branch', async () => {
    const { namer, setWorktreeTaskTitle, renameSession } = setup({
      sessions: [{ id: 's1', title: 'Untitled', location: { directory: '/wt/feature/src' } }],
      worktrees: [{ path: '/repo' }, { path: '/wt/feature' }],
    });

    expect(await namer.name({ sessionId: 's1', title: 'Login fix' })).toEqual({ task: 'worktree', title: 'Login fix', named: true });
    expect(setWorktreeTaskTitle).toHaveBeenCalledWith('/wt/feature', { title: 'Login fix', by: 'agent' });
    expect(renameSession).not.toHaveBeenCalled();
  });

  it('names the root session of a main-checkout task, walking up from a review', async () => {
    const { namer, records, renameSession } = setup({
      sessions: [
        { id: 'root', title: 'Untitled', location: { directory: '/repo' } },
        { id: 'review', title: 'Review', location: { directory: '/repo' }, metadata: { openchamber: { kind: 'review', originalSessionID: 'root' } } },
      ],
    });

    expect(await namer.name({ sessionId: 'review', title: 'Sidebar rows' })).toEqual({ task: 'session', sessionId: 'root', title: 'Sidebar rows', named: true });
    expect(renameSession).toHaveBeenCalledWith('root', 'Sidebar rows', '/repo');
    expect(records.get('root').metadata.openchamber.workTitle).toEqual({ title: 'Sidebar rows', by: 'agent' });
  });

  it('keeps a name the user gave, by marker or by renaming after the agent', async () => {
    const byMarker = setup({
      sessions: [{ id: 's', title: 'Mine', location: { directory: '/repo' }, metadata: { openchamber: { workTitle: { title: 'Mine', by: 'user' } } } }],
    });
    expect(await byMarker.namer.name({ sessionId: 's', title: 'Agent' })).toMatchObject({ named: false, title: 'Mine' });
    expect(byMarker.renameSession).not.toHaveBeenCalled();

    const renamedLater = setup({
      sessions: [{ id: 's', title: 'Renamed', location: { directory: '/repo' }, metadata: { openchamber: { workTitle: { title: 'Agent', by: 'agent' } } } }],
    });
    expect(await renamedLater.namer.name({ sessionId: 's', title: 'Agent 2' })).toMatchObject({ named: false, title: 'Renamed' });
  });

  it('keeps a project-group session title on the root and its review and fork children', async () => {
    const projectGroup = { groupId: 'g1', memberId: 'm1', workspaceId: 'w1' };
    const { namer, records, renameSession, updateMetadata } = setup({
      sessions: [
        {
          id: 'root',
          title: '[quukk项目组a]开发工程师',
          location: { directory: '/repo' },
          metadata: { openchamber: { xuangene: { projectGroup } } },
        },
        { id: 'review', title: 'Review', location: { directory: '/repo' }, metadata: { openchamber: { kind: 'review', originalSessionID: 'root' } } },
        { id: 'fork', title: 'Fork', location: { directory: '/repo' }, fork: { sessionID: 'root' } },
      ],
    });

    for (const sessionId of ['root', 'review', 'fork']) {
      expect(await namer.name({ sessionId, title: '郑州旅游推荐页' })).toMatchObject({
        task: 'session',
        sessionId: 'root',
        title: '[quukk项目组a]开发工程师',
        named: false,
        reason: expect.stringContaining('project-group'),
      });
    }
    expect(renameSession).not.toHaveBeenCalled();
    expect(updateMetadata).not.toHaveBeenCalled();
    expect(records.get('root').title).toBe('[quukk项目组a]开发工程师');
    expect(records.get('root').metadata.openchamber.workTitle).toBeUndefined();
  });

  it('leaves an ordinary session or a null projectGroup nameable by the agent', async () => {
    const ordinary = setup({
      sessions: [{ id: 's', title: 'Untitled', location: { directory: '/repo' } }],
    });
    expect(await ordinary.namer.name({ sessionId: 's', title: 'Login fix' })).toMatchObject({ title: 'Login fix', named: true });
    expect(ordinary.records.get('s').metadata.openchamber.workTitle).toEqual({ title: 'Login fix', by: 'agent' });

    const nullGroup = setup({
      sessions: [{ id: 's', title: 'Untitled', location: { directory: '/repo' }, metadata: { openchamber: { xuangene: { projectGroup: null } } } }],
    });
    expect(await nullGroup.namer.name({ sessionId: 's', title: 'Login fix' })).toMatchObject({ title: 'Login fix', named: true });
    expect(nullGroup.renameSession).toHaveBeenCalledWith('s', 'Login fix', '/repo');
  });

  it('stops at an origin in another folder and refuses an empty title', async () => {
    const { namer, renameSession } = setup({
      sessions: [
        { id: 'origin', title: 'Origin', location: { directory: '/elsewhere' } },
        { id: 'fork', title: 'Fork', location: { directory: '/repo' }, fork: { sessionID: 'origin' } },
      ],
    });
    expect(await namer.name({ sessionId: 'fork', title: 'Own task' })).toMatchObject({ sessionId: 'fork', named: true });
    expect(renameSession).toHaveBeenCalledWith('fork', 'Own task', '/repo');
    await expect(namer.name({ sessionId: 'fork', title: '  ' })).rejects.toMatchObject({ status: 400 });
  });

  describe('a placeholder branch', () => {
    const placeholderSetup = ({ placeholder }) => {
      const base = setup({
        sessions: [
          { id: 'wt', title: 'Untitled', location: { directory: '/wt/kinetic-zebra' } },
          { id: 'main', title: 'Untitled', location: { directory: '/repo' } },
        ],
        worktrees: [{ path: '/repo' }, { path: '/wt/kinetic-zebra' }],
      });
      const renamePlaceholderBranch = vi.fn(async (_directory, to) => ({ from: 'kinetic-zebra', to }));
      const namer = createWorkNamer({
        getSession: async (sessionID) => base.records.get(sessionID) ?? null,
        listWorktrees: async () => [{ path: '/repo' }, { path: '/wt/kinetic-zebra' }],
        setWorktreeTaskTitle: base.setWorktreeTaskTitle,
        readPlaceholderBranch: async () => (placeholder ? 'kinetic-zebra' : null),
        renamePlaceholderBranch,
        renameSession: base.renameSession,
        updateMetadata: base.updateMetadata,
        createError,
      });
      return { ...base, namer, renamePlaceholderBranch };
    };

    it('requires the branch, saying how, and names nothing without it', async () => {
      const { namer, setWorktreeTaskTitle } = placeholderSetup({ placeholder: true });
      await expect(namer.name({ sessionId: 'wt', title: 'pnpm detection' })).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('Call work.name again with both title and branch'),
      });
      expect(setWorktreeTaskTitle).not.toHaveBeenCalled();
    });

    it('renames it with the task and says so', async () => {
      const { namer, renamePlaceholderBranch } = placeholderSetup({ placeholder: true });
      expect(await namer.name({ sessionId: 'wt', title: 'pnpm detection', branch: 'fix/pnpm-detection' }))
        .toEqual({ task: 'worktree', title: 'pnpm detection', named: true, branch: 'fix/pnpm-detection', branchRenamed: true });
      expect(renamePlaceholderBranch).toHaveBeenCalledWith('/wt/kinetic-zebra', 'fix/pnpm-detection');
    });

    it('leaves any other branch alone, and says it did when one was passed', async () => {
      const { namer, renamePlaceholderBranch } = placeholderSetup({ placeholder: false });
      const branchNote = 'Only a placeholder branch SuperWagie generated is renamed here; this one stays as it is.';
      expect(await namer.name({ sessionId: 'wt', title: 'Task' })).toEqual({ task: 'worktree', title: 'Task', named: true });
      expect(await namer.name({ sessionId: 'wt', title: 'Task', branch: 'fix/x' })).toMatchObject({ named: true, branchRenamed: false, branchNote });
      expect(await namer.name({ sessionId: 'main', title: 'Task', branch: 'fix/x' })).toMatchObject({ task: 'session', branchRenamed: false, branchNote });
      expect(renamePlaceholderBranch).not.toHaveBeenCalled();
    });
  });
});
