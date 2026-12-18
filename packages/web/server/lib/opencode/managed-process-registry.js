// Managed OpenCode process registry + orphan reaper.
//
// Each managed launch writes a per-launch record (`<pid>-<launchId>.json`)
// scoped to its registry directory. Cleanup stops only leftovers the registry
// can prove it started: Linux verifies boot ID + `/proc/<pid>/stat` start time
// before each signal, Windows verifies process sequence identity on the live
// handle, and macOS without a native probe relies on per-launch stdin leases
// and never guesses at unverifiable PIDs.

import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import { isRecord, isString } from '../shared/guards.js';
import { captureWindowsLaunch, reapWindowsLaunch, windowsLaunchProofSchema } from './windows-process-identity.js';

const defaultExecFileAsync = promisify(execFile);

const resolveRegistryDir = () => {
  const override = process.env.OPENCHAMBER_MANAGED_PROCESS_REGISTRY;
  if (isString(override) && override.trim()) return override.trim();
  return path.join(os.homedir(), '.config', 'openchamber', 'managed-opencode');
};

export const readLinuxProcessIdentity = (pid) => {
  try {
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    return start ? { id: `${boot}:${start}`, exited: fields[0] === 'Z' || fields[0] === 'X' } : null;
  } catch {
    return null;
  }
};

const matchesBirth = (birth, identity) => Boolean(birth) && !birth.exited && birth.id === identity;

const isProcessPid = (value) => Number.isInteger(value) && value > 1 && value <= 0x7fffffff;
const isStoredEntry = (value) => isRecord(value) && isProcessPid(value.pid);
const launchIdSchema = z.uuid();

const launchRecordName = (entry) => {
  const suffix = launchIdSchema.safeParse(entry.launchId).data ?? Date.parse(String(entry.startedAt));
  return `${entry.pid}-${suffix}.json`;
};

const isPidAlive = (pid) => {
  if (!isProcessPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(isRecord(error) && error.code === 'ESRCH');
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const orphanSweepSignal = (signal) => {
  const budget = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, budget]) : budget;
};

