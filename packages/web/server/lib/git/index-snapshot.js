import { literalPathspec } from './directory-entry.js';

const UNREADABLE_STAGED_PATH = 'A staged path could not be read. Refresh git status and try again.';

const recordPaths = (output) => output
  .split('\0')
  .filter((record) => record.includes('\t'))
  .map((record) => record.slice(record.indexOf('\t') + 1));

export const hasIndexEntry = async (git, repoPath) =>
  recordPaths(await git.raw(['ls-files', '--stage', '-z', '--', literalPathspec(repoPath)])).includes(repoPath);

export const assertReadableCommittedSide = async (git, committedPath, committedReadError) => {
  const lossy = committedPath.indexOf('\uFFFD');
  const scope = lossy === -1 ? committedPath : committedPath.slice(0, committedPath.lastIndexOf('/', lossy) + 1);
  const committed = await git.raw(['ls-tree', '-r', '-z', '--full-tree', 'HEAD', '--', scope ? literalPathspec(scope) : '.']).catch(async (error) => {
    if ((await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim()) throw error;
    await git.raw(['symbolic-ref', '-q', 'HEAD']);
    return '';
  });
  const committedNames = recordPaths(committed).filter((recordPath) => recordPath === committedPath).length;
  if (committedNames > 1) throw new Error(UNREADABLE_STAGED_PATH);
  if (committedReadError !== undefined && committedNames === 1) throw committedReadError;
};
