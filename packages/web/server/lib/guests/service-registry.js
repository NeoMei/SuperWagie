// Guest service pid registry and boot reaper.
//
// Each spawn writes one per-launch file (`<pid>-<launchId>.json`) into a
// registry directory and removes that exact file once the child exits.
// Cleanup stops only leftovers the registry can prove it started: Unix checks
// the SHA-256 digest of the process token in the live environment before each
// signal and requires a recorded start time, while Windows verifies process
// sequence identity on the live handle.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { z } from 'zod';

import { isRecord } from '../shared/guards.js';
import { orphanSweepSignal, readLinuxProcessIdentity, waitForOrphanSweep } from '../opencode/managed-process-registry.js';
import { captureWindowsLaunch, reapWindowsLaunch, windowsLaunchProofSchema } from '../opencode/windows-process-identity.js';

/** The service's bearer, set by `service.js` in every service environment. */
export const SERVICE_TOKEN_ENV = 'OPENCHAMBER_SERVICE_TOKEN';

const STOP_GRACE_MS = 5_000;
const STOP_POLL_MS = 100;
const PROBE_TIMEOUT_MS = 5_000;

const recordSchema = z.object({
  pid: z.number().int().min(2).max(0x7fffffff),
  ownerPid: z.number().int().min(2).max(0x7fffffff),
  guestId: z.string(),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/),
  execPath: z.string().min(1),
  entry: z.string().min(1),
  startedAt: z.number().optional(),
  launchId: z.uuid().optional(),
  identity: z.string().optional(),
  ownerIdentity: z.string().optional(),
});

/** `{openchamberDataDir}/guest-services`. */
export const guestServiceRegistryDir = (dataDir) => path.join(dataDir, 'guest-services');

const digestToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Builds the registry over injectable OS access. Production uses the default
 * instance exported below; tests pass their own platform, process and
 * child-process helpers instead of mocking node builtins.
 */