export async function waitForOrphanSweep(signal, run, snapshot) {
  if (signal.aborted) return snapshot();
  let onAbort = () => {};
  const interrupted = new Promise((resolve) => {
    onAbort = () => resolve(snapshot());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([run(), interrupted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

const commandIdentifiesOurServer = (command, entry) => {
  if (!isString(command)) return false;
  const lower = command.toLowerCase();
  if (!lower.includes('opencode') || !lower.includes('serve')) return false;
  if (Number.isInteger(entry.port) && !command.includes(String(entry.port))) return false;
  return true;
};

export const createManagedProcessRegistry = ({ directory, fs = fsp, execFileAsync = defaultExecFileAsync } = {}) => {
  const resolveDir = () => path.resolve(directory ?? resolveRegistryDir());
  const entryFilePath = (dir, pid) => path.join(dir, `${pid}.json`);
  const recordFilePath = (dir, entry) => path.join(dir, launchRecordName(entry));
  const registered = new Map();

  const writeEntryFile = async (dir, entry, signal) => {
    const filePath = recordFilePath(dir, entry);
    const tmp = `${filePath}.tmp-${process.pid}`;
    try {
      signal?.throwIfAborted();
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(entry, null, 2), signal ? { signal } : undefined);
      signal?.throwIfAborted();
      await fs.rename(tmp, filePath);
      return true;
    } catch {
      await fs.rm(tmp, { force: true }).catch(() => {});
      return false;
    }
  };

  const readAllEntries = async (dir, signal) => {
    let names = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names.filter((value) => value.endsWith('.json'))) {
      if (signal?.aborted) break;
      const filePath = path.join(dir, name);
      try {
        const raw = await fs.readFile(filePath, signal ? { encoding: 'utf8', signal } : 'utf8');
        if (signal?.aborted) break;
        const entry = JSON.parse(raw);
        if (isStoredEntry(entry)) {
          if (entry.scope === dir && (filePath === entryFilePath(dir, entry.pid) || filePath === recordFilePath(dir, entry))) {
            out.push({ entry, filePath, raw });
          }
        } else {
          await fs.rm(filePath, { force: true });
        }
      } catch (error) {
        if (error instanceof SyntaxError) await fs.rm(filePath, { force: true }).catch(() => {});
      }
    }
    return out;
  };

  const readBirth = async (pid) => (process.platform === 'linux' ? readLinuxProcessIdentity(pid) : null);

  const registerManagedProcess = async ({ child, pid = child?.pid, ownerPid, port, binary, runtime, darwinLease, darwinDirect } = {}) => {
    if (!isProcessPid(pid) || (child && child.pid !== pid)) return;
    const dir = resolveDir();
    const owner = isProcessPid(ownerPid) ? ownerPid : process.pid;
    const windowsLaunch = process.platform === 'win32' ? await captureWindowsLaunch(child, pid, owner) : null;
    const birth = await readBirth(pid);
    const identity = birth && !birth.exited && (!child || (child.exitCode === null && child.signalCode === null)) ? birth.id : null;
    const entry = {
      pid,
      scope: dir,
      ownerPid: owner,
      port: Number.isInteger(port) ? port : null,
      binary: isString(binary) ? binary : null,
      runtime: isString(runtime) ? runtime : 'web',
      startedAt: new Date().toISOString(),
      launchId: randomUUID(),
      identity,
    };
    if (darwinLease === true) entry.darwinLease = true;
    if (darwinDirect === true) entry.darwinDirect = true;
    if (windowsLaunch) {
      entry.identity = windowsLaunch.identity;
      entry.ownerIdentity = windowsLaunch.ownerIdentity;
    }
    if (await writeEntryFile(dir, entry)) registered.set(child ?? pid, recordFilePath(dir, entry));
  };

  const removeEntryFile = async (filePath) => {
    try {
      await fs.rm(filePath, { force: true });
    } catch {
      void 0;
    }
  };

  const unregisterManagedProcess = async (pid, child) => {
    if (!isProcessPid(pid)) return;
    const key = child ?? pid;
    const filePath = registered.get(key);
    if (!filePath) return;
    registered.delete(key);
    return removeEntryFile(filePath);
  };

  const readUnixProcInfo = async (pid) => {
    try {
      const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'ppid=,pgid=,command='], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      const line = (stdout || '').trim();
      if (!line) return null;
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) return null;
      return { ppid: Number(match[1]), pgid: Number(match[2]), command: match[3] };
    } catch {
      return null;
    }
  };

  const killOrphan = async (pid, isAlive, groupLeader = true) => {
    const signalTree = async (signal) => {
      if (!await isAlive()) return false;
      if (groupLeader) {
        try {
          process.kill(-pid, signal);
        } catch {
          void 0;
        }
        if (!await isAlive()) return true;
      }
      try {
        process.kill(pid, signal);
      } catch {
        void 0;
      }
      return true;
    };

    if (!await signalTree('SIGTERM')) return false;
    for (let waited = 0; waited < 1500 && await isAlive(); waited += 150) {
      await sleep(150);
    }
    if (await isAlive()) {
      await signalTree('SIGKILL');
      await sleep(300);
    }
    return true;
  };

  const processEntry = async (entry, { log, signal, dir }) => {
    if (!isPidAlive(entry.pid)) return false;

    const ownerGone = isProcessPid(entry.ownerPid) && !isPidAlive(entry.ownerPid);

    if (process.platform === 'darwin' && entry.darwinLease === true && ownerGone) {
      while (!signal?.aborted && isPidAlive(entry.pid)) await sleep(100);
      return false;
    }

    if (process.platform === 'win32') {
      const result = await reapWindowsLaunch(entry.pid, windowsLaunchProofSchema.safeParse(entry).data, signal);
      if (result === 'stopped') {
        log?.(`[lifecycle] reaped orphaned OpenCode pid ${entry.pid}`);
        return true;
      }
      if (result === 'unknown' && ownerGone && !signal?.aborted) {
        log?.(`[lifecycle] left pid ${entry.pid} alone: cannot verify the recorded OpenCode process instance`);
      }
      return false;
    }
    if (process.platform !== 'linux') {
      if (ownerGone) {
        log?.(`[lifecycle] left pid ${entry.pid} alone: cannot verify the recorded OpenCode process instance${Number.isInteger(entry.port) ? ` on port ${entry.port}` : ''}`);
      }
      return false;
    }

    const { identity } = entry;
    if (!isString(identity)) return false;
    const startedByUs = async () => !signal?.aborted && matchesBirth(await readBirth(entry.pid), identity) && !signal?.aborted;
    if (!await startedByUs()) return false;

    const info = await readUnixProcInfo(entry.pid);
    if (!info || !commandIdentifiesOurServer(info.command, entry)) return false;

    const orphaned = info.ppid === 1 || ownerGone;
    if (!orphaned) return false;

    if (!await killOrphan(entry.pid, startedByUs, info.pgid === entry.pid)) return false;
    if (isPidAlive(entry.pid)) {
      const birth = await readBirth(entry.pid);
      if (!birth || matchesBirth(birth, identity)) return false;
    }
    log?.(`[lifecycle] reaped orphaned OpenCode pid ${entry.pid} (owner ${entry.ownerPid}, registry ${dir}, reaper ${process.pid})`);
    return true;
  };

  const reapOrphanedProcesses = async (options = {}) => {
    const { log } = options;
    const dir = resolveDir();
    const signal = orphanSweepSignal(options.signal);
    let inspected = 0;
    let reaped = 0;
    const snapshot = () => ({ inspected, reaped });
    return waitForOrphanSweep(signal, async () => {
      const records = await readAllEntries(dir, signal);
      for (const { entry, filePath, raw } of records) {
        if (signal.aborted) break;
        inspected += 1;
        let drop = false;
        try {
          const wasReaped = await processEntry(entry, { log, signal, dir });
          if (signal.aborted) break;
          if (wasReaped) reaped += 1;
          const unverifiedDarwinCleanup = process.platform === 'darwin'
            && (entry.darwinLease === true || entry.darwinDirect === true);
          drop = !unverifiedDarwinCleanup && (wasReaped || !isPidAlive(entry.pid));
        } catch (error) {
          log?.(`[lifecycle] reap check failed for pid ${entry.pid}: ${(isRecord(error) ? error.message : undefined) ?? error}`);
        }
        if (drop) {
          try {
            if (await fs.readFile(filePath, { encoding: 'utf8', signal }) === raw && !signal.aborted) {
              await fs.rm(filePath, { force: true });
            }
          } catch {
            void 0;
          }
        }
      }
      return snapshot();
    }, snapshot);
  };

  return { registerManagedProcess, unregisterManagedProcess, reapOrphanedProcesses };
};

const defaultRegistry = createManagedProcessRegistry();

export const registerManagedProcess = defaultRegistry.registerManagedProcess;
export const unregisterManagedProcess = defaultRegistry.unregisterManagedProcess;
export const reapOrphanedProcesses = defaultRegistry.reapOrphanedProcesses;
