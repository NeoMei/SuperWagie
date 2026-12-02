import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { findInstalledGuest, listInstalledGuests } from './catalog.js';
import { isGitRef, parseGitInstallUrl } from './clone.js';
import { installGuestFromGitSource } from './install.js';
import { readExtensionStore } from './persist.js';
import {
  UPDATE_CHECK_TTL_MS,
  checkAllGuestUpdates,
  checkGuestUpdate,
  clearGuestUpdateCache,
  compareSemver,
  getCachedGuestUpdate,
  updateGuest,
} from './updates.js';

const git = (cwd, args) => {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  }
  return result.stdout;
};

const manifest = (id, version, extra = {}) => JSON.stringify({
  name: `@openchamber/${id}`,
  version,
  openchamber: {
    apiVersion: 1,
    contributes: {
      panel: { id, name: id, icon: 'window', entry: 'panel/index.html' },
      ...extra,
    },
  },
});

const writeGuest = async (root, id, version, extra) => {
  await fs.mkdir(path.join(root, 'panel'), { recursive: true });
  await fs.writeFile(path.join(root, 'panel', 'index.html'), '<html></html>');
  await fs.writeFile(path.join(root, 'package.json'), manifest(id, version, extra));
};

const commit = (cwd, message) => {
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message]);
};

/**
 * A working repo plus a bare "remote" the install clones from, the way a
 * hosted repository behaves: the bare repo has no working tree and gets new
 * commits pushed to it.
 */
const setupRemote = async (dir, id, version = '1.0.0') => {
  const work = path.join(dir, 'work');
  const bare = path.join(dir, 'remote.git');
  await writeGuest(work, id, version);
  git(work, ['init', '-q', '--template=', '-b', 'main']);
  commit(work, 'init');
  // The bare repo's HEAD must name the branch that gets pushed; without -b
  // it follows the machine's init.defaultBranch (master on CI), and a clone
  // of a bare repo whose HEAD points at a missing branch checks out nothing.
  git(dir, ['init', '-q', '--bare', '--template=', '-b', 'main', bare]);
  git(work, ['remote', 'add', 'origin', bare]);
  git(work, ['push', '-q', 'origin', 'main']);
  return { work, bare };
};

const pushVersion = async (work, id, version, extra) => {
  await fs.writeFile(path.join(work, 'package.json'), manifest(id, version, extra));
  commit(work, `v${version}`);
  git(work, ['push', '-q', 'origin', 'HEAD']);
};

const installFrom = async (bare, persistPath, ref) => {
  const installed = await installGuestFromGitSource(bare, persistPath, { openchamberVersion: '1.30.0', ref });
  if (!installed.ok) {
    throw new Error(`install failed: ${installed.code}`);
  }
  return installed.guest;
};

const loadGuest = async (id, persistPath) => {
  const guest = await findInstalledGuest(id, persistPath);
  if (!guest) {
    throw new Error(`guest ${id} missing`);
  }
  return guest;
};

describe('compareSemver', () => {
  test('orders releases and puts prereleases below their release', () => {
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.0.0', '1.0.1')).toBe(-1);
    expect(compareSemver('1.10.0', '1.9.0')).toBe(1);
    expect(compareSemver('2.0.0', '1.99.99')).toBe(1);
    expect(compareSemver('1.1.0-beta.1', '1.1.0')).toBe(-1);
    expect(compareSemver('1.1.0', '1.1.0-rc.1')).toBe(1);
    expect(compareSemver('1.1.0-alpha', '1.1.0-beta')).toBe(-1);
    expect(compareSemver('1.1.0-beta.2', '1.1.0-beta.10')).toBe(-1);
    expect(compareSemver('1.1.0-beta', '1.1.0-beta.1')).toBe(-1);
    expect(compareSemver('1.0.0+build.1', '1.0.0')).toBe(0);
    expect(compareSemver('v1.0.0', '1.0.0')).toBeNull();
    expect(compareSemver('1.0', '1.0.0')).toBeNull();
  });
});