export const createGuestServiceRegistry = ({
  fs = fsp,
  execFileAsync = promisify(execFile),
  platform = process.platform,
  signalProcess = (pid, signal) => process.kill(pid, signal),
} = {}) => {
  const isPidAlive = (pid) => {
    if (platform === 'linux' && readLinuxProcessIdentity(pid)?.exited) return false;
    try {
      signalProcess(pid, 0);
      return true;
    } catch (error) {
      return !(isRecord(error) && error.code === 'ESRCH');
    }
  };

  /**
   * Records a service this host just spawned. A failed write turns off crash
   * recovery for that one process, never the spawn.
   */
  const recordGuestService = async (dir, { pid, guestId, token, entry, execPath = process.execPath, child }) => {
    const windowsLaunch = platform === 'win32' ? await captureWindowsLaunch(child, pid, process.pid) : null;
    const record = {
      pid,
      ownerPid: process.pid,
      guestId,
      tokenSha256: digestToken(token),
      execPath,
      entry,
      startedAt: Date.now(),
      launchId: crypto.randomUUID(),
    };
    if (windowsLaunch) {
      record.identity = windowsLaunch.identity;
      record.ownerIdentity = windowsLaunch.ownerIdentity;
    }
    const filePath = path.join(dir, `${pid}-${record.launchId}.json`);
    const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
      await fs.rename(tmp, filePath);
      return filePath;
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      const detail = isRecord(error) ? (error.code ?? error.message) : undefined;
      console.warn(`[guests] could not record guest service pid ${pid} for crash recovery: ${detail ?? error}`);
    }
  };

  /**
   * Drops a service's record once its process has exited.
   * @param {string} filePath
   */
  const releaseGuestService = async (filePath) => {
    await fs.rm(filePath, { force: true }).catch(() => {});
  };

  const readLinuxProcess = async (pid) => {
    try {
      const [environ, stat] = await Promise.all([
        fs.readFile(`/proc/${pid}/environ`, 'utf8'),
        fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      ]);
      // `pid (comm) state ppid ...`; comm may itself hold spaces and parens.
      const [, parentPid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const prefix = `${SERVICE_TOKEN_ENV}=`;
      const token = environ.split('\0').find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? null;
      return { parentPid: Number.parseInt(parentPid, 10), token };
    } catch {
      return null;
    }
  };

  // macOS and the BSDs: `ps -E` appends the environment of a process the
  // caller owns to its command line.
  const readPsProcess = async (pid) => {
    try {
      const { stdout } = await execFileAsync('ps', ['-E', '-ww', '-o', 'ppid=,command=', '-p', String(pid)], {
        encoding: 'utf8',
        timeout: PROBE_TIMEOUT_MS,
      });
      const parent = stdout.match(/^\s*(\d+)\s/);
      if (!parent) return null;
      const token = stdout.match(new RegExp(`(?:^|\\s)${SERVICE_TOKEN_ENV}=(\\S+)`))?.[1] ?? null;
      return { parentPid: Number.parseInt(parent[1], 10), token };
    } catch {
      return null;
    }
  };

  /** @returns {Promise<'gone' | 'owned' | 'orphaned' | 'unknown'>} */
  const inspect = async (record) => {
    if (!isPidAlive(record.pid)) return 'gone';
    const info = platform === 'linux' ? await readLinuxProcess(record.pid) : await readPsProcess(record.pid);
    if (!info) return 'unknown';
    if (!info.token || digestToken(info.token) !== record.tokenSha256) return 'unknown';
    return info.parentPid === record.ownerPid ? 'owned' : 'orphaned';
  };

  // Same sequence as a host stop: SIGTERM, then SIGKILL after the grace period.
  const stopProcess = async (record, signal) => {
    const { pid } = record;
    if (signal?.aborted || await inspect(record) !== 'orphaned' || signal?.aborted) return;
    try {
      signalProcess(pid, 'SIGTERM');
    } catch {
      return;
    }
    for (let waited = 0; waited < STOP_GRACE_MS && !signal?.aborted && isPidAlive(pid); waited += STOP_POLL_MS) {
      await sleep(STOP_POLL_MS);
    }
    if (signal?.aborted || await inspect(record) !== 'orphaned' || signal?.aborted) return;
    try {
      signalProcess(pid, 'SIGKILL');
    } catch {
      // exited in between
    }
    await sleep(STOP_POLL_MS);
  };

  /**
   * Stops every recorded service whose host is gone and prunes the records of
   * processes that no longer exist. Never rejects.
   */
  const reapOrphanedGuestServices = async (dir, { log, signal: cancellation } = {}) => {
    const signal = orphanSweepSignal(cancellation);
    let inspected = 0;
    let reaped = 0;
    const snapshot = () => ({ inspected, reaped });
    const reap = async (name) => {
      const filePath = path.join(dir, name);
      try {
        if (signal.aborted) return false;
        const raw = await fs.readFile(filePath, { encoding: 'utf8', signal });
        if (signal.aborted) return false;
        const parsed = recordSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          await fs.rm(filePath, { force: true });
          return false;
        }
        const record = parsed.data;
        const recordName = `${record.pid}-${record.launchId ?? record.startedAt}.json`;
        if (name !== `${record.pid}.json` && name !== recordName) return false;
        const windowsResult = platform === 'win32'
          ? await reapWindowsLaunch(record.pid, windowsLaunchProofSchema.safeParse(record).data, signal)
          : null;
        const state = windowsResult === null ? await inspect(record) : windowsResult;
        if (signal.aborted || state === 'owned') return false;
        if (state === 'unknown' && (platform !== 'win32' || isPidAlive(record.pid))) {
          if (platform === 'win32' && isPidAlive(record.ownerPid) && !record.ownerIdentity) return false;
          log?.(`[guests] left pid ${record.pid} alone: cannot verify the recorded guest service instance`);
          return false;
        }
        let stopped = state === 'stopped';
        if (state === 'orphaned') {
          if (record.startedAt === undefined || !Number.isSafeInteger(record.startedAt)) return false;
          await stopProcess(record, signal);
          stopped = !isPidAlive(record.pid);
        }
        if (signal.aborted || (!stopped && isPidAlive(record.pid))) return false;
        if (stopped) log?.(`[guests] stopped guest service ${record.guestId} (pid ${record.pid}) left running by a host that exited`);
        if (await fs.readFile(filePath, { encoding: 'utf8', signal }) === raw && !signal.aborted) {
          await fs.rm(filePath, { force: true });
        }
        return stopped;
      } catch (error) {
        if (!signal.aborted && error instanceof SyntaxError) await fs.rm(filePath, { force: true }).catch(() => {});
        return false;
      }
    };
    return waitForOrphanSweep(signal, async () => {
      const entries = await fs.readdir(dir).catch(() => []);
      for (const name of entries) {
        if (signal.aborted) break;
        const writer = name.match(/\.json\.tmp-(\d+)-[0-9a-f]+$/);
        if (writer && !isPidAlive(Number.parseInt(writer[1], 10))) {
          await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
        } else if (name.endsWith('.json')) {
          inspected += 1;
          if (await reap(name)) reaped += 1;
        }
      }
      return snapshot();
    }, snapshot);
  };

  return { recordGuestService, releaseGuestService, reapOrphanedGuestServices };
};

const defaultRegistry = createGuestServiceRegistry();

export const recordGuestService = defaultRegistry.recordGuestService;
export const releaseGuestService = defaultRegistry.releaseGuestService;
export const reapOrphanedGuestServices = defaultRegistry.reapOrphanedGuestServices;
