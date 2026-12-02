import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseManifestJson } from '@openchamber/sdk/schemas';
import { requestedGuestCapabilities } from '@openchamber/sdk';

import { inspectGuestPackage, invalidateGuestCatalog, listInstalledGuests } from './catalog.js';
import { enterpriseBlockedCapabilities } from './enterprise.js';
import { cloneGitRepository, prepareGuestGitNetwork, runGit, runGitNetwork } from './clone.js';
import { unwrapGuestRoot } from './extract-zip.js';
import { guestCopiesDir, isCopiedGuestRoot } from './persist.js';
import { stopGuestService } from './service.js';

/** A remote check runs at most this often per guest unless the user forces it. */
export const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20_000;
/** A scratch repository this old whose process is gone belongs to a check that died. */
const STALE_GIT_TEMP_MS = 60 * 60 * 1000;
const SCRATCH_PREFIX = 'openchamber-update-check-';
const SCRATCH_NAME = /^openchamber-update-check-([1-9]\d*)-[A-Za-z0-9]{6}$/;
const scratchToRetry = new Set();

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * @param {string} value
 * @returns {{ core: number[], pre: string[] | null } | null}
 */
const parseSemver = (value) => {
  const match = SEMVER.exec(value.trim());
  if (!match) {
    return null;
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : null,
  };
};

const compareIdentifier = (a, b) => {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    return Math.sign(Number(a) - Number(b));
  }
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Semver order: `-1` when `a < b`, `1` when `a > b`, `0` when equal. A
 * prerelease sorts below its release (`1.1.0-beta.1 < 1.1.0`). Build metadata
 * is ignored. Either side not being semver is `null`.
 */
export const compareSemver = (a, b) => {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) {
    return null;
  }
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) {
      return left.core[index] < right.core[index] ? -1 : 1;
    }
  }
  if (!left.pre && !right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const length = Math.min(left.pre.length, right.pre.length);
  for (let index = 0; index < length; index += 1) {
    const order = compareIdentifier(left.pre[index], right.pre[index]);
    if (order !== 0) {
      return order;
    }
  }
  return Math.sign(left.pre.length - right.pre.length);
};

/** @type {Map<string, ReturnType<typeof checkGuestUpdate>>} keyed by the installed copy's folder */
const inFlightChecks = new Map();

/**
 * Ask the installed clone's remote for its current `package.json` and compare
 * the version with what is on disk. The fetch runs in a throwaway bare
 * repository, so nothing is written into the installed copy. Every failure is
 * `{ available: false, error }`; nothing throws to the route.
 *
 * Checks for the same installed copy never overlap: a caller that arrives
 * while one is running gets that check's result.
 *
 * @param {{ guest: { version?: string, packageRoot: string }, origin: { url: string, ref?: string, gitIdentityId?: string }, gitBinary?: string, timeoutMs?: number, lookup?: Parameters<typeof import('./clone.js').publicAddressesOf>[1] }} input
 * @returns {Promise<{ available: true, version: string, requested: string[] } | { available: false, version?: string, error?: string }>}
 */
export const checkGuestUpdate = (input) => {
  const key = input.guest.packageRoot;
  const running = inFlightChecks.get(key);
  if (running) {
    return running;
  }
  const check = runGuestUpdateCheck(input).finally(() => inFlightChecks.delete(key));
  inFlightChecks.set(key, check);
  return check;
};

/**
 * Remove a check's scratch repository. A removal that fails is retried by the
 * next check: a folder left in the temp directory is the only thing a check
 * can leave behind.
 */
const removeScratch = async (scratch) => {
  try {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    scratchToRetry.delete(scratch);
  } catch {
    if (!scratchToRetry.has(scratch)) console.warn(`[guests] Could not remove ${path.basename(scratch)}`);
    scratchToRetry.add(scratch);
  }
};

/**
 * Scratch folders record the pid of the process that made them. One whose
 * process is gone and that is an hour old belongs to a check that died before
 * it could clean up. A folder without a pid comes from an older format and is
 * left alone, because nothing here can tell who owns it.
 */
