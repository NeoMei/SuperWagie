import { isRecord, isString } from '../shared/guards.js';

const ENTRY_BUDGET = 100_000;
const LIST_UNTRACKED = ['ls-files', '--others', '--exclude-standard', '--directory', '-z'];

const isPrimitiveString = (value) => isString(value) && value === String(value);

const isMissingPathError = (error) => (
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
);

const parseRevertRestorePaths = (value) => {
  if (!isRecord(value) || !Array.isArray(value.files) || !value.files.every(isPrimitiveString)) {
    return { success: false };
  }
  return { success: true, data: { files: value.files } };
};

const parseRevertedFoldersBody = (value) => {
  const base = parseRevertRestorePaths(value);
  if (!base.success || !isRecord(value) || !Array.isArray(value.turns) || value.turns.length < 1) {
    return { success: false };
  }
  const turns = [];
  for (const turn of value.turns) {
    if (!isRecord(turn) || !Number.isFinite(turn.since) || (turn.until !== null && !Number.isFinite(turn.until))) {
      return { success: false };
    }
    turns.push({ since: turn.since, until: turn.until });
  }
  return { success: true, data: { files: base.data.files, turns } };
};

export const revertRestorePathsSchema = {
  safeParse: parseRevertRestorePaths,
};

export const revertedFoldersBodySchema = {
  safeParse: parseRevertedFoldersBody,
};

const foldersIn = (listing) => listing.split('\0').filter((entry) => entry.endsWith('/')).map((entry) => entry.slice(0, -1));

export const readUntrackedFolders = async (readGit) => {
  const [untracked, ignored] = await Promise.all([readGit(LIST_UNTRACKED), readGit([...LIST_UNTRACKED, '--ignored'])]);
  if (untracked === null || ignored === null) console.warn('[reverted-folders] git could not list untracked folders; only the emptied parents of deleted files are removed');
  return { untracked: foldersIn(untracked ?? ''), ignored: foldersIn(ignored ?? '') };
};

const isStrictlyInside = (candidate, root, path) => {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

const reportsCreationTimes = (stats) => stats.birthtimeMs > 0 && stats.birthtimeMs !== stats.ctimeMs;

const createdWithin = (stats, turns) => turns.some(({ since, until }) => stats.birthtimeMs >= since && stats.birthtimeMs <= until);

const findRepositoryRoot = async (directory, { fsPromises, path }) => {
  let current = directory;
  for (;;) {
    try {
      await fsPromises.lstat(path.join(current, '.git'));
      return current;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
};

export async function checkRevertRestorePaths(directory, files, deps) {
  const { fsPromises, path } = deps;
  const root = await findRepositoryRoot(directory, deps);
  if (!root) throw new Error('Could not resolve the Git worktree for revert');
  const paths = [];
  for (const file of files) {
    const target = path.resolve(root, file);
    if (!isStrictlyInside(target, root, path)) throw new Error('Revert path is outside the Git worktree');
    paths.push(target.split(path.sep).join('/').normalize('NFC').toLowerCase());
    try {
      const parent = path.dirname(target);
      if (await fsPromises.realpath(parent) !== parent) return { collision: file, paths: [] };
      if ((await fsPromises.lstat(target)).isDirectory() && (await fsPromises.readdir(target)).length > 0) return { collision: file, paths: [] };
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
  }
  return { collision: null, paths };
}

const collectEmptyTree = async (folder, turns, deps, bottomUp, budget) => {
  if (--budget.left < 0) return false;
  const stats = await deps.fsPromises.lstat(folder);
  if (!stats.isDirectory() || !createdWithin(stats, turns)) return false;
  for (const entry of await deps.fsPromises.readdir(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !(await collectEmptyTree(deps.path.join(folder, entry.name), turns, deps, bottomUp, budget))) return false;
  }
  bottomUp.push(folder);
  return true;
};

const removeIfMadeWithin = async (folder, turns, deps) => {
  const bottomUp = [];
  try {
    if (await deps.fsPromises.realpath(folder) !== folder) return false;
    if (!(await collectEmptyTree(folder, turns, deps, bottomUp, { left: ENTRY_BUDGET }))) return false;
    for (const target of bottomUp) {
      if (await deps.fsPromises.realpath(target) !== target) return false;
      await deps.fsPromises.rmdir(target);
    }
    return true;
  } catch {
    return false;
  }
};

export async function removeRevertedFolders({ directory, files, turns: reverted }, deps) {
  const { path, fsPromises } = deps;
  const root = await findRepositoryRoot(directory, deps);
  if (!root || !reportsCreationTimes(await fsPromises.lstat(directory))) return [];
  const now = Date.now();
  const turns = reverted.map(({ since, until }) => ({ since, until: until ?? now }));
  const since = Math.min(...turns.map((turn) => turn.since));
  const removed = [];
  const removeEmptyFolders = async (start, within) => {
    let folder = start;
    while (isStrictlyInside(folder, directory, path)) {
      if (!(await removeIfMadeWithin(folder, within, deps))) return;
      removed.push(folder);
      folder = path.dirname(folder);
    }
  };
  const sinceFirstTurn = [{ since, until: Number.POSITIVE_INFINITY }];
  for (const file of files) await removeEmptyFolders(path.dirname(path.resolve(root, file)), sinceFirstTurn);

  const { untracked, ignored } = await deps.listUntrackedFolders(directory);
  for (const relative of [...ignored, ...untracked]) {
    const folder = path.resolve(directory, relative);
    if (!isStrictlyInside(folder, directory, path)) continue;
    if (!(await removeIfMadeWithin(folder, turns, deps))) continue;
    removed.push(folder);
    await removeEmptyFolders(path.dirname(folder), turns);
  }
  return removed;
}