describe('parseGitInstallUrl', () => {
  test('splits a #ref and refuses unusable refs', () => {
    expect(parseGitInstallUrl('https://github.com/acme/panel.git')).toEqual({ url: 'https://github.com/acme/panel.git' });
    expect(parseGitInstallUrl('https://github.com/acme/panel.git#v1.2.0')).toEqual({
      url: 'https://github.com/acme/panel.git',
      ref: 'v1.2.0',
    });
    expect(parseGitInstallUrl('https://github.com/acme/panel#release/2.x')).toEqual({
      url: 'https://github.com/acme/panel',
      ref: 'release/2.x',
    });
    expect(parseGitInstallUrl('https://github.com/acme/panel.git#')).toBeNull();
    expect(parseGitInstallUrl('https://github.com/acme/panel.git#--upload-pack=evil')).toBeNull();
    expect(parseGitInstallUrl('https://github.com/acme/panel.git#a..b')).toBeNull();
    expect(parseGitInstallUrl('https://localhost/panel.git#main')).toBeNull();
    expect(parseGitInstallUrl('http://github.com/acme/panel.git#main')).toBeNull();
    expect(isGitRef('main')).toBe(true);
    expect(isGitRef('-x')).toBe(false);
    expect(isGitRef('feature/')).toBe(false);
    expect(isGitRef('a//b')).toBe(false);
  });
});

describe('checkGuestUpdate', () => {
  test('reports a newer remote version and stays quiet on the same one', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-hello');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-hello', persistPath);
    expect(guest.gitOrigin).toEqual({ url: bare });
    expect((await readExtensionStore(persistPath)).gitOrigins).toEqual({ [guest.packageRoot]: { url: bare } });

    const same = await checkGuestUpdate({ guest, origin: guest.gitOrigin });
    expect(same).toEqual({ available: false, version: '1.0.0' });

    await pushVersion(work, 'upd-hello', '1.1.0', { capabilities: ['prompt'], filesystem: ['~/notes/**'] });
    const newer = await checkGuestUpdate({ guest, origin: guest.gitOrigin });
    expect(newer).toEqual({ available: true, version: '1.1.0', requested: ['prompt', 'filesystem'] });

    await pushVersion(work, 'upd-hello', '1.0.1');
    const older = await checkGuestUpdate({ guest: { ...guest, version: '1.2.0' }, origin: guest.gitOrigin });
    expect(older).toEqual({ available: false, version: '1.0.1' });

    await pushVersion(work, 'upd-hello', '2.0.0-beta.1');
    const pre = await checkGuestUpdate({ guest, origin: guest.gitOrigin });
    expect(pre).toEqual({ available: true, version: '2.0.0-beta.1', requested: [] });

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('follows a pinned tag and never throws on a broken remote', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-tag');
    git(work, ['tag', 'stable']);
    git(work, ['push', '-q', 'origin', 'stable']);
    await installFrom(bare, persistPath, 'stable');
    const guest = await loadGuest('upd-tag', persistPath);
    expect(guest.gitOrigin).toEqual({ url: bare, ref: 'stable' });

    // main moves ahead; the tag does not.
    await pushVersion(work, 'upd-tag', '1.5.0');
    expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: false, version: '1.0.0' });

    git(work, ['tag', '-f', 'stable']);
    git(work, ['push', '-q', '-f', 'origin', 'stable']);
    expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: true, version: '1.5.0', requested: [] });

    await fs.rm(bare, { recursive: true, force: true });
    expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: false, error: 'fetch-failed' });
    expect(await checkGuestUpdate({ guest, origin: undefined })).toEqual({ available: false, error: 'not-git' });
    expect(await checkGuestUpdate({ guest, origin: { url: bare }, gitBinary: '/nonexistent/git' })).toEqual({ available: false, error: 'fetch-failed' });

    await fs.rm(dir, { recursive: true, force: true });
  });
});

// A git that logs each fetch and takes a moment over it, so two checks can overlap.
const slowFetchGit = async (dir) => {
  const calls = path.join(dir, 'fetch-calls');
  const gitBinary = path.join(dir, 'slow-git');
  await fs.writeFile(gitBinary, `#!/bin/sh
case "$*" in *fetch*) echo fetch >> '${calls}'; sleep 0.3;; esac
exec git "$@"
`, { mode: 0o755 });
  return { gitBinary, calls };
};

describe.skipIf(process.platform === 'win32')('checkGuestUpdate overlap', () => {
  test('overlapping checks of one install share a single fetch', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-overlap');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-overlap', persistPath);
    await pushVersion(work, 'upd-overlap', '1.1.0');
    const { gitBinary, calls } = await slowFetchGit(dir);

    const results = await Promise.all([
      checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary }),
      checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary }),
    ]);

    expect(results).toEqual([
      { available: true, version: '1.1.0', requested: [] },
      { available: true, version: '1.1.0', requested: [] },
    ]);
    expect((await fs.readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(1);
    // Once settled, the next check fetches again.
    await checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary });
    expect((await fs.readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(2);

    await fs.rm(dir, { recursive: true, force: true });
  });

});

