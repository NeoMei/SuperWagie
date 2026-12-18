import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createWorktree,
  getBranches,
  getPathsWithoutChanges,
  listStashes,
  resolvePrimaryWorktreeRoot,
  stashApply,
  stashDrop,
  stashPush,
  waitForActiveWorktreeBootstrap,
} from '../git/service.js';
import { createSessionWorktreeMover } from './worktree-move.js';

const ROOT = '/repo/app';
const SOURCE = '/repo/app';
const WORKTREE = { name: 'fix-login', branch: 'fix-login', path: '/repo/worktrees/fix-login' };
const STASH = { ref: 'stash@{0}', message: 'On main: OpenChamber: session ses_1 moved to worktree fix-login', hash: 'abc123' };
const KEPT_WORKTREE = `The worktree was kept at ${WORKTREE.path} to preserve any files created there.`;

const createMover = ({ changes = true, applyFails = false, moveFails = false, restoreFails = false, dropFails = false, dropError = null, unchanged = [], start = null } = {}) => {
  const stashes = [];
  const calls = [];
  const getPathsWithoutChanges = vi.fn(async () => unchanged);
  const mover = createSessionWorktreeMover({
    getPathsWithoutChanges,
    createWorktree: vi.fn(async (directory, input, options) => {
      calls.push(['createWorktree', directory, input]);
      await options.hydrateCheckout({ directory: WORKTREE.path, parentRemoteName: '' });
      return WORKTREE;
    }),
    waitForWorktreeReady: vi.fn(async (directory) => { calls.push(['waitForWorktreeReady', directory]); }),
    // `start` is the project's folder inside the worktree, where the session starts.
    resolveStartDirectory: vi.fn(async ({ sourceDirectory, worktreeRoot }) => {
      calls.push(['resolveStartDirectory', sourceDirectory, worktreeRoot]);
      return start ? { directory: `${worktreeRoot}/${start.folder}`, fallback: start.fallback ?? null } : { directory: worktreeRoot, fallback: null };
    }),
    hydrateCheckout: vi.fn(async (input) => { calls.push(['hydrateCheckout', input]); }),
    bootstrapStore: { read: vi.fn(), write: vi.fn() },
    // `created` is deliberately wrong here: it is read from git's localized
    // message, so the mover must not trust it.
    stashPush: vi.fn(async (directory, { message, paths }) => {
      calls.push(['stashPush', directory, paths]);
      if (changes) stashes.unshift({ ...STASH, message: `On main: ${message}` });
      return { created: !changes };
    }),
    stashApply: vi.fn(async (directory, { ref }) => {
      calls.push(['stashApply', directory, ref]);
      if (directory === WORKTREE.path && applyFails) throw new Error('CONFLICT (content): src/a.ts');
      if (directory === SOURCE && restoreFails) throw new Error('index locked');
    }),
    stashDrop: vi.fn(async (directory, { ref }) => {
      calls.push(['stashDrop', directory, ref]);
      if (dropFails) throw dropError ?? new Error('Dropping a stash by hash needs it to be the only stash listed, but several stashes are listed; the stash is still listed.');
      const index = stashes.findIndex((entry) => entry.hash === ref);
      if (index === -1) throw Object.assign(new Error(`no stash ${ref}`), { code: 'STASH_NOT_LISTED' });
      stashes.splice(index, 1);
    }),
    listStashes: vi.fn(async () => stashes.map((entry) => ({ ...entry }))),
    getBranches: vi.fn(async () => ({ all: ['main', 'feature', 'remotes/origin/main'], defaultBranches: { origin: 'main' } })),
    resolvePrimaryWorktreeRoot: vi.fn(async () => ({ root: ROOT })),
    moveSession: vi.fn(async (sessionId, directory) => {
      calls.push(['moveSession', sessionId, directory]);
      if (moveFails) throw new Error('session not found');
    }),
    warn: vi.fn(),
  });
  return { mover, calls, stashes, getPathsWithoutChanges };
};

