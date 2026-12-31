import { describe, expect, test } from 'bun:test';

import {
  createIdentitySync, SYNC_FAILURE_RETRY_MS,
  type CliIdentity, type HostIdentity, type IdentitySyncEffects, type SyncStatus,
} from './identity-sync.ts';

const HOST: HostIdentity = { kind: 'signed-in', centralUserId: 'user-a', serverUrl: 'https://www.xuangene.com/' };
const AUTH_A: CliIdentity = { kind: 'authenticated', unihubUserId: 'user-a', serverUrl: 'https://www.xuangene.com' };
const RUNNING_IDLE: SyncStatus = { ok: true, hasBinary: true, busy: false, running: true, state: 'running', activeTasks: 0 };
const STOPPED: SyncStatus = { ok: true, hasBinary: true, busy: false, running: false, state: 'stopped', activeTasks: null };

/** Defaults describe a signed-in host, an idle running daemon and a CLI on another identity. */
const effects = (calls: string[], overrides: Partial<IdentitySyncEffects> = {}): IdentitySyncEffects => ({
  readHostIdentity: async () => { calls.push('readHostIdentity'); return HOST; },
  readStatus: async () => { calls.push('readStatus'); return RUNNING_IDLE; },
  readCliIdentity: async () => { calls.push('readCliIdentity'); return { kind: 'unauthenticated', code: 'identity_required' }; },
  stopDaemon: async () => { calls.push('stopDaemon'); return true; },
  confirmStopped: async () => { calls.push('confirmStopped'); return true; },
  fetchHandoff: async () => { calls.push('fetchHandoff'); return { kind: 'code', code: 'code-1234567890' }; },
  loginIdentity: async (input) => {
    calls.push(`loginIdentity:${input.handoffCode}:${input.expectedUserId}:${input.expectedServerUrl}`);
    return { ok: true };
  },
  startDaemon: async (expected) => {
    calls.push(`startDaemon:${expected ? `${expected.expectedUserId}@${expected.expectedServerUrl}` : 'none'}`);
    return true;
  },
  ...overrides,
});

