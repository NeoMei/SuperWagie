import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDirectoryReachability, isDirectoryPath } from './index.js';
import { parseProbeAnswer, startProbeProcess } from './probe-process.js';

const failure = (code) => Object.assign(new Error(code), { code });
const disposers = [];
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });

const create = (options) => {
  const reachability = createDirectoryReachability({ platform: 'linux', answerDeadlineMs: 400, ...options });
  disposers.push(reachability.dispose);
  return reachability;
};

const hangingDisk = (isDead) => {
  const waiting = new Set();
  const answer = (target) => (isDead(target) ? new Promise((resolve) => { waiting.add(resolve); }) : Promise.resolve(null));
  return { waiting, answer };
};

const processOver = (disk) => {
  const state = { starts: 0, stops: 0 };
  return {
    state,
    startProcess: () => {
      state.starts += 1;
      return { touch: disk.answer, stop: () => { state.stops += 1; } };
    },
  };
};

describe('directory reachability', () => {
  it('accepts nonempty primitive paths without trimming filenames', () => {
    for (const invalid of [null, undefined, '', 1, [], Object('project')]) {
      expect(isDirectoryPath(invalid)).toBe(false);
    }
    expect(isDirectoryPath(' ')).toBe(true);
  });

  it('requires a request ID and an explicit success or error code in a probe reply', () => {
    for (const code of [null, 'ENOENT', 'ESTALE']) {
      expect(parseProbeAnswer(JSON.stringify({ id: 1, code }))).toEqual({ id: 1, code });
    }
    for (const line of ['{', 'null', '[]', '{"id":1}', '{"id":"1","code":null}', '{"id":0,"code":null}', '{"id":0.5,"code":null}', '{"id":9007199254740992,"code":null}', '{"id":1,"code":0}']) {
      expect(parseProbeAnswer(line)).toBeNull();
    }
  });

  it('treats failures without a string error code as unreachable', async () => {
    for (const error of [null, 'ENOENT', {}, { code: null }, { code: ['ENOENT'] }, { code: Promise.resolve(null) }]) {
      const reachability = create({ touch: async () => { throw error; } });
      expect(await reachability.check('/')).toBe('unreachable');
    }
  });

  it('confirms a regular file is reachable after opendir reports ENOTDIR', async () => {
    expect(await create({}).check(import.meta.filename)).toBe('available');
  });

  it('tells an existing, a deleted and an unanswering folder apart', async () => {
    const outcomes = { '/here': null, '/locked': 'EACCES', '/gone': 'ENOENT', '/nas': 'UNKNOWN', '/stale': 'ESTALE' };
    const reachability = create({ touch: async (target) => { if (outcomes[target]) throw failure(outcomes[target]); } });
    const answers = await Promise.all(Object.keys(outcomes).map(reachability.check));
    expect(answers).toEqual(['available', 'available', 'missing', 'unreachable', 'unreachable']);
  });

  it('keeps answering for a live folder while many dead ones hang', async () => {
    const disk = hangingDisk((target) => target.startsWith('/nas'));
    const helper = processOver(disk);
    const reachability = create({ touch: disk.answer, startProcess: helper.startProcess });
    const dead = Array.from({ length: 20 }, (_, index) => reachability.check(`/nas/project-${index}`));
    expect(await reachability.check('/home/project')).toBe('available');
    expect(new Set(await Promise.all(dead))).toEqual(new Set(['unreachable']));
    expect(helper.state.starts).toBe(1);
  });

  it('answers at once for a folder already known to hang, and for everything below it', async () => {
    const disk = hangingDisk((target) => target.startsWith('/nas'));
    const reachability = create({ touch: disk.answer, startProcess: processOver(disk).startProcess });
    await reachability.check('/nas/project');
    const hangingBefore = disk.waiting.size;
    const startedAt = performance.now();
    expect(await reachability.check('/nas/project/src/file.ts')).toBe('unreachable');
    expect(performance.now() - startedAt).toBeLessThan(300);
    expect(disk.waiting.size - hangingBefore).toBeLessThanOrEqual(1);
  });

  it('recovers when the path answers again', async () => {
    let dead = true;
    const disk = hangingDisk((target) => dead && target.startsWith('/nas'));
    const reachability = create({ touch: disk.answer, startProcess: processOver(disk).startProcess });
    expect(await reachability.check('/nas/project')).toBe('unreachable');
    dead = false;
    for (const resolve of disk.waiting) resolve(null);
    await expect.poll(() => reachability.check('/nas/project')).toBe('available');
  });

  it('asks again after an error answer has aged', async () => {
    let code = 'UNKNOWN';
    let time = 0;
    const reachability = create({ touch: async () => { if (code) throw failure(code); }, now: () => time });
    expect(await reachability.check('/nas')).toBe('unreachable');
    code = null;
    expect(await reachability.check('/nas')).toBe('unreachable');
    time = 6000;
    expect(await reachability.check('/nas')).toBe('available');
  });

  it('does not call a folder deleted while its whole drive or volume is absent', async () => {
    const missing = async () => { throw failure('ENOENT'); };
    expect(await create({ platform: 'darwin', touch: missing }).check('/Volumes/NAS/project')).toBe('unreachable');
    expect(await create({ platform: 'darwin', touch: missing }).check('/Users/me/project')).toBe('missing');
  });

  it.each(['Z:\\', '\\\\server\\share\\'])('checks the disk root before dropping a missing Windows folder on %s', async (root) => {
    const project = root + 'project';
    for (const mounted of [true, false]) {
      const reachability = create({ platform: 'win32', touch: async (target) => {
        if (!(mounted && target === root)) throw failure('ENOENT');
      } });
      expect(await reachability.check(project)).toBe(mounted ? 'missing' : 'unreachable');
    }
  });

  it('recovers after a remount while the old call is still stuck', async () => {
    let remounted = false;
    let starts = 0;
    const startProcess = (onExit) => {
      starts += 1;
      const waiting = new Set();
      return {
        touch: () => (remounted ? Promise.resolve(null) : new Promise((resolve) => { waiting.add(resolve); })),
        stop: () => {
          for (const resolve of waiting) resolve(undefined);
          onExit(false);
        },
      };
    };
    const reachability = create({ touch: () => new Promise(() => {}), startProcess, stuckProcessMs: 600 });
    expect(await reachability.check('/nas/project')).toBe('unreachable');
    const startsBefore = starts;
    remounted = true;
    await expect.poll(() => reachability.check('/nas/project'), { timeout: 3000 }).toBe('available');
    expect(starts).toBeGreaterThan(startsBefore);
  });

  it('keeps two local probes when the helper fails and drains the queue as slots free up', async () => {
    vi.useFakeTimers();
    const pending = new Map();
    const calls = [];
    let peak = 0;
    const touch = (target) => new Promise((resolve) => {
      calls.push(target);
      pending.set(target, () => { pending.delete(target); resolve(); });
      peak = Math.max(peak, pending.size);
    });
    let failures = 0;
    const startProcess = (onExit) => {
      queueMicrotask(() => { failures += 1; onExit(true); });
      return { touch: async () => undefined, stop: () => {} };
    };
    try {
      const reachability = create({ touch, startProcess });
      const paths = Array.from({ length: 8 }, (_, index) => '/nas/' + index);
      const checks = paths.map(reachability.check);
      await vi.advanceTimersByTimeAsync(300);
      expect(failures).toBe(1);
      expect(calls).toEqual(paths.slice(0, 2));
      const healthy = reachability.check('/healthy');
      for (const target of [...paths, '/healthy']) {
        pending.get(target)();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(await healthy).toBe('available');
      expect(await Promise.all(checks)).toEqual(paths.map(() => 'available'));
      expect(peak).toBe(2);
      expect(calls).toEqual([...paths, '/healthy']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries the helper with queued paths while both local probes are still stuck', async () => {
    vi.useFakeTimers();
    const local = hangingDisk(() => true);
    let starts = 0;
    const startProcess = (onExit) => {
      starts += 1;
      if (starts === 1) {
        queueMicrotask(() => onExit(true));
        return { touch: async () => undefined, stop: () => {} };
      }
      return { touch: async () => null, stop: () => onExit(false) };
    };
    try {
      const reachability = create({ touch: local.answer, startProcess, stuckProcessMs: 600 });
      const paths = ['/first', '/second', '/queued'];
      const checks = paths.map(reachability.check);
      await vi.advanceTimersByTimeAsync(401);
      expect(await Promise.all(checks)).toEqual(paths.map(() => 'unreachable'));
      await vi.advanceTimersByTimeAsync(600);
      expect(await reachability.check('/healthy')).toBe('available');
      expect(await reachability.check('/queued')).toBe('available');
      expect(starts).toBe(2);
      expect(local.waiting.size).toBe(2);
    } finally {
      for (const resolve of local.waiting) resolve();
      vi.useRealTimers();
    }
  });

  it('takes a helper process that started without pipes as one that cannot run', async () => {
    const spawned = vi.spyOn(childProcess, 'spawn').mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { stdin: null, stdout: null, stderr: null, unref() {}, kill: () => false });
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
      return child;
    });
    syncBuiltinESMExports();
    try {
      const exits = [];
      const probe = startProbeProcess((failed) => exits.push(failed));
      expect(await probe.touch(import.meta.dirname)).toBe(undefined);
      expect(exits).toEqual([true]);
    } finally {
      spawned.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it('reads a real folder through the real helper process', async () => {
    const hang = () => new Promise(() => {});
    const reachability = create({ touch: hang, answerDeadlineMs: 5000 });
    expect(await reachability.check('/nowhere/that-hangs')).toBe('missing');
    expect(await reachability.check(import.meta.dirname)).toBe('available');
    expect(await reachability.check(`${import.meta.dirname}/nothing-here`)).toBe('missing');
  }, 15_000);
});