describe('moving a session into a new worktree', () => {
  it('creates the worktree from the default branch, carries the named files over by stash hash, then moves the session', async () => {
    const { mover, calls, stashes } = createMover();

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts', ' src/a.ts ', 'src/b.ts'] });

    expect(result).toEqual({
      sessionId: 'ses_1',
      directory: WORKTREE.path,
      previousDirectory: SOURCE,
      worktree: { ...WORKTREE, startRef: 'main' },
      changesMoved: true,
      carried: ['src/a.ts', 'src/b.ts'],
    });
    expect(calls.map(([step]) => step)).toEqual([
      'createWorktree', 'hydrateCheckout', 'waitForWorktreeReady', 'resolveStartDirectory', 'stashPush', 'stashApply', 'moveSession', 'stashDrop',
    ]);
    expect(calls[0]).toEqual(['createWorktree', ROOT, { mode: 'new', name: 'fix-login', startRef: 'main' }]);
    expect(calls[1][1]).toEqual({ directory: WORKTREE.path, parentDirectory: ROOT, parentRemoteName: '' });
    // Only the named files: everything else uncommitted stays in the checkout.
    expect(calls[4]).toEqual(['stashPush', SOURCE, ['/repo/app/src/a.ts', '/repo/app/src/b.ts']]);
    // Applied by hash: a stash pushed in between would otherwise be the one applied.
    expect(calls[5]).toEqual(['stashApply', WORKTREE.path, STASH.hash]);
    expect(calls.at(-1)).toEqual(['stashDrop', ROOT, STASH.hash]);
    expect(stashes).toEqual([]);
  });

  it('carries nothing and leaves the stash alone when no file is named', async () => {
    const { mover, calls } = createMover();

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login' });

    expect(result).toMatchObject({ changesMoved: false, carried: [] });
    expect(calls.map(([step]) => step)).toEqual(['createWorktree', 'hydrateCheckout', 'waitForWorktreeReady', 'resolveStartDirectory', 'moveSession']);
  });

  it('moves the session into the project folder inside the worktree while changes still go to the worktree root', async () => {
    const { mover, calls } = createMover({ start: { folder: 'ai' } });

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] });

    expect(result).toMatchObject({ directory: `${WORKTREE.path}/ai`, worktree: { path: WORKTREE.path } });
    expect(result).not.toHaveProperty('startDirectoryFallback');
    expect(calls).toContainEqual(['resolveStartDirectory', SOURCE, WORKTREE.path]);
    expect(calls).toContainEqual(['stashApply', WORKTREE.path, STASH.hash]);
    expect(calls).toContainEqual(['moveSession', 'ses_1', `${WORKTREE.path}/ai`]);
  });

  it('names why the session did not start in the project folder', async () => {
    const { mover } = createMover({ start: { folder: '', fallback: 'missing' } });

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login' });

    expect(result).toMatchObject({ startDirectoryFallback: 'missing' });
  });

  it('refuses a carry list that is not file paths before creating anything', async () => {
    const { mover, calls } = createMover();

    for (const carry of ['src/a.ts', [''], [42]]) {
      await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry }))
        .rejects.toMatchObject({ statusCode: 400, message: 'carry is a list of file paths' });
    }
    expect(calls).toEqual([]);
  });

  it('handles changes disappearing after validation, whatever git said about the push', async () => {
    const { mover, calls } = createMover({ changes: false });

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', branchName: 'iuliia/fix-login', startRef: 'develop', carry: ['src/a.ts'] });

    expect(result.changesMoved).toBe(false);
    expect(calls[0]).toEqual(['createWorktree', ROOT, { mode: 'new', name: 'fix-login', branchName: 'iuliia/fix-login', startRef: 'develop' }]);
    expect(calls.map(([step]) => step)).toEqual(['createWorktree', 'hydrateCheckout', 'waitForWorktreeReady', 'resolveStartDirectory', 'stashPush', 'moveSession']);
  });

  it('rejects every unchanged or unresolvable carry path before creating a worktree', async () => {
    const { mover, calls, getPathsWithoutChanges } = createMover({ unchanged: ['clean.ts', 'missing.ts', '../outside.ts'] });
    await expect(mover.move({
      sessionId: 'ses_1', directory: '/repo/app/nested', name: 'fix-login',
      carry: ['changed.ts', 'clean.ts', 'missing.ts', '../outside.ts'],
    })).rejects.toMatchObject({
      statusCode: 400,
      message: 'carry paths have no uncommitted changes or cannot be resolved by git: clean.ts, missing.ts, ../outside.ts',
    });
    expect(getPathsWithoutChanges).toHaveBeenCalledWith('/repo/app/nested', ['changed.ts', 'clean.ts', 'missing.ts', '../outside.ts']);
    expect(calls).toEqual([]);
  });

  it('resolves carry paths against a nested session directory for the root-scoped stash', async () => {
    const { mover, calls } = createMover();
    const result = await mover.move({
      sessionId: 'ses_1', directory: '/repo/app/nested', name: 'fix-login',
      carry: ['file.ts', '../sibling.ts', '/repo/app/absolute.ts'],
    });
    expect(calls).toContainEqual(['stashPush', '/repo/app/nested', [
      '/repo/app/nested/file.ts', '/repo/app/sibling.ts', '/repo/app/absolute.ts',
    ]]);
    expect(result.carried).toEqual(['file.ts', '../sibling.ts', '/repo/app/absolute.ts']);
  });

  it('checks out a branch that already exists, and keeps the worktree when the move fails', async () => {
    const { mover, calls } = createMover({ moveFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'feature', existingBranch: 'feature' }))
      .rejects.toThrow(`session not found. ${KEPT_WORKTREE}`);

    expect(calls[0]).toEqual(['createWorktree', ROOT, { mode: 'existing', name: 'feature', existingBranch: 'feature', setUpstream: true }]);
  });

  it('checks out a remote branch and keeps the worktree when the move fails', async () => {
    const { mover, calls } = createMover({ moveFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'review', existingBranch: 'origin/review' }))
      .rejects.toThrow(`session not found. ${KEPT_WORKTREE}`);

    expect(calls[0]).toEqual(['createWorktree', ROOT, { mode: 'existing', name: 'review', existingBranch: 'origin/review', setUpstream: true }]);
  });

  it('reports the branch it checked out', async () => {
    const { mover } = createMover({ changes: false });

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'feature', existingBranch: 'feature' });

    expect(result.worktree).toEqual({ ...WORKTREE, existingBranch: 'feature' });
  });

  it('refuses an existing branch combined with a new branch or a start ref', async () => {
    const { mover, calls } = createMover();

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'feature', existingBranch: 'feature', startRef: 'main' }))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'feature', existingBranch: 'feature', branchName: 'other' }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(calls).toEqual([]);
  });

  it('keeps the worktree and puts the changes back when they do not apply there', async () => {
    const { mover, calls, stashes } = createMover({ applyFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] })).rejects.toMatchObject({
      statusCode: 409,
      message: `The uncommitted changes do not apply in the new worktree: CONFLICT (content): src/a.ts. ${KEPT_WORKTREE}`,
    });

    expect(calls.filter(([step]) => step === 'moveSession')).toEqual([]);
    expect(calls).toContainEqual(['stashApply', SOURCE, STASH.hash]);
    expect(stashes).toEqual([]);
  });

  it('puts the changes back when the session cannot be moved', async () => {
    const { mover, calls, stashes } = createMover({ moveFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] })).rejects.toMatchObject({
      message: `session not found. ${KEPT_WORKTREE}`,
    });

    expect(calls).toContainEqual(['stashApply', SOURCE, STASH.hash]);
    expect(stashes).toEqual([]);
  });

  it('reports a stash that stays listed after the changes moved', async () => {
    const { mover, stashes } = createMover({ dropFails: true });

    const result = await mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] });

    expect(result).toMatchObject({
      changesMoved: true,
      carried: ['src/a.ts'],
      stashNotDropped: `The changes moved, but their stash ${STASH.hash} (${STASH.message}) could not be dropped: Dropping a stash by hash needs it to be the only stash listed, but several stashes are listed; the stash is still listed.`,
    });
    expect(stashes).toHaveLength(1);
  });

  it('puts the changes back and reports the remaining stash when rollback can apply but not drop it', async () => {
    const { mover, calls, stashes } = createMover({ moveFails: true, dropFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] })).rejects.toMatchObject({
      message: `session not found. ${KEPT_WORKTREE} The uncommitted changes are back in ${SOURCE}, but their stash ${STASH.hash} (${STASH.message}) could not be dropped: Dropping a stash by hash needs it to be the only stash listed, but several stashes are listed; the stash is still listed.`,
    });
    expect(calls).toContainEqual(['stashApply', SOURCE, STASH.hash]);
    expect(stashes).toHaveLength(1);
  });

  it('keeps the stash and names it when the changes cannot be put back either', async () => {
    const { mover, stashes } = createMover({ moveFails: true, restoreFails: true });

    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] })).rejects.toMatchObject({
      statusCode: 500,
      message: `session not found. ${KEPT_WORKTREE} The uncommitted changes are kept in git stash ${STASH.hash} (${STASH.message}); restoring them failed: index locked`,
    });

    expect(stashes).toHaveLength(1);
  });

  it('names the stash message when the stash list cannot be read after the push', async () => {
    let listings = 0;
    const failingMover = createSessionWorktreeMover({
      resolveStartDirectory: vi.fn(async ({ worktreeRoot }) => ({ directory: worktreeRoot, fallback: null })),
      ...Object.fromEntries(['createWorktree', 'waitForWorktreeReady', 'hydrateCheckout', 'stashApply', 'stashDrop', 'moveSession'].map((name) => [name, vi.fn(async () => (name === 'createWorktree' ? WORKTREE : undefined))])),
      bootstrapStore: {},
      getPathsWithoutChanges: vi.fn(async () => []),
      stashPush: vi.fn(async () => ({})),
      listStashes: vi.fn(async () => { listings += 1; if (listings > 1) throw new Error('index.lock exists'); return []; }),
      getBranches: vi.fn(async () => ({ all: ['main'], defaultBranches: {} })),
      resolvePrimaryWorktreeRoot: vi.fn(async () => ({ root: ROOT })),
      warn: vi.fn(),
    });

    await expect(failingMover.move({ sessionId: 'ses_1', directory: SOURCE, name: 'fix-login', carry: ['src/a.ts'] })).rejects.toMatchObject({
      statusCode: 500,
      message: `The stash list could not be read after stashing the uncommitted changes: index.lock exists. If git stash list shows "OpenChamber: session ses_1 moved to worktree fix-login", the changes are there. ${KEPT_WORKTREE}`,
    });
  });

  it('refuses a call without a session, a directory, or a worktree name before creating anything', async () => {
    const { mover, calls } = createMover();

    await expect(mover.move({ directory: SOURCE, name: 'x' })).rejects.toMatchObject({ statusCode: 400, message: 'sessionId is required' });
    await expect(mover.move({ sessionId: 'ses_1', name: 'x' })).rejects.toMatchObject({ statusCode: 400, message: 'The session has no directory to move from' });
    await expect(mover.move({ sessionId: 'ses_1', directory: SOURCE })).rejects.toMatchObject({ statusCode: 400, message: 'worktree is required: a short folder name for the task' });
    expect(calls).toEqual([]);
  });
});