const removeAbandonedScratch = async () => {
  await Promise.all([...scratchToRetry].map(removeScratch));
  const tmp = os.tmpdir();
  const uid = process.getuid?.();
  for (const name of await fs.readdir(tmp).catch(() => [])) {
    const owner = SCRATCH_NAME.exec(name)?.[1];
    if (!owner) continue;
    try {
      process.kill(Number(owner), 0);
      continue;
    } catch (error) {
      if (error?.code !== 'ESRCH') continue;
    }
    const dir = path.join(tmp, name);
    const stat = await fs.lstat(dir).catch(() => null);
    if (stat?.isDirectory() && (uid === undefined || stat.uid === uid) && Date.now() - stat.mtimeMs >= STALE_GIT_TEMP_MS) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
};

const MANIFEST_ENTRY = /^\d+ blob ([0-9a-f]+)\tpackage\.json$/;

/**
 * Read the remote's `package.json` without touching the installed copy.
 *
 * The check fetches into a throwaway bare repository: one shallow commit with
 * `--filter=blob:none`, so the tree's files stay on the remote, and then only
 * the manifest blob. The installed clone's `.git` receives no pack, which is
 * what let repeated checks grow an install for as long as the app ran.
 *
 * @returns {Promise<{ ok: true, text: string } | { ok: false, error: 'fetch-failed' | 'invalid-manifest' }>}
 */
const readRemoteManifest = async (origin, { gitBinary, lookup, timeoutMs }) => {
  await removeAbandonedScratch();
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), `${SCRATCH_PREFIX}${process.pid}-`)).catch(() => null);
  if (!scratch) {
    return { ok: false, error: 'fetch-failed' };
  }
  const repo = ['--git-dir', scratch];
  const remoteName = `update-${crypto.randomUUID()}`;
  const local = { gitBinary, cwd: scratch, timeoutMs };
  const remoteGit = async (args, capture = false) => {
    // The fetch is a network operation like the clone: no redirects, and the
    // connection pinned to the addresses the public hostname resolves to now.
    const network = await prepareGuestGitNetwork(origin.url, { gitIdentityId: origin.gitIdentityId, lookup }).catch(() => null);
    if (!network) return null;
    return runGitNetwork([...network.args, '-c', 'protocol.version=2', ...repo, ...args], { ...local, capture, env: network.env });
  };
  try {
    const created = await runGit([...repo, 'init', '--quiet', '--bare', '--template='], local);
    if (!created.ok || !(await runGit([...repo, 'remote', 'add', '--', remoteName, origin.url], local)).ok) {
      return { ok: false, error: 'fetch-failed' };
    }
    const fetched = await remoteGit(['fetch', '--quiet', '--no-tags', '--depth', '1', '--filter=blob:none', '--', remoteName, origin.ref ?? 'HEAD']);
    if (!fetched?.ok) {
      return { ok: false, error: 'fetch-failed' };
    }
    const entry = await runGit([...repo, 'ls-tree', 'FETCH_HEAD', '--', 'package.json'], { ...local, capture: true });
    const blob = entry.ok ? MANIFEST_ENTRY.exec(entry.stdout.trim())?.[1] : undefined;
    if (!blob) {
      return { ok: false, error: 'invalid-manifest' };
    }
    const shown = await remoteGit(['cat-file', 'blob', blob], true);
    return shown?.ok ? { ok: true, text: shown.stdout } : { ok: false, error: 'fetch-failed' };
  } finally {
    await removeScratch(scratch);
  }
};

const runGuestUpdateCheck = async ({ guest, origin, gitBinary, timeoutMs = CHECK_TIMEOUT_MS, lookup }) => {
  if (!origin?.url) {
    return { available: false, error: 'not-git' };
  }
  if (!guest.version) {
    return { available: false, error: 'invalid-manifest' };
  }
  const remote = await readRemoteManifest(origin, { gitBinary, lookup, timeoutMs });
  if (!remote.ok) {
    return { available: false, error: remote.error };
  }
  const parsed = parseManifestJson(remote.text);
  if (!parsed.ok || !parsed.version) {
    return { available: false, error: 'invalid-manifest' };
  }
  const order = compareSemver(guest.version, parsed.version);
  if (order === null) {
    return { available: false, error: 'invalid-manifest' };
  }
  if (order >= 0) {
    return { available: false, version: parsed.version };
  }
  return {
    available: true,
    version: parsed.version,
    requested: requestedGuestCapabilities(parsed.manifest.contributes),
  };
};

/**
 * Check results per store file, then per guest id. This is memory only and
 * separate from the catalog cache, so a store write (enable, approve) does
 * not throw away an hour-old answer from the network.
 * @type {Map<string, Map<string, { checkedAt: number, result: Awaited<ReturnType<typeof checkGuestUpdate>> }>>}
 */
const updateCache = new Map();

const cacheFor = (persistPath) => {
  let byGuest = updateCache.get(persistPath);
  if (!byGuest) {
    byGuest = new Map();
    updateCache.set(persistPath, byGuest);
  }
  return byGuest;
};

export const clearGuestUpdateCache = (persistPath, guestId) => {
  if (!persistPath) {
    updateCache.clear();
    return;
  }
  if (guestId === undefined) {
    updateCache.delete(persistPath);
    return;
  }
  updateCache.get(persistPath)?.delete(guestId);
};

/** The cached `{ version }` for a guest with a pending update, else `null`. */
export const getCachedGuestUpdate = (persistPath, guestId) => {
  const entry = updateCache.get(persistPath)?.get(guestId);
  return entry?.result.available ? { version: entry.result.version } : null;
};

/** The catalog row plus `update` when the last check found a newer version. */
export const withGuestUpdate = (guest, persistPath) => {
  const update = getCachedGuestUpdate(persistPath, guest.id);
  return update ? { ...guest, update } : guest;
};

