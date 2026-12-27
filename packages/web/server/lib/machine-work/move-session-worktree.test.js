import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NODE_SESSION_MOVE_WORKTREE_CAPABILITY } from '../node-self/status.js';
import { inspectMoveCheckout, IntakeError, prepareCheckout, restoreMoveCheckout } from './intake.js';
import { createMoveCoordinator } from './move-coordinator.js';
import { createMovedSessions } from './moved-sessions.js';
import { digestMoveData, signMoveEnvelope, verifyMoveEnvelope } from './move-security.js';
import { createRelayIdentityRuntime } from '../relay/identity.js';
import { createRelayKeyStore } from '../relay/key-store.js';

const tempDirs = [];

const makeTempDir = async (prefix) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
};

const makeRelayIdentity = (dataDir) => createRelayIdentityRuntime({
  crypto,
  relayKeyStore: createRelayKeyStore({
    fsPromises: fs,
    path,
    dataDir,
    readSettingsFromDiskMigrated: async () => ({}),
    readSettingsStrict: async () => ({}),
    writeSettingsToDisk: async () => undefined,
  }),
}).getRelayIdentity();

const gitSync = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const setupRepoPair = async () => {
  const root = await makeTempDir('sw-move-wt-');
  const remote = path.join(root, 'origin.git');
  const target = path.join(root, 'target');
  await fs.mkdir(remote, { recursive: true });
  gitSync(remote, ['init', '--bare', '-b', 'main']);

  const seed = path.join(root, 'seed');
  await fs.mkdir(seed, { recursive: true });
  gitSync(seed, ['init', '-b', 'main']);
  gitSync(seed, ['config', 'user.email', 'test@example.com']);
  gitSync(seed, ['config', 'user.name', 'Test']);
  await fs.writeFile(path.join(seed, 'README.md'), 'hello\n');
  gitSync(seed, ['add', 'README.md']);
  gitSync(seed, ['commit', '-m', 'init']);
  const firstCommit = gitSync(seed, ['rev-parse', 'HEAD']);
  gitSync(seed, ['remote', 'add', 'origin', remote]);
  gitSync(seed, ['push', '-u', 'origin', 'main']);

  gitSync(root, ['clone', remote, target]);
  gitSync(target, ['config', 'user.email', 'test@example.com']);
  gitSync(target, ['config', 'user.name', 'Test']);

  await fs.writeFile(path.join(seed, 'README.md'), 'hello world\n');
  gitSync(seed, ['add', 'README.md']);
  gitSync(seed, ['commit', '-m', 'second']);
  const secondCommit = gitSync(seed, ['rev-parse', 'HEAD']);
  gitSync(seed, ['push', 'origin', 'main']);

  return { root, remote, seed, target, firstCommit, secondCommit };
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('move-session worktree intake & coordinator', () => {
  it('inspects dirty holder checkouts, diverged branches, and branch-name clashes', async () => {
    const { target, firstCommit, secondCommit } = await setupRepoPair();
    await fs.writeFile(path.join(target, 'dirty.txt'), 'local change\n');

    const dirtyHolder = await inspectMoveCheckout(target, 'main', secondCommit);
    expect(dirtyHolder.holder?.dirty).toBe(true);
    expect(dirtyHolder.holder?.headMatchesCommit).toBe(false);
    expect(dirtyHolder.holder?.diverged).toBe(false);

    // Create a conflicting branch hierarchy feat/login/sub vs feat/login
    gitSync(target, ['branch', 'feat/login/sub', firstCommit]);
    const clash = await inspectMoveCheckout(target, 'feat/login', firstCommit);
    expect(clash.holder).toBeNull();
    expect(clash.branchClash).toBe(true);
  });

  it('creates a derived worktree when destination is worktree even while main checkout is dirty, and rolls back cleanly', async () => {
    const { target, secondCommit } = await setupRepoPair();
    await fs.writeFile(path.join(target, 'README.md'), 'unrelated dirty work\n');

    let savedRollback;
    const prepared = await prepareCheckout(
      {
        directory: target,
        branch: 'main',
        commit: secondCommit,
        patch: null,
        untracked: [{ path: 'carried.txt', content: Buffer.from('carried\n').toString('base64') }],
        destination: 'worktree',
      },
      (rollback) => { savedRollback = rollback; },
    );

    expect(path.resolve(prepared.directory)).not.toBe(path.resolve(target));
    expect(await fs.readFile(path.join(prepared.directory, 'carried.txt'), 'utf8')).toBe('carried\n');
    expect(await fs.readFile(path.join(target, 'README.md'), 'utf8')).toBe('unrelated dirty work\n');
    expect(savedRollback?.kind).toBe('worktree');
    expect(savedRollback?.createdBranch).toMatch(/^main-moved-/);

    await restoreMoveCheckout(savedRollback);
    const branches = gitSync(target, ['branch', '--list', savedRollback.createdBranch]);
    expect(branches).toBe('');
  });

  it('coordinator refuses worktree moves to older targets without capability and refuses dirty existing checkouts early', async () => {
    const dir = await makeTempDir('sw-move-coord-');
    await fs.mkdir(path.join(dir, 'hub'), { recursive: true });
    await fs.mkdir(path.join(dir, 'remote'), { recursive: true });
    const hubIdentity = await makeRelayIdentity(path.join(dir, 'hub'));
    const remoteIdentity = await makeRelayIdentity(path.join(dir, 'remote'));
    const journal = createMovedSessions(path.join(dir, 'journal'));
    const commit = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    let targetCaps = [];
    let holderState = { directory: '/remote/repo', dirty: true, headMatchesCommit: false, diverged: false };

    const handlePeer = (identity, peerServerId, wire) => {
      const req = verifyMoveEnvelope(wire, peerServerId, identity.serverId, 'request');
      let answer;
      if (req.action === 'plan') {
        answer = { identity: 'github.com/acme/repo', branch: 'main', commit, onRemote: true, uncommitted: false, newFiles: [] };
      } else if (req.action === 'projects') {
        answer = [{ directory: '/remote/repo', name: 'repo', identity: 'github.com/acme/repo' }];
      } else if (req.action === 'plan-target') {
        answer = [{ directory: '/remote/repo', name: 'repo', identity: 'github.com/acme/repo', holder: holderState, branchDiverged: false, branchClash: false }];
      } else {
        throw new Error(`unexpected action ${req.action}`);
      }
      return signMoveEnvelope(identity, peerServerId, digestMoveData(req), answer);
    };

    const coordinator = createMoveCoordinator({
      journal,
      getRelayIdentity: async () => hubIdentity,
      nodeServerId: async () => remoteIdentity.serverId,
      targetCapabilities: async () => targetCaps,
      prepareMachineFileSeal: async () => { throw new Error('should not reach seal'); },
      openMachineFilePayload: async () => { throw new Error('should not reach open'); },
      local: async (wire) => handlePeer(hubIdentity, hubIdentity.serverId, wire),
      requestNode: async (_nodeId, req) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: [Buffer.from(JSON.stringify(handlePeer(remoteIdentity, hubIdentity.serverId, JSON.parse(req.body.toString('utf8')))))],
      }),
    });

    try {
      const olderPlan = await coordinator.plan({ id: null, name: 'Local' }, { id: '0123456789ab', name: 'Workshop' }, 'ses_00000000test');
      expect(olderPlan.worktreeSupported).toBe(false);
      await expect(
        coordinator.move({ id: null, name: 'Local' }, { id: '0123456789ab', name: 'Workshop' }, 'ses_00000000test', '/remote/repo', false, 'worktree'),
      ).rejects.toMatchObject({
        code: 'needs_update',
        message: 'Update SuperWagie on Workshop to move a session into a new worktree',
      });

      targetCaps = [NODE_SESSION_MOVE_WORKTREE_CAPABILITY];
      const newerPlan = await coordinator.plan({ id: null, name: 'Local' }, { id: '0123456789ab', name: 'Workshop' }, 'ses_00000000test');
      expect(newerPlan.worktreeSupported).toBe(true);
      await expect(
        coordinator.move({ id: null, name: 'Local' }, { id: '0123456789ab', name: 'Workshop' }, 'ses_00000000test', '/remote/repo', false, 'existing'),
      ).rejects.toBeInstanceOf(IntakeError);
    } finally {
      coordinator.close();
    }
  });
});