describe('the default start ref', () => {
  const resolveWith = async (branches) => {
    const resolver = createSessionWorktreeMover({
      ...Object.fromEntries(['createWorktree', 'waitForWorktreeReady', 'hydrateCheckout', 'stashPush', 'stashApply', 'stashDrop', 'listStashes', 'resolvePrimaryWorktreeRoot', 'moveSession'].map((name) => [name, vi.fn()])),
      bootstrapStore: {},
      getBranches: vi.fn(async () => branches),
    });
    return resolver.resolveDefaultStartRef(ROOT);
  };

  it('prefers the local copy of the remote default branch, then its remote-tracking ref', async () => {
    await expect(resolveWith({ all: ['main', 'remotes/origin/main'], defaultBranches: { origin: 'main' } })).resolves.toBe('main');
    await expect(resolveWith({ all: ['feature', 'remotes/origin/trunk'], defaultBranches: { origin: 'trunk' } })).resolves.toBe('remotes/origin/trunk');
    await expect(resolveWith({ all: ['feature', 'remotes/upstream/dev'], defaultBranches: { upstream: 'dev' } })).resolves.toBe('remotes/upstream/dev');
  });

  it('falls back to a conventional name, then to HEAD', async () => {
    await expect(resolveWith({ all: ['master', 'feature'], defaultBranches: {} })).resolves.toBe('master');
    await expect(resolveWith({ all: ['feature'], defaultBranches: {} })).resolves.toBe('HEAD');
  });
});