/**
 * Check every git install. A guest checked within `UPDATE_CHECK_TTL_MS`
 * answers from the cache unless `force`. Checks run in parallel; one guest's
 * failure never hides another's update.
 *
 * @returns {Promise<Record<string, { version: string }>>} guests with an update
 */
export const checkAllGuestUpdates = async ({ persistPath, force = false, gitBinary, now = Date.now() }) => {
  const guests = await listInstalledGuests({ persistPath });
  const byGuest = cacheFor(persistPath);
  await Promise.all(guests.map(async (guest) => {
    if (guest.source !== 'git' || !guest.gitOrigin) {
      byGuest.delete(guest.id);
      return;
    }
    const cached = byGuest.get(guest.id);
    if (!force && cached && now - cached.checkedAt < UPDATE_CHECK_TTL_MS) {
      return;
    }
    const result = await checkGuestUpdate({ guest, origin: guest.gitOrigin, gitBinary });
    // A failed fetch says nothing about the remote: keep whatever answer was
    // cached and ask again next time instead of waiting out the TTL.
    if (result.error !== 'fetch-failed') {
      byGuest.set(guest.id, { checkedAt: now, result });
    }
  }));
  /** @type {Record<string, { version: string }>} */
  const updates = {};
  for (const guest of guests) {
    const update = getCachedGuestUpdate(persistPath, guest.id);
    if (update) {
      updates[guest.id] = update;
    }
  }
  return updates;
};

const removeDir = async (dir) => {
  await fs.rm(dir, { recursive: true, force: true });
};

const exists = async (target) => {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
};

/**
 * Replace the installed git copy with a fresh clone of its origin.
 *
 * The new clone lands in a sibling temp dir and is inspected exactly like an
 * install (manifest, built scripts, engines). Only then is the live folder
 * swapped: current → `.old-<id>`, temp → final, then `.old-<id>` is deleted.
 * A failure before the swap removes the temp dir and leaves the install as
 * it was. A failed second rename moves the old folder back. Grants, tokens,
 * settings, and the paused flag are keyed by guest id, so they survive
 * unchanged; the catalog row for the id is re-read from disk.
 *
 * @returns {Promise<{ ok: true, id: string } | { ok: false, code: string, required?: string }>}
 */
export const updateGuest = async ({ guest, origin, persistPath, openchamberVersion, gitBinary, lookup }) => {
  if (guest.source !== 'git' || !origin?.url || !isCopiedGuestRoot(guest.packageRoot, persistPath)) {
    return { ok: false, code: 'not-git' };
  }
  const copies = guestCopiesDir(persistPath);
  await fs.mkdir(copies, { recursive: true });
  const staging = path.join(copies, `.tmp-${guest.id}-${crypto.randomBytes(6).toString('hex')}`);
  let packageRoot;
  try {
    const cloned = await cloneGitRepository(origin.url, staging, { gitBinary, ref: origin.ref, gitIdentityId: origin.gitIdentityId, lookup });
    if (!cloned.ok) {
      await removeDir(staging);
      return cloned;
    }
    packageRoot = await unwrapGuestRoot(staging);
    const inspected = await inspectGuestPackage(packageRoot, { openchamberVersion });
    if (!inspected.ok) {
      await removeDir(staging);
      return inspected;
    }
    // A repo that now declares a different panel id is not an update of this
    // extension; installing it would orphan grants and tokens under the old id.
    if (inspected.guest.id !== guest.id) {
      await removeDir(staging);
      return { ok: false, code: 'invalid-manifest' };
    }
    // A version that starts asking for what enterprise mode refuses from this
    // repository stays uninstalled; the current one keeps working.
    if (enterpriseBlockedCapabilities(inspected.guest, { source: 'git', gitUrl: origin.url }).length > 0) {
      await removeDir(staging);
      return { ok: false, code: 'enterprise-mode' };
    }
  } catch {
    await removeDir(staging);
    return { ok: false, code: 'clone-failed' };
  }

  // The service (if running) holds files from the old copy; on Windows that
  // blocks the rename. It restarts on the next call from the new code.
  await stopGuestService(guest.id);

  const dest = guest.packageRoot;
  const old = path.join(copies, `.old-${guest.id}`);
  try {
    await removeDir(old);
    await fs.rename(dest, old);
  } catch {
    await removeDir(staging);
    return { ok: false, code: 'swap-failed' };
  }
  try {
    await fs.rename(packageRoot, dest);
  } catch {
    // Put the previous copy back so the user keeps a working extension.
    try {
      if (!await exists(dest)) {
        await fs.rename(old, dest);
      }
    } catch {
      // Nothing more can be done; the next catalog read omits this guest and
      // the user can reinstall from the same URL.
    }
    await removeDir(staging);
    invalidateGuestCatalog(persistPath);
    return { ok: false, code: 'swap-failed' };
  }
  await removeDir(old);
  if (packageRoot !== staging) {
    await removeDir(staging);
  }
  invalidateGuestCatalog(persistPath);
  clearGuestUpdateCache(persistPath, guest.id);
  return { ok: true, id: guest.id };
};