describe('createIdentitySync.runOnce', () => {
  test('已一致（含 serverUrl 尾斜杠归一）：in-sync，不动 daemon 也不强启已停止的 daemon', async () => {
    const pairs: Array<[HostIdentity, CliIdentity]> = [
      [HOST, AUTH_A],
      [
        { kind: 'signed-in', centralUserId: 'user-a', serverUrl: 'https://www.xuangene.com' },
        { kind: 'authenticated', unihubUserId: 'user-a', serverUrl: 'https://www.xuangene.com/' },
      ],
      // An empty host server leaves the server check out of scope.
      [
        { kind: 'signed-in', centralUserId: 'user-a', serverUrl: '' },
        { kind: 'authenticated', unihubUserId: 'user-a', serverUrl: 'https://other.example' },
      ],
    ];
    for (const [host, cli] of pairs) {
      for (const status of [RUNNING_IDLE, STOPPED]) {
        const calls: string[] = [];
        const sync = createIdentitySync(effects(calls, {
          readHostIdentity: async () => { calls.push('readHostIdentity'); return host; },
          readStatus: async () => { calls.push('readStatus'); return status; },
          readCliIdentity: async () => { calls.push('readCliIdentity'); return cli; },
        }));
        expect(await sync.runOnce()).toBe('in-sync');
        expect(calls).toEqual(['readHostIdentity', 'readStatus', 'readCliIdentity']);
        expect(calls).not.toContain('stopDaemon');
        expect(calls).not.toContain('confirmStopped');
        expect(calls).not.toContain('fetchHandoff');
        expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);
        expect(calls.some((call) => call.startsWith('startDaemon'))).toBe(false);
      }
    }
  });

  test('犇马未登录 / 无 binary / busy：不做切换也不消耗失败预算', async () => {
    let calls: string[] = [];
    let sync = createIdentitySync(effects(calls, {
      readHostIdentity: async () => { calls.push('readHostIdentity'); return { kind: 'other' }; },
    }));
    expect(await sync.runOnce()).toBe('signed-out');
    expect(calls).toEqual(['readHostIdentity']);

    calls = [];
    sync = createIdentitySync(effects(calls, {
      readHostIdentity: async () => {
        calls.push('readHostIdentity');
        return { kind: 'signed-in', centralUserId: '   ', serverUrl: '' };
      },
    }));
    expect(await sync.runOnce()).toBe('signed-out');
    expect(calls).toEqual(['readHostIdentity']);

    calls = [];
    sync = createIdentitySync(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return { ...STOPPED, hasBinary: false };
      },
    }));
    expect(await sync.runOnce()).toBe('cli-missing');
    expect(calls).toEqual(['readHostIdentity', 'readStatus']);

    calls = [];
    let busy = true;
    let nowMs = 1000;
    sync = createIdentitySync(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return busy ? { ...RUNNING_IDLE, busy: true } : { ...RUNNING_IDLE };
      },
      readCliIdentity: async () => {
        calls.push('readCliIdentity');
        return busy ? { kind: 'unknown' } : { kind: 'unauthenticated', code: 'identity_required' };
      },
    }), () => nowMs);
    for (let i = 0; i < 6; i += 1) {
      expect(await sync.runOnce()).toBe('busy');
    }
    expect(calls).not.toContain('stopDaemon');
    expect(calls).not.toContain('fetchHandoff');
    expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);

    // Not stopped and not in cooldown: a later round switches immediately.
    busy = false;
    expect(await sync.runOnce()).toBe('switched');
    nowMs += 1;
  });

  test('CLI 未登录且空闲：stop → confirm → handoff → login(expected) → guarded start', async () => {
    const calls: string[] = [];
    let cli: CliIdentity = { kind: 'unauthenticated', code: 'identity_required' };
    const sync = createIdentitySync(effects(calls, {
      readCliIdentity: async () => { calls.push('readCliIdentity'); return cli; },
      loginIdentity: async (input) => {
        calls.push(`loginIdentity:${input.handoffCode}:${input.expectedUserId}:${input.expectedServerUrl}`);
        cli = AUTH_A;
        return { ok: true };
      },
    }));

    expect(await sync.runOnce()).toBe('switched');
    expect(calls).toEqual([
      'readHostIdentity', 'readStatus', 'readCliIdentity',
      'stopDaemon', 'confirmStopped', 'fetchHandoff',
      'loginIdentity:code-1234567890:user-a:https://www.xuangene.com/',
      'startDaemon:user-a@https://www.xuangene.com/',
    ]);

    calls.length = 0;
    expect(await sync.runOnce()).toBe('in-sync');
    expect(calls).toEqual(['readHostIdentity', 'readStatus', 'readCliIdentity']);
  });

  test('安全屏障：有任务/计数未知/过渡态都 task-busy，不打断任务且不算失败', async () => {
    const blockedCases: SyncStatus[] = [
      { ...RUNNING_IDLE, activeTasks: 1 },
      { ...RUNNING_IDLE, activeTasks: null },
      { ...RUNNING_IDLE, state: 'starting' },
      { ...RUNNING_IDLE, running: false, state: 'starting' },
      { ...RUNNING_IDLE, running: false, state: 'unresponsive' },
    ];
    for (const blocked of blockedCases) {
      const calls: string[] = [];
      let status = blocked;
      let nowMs = 1000;
      const sync = createIdentitySync(effects(calls, {
        readStatus: async () => { calls.push('readStatus'); return status; },
      }), () => nowMs);

      for (let i = 0; i < 6; i += 1) {
        expect(await sync.runOnce()).toBe('task-busy');
      }
      expect(calls).not.toContain('stopDaemon');
      expect(calls).not.toContain('confirmStopped');
      expect(calls).not.toContain('fetchHandoff');
      expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);
      expect(calls.some((call) => call.startsWith('startDaemon'))).toBe(false);

      // Not counted as a failure: once idle the next round switches immediately.
      status = { ...RUNNING_IDLE };
      nowMs += 1;
      expect(await sync.runOnce()).toBe('switched');
    }
  });

  test('stopDaemon 失败或未确认停止：failed 且紧接着进入 cooldown', async () => {
    const scenarios = [
      { name: 'stop', overrides: (calls: string[]): Partial<IdentitySyncEffects> => ({
        stopDaemon: async () => { calls.push('stopDaemon'); return false; },
      }) },
      { name: 'confirm', overrides: (calls: string[]): Partial<IdentitySyncEffects> => ({
        confirmStopped: async () => { calls.push('confirmStopped'); return false; },
      }) },
    ];
    for (const scenario of scenarios) {
      const calls: string[] = [];
      let nowMs = 10_000;
      const sync = createIdentitySync(effects(calls, scenario.overrides(calls)), () => nowMs);

      expect(await sync.runOnce()).toBe('failed');
      expect(calls).not.toContain('fetchHandoff');
      expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);
      expect(calls.some((call) => call.startsWith('startDaemon'))).toBe(false);

      calls.length = 0;
      expect(await sync.runOnce()).toBe('cooldown');
      expect(calls).toEqual(['readHostIdentity']);

      nowMs += SYNC_FAILURE_RETRY_MS - 1;
      calls.length = 0;
      expect(await sync.runOnce()).toBe('cooldown');
      expect(calls).toEqual(['readHostIdentity']);

      nowMs += 1;
      calls.length = 0;
      expect(await sync.runOnce()).toBe('failed');
    }
  });

  test('取码失败：wasRunning 时用无 expected 的 start 回退旧 daemon，未运行时不启动', async () => {
    for (const handoff of [
      { kind: 'unavailable' as const },
      { kind: 'code' as const, code: '   ' },
    ]) {
      for (const wasRunning of [true, false]) {
        const calls: string[] = [];
        let nowMs = 1000;
        const sync = createIdentitySync(effects(calls, {
          readStatus: async () => { calls.push('readStatus'); return wasRunning ? RUNNING_IDLE : STOPPED; },
          fetchHandoff: async () => { calls.push('fetchHandoff'); return handoff; },
        }), () => nowMs);

        expect(await sync.runOnce()).toBe('failed');
        expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);
        const starts = calls.filter((call) => call.startsWith('startDaemon'));
        expect(starts).toEqual(wasRunning ? ['startDaemon:none'] : []);
        nowMs += 1;
      }
    }
  });

  test('loginIdentity 返回 ok:false：wasRunning 时无守卫回退旧 daemon 并 failed', async () => {
    const calls: string[] = [];
    const sync = createIdentitySync(effects(calls, {
      loginIdentity: async (input) => {
        calls.push(`loginIdentity:${input.handoffCode}:${input.expectedUserId}:${input.expectedServerUrl}`);
        return { ok: false, code: 'login_failed' };
      },
    }));

    expect(await sync.runOnce()).toBe('failed');
    expect(calls.filter((call) => call.startsWith('loginIdentity')))
      .toEqual(['loginIdentity:code-1234567890:user-a:https://www.xuangene.com/']);
    expect(calls.filter((call) => call.startsWith('startDaemon'))).toEqual(['startDaemon:none']);
  });

  test('login 成功后 guarded start 失败：绝不无守卫启动，稍后带 expected 补拉', async () => {
    const calls: string[] = [];
    let nowMs = 1000;
    let cli: CliIdentity = { kind: 'unauthenticated', code: 'identity_required' };
    let startOk = false;
    const sync = createIdentitySync(effects(calls, {
      readCliIdentity: async () => { calls.push('readCliIdentity'); return cli; },
      loginIdentity: async (input) => {
        calls.push(`loginIdentity:${input.handoffCode}:${input.expectedUserId}:${input.expectedServerUrl}`);
        cli = AUTH_A;
        return { ok: true };
      },
      startDaemon: async (expected) => {
        calls.push(`startDaemon:${expected ? `${expected.expectedUserId}@${expected.expectedServerUrl}` : 'none'}`);
        return startOk;
      },
    }), () => nowMs);

    expect(await sync.runOnce()).toBe('failed');
    expect(calls.filter((call) => call.startsWith('startDaemon')))
      .toEqual(['startDaemon:user-a@https://www.xuangene.com/']);
    expect(calls).not.toContain('startDaemon:none');

    calls.length = 0;
    expect(await sync.runOnce()).toBe('cooldown');
    expect(calls).toEqual(['readHostIdentity']);

    // Even though the CLI identity now matches, the owed guarded start runs first.
    nowMs += SYNC_FAILURE_RETRY_MS;
    calls.length = 0;
    startOk = true;
    expect(await sync.runOnce()).toBe('switched');
    expect(calls).toEqual([
      'readHostIdentity', 'readStatus', 'readCliIdentity',
      'startDaemon:user-a@https://www.xuangene.com/',
    ]);
    expect(calls).not.toContain('startDaemon:none');
    expect(calls.some((call) => call.startsWith('loginIdentity'))).toBe(false);

    calls.length = 0;
    expect(await sync.runOnce()).toBe('in-sync');
    expect(calls).toEqual(['readHostIdentity', 'readStatus', 'readCliIdentity']);
  });

  test('guarded start 失败后宿主切到 c：旧 pending 失效并按 c 重新登录', async () => {
    const calls: string[] = [];
    let nowMs = 1000;
    let host: HostIdentity = { kind: 'signed-in', centralUserId: 'user-b', serverUrl: 'https://b.example' };
    let cli: CliIdentity = { kind: 'unauthenticated', code: 'identity_required' };
    let startAttempts = 0;
    const sync = createIdentitySync(effects(calls, {
      readHostIdentity: async () => { calls.push('readHostIdentity'); return host; },
      readCliIdentity: async () => { calls.push('readCliIdentity'); return cli; },
      loginIdentity: async (input) => {
        calls.push(`loginIdentity:${input.handoffCode}:${input.expectedUserId}:${input.expectedServerUrl}`);
        cli = { kind: 'authenticated', unihubUserId: input.expectedUserId, serverUrl: input.expectedServerUrl };
        return { ok: true };
      },
      startDaemon: async (expected) => {
        calls.push(`startDaemon:${expected ? `${expected.expectedUserId}@${expected.expectedServerUrl}` : 'none'}`);
        startAttempts += 1;
        // The first guarded start after login fails; later ones succeed.
        return startAttempts > 1;
      },
    }), () => nowMs);

    expect(await sync.runOnce()).toBe('failed');
    expect(calls.filter((call) => call.startsWith('startDaemon')))
      .toEqual(['startDaemon:user-b@https://b.example']);

    // The host switches to c during the cooldown while the CLI still holds b.
    host = { kind: 'signed-in', centralUserId: 'user-c', serverUrl: 'https://c.example' };
    nowMs += SYNC_FAILURE_RETRY_MS;
    calls.length = 0;

    expect(await sync.runOnce()).toBe('switched');
    expect(calls).toEqual([
      'readHostIdentity', 'readStatus', 'readCliIdentity',
      'stopDaemon', 'confirmStopped', 'fetchHandoff',
      'loginIdentity:code-1234567890:user-c:https://c.example',
      'startDaemon:user-c@https://c.example',
    ]);
    expect(calls.filter((call) => call === 'startDaemon:user-b@https://b.example')).toEqual([]);

    calls.length = 0;
    expect(await sync.runOnce()).toBe('in-sync');
    expect(calls).toEqual(['readHostIdentity', 'readStatus', 'readCliIdentity']);
  });

  test('并发第二个 runOnce 返回 busy，且不复用并发中的副作用', async () => {
    const calls: string[] = [];
    let release = (): void => {};
    const sync = createIdentitySync(effects(calls, {
      readHostIdentity: async () => {
        calls.push('readHostIdentity');
        await new Promise<void>((resolve) => { release = resolve; });
        return HOST;
      },
    }));

    const first = sync.runOnce();
    expect(await sync.runOnce()).toBe('busy');
    release();
    expect(await first).toBe('switched');
    expect(calls.filter((call) => call === 'stopDaemon')).toHaveLength(1);
  });

  test('effects 抛异常不向外抛出，inflight 复位后下一轮可正常切换', async () => {
    let failNext = true;
    const cases: Array<{ expected: string; build: (calls: string[]) => Partial<IdentitySyncEffects> }> = [
      {
        expected: 'signed-out',
        build: (calls) => ({
          readHostIdentity: async () => {
            calls.push('readHostIdentity');
            if (failNext) throw new Error('host down');
            return HOST;
          },
        }),
      },
      {
        expected: 'status-unavailable',
        build: (calls) => ({
          readStatus: async () => {
            calls.push('readStatus');
            if (failNext) throw new Error('status down');
            return RUNNING_IDLE;
          },
        }),
      },
      {
        expected: 'status-unavailable',
        build: (calls) => ({
          readCliIdentity: async () => {
            calls.push('readCliIdentity');
            if (failNext) throw new Error('identity down');
            return { kind: 'unauthenticated', code: 'identity_required' };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          stopDaemon: async () => {
            calls.push('stopDaemon');
            if (failNext) throw new Error('stop down');
            return true;
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          confirmStopped: async () => {
            calls.push('confirmStopped');
            if (failNext) throw new Error('confirm down');
            return true;
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          fetchHandoff: async () => {
            calls.push('fetchHandoff');
            if (failNext) throw new Error('handoff down');
            return { kind: 'code', code: 'code-1234567890' };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          loginIdentity: async (input) => {
            calls.push(`loginIdentity:${input.handoffCode}`);
            if (failNext) throw new Error('login down');
            return { ok: true };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          startDaemon: async () => {
            calls.push('startDaemon');
            if (failNext) throw new Error('start down');
            return true;
          },
        }),
      },
    ];

    for (const item of cases) {
      failNext = true;
      const calls: string[] = [];
      let nowMs = 1000;
      const sync = createIdentitySync(effects(calls, item.build(calls)), () => nowMs);
      expect(await sync.runOnce()).toBe(item.expected);
      failNext = false;
      nowMs += SYNC_FAILURE_RETRY_MS;
      expect(await sync.runOnce()).toBe('switched');
    }
  });
});
