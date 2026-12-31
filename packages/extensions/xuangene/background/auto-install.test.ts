import { describe, expect, test } from 'bun:test';

import {
  createAutoInstall, MAX_AUTO_INSTALL_FAILURES,
  type AutoInstallEffects, type AutoInstallStatus,
} from './auto-install.ts';

const READY: AutoInstallStatus = { ok: true, hasBinary: false, busy: false, installAvailable: true, probing: false };

/** Defaults describe a signed-in machine without a CLI and a reachable channel. */
const effects = (calls: string[], overrides: Partial<AutoInstallEffects> = {}): AutoInstallEffects => ({
  readStatus: async () => { calls.push('readStatus'); return READY; },
  readHostSignedIn: async () => { calls.push('readHostSignedIn'); return true; },
  fetchHandoff: async () => { calls.push('fetchHandoff'); return { kind: 'code', code: 'code-1234567890' }; },
  startInstall: async () => { calls.push('startInstall'); return { kind: 'started', jobId: 'install_1' }; },
  startSetup: async (code) => { calls.push(`startSetup:${code}`); return { kind: 'started', jobId: 'setup_1' }; },
  pollJob: async (jobId) => { calls.push(`pollJob:${jobId}`); return 'done'; },
  hasBinaryNow: async () => { calls.push('hasBinaryNow'); return false; },
  readCliAuthenticated: async () => { calls.push('readCliAuthenticated'); return false; },
  ...overrides,
});