/**
 * A git whose remote sends at about 300 KB/s, the way a large repository
 * behaves on a slow line: anything beyond a few small objects outlasts a
 * short check timeout. Every command passes through, so the check can use
 * any repository it likes.
 */
const throttledGit = async (dir) => {
  const gitConfig = path.join(dir, 'global-config');
  await fs.writeFile(gitConfig, `[remote "origin"]\n  url = "${path.join(dir, 'wrong-origin')}"\n`);
  const uploadPack = path.join(dir, 'slow-upload-pack');
  await fs.writeFile(uploadPack, `#!/bin/sh
git upload-pack "$@" | perl -e '$|=1; while (sysread(STDIN, $b, 16384)) { syswrite(STDOUT, $b); select(undef, undef, undef, 0.05) }'
`, { mode: 0o755 });
  const gitBinary = path.join(dir, 'throttled-git');
  await fs.writeFile(gitBinary, `#!/bin/sh
export GIT_CONFIG_GLOBAL='${gitConfig}'
for arg in "$@"; do
  case "$arg" in update-*) exec git -c "remote.$arg.uploadpack=${uploadPack}" "$@";; esac
done
exec git "$@"
`, { mode: 0o755 });
  return gitBinary;
};

// Past fetch.unpackLimit (100 objects) git keeps what it receives as a pack,
// as it does for any real extension, instead of loose objects.
const pushLargeVersion = async (work, id, version) => {
  await fs.mkdir(path.join(work, 'assets'), { recursive: true });
  await Promise.all(Array.from({ length: 150 }, (_, index) => fs.writeFile(path.join(work, 'assets', `${index}.txt`), `${version} ${index}`)));
  await fs.writeFile(path.join(work, 'large.bin'), crypto.randomBytes(30 * 1024 * 1024));
  await pushVersion(work, id, version);
};

const packFiles = async (guest) => (await fs.readdir(path.join(guest.packageRoot, '.git', 'objects', 'pack'))).sort();

const packKib = (guest) => Number(/size-pack: (\d+)/.exec(git(guest.packageRoot, ['count-objects', '-v']))?.[1]);

/** Points os.tmpdir() at a folder of the test's own, so leftovers there are visible. */
const withTmpdir = async (dir, run) => {
  const tmp = path.join(dir, 'tmp');
  await fs.mkdir(tmp);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    await run(tmp);
  } finally {
    if (previous === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previous;
    }
  }
};

