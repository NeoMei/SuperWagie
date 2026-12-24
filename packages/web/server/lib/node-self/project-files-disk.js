import crypto from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
const sameFile = (left, right) => left.dev === right.dev && left.ino === right.ino;
const missing = (error) => error.code === "ENOENT";
const directoryFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const PROC_SUPER_MAGIC = 40864;
const blocked = (directory, excluded) => excluded.some((root) => {
  const relative = path.relative(root, directory);
  return !relative || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
});

export class ProjectFilePathError extends Error {
}
async function verify(candidate, identity, excluded) {
  const actual = await fs.realpath(candidate).catch(() => null);
  const current = actual === candidate && !blocked(actual, excluded) ? await fs.lstat(actual, { bigint: true }).catch(() => null) : null;
  if (!current || !sameFile(identity, current)) {
    throw new ProjectFilePathError("The file path changed or points to Git metadata");
  }
}
async function unlinkOwned(file, identity) {
  const current = await fs.lstat(file, { bigint: true }).catch(() => null);
  if (current?.isFile() && sameFile(identity, current))
    await fs.unlink(file).catch(() => {
      return;
    });
}
async function openParent(root, relative, create, excluded, operation) {
  const directories = [];
  const proc = process.platform === "linux" ? await fs.statfs("/proc/self/fd").catch(() => null) : null;
  const anchored = proc?.type === PROC_SUPER_MAGIC;
  const segments = relative.split("/");
  const leaf = segments.pop() ?? "";
  let canonical = root;
  let at = root;
  let identity = null;
  try {
    for (const segment of ["", ...segments]) {
      canonical = path.join(canonical, segment);
      const candidate = path.join(at, segment);
      if (segment && create) {
        await fs.mkdir(candidate, { mode: 448 }).catch((error) => {
          if (error.code !== "EEXIST")
            throw error;
        });
      }
      const before = await fs.lstat(candidate, { bigint: true });
      if (!before.isDirectory())
        throw new ProjectFilePathError("The file has a parent that is not a plain directory");
      if (process.platform !== "win32") {
        const handle = await fs.open(candidate, directoryFlags);
        directories.push(handle);
        if (!sameFile(before, await handle.stat({ bigint: true })))
          throw new ProjectFilePathError("The directory changed");
        at = anchored ? `/proc/self/fd/${handle.fd}` : candidate;
      } else {
        at = candidate;
      }
      await verify(canonical, before, excluded);
      identity = before;
    }
    const parentIdentity = identity;
    if (!parentIdentity)
      throw new ProjectFilePathError("The parent directory could not be verified");
    return await operation(path.join(at, leaf), path.join(canonical, leaf), () => verify(canonical, parentIdentity, excluded));
  } finally {
    await Promise.all(directories.map((handle) => handle.close()));
  }
}
export function readProjectFile(root, relative, limit, excluded) {
  return openParent(root, relative, false, excluded, async (target, canonical) => {
    const handle = await fs.open(target, readFlags);
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size > limit || stat.nlink !== 1n)
        return null;
      await verify(canonical, stat, excluded);
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length <= limit) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0)
          break;
        length += bytesRead;
      }
      return length > limit ? null : { content: Buffer.from(buffer.subarray(0, length)), mode: Number(stat.mode) };
    } finally {
      await handle.close();
    }
  }).catch((error) => {
    if (missing(error))
      return null;
    throw error;
  });
}
export function stageProjectFile(root, relative, excluded, content, mode, replace) {
  return openParent(root, relative, true, excluded, async (target, canonical, verifyParent) => {
    const existing = await fs.lstat(target).catch((error) => {
      if (missing(error))
        return null;
      throw error;
    });
    if (existing && !existing.isFile())
      throw new ProjectFilePathError("The destination is not a plain project file");
    if (!replace && existing)
      return "kept";
    const temporary = path.join(path.dirname(target), `.openchamber-${crypto.randomBytes(12).toString("hex")}.tmp`);
    const handle = await fs.open(temporary, "wx", 384);
    let identity = null;
    let published = false;
    try {
      identity = await handle.stat({ bigint: true });
      await handle.writeFile(content);
      await handle.chmod(mode);
      await verifyParent();
      if (replace)
        await fs.rename(temporary, target);
      else {
        const linked = await fs.link(temporary, target).then(() => true, (error) => {
          if (error.code === "EEXIST")
            return false;
          throw error;
        });
        if (!linked) {
          await verifyParent();
          return "kept";
        }
      }
      published = true;
      await verifyParent();
      return "written";
    } catch (error) {
      if (published && identity)
        await unlinkOwned(target, identity);
      throw error;
    } finally {
      await handle.close();
      if (identity)
        await unlinkOwned(temporary, identity);
    }
  });
}