describe('createAutoInstall.runOnce', () => {
  test('首次安装成功全链：装完拿 handoff 做 setup，完成后不再自动跑', async () => {
    const calls: string[] = [];
    const auto = createAutoInstall(effects(calls));

    expect(await auto.runOnce()).toBe('installed');
    expect(calls).toEqual([
      'readStatus', 'readHostSignedIn', 'startInstall', 'pollJob:install_1',
      'fetchHandoff', 'startSetup:code-1234567890', 'pollJob:setup_1',
    ]);

    expect(await auto.runOnce()).toBe('gave-up');
    expect(calls.length).toBe(7);
  });

  test('已有 binary：already-installed，不启动安装也不进 setup，之后不再跑', async () => {
    const calls: string[] = [];
    const auto = createAutoInstall(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return { ok: true, hasBinary: true, busy: false, installAvailable: true, probing: false };
      },
    }));

    expect(await auto.runOnce()).toBe('already-installed');
    expect(calls).toEqual(['readStatus']);
    expect(await auto.runOnce()).toBe('gave-up');
    expect(calls).toEqual(['readStatus']);
  });

  test('未登录 UniHub（false 或 null）：signed-out，不装也不计失败', async () => {
    for (const signedIn of [false, null] as const) {
      let current: boolean | null = signedIn;
      const calls: string[] = [];
      const auto = createAutoInstall(effects(calls, {
        readHostSignedIn: async () => { calls.push('readHostSignedIn'); return current; },
      }));

      for (let i = 0; i < MAX_AUTO_INSTALL_FAILURES + 1; i += 1) {
        expect(await auto.runOnce()).toBe('signed-out');
      }
      expect(calls).not.toContain('startInstall');

      // Signing in later must still be able to install.
      current = true;
      expect(await auto.runOnce()).toBe('installed');
    }
  });

  test('忙态与探测中：不计失败，不进入 setup', async () => {
    const busyCalls: string[] = [];
    const busyAuto = createAutoInstall(effects(busyCalls, {
      readStatus: async () => {
        busyCalls.push('readStatus');
        return { ok: true, hasBinary: false, busy: true, installAvailable: true, probing: false };
      },
    }));
    for (let i = 0; i < MAX_AUTO_INSTALL_FAILURES + 1; i += 1) {
      expect(await busyAuto.runOnce()).toBe('busy');
    }
    expect(busyCalls).toEqual(Array.from({ length: MAX_AUTO_INSTALL_FAILURES + 1 }, () => 'readStatus'));

    const probingCalls: string[] = [];
    const probingAuto = createAutoInstall(effects(probingCalls, {
      readStatus: async () => {
        probingCalls.push('readStatus');
        return { ok: true, hasBinary: false, busy: false, installAvailable: true, probing: true };
      },
    }));
    expect(await probingAuto.runOnce()).toBe('install-unavailable');
    expect(probingCalls).toEqual(['readStatus']);

    const unavailableCalls: string[] = [];
    const unavailableAuto = createAutoInstall(effects(unavailableCalls, {
      readStatus: async () => {
        unavailableCalls.push('readStatus');
        return { ok: true, hasBinary: false, busy: false, installAvailable: false, probing: false };
      },
    }));
    expect(await unavailableAuto.runOnce()).toBe('install-unavailable');
    expect(unavailableCalls).toEqual(['readStatus']);

    const startBusyCalls: string[] = [];
    let installAttempts = 0;
    const startBusyAuto = createAutoInstall(effects(startBusyCalls, {
      startInstall: async () => {
        startBusyCalls.push('startInstall');
        installAttempts += 1;
        return installAttempts <= MAX_AUTO_INSTALL_FAILURES
          ? { kind: 'busy' }
          : { kind: 'started', jobId: 'install_1' };
      },
      fetchHandoff: async () => { startBusyCalls.push('fetchHandoff'); return { kind: 'unavailable' }; },
    }));
    for (let i = 0; i < MAX_AUTO_INSTALL_FAILURES; i += 1) {
      expect(await startBusyAuto.runOnce()).toBe('busy');
    }
    expect(startBusyCalls).not.toContain('fetchHandoff');
    // Busy rounds must not have consumed the failure budget.
    expect(await startBusyAuto.runOnce()).toBe('failed');

    const setupBusyCalls: string[] = [];
    const setupBusyAuto = createAutoInstall(effects(setupBusyCalls, {
      startSetup: async (code) => { setupBusyCalls.push(`startSetup:${code}`); return { kind: 'busy' }; },
    }));
    expect(await setupBusyAuto.runOnce()).toBe('busy');
    expect(setupBusyCalls).toContain('startSetup:code-1234567890');
    expect(setupBusyCalls).not.toContain('pollJob:setup_1');
  });

  test('半安装残留：安装 job 非 done 但 binary 已落盘时继续 setup', async () => {
    for (const poll of ['failed', 'timeout'] as const) {
      const calls: string[] = [];
      const auto = createAutoInstall(effects(calls, {
        pollJob: async (jobId) => {
          calls.push(`pollJob:${jobId}`);
          return jobId === 'install_1' ? poll : 'done';
        },
        hasBinaryNow: async () => { calls.push('hasBinaryNow'); return true; },
      }));
      expect(await auto.runOnce()).toBe('installed');
      expect(calls).toEqual([
        'readStatus', 'readHostSignedIn', 'startInstall', 'pollJob:install_1',
        'hasBinaryNow', 'fetchHandoff', 'startSetup:code-1234567890', 'pollJob:setup_1',
      ]);
    }

    const calls: string[] = [];
    const auto = createAutoInstall(effects(calls, {
      pollJob: async (jobId) => {
        calls.push(`pollJob:${jobId}`);
        return jobId === 'install_1' ? 'failed' : 'done';
      },
      hasBinaryNow: async () => { calls.push('hasBinaryNow'); return false; },
    }));
    expect(await auto.runOnce()).toBe('failed');
    expect(calls).toEqual(['readStatus', 'readHostSignedIn', 'startInstall', 'pollJob:install_1', 'hasBinaryNow']);
    expect(calls).not.toContain('fetchHandoff');
    expect(calls).not.toContain('startSetup:code-1234567890');
  });

  test('setup 失败后 binary 已落盘：下一轮跳过安装直接重试 setup', async () => {
    const calls: string[] = [];
    let hasBinary = false;
    let setupAttempts = 0;
    const auto = createAutoInstall(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return { ok: true, hasBinary, busy: false, installAvailable: true, probing: false };
      },
      pollJob: async (jobId) => {
        calls.push(`pollJob:${jobId}`);
        if (jobId === 'install_1') {
          hasBinary = true;
          return 'done';
        }
        setupAttempts += 1;
        return setupAttempts === 1 ? 'failed' : 'done';
      },
      readCliAuthenticated: async () => { calls.push('readCliAuthenticated'); return false; },
    }));

    expect(await auto.runOnce()).toBe('failed');
    expect(calls).toEqual([
      'readStatus', 'readHostSignedIn', 'startInstall', 'pollJob:install_1',
      'fetchHandoff', 'startSetup:code-1234567890', 'pollJob:setup_1',
    ]);

    expect(await auto.runOnce()).toBe('installed');
    expect(calls).toEqual([
      'readStatus', 'readHostSignedIn', 'startInstall', 'pollJob:install_1',
      'fetchHandoff', 'startSetup:code-1234567890', 'pollJob:setup_1',
      'readStatus', 'readCliAuthenticated', 'fetchHandoff', 'startSetup:code-1234567890', 'pollJob:setup_1',
    ]);
    expect(calls.filter((call) => call === 'startInstall')).toHaveLength(1);
  });

  test('setup 重试时 CLI 已登录：直接 installed，不重复安装或 setup', async () => {
    const calls: string[] = [];
    let hasBinary = false;
    let authenticated = false;
    const auto = createAutoInstall(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return { ok: true, hasBinary, busy: false, installAvailable: true, probing: false };
      },
      pollJob: async (jobId) => {
        calls.push(`pollJob:${jobId}`);
        if (jobId === 'install_1') {
          hasBinary = true;
          return 'done';
        }
        return 'failed';
      },
      readCliAuthenticated: async () => { calls.push('readCliAuthenticated'); return authenticated; },
    }));

    expect(await auto.runOnce()).toBe('failed');
    authenticated = true;
    const before = calls.length;
    expect(await auto.runOnce()).toBe('installed');
    expect(calls.slice(before)).toEqual(['readStatus', 'readCliAuthenticated']);
    expect(calls.filter((call) => call === 'startInstall')).toHaveLength(1);
    expect(calls.filter((call) => call.startsWith('startSetup'))).toHaveLength(1);
    expect(calls.filter((call) => call.startsWith('pollJob'))).toHaveLength(2);
    expect(await auto.runOnce()).toBe('gave-up');
    expect(calls.length).toBe(before + 2);
  });

  test('已有 binary 但 job 运行中：先返回 busy，解除后才是 already-installed', async () => {
    const calls: string[] = [];
    let busy = true;
    const auto = createAutoInstall(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        return { ok: true, hasBinary: true, busy, installAvailable: true, probing: false };
      },
    }));

    expect(await auto.runOnce()).toBe('busy');
    expect(calls).toEqual(['readStatus']);
    busy = false;
    expect(await auto.runOnce()).toBe('already-installed');
    expect(calls).toEqual(['readStatus', 'readStatus']);
    expect(await auto.runOnce()).toBe('gave-up');
    expect(calls).toEqual(['readStatus', 'readStatus']);
  });

  test('绝不回退浏览器：取码失败不调用 setup，连续 5 次失败后停止', async () => {
    const variants = [
      async (calls: string[]) => { calls.push('fetchHandoff'); return { kind: 'unavailable' as const }; },
      async (calls: string[]) => { calls.push('fetchHandoff'); return { kind: 'code' as const, code: '   ' }; },
      async (calls: string[]) => { calls.push('fetchHandoff'); throw new Error('handoff down'); },
    ];
    for (const fetchHandoff of variants) {
      const calls: string[] = [];
      const auto = createAutoInstall(effects(calls, { fetchHandoff }));
      expect(await auto.runOnce()).toBe('failed');
      expect(calls).not.toContain('startSetup:code-1234567890');
      expect(calls.some((call) => call.startsWith('startSetup'))).toBe(false);
    }

    const calls: string[] = [];
    const auto = createAutoInstall(effects(calls, {
      fetchHandoff: async () => { calls.push('fetchHandoff'); return { kind: 'unavailable' }; },
    }));
    for (let i = 1; i < MAX_AUTO_INSTALL_FAILURES; i += 1) {
      expect(await auto.runOnce()).toBe('failed');
    }
    expect(await auto.runOnce()).toBe('gave-up');
    const settled = calls.length;
    expect(await auto.runOnce()).toBe('gave-up');
    expect(calls.length).toBe(settled);
    expect(calls.some((call) => call.startsWith('startSetup'))).toBe(false);
  });

  test('用户取消安装或 setup：cancelled 并停止自动安装', async () => {
    for (const cancelJob of ['install_1', 'setup_1'] as const) {
      const calls: string[] = [];
      const auto = createAutoInstall(effects(calls, {
        pollJob: async (jobId) => {
          calls.push(`pollJob:${jobId}`);
          return jobId === cancelJob ? 'cancelled' : 'done';
        },
      }));
      expect(await auto.runOnce()).toBe('cancelled');
      const settled = calls.length;
      expect(await auto.runOnce()).toBe('gave-up');
      expect(calls.length).toBe(settled);
    }
  });

  test('effects 抛异常被吞掉并按对应分支返回，inflight 复位后下一轮可正常执行', async () => {
    let failNext = true;
    const statusOf = (): AutoInstallStatus => READY;
    const cases: Array<{ expected: string; build: (calls: string[]) => Partial<AutoInstallEffects> }> = [
      {
        expected: 'status-unavailable',
        build: (calls) => ({
          readStatus: async () => {
            calls.push('readStatus');
            if (failNext) throw new Error('service down');
            return statusOf();
          },
        }),
      },
      {
        expected: 'signed-out',
        build: (calls) => ({
          readHostSignedIn: async () => {
            calls.push('readHostSignedIn');
            if (failNext) throw new Error('host down');
            return true;
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          startInstall: async () => {
            calls.push('startInstall');
            if (failNext) throw new Error('install route down');
            return { kind: 'started', jobId: 'install_1' };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          pollJob: async (jobId) => {
            calls.push(`pollJob:${jobId}`);
            if (failNext) throw new Error('job route down');
            return 'done';
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          fetchHandoff: async () => {
            calls.push('fetchHandoff');
            if (failNext) throw new Error('handoff route down');
            return { kind: 'code', code: 'code-1234567890' };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          startSetup: async (code) => {
            calls.push(`startSetup:${code}`);
            if (failNext) throw new Error('setup route down');
            return { kind: 'started', jobId: 'setup_1' };
          },
        }),
      },
      {
        expected: 'failed',
        build: (calls) => ({
          pollJob: async (jobId) => {
            calls.push(`pollJob:${jobId}`);
            return jobId === 'install_1' ? 'failed' : 'done';
          },
          hasBinaryNow: async () => {
            calls.push('hasBinaryNow');
            if (failNext) throw new Error('status route down');
            return true;
          },
        }),
      },
    ];

    for (const item of cases) {
      failNext = true;
      const calls: string[] = [];
      const auto = createAutoInstall(effects(calls, item.build(calls)));
      expect(await auto.runOnce()).toBe(item.expected);
      failNext = false;
      expect(await auto.runOnce()).toBe('installed');
    }
  });

  test('inflight 时并发调用返回 busy，且不重复启动安装', async () => {
    const calls: string[] = [];
    let release = (): void => {};
    const auto = createAutoInstall(effects(calls, {
      readStatus: async () => {
        calls.push('readStatus');
        await new Promise<void>((resolve) => { release = resolve; });
        return READY;
      },
    }));

    const first = auto.runOnce();
    expect(await auto.runOnce()).toBe('busy');
    release();
    expect(await first).toBe('installed');
    expect(calls.filter((call) => call === 'startInstall')).toHaveLength(1);
  });
});