describe('a move with stash drop restrictions', () => {
  const tempDirs = [];
  const originalXdg = process.env.XDG_DATA_HOME;
  const tempDir = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-move-')));
    tempDirs.push(dir);
    return dir;
  };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  afterEach(() => {
    if (originalXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalXdg;
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const createFixture = () => {
    process.env.XDG_DATA_HOME = tempDir();
    const repo = tempDir();
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test User');
    fs.writeFileSync(path.join(repo, 'carried.txt'), 'committed\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Initial commit');
    fs.writeFileSync(path.join(repo, 'carried.txt'), 'the agent edit\n');
    const other = tempDir();
    fs.rmSync(other, { recursive: true, force: true });
    git(repo, 'worktree', 'add', '-q', '-b', 'other-task', other);
    const moveSession = vi.fn();
    const mover = createSessionWorktreeMover({
      createWorktree,
      waitForWorktreeReady: async (directory) => {
        await waitForActiveWorktreeBootstrap(directory);
      },
      resolveStartDirectory: async ({ worktreeRoot }) => ({ directory: worktreeRoot, fallback: null }),
      hydrateCheckout: async () => ({ status: 'not-needed', submodules: [], lfs: [] }),
      bootstrapStore: { read: async () => null, write: async (_directory, state) => state, remove: async () => true },
      stashPush,
      getPathsWithoutChanges,
      stashApply,
      stashDrop,
      listStashes,
      getBranches,
      resolvePrimaryWorktreeRoot,
      moveSession,
      warn: vi.fn(),
    });
    const listed = () => git(repo, 'stash', 'list', '--format=%gs').trim().split('\n').filter(Boolean);
    const pushOther = () => {
      fs.writeFileSync(path.join(other, 'other.txt'), 'other work\n');
      git(other, 'add', 'other.txt');
      git(other, 'stash', 'push', '-q', '-u', '-m', 'other work');
    };
    const move = (carry = ['carried.txt']) => mover.move({ sessionId: 'ses_1', directory: repo, name: 'carry-wt', carry });
    return { repo, other, move, moveSession, listed, pushOther };
  };

  it('moves the changes once and leaves both stashes listed when another stash exists', async () => {
    if (process.platform === 'win32') return;
    const { repo, move, listed, pushOther } = createFixture();
    pushOther();

    const result = await move();

    expect(fs.readFileSync(path.join(result.directory, 'carried.txt'), 'utf8')).toBe('the agent edit\n');
    expect(fs.readFileSync(path.join(repo, 'carried.txt'), 'utf8')).toBe('committed\n');
    expect(listed()).toEqual([
      'On main: OpenChamber: session ses_1 moved to worktree carry-wt',
      'On other-task: other work',
    ]);
    expect(result.stashNotDropped).toMatch(/^The changes moved, but their stash [0-9a-f]{40} \(.*\) could not be dropped: Dropping a stash by hash needs it to be the only stash listed, but several stashes are listed; the stash is still listed\.$/);
    expect(git(repo, 'stash', 'show', '--name-only', 'stash@{0}')).toContain('carried.txt');
    expect(git(repo, 'stash', 'show', '--name-only', 'stash@{1}')).toContain('other.txt');
  }, 30_000);

  it('restores the changes once and keeps both stashes when the move rolls back while another stash exists', async () => {
    if (process.platform === 'win32') return;
    const { repo, move, moveSession, listed, pushOther } = createFixture();
    pushOther();
    moveSession.mockRejectedValue(new Error('session not found'));

    const failure = await move().catch((error) => error);

    expect(failure.message).toContain('The worktree was kept at ');
    expect(failure.message).toMatch(/The uncommitted changes are back in .*, but their stash [0-9a-f]{40} \(.*\) could not be dropped: Dropping a stash by hash needs it to be the only stash listed, but several stashes are listed; the stash is still listed\./);
    expect(fs.readFileSync(path.join(repo, 'carried.txt'), 'utf8')).toBe('the agent edit\n');
    expect(listed()).toEqual([
      'On main: OpenChamber: session ses_1 moved to worktree carry-wt',
      'On other-task: other work',
    ]);
    expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(3);
  }, 30_000);

  it('keeps the original stash when an edit in the source blocks rollback', async () => {
    if (process.platform === 'win32') return;
    const { repo, move, moveSession, listed } = createFixture();
    moveSession.mockImplementation(async () => {
      fs.writeFileSync(path.join(repo, 'carried.txt'), 'new source edit\n');
      throw new Error('session not found');
    });

    await expect(move()).rejects.toThrow(/The uncommitted changes are kept in git stash [0-9a-f]{40} .*; restoring them failed:/);
    expect(fs.readFileSync(path.join(repo, 'carried.txt'), 'utf8')).toBe('new source edit\n');
    expect(listed()).toEqual(['On main: OpenChamber: session ses_1 moved to worktree carry-wt']);
    expect(git(repo, 'show', 'refs/stash:carried.txt')).toBe('the agent edit\n');
  }, 30_000);

  it.each([false, true])('keeps a failed move worktree containing an independent file (ignored: %s)', async (ignored) => {
    if (process.platform === 'win32') return;
    const { repo, move, moveSession } = createFixture();
    let keptDirectory = '';
    moveSession.mockImplementation(async (_sessionId, directory) => {
      keptDirectory = directory;
      if (ignored) {
        const exclude = git(directory, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude').trim();
        fs.appendFileSync(exclude, '\n/local-output.txt\n');
      }
      fs.writeFileSync(path.join(directory, 'local-output.txt'), 'independent work\n');
      throw new Error('session not found');
    });

    const failure = await move([]).catch((error) => error);
    expect(keptDirectory).not.toBe('');
    expect(failure.message).toContain(`The worktree was kept at ${keptDirectory} to preserve any files created there.`);
    expect(fs.readFileSync(path.join(keptDirectory, 'local-output.txt'), 'utf8')).toBe('independent work\n');
    expect(fs.readFileSync(path.join(repo, 'carried.txt'), 'utf8')).toBe('the agent edit\n');
  }, 30_000);

  it('keeps even a currently clean checkout after a failed move', async () => {
    if (process.platform === 'win32') return;
    const { repo, move, moveSession } = createFixture();
    let checkout = '';
    let branch = '';
    moveSession.mockImplementation(async (_sessionId, directory) => {
      checkout = directory;
      branch = git(directory, 'branch', '--show-current').trim();
      throw new Error('session not found');
    });

    const failure = await move([]).catch((error) => error);
    expect(checkout).not.toBe('');
    expect(branch).not.toBe('');
    expect(failure.message).toContain(`The worktree was kept at ${checkout} to preserve any files created there.`);
    expect(git(checkout, 'status', '--porcelain')).toBe('');
    expect(git(checkout, 'branch', '--show-current').trim()).toBe(branch);
  }, 30_000);
});
