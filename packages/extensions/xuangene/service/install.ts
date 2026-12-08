// The machine-level install lock: two backends under one OS user can both
// decide to run the installer. `wx` is the atomic claim; the owner token makes
// release safe (the process that lost the lock must not delete the one that
// took over).
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

export class InstallError extends Error {
  code: string;
  /** A second fact the code cannot carry; the panel translates it. */
  note?: string;
  constructor(code: string, message: string, note?: string) {
    super(message);
    this.code = code;
    this.note = note;
  }
}

const LOCK_STALE_MS = 10 * 60_000;

/** Signal 0 asks "does this pid exist"; EPERM means it exists but is not ours. */
const ownerAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // SAFETY: NodeJS errno errors carry `code`.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const lockHolder = async (lock: string): Promise<number | null> => {
  const text = await fsp.readFile(lock, 'utf8').catch(() => null);
  const pid = Number((text ?? '').split(':')[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

/**
 * A machine-level lock keyed on the install target.
 *
 * A lock whose owner pid is gone is abandoned and is taken over immediately: a
 * service crash must not block the next install for the full stale window. Only
 * an unreadable owner (older format) falls back to the mtime window, and a live
 * owner keeps the lock however old the file is.
 */
export const acquireInstallLock = async (
  target: string,
  options: { now?: () => number; staleMs?: number } = {},
): Promise<() => Promise<void>> => {
  const lock = `${target}.lock`;
  const now = options.now ?? Date.now;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const owner = `${process.pid}:${randomUUID()}`;
  await fsp.mkdir(path.dirname(lock), { recursive: true });
  const busy = (): InstallError => new InstallError('busy', 'another install is already running on this machine');
  const take = async (): Promise<boolean> => {
    const handle = await fsp.open(lock, 'wx').catch(() => null);
    if (!handle) return false;
    try {
      await handle.writeFile(owner);
    } finally {
      await handle.close();
    }
    return true;
  };
  if (!await take()) {
    const held = await fsp.stat(lock).catch(() => null);
    if (!held) {
      // Released between the open and the stat; the next claim decides.
      if (!await take()) throw busy();
    } else {
      const holder = await lockHolder(lock);
      if (holder !== null && ownerAlive(holder)) throw busy();
      if (holder === null && now() - held.mtimeMs < staleMs) throw busy();
      // Takeover itself is an unconditional rm + re-take: two processes that
      // both judge the same lock dead can both claim it. The owner token
      // protects the release side only, not this window.
      await fsp.rm(lock, { force: true });
      if (!await take()) throw busy();
    }
  }
  return async () => {
    const current = await fsp.readFile(lock, 'utf8').catch(() => null);
    if (current !== owner) return;
    await fsp.rm(lock, { force: true }).catch(() => {});
  };
};
