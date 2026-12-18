// Atomic settings publication that preserves symbolic links by resolving the
// link target first (including chained and dangling symlinks) so temporary
// files live in the target's directory and renames replace the target file
// rather than replacing the symbolic link.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_SYMLINK_DEPTH = 40;
const hasErrorCode = (error) => error != null && Object(error) === error;

const nextSymlinkPath = async (current, target, realpath) => {
  if (path.isAbsolute(target)) return target;
  const directory = path.dirname(current);
  let physicalDirectory = directory;
  try {
    physicalDirectory = await realpath(directory);
  } catch (error) {
    if (!hasErrorCode(error) || error.code !== 'ENOENT') {
      throw error;
    }
  }
  return path.resolve(physicalDirectory, target);
};

const resolveDanglingSymlinkTarget = async (filePath, lstat, realpath, readlink) => {
  let current = filePath;
  for (let depth = 0; depth < MAX_SYMLINK_DEPTH; depth += 1) {
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') {
        return current;
      }
      throw error;
    }
    if (!stat.isSymbolicLink()) {
      return current;
    }
    current = await nextSymlinkPath(current, await readlink(current), realpath);
  }

  throw Object.assign(new Error(`Too many levels of symbolic links: ${filePath}`), { code: 'ELOOP' });
};

export const resolvePublishTarget = async (filePath, fsPromises) => {
  if (!fsPromises.lstat || !fsPromises.realpath || !fsPromises.readlink) {
    return filePath;
  }

  let linkStat;
  try {
    linkStat = await fsPromises.lstat(filePath);
  } catch (error) {
    if (hasErrorCode(error) && error.code === 'ENOENT') {
      return filePath;
    }
    throw error;
  }

  if (!linkStat.isSymbolicLink()) {
    return filePath;
  }

  try {
    return await fsPromises.realpath(filePath);
  } catch (error) {
    if (!hasErrorCode(error) || error.code !== 'ENOENT') {
      throw error;
    }
  }

  return resolveDanglingSymlinkTarget(filePath, fsPromises.lstat, fsPromises.realpath, fsPromises.readlink);
};

export const publishSettingsFile = async (filePath, text, {
  fsPromises = fs,
  replaceFile = fsPromises.rename,
  beforeReplace,
  afterReplace,
} = {}) => {
  const targetPath = await resolvePublishTarget(filePath, fsPromises);
  const directory = path.dirname(targetPath);
  // Tighten only a directory this write created (mkdir's mode is umasked):
  // an existing one keeps the permissions and ACLs an administrator gave it.
  const created = await fsPromises.mkdir(directory, { recursive: true, mode: 0o700 });
  if (created && process.platform !== 'win32') await fsPromises.chmod(directory, 0o700);
  const temporary = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  try {
    await fsPromises.writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 });
    const handle = await fsPromises.open(temporary, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (process.platform !== 'win32') await fsPromises.chmod(temporary, 0o600);
    if (beforeReplace) await beforeReplace();
    await replaceFile(temporary, targetPath);
    afterReplace?.();
    if (process.platform !== 'win32') await fsPromises.chmod(targetPath, 0o600);
  } catch (error) {
    await fsPromises.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
};