describe.skipIf(process.platform === 'win32')('checkGuestUpdate disk use', () => {
  test('a check the timeout ends leaves no partial download anywhere', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-killed');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-killed', persistPath);
    // A plain git server: no partial fetch, so the whole new tip has to come down.
    await pushLargeVersion(work, 'upd-killed', '1.1.0');
    const gitBinary = await throttledGit(dir);
    const before = await packFiles(guest);

    await withTmpdir(dir, async (tmp) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary, timeoutMs: 1_500 })).toEqual({ available: false, error: 'fetch-failed' });
      }
      expect(await fs.readdir(tmp)).toEqual([]);
    });
    expect(await packFiles(guest)).toEqual(before);

    await fs.rm(dir, { recursive: true, force: true });
  }, 30_000);

  test('reads the version without the tree, and repeated checks do not grow the install', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-partial');
    git(bare, ['config', 'uploadpack.allowFilter', 'true']);
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-partial', persistPath);
    const gitBinary = await throttledGit(dir);
    const before = await packFiles(guest);
    const kibBefore = packKib(guest);

    await withTmpdir(dir, async (tmp) => {
      for (const version of ['1.1.0', '1.2.0', '1.3.0']) {
        await pushLargeVersion(work, 'upd-partial', version);
        // 30 MB at this rate takes over a minute: only a check that skips it answers in time.
        expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary, timeoutMs: 10_000 })).toEqual({ available: true, version, requested: [] });
      }
      expect(await fs.readdir(tmp)).toEqual([]);
    });
    expect(await packFiles(guest)).toEqual(before);
    expect(packKib(guest)).toBe(kibBefore);

    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  test('answers a missing temp folder and a package.json folder instead of throwing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-odd');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-odd', persistPath);

    await withTmpdir(dir, async (tmp) => {
      // A scratch folder an earlier run could not remove goes once it is old.
      // Something else that only shares the prefix stays.
      const departed = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
      expect(departed.status).toBe(0);
      const abandoned = path.join(tmp, `openchamber-update-check-${departed.pid}-Ab12Cd`);
      const active = path.join(tmp, `openchamber-update-check-${process.pid}-Xy34Zz`);
      const legacy = path.join(tmp, 'openchamber-update-check-Ab12Cd');
      const unrelated = path.join(tmp, 'openchamber-update-check-notes.txt');
      await fs.mkdir(abandoned);
      await fs.mkdir(active);
      await fs.mkdir(legacy);
      await fs.writeFile(unrelated, 'mine');
      const longAgo = new Date(Date.now() - 2 * UPDATE_CHECK_TTL_MS);
      for (const entry of [abandoned, active, legacy, unrelated]) {
        await fs.utimes(entry, longAgo, longAgo);
      }
      expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: false, version: '1.0.0' });
      expect((await fs.readdir(tmp)).sort()).toEqual([active, legacy, unrelated].map((entry) => path.basename(entry)).sort());

      await fs.rm(tmp, { recursive: true, force: true });
      expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: false, error: 'fetch-failed' });
      await fs.mkdir(tmp);
    });

    git(work, ['rm', '-q', 'package.json']);
    await fs.mkdir(path.join(work, 'package.json'));
    await fs.writeFile(path.join(work, 'package.json', 'index.json'), '{}');
    commit(work, 'package.json is a folder');
    git(work, ['push', '-q', 'origin', 'HEAD']);
    expect(await checkGuestUpdate({ guest, origin: guest.gitOrigin })).toEqual({ available: false, error: 'invalid-manifest' });

    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('checkAllGuestUpdates', () => {
  test('does not cache a failed fetch, so the next check retries', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-retry');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-retry', persistPath);
    await pushVersion(work, 'upd-retry', '1.1.0');
    const start = Date.now();

    // The remote is unreachable for a moment.
    const away = `${bare}.away`;
    await fs.rename(bare, away);
    expect(await checkAllGuestUpdates({ persistPath, now: start })).toEqual({});
    await fs.rename(away, bare);
    // Inside the TTL, and not forced: the failure was not remembered.
    expect(await checkAllGuestUpdates({ persistPath, now: start + 1 })).toEqual({ 'upd-retry': { version: '1.1.0' } });

    // A failed forced check keeps the answer already cached.
    await fs.rename(bare, away);
    expect(await checkAllGuestUpdates({ persistPath, force: true, now: start + 2 })).toEqual({ 'upd-retry': { version: '1.1.0' } });
    await fs.rename(away, bare);

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('caches per guest for an hour unless forced and feeds the catalog row', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-cache');
    await installFrom(bare, persistPath);
    const start = Date.now();

    expect(await checkAllGuestUpdates({ persistPath, now: start })).toEqual({});
    await pushVersion(work, 'upd-cache', '1.1.0');
    // Inside the hour: the stale answer stands.
    expect(await checkAllGuestUpdates({ persistPath, now: start + UPDATE_CHECK_TTL_MS - 1 })).toEqual({});
    expect(getCachedGuestUpdate(persistPath, 'upd-cache')).toBeNull();
    // Forced: the network is asked again.
    expect(await checkAllGuestUpdates({ persistPath, force: true, now: start + 1 })).toEqual({ 'upd-cache': { version: '1.1.0' } });
    expect(getCachedGuestUpdate(persistPath, 'upd-cache')).toEqual({ version: '1.1.0' });
    // After the hour: refreshed on its own.
    await pushVersion(work, 'upd-cache', '1.2.0');
    expect(await checkAllGuestUpdates({ persistPath, now: start + 1 + UPDATE_CHECK_TTL_MS })).toEqual({ 'upd-cache': { version: '1.2.0' } });

    clearGuestUpdateCache(persistPath, 'upd-cache');
    expect(getCachedGuestUpdate(persistPath, 'upd-cache')).toBeNull();

    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('updateGuest', () => {
  test('swaps in the new clone and keeps grants, then reports a new version', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-swap');
    await installFrom(bare, persistPath);
    const before = await loadGuest('upd-swap', persistPath);
    const store = await readExtensionStore(persistPath);
    await fs.writeFile(persistPath, `${JSON.stringify({
      paths: store.paths,
      sources: store.sources,
       gitOrigins: store.gitOrigins,
       storageIds: store.storageIds,
      capabilityGrants: { 'upd-swap': ['prompt'] },
      disabledGuests: { 'upd-swap': true },
    })}\n`);

    await pushVersion(work, 'upd-swap', '1.1.0', { capabilities: ['prompt', 'sessions'] });
    await checkAllGuestUpdates({ persistPath, force: true });
    expect(getCachedGuestUpdate(persistPath, 'upd-swap')).toEqual({ version: '1.1.0' });

    const updated = await updateGuest({ guest: before, origin: before.gitOrigin, persistPath, openchamberVersion: '1.30.0' });
    expect(updated).toEqual({ ok: true, id: 'upd-swap' });

    const after = await loadGuest('upd-swap', persistPath);
    expect(after.version).toBe('1.1.0');
    expect(after.packageRoot).toBe(before.packageRoot);
    expect(after.gitOrigin).toEqual({ url: bare });
    expect(after.capabilityGrants).toEqual(['prompt']);
    expect(after.enabled).toBe(false);
    expect(after.capabilities).toEqual(['prompt', 'sessions']);
    expect(getCachedGuestUpdate(persistPath, 'upd-swap')).toBeNull();
    const leftovers = (await fs.readdir(path.dirname(before.packageRoot))).filter((name) => name.startsWith('.'));
    expect(leftovers).toEqual([]);
    expect((await readExtensionStore(persistPath)).paths).toEqual([before.packageRoot]);
    expect((await readExtensionStore(persistPath)).storageIds['upd-swap']).toBe(store.storageIds['upd-swap']);

    await fs.rm(dir, { recursive: true, force: true });
  });

  test('a failure before the swap leaves the install untouched', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-upd-'));
    const persistPath = path.join(dir, 'data', 'extensions.json');
    const { work, bare } = await setupRemote(dir, 'upd-keep');
    await installFrom(bare, persistPath);
    const guest = await loadGuest('upd-keep', persistPath);
    const copiesDir = path.dirname(guest.packageRoot);
    const noLeftovers = async () => {
      const names = (await fs.readdir(copiesDir)).filter((name) => name.startsWith('.'));
      expect(names).toEqual([]);
    };

    // Remote now needs a host this build does not have.
    await fs.writeFile(path.join(work, 'package.json'), JSON.stringify({
      name: '@openchamber/upd-keep',
      version: '1.1.0',
      openchamber: {
        apiVersion: 1,
        engines: { openchamber: '>=9.9.9' },
        contributes: { panel: { id: 'upd-keep', name: 'Keep', icon: 'window', entry: 'panel/index.html' } },
      },
    }));
    commit(work, 'needs newer host');
    git(work, ['push', '-q', 'origin', 'HEAD']);
    expect(await updateGuest({ guest, origin: guest.gitOrigin, persistPath, openchamberVersion: '1.30.0' })).toEqual({
      ok: false,
      code: 'host-too-old',
      required: '9.9.9',
    });
    await noLeftovers();
    expect((await loadGuest('upd-keep', persistPath)).version).toBe('1.0.0');

    // Remote now ships an unbuilt panel.
    await fs.writeFile(path.join(work, 'package.json'), manifest('upd-keep', '1.2.0'));
    await fs.writeFile(path.join(work, 'panel', 'index.html'), '<script src="./main.js"></script>');
    commit(work, 'unbuilt');
    git(work, ['push', '-q', 'origin', 'HEAD']);
    expect(await updateGuest({ guest, origin: guest.gitOrigin, persistPath, openchamberVersion: '1.30.0' })).toEqual({
      ok: false,
      code: 'missing-build',
    });
    await noLeftovers();

    // Remote renamed the panel: not an update of this extension.
    await fs.writeFile(path.join(work, 'package.json'), manifest('other-id', '1.3.0'));
    await fs.writeFile(path.join(work, 'panel', 'index.html'), '<html></html>');
    commit(work, 'renamed');
    git(work, ['push', '-q', 'origin', 'HEAD']);
    expect(await updateGuest({ guest, origin: guest.gitOrigin, persistPath, openchamberVersion: '1.30.0' })).toEqual({
      ok: false,
      code: 'invalid-manifest',
    });
    await noLeftovers();

    // Remote is gone.
    await fs.rm(bare, { recursive: true, force: true });
    expect(await updateGuest({ guest, origin: guest.gitOrigin, persistPath, openchamberVersion: '1.30.0' })).toEqual({
      ok: false,
      code: 'clone-failed',
    });
    await noLeftovers();

    // Folder installs never update.
    expect(await updateGuest({ guest: { ...guest, source: 'path' }, origin: guest.gitOrigin, persistPath })).toEqual({
      ok: false,
      code: 'not-git',
    });

    const still = await loadGuest('upd-keep', persistPath);
    expect(still.version).toBe('1.0.0');
    expect(still.packageRoot).toBe(guest.packageRoot);
    expect(await fs.readFile(path.join(guest.packageRoot, 'panel', 'index.html'), 'utf8')).toBe('<html></html>');
    expect((await listInstalledGuests({ persistPath })).map((entry) => entry.id)).toEqual(['upd-keep']);

    await fs.rm(dir, { recursive: true, force: true });
  });
});
