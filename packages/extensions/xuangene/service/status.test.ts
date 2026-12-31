import { describe, expect, test } from 'bun:test';

import { composeStatus, isCapabilityMissing, normalizeAutostart, probeDetail, upgradeGate, type StatusDeps } from './status.ts';

const VERSION = JSON.stringify({ version: '0.4.37', os: 'windows', arch: 'amd64', commit: 'x', date: 'x', go: 'go1.26' });

const deps = (overrides: Partial<StatusDeps> = {}): StatusDeps => ({
  resolveBinary: () => null,
  runCli: async () => ({ code: 0, stdout: VERSION, stderr: '', timedOut: false }),
  detectManagedBy: async () => 'unknown',
  platform: () => ({ hostname: 'HOST', user: 'u', os: 'windows', arch: 'amd64' }),
  desktopSession: () => true,
  busy: () => null,
  ...overrides,
});

describe('composeStatus', () => {
  test('未安装：ok:true，binary:null，不调用 CLI', async () => {
    let called = 0;
    const status = await composeStatus(deps({ runCli: async () => { called += 1; throw new Error('must not run'); } }));
    expect(status.ok).toBe(true);
    expect(status.binary).toBe(null);
    expect(status.reason).toBe('cli-not-installed');
    expect(status.autostart.state).toBe('unknown');
    expect(called).toBe(0);
  });

  test('运行中：读 installedVersion 与 cli_version', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => 'C:\\x\\xuangene.exe',
      detectManagedBy: async () => 'download',
      runCli: async (_file, args) => ({
        code: 0,
        stdout: args[0] === 'version' ? VERSION : JSON.stringify({ ok: true, status: 'running', binary: { build: 'release' }, cli_version: '0.4.37.1', pid: 42, started_at: '2026-11-30T01:02:03Z', running_task_count: 3, active_task_count: 2, autostart: { state: 'enabled', method: 'run-key', detail: 'HKCU' } }),
        stderr: '',
        timedOut: false,
      }),
    }));
    expect(status.ok).toBe(true);
    expect(status.binary?.installedVersion).toBe('0.4.37');
    expect(status.binary?.build).toBe('release');
    expect(status.binary?.managedBy).toBe('download');
    expect(status.binary?.os).toBe('windows');
    expect(status.binary?.arch).toBe('amd64');
    expect(status.running?.running).toBe(true);
    expect(status.running?.version).toBe('0.4.37.1');
    expect(status.running?.pid).toBe(42);
    expect(status.running?.startedAt).toBe('2026-11-30T01:02:03Z');
    expect(status.running?.tasks).toBe(3);
    expect(status.running?.activeTasks).toBe(2);
    expect(status.autostart.state).toBe('enabled');
  });

  test('已停止：running:false，缺键落到 null', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/usr/local/bin/xuangene',
      runCli: async (_file, args) => ({
        code: 0,
        stdout: args[0] === 'version' ? VERSION : JSON.stringify({ ok: true, status: 'stopped', autostart: { state: 'disabled' } }),
        stderr: '',
        timedOut: false,
      }),
    }));
    expect(status.running?.running).toBe(false);
    expect(status.running?.pid).toBe(null);
    expect(status.running?.version).toBe(null);
    // A daemon that reports no running_task_count has no task to protect.
    expect(status.running?.tasks).toBe(0);
    // A missing active_task_count is unknown, never "zero active tasks".
    expect(status.running?.activeTasks).toBe(null);
  });

  test('daemon 超时：ok:false + daemon-timeout，仍带 binary', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/usr/local/bin/xuangene',
      runCli: async (_file, args) => ({
        code: args[0] === 'version' ? 0 : -1,
        stdout: args[0] === 'version' ? VERSION : '',
        stderr: '',
        timedOut: args[0] !== 'version',
      }),
    }));
    expect(status.ok).toBe(false);
    expect(status.code).toBe('daemon-timeout');
    expect(status.binary?.path).toBe('/usr/local/bin/xuangene');
    expect(status.running?.state).toBe('unresponsive');
    expect(status.running?.activeTasks).toBe(null);
  });

  test('二进制跑不起来：ok:false + binary-not-runnable', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/opt/homebrew/bin/xuangene',
      runCli: async () => ({ code: 126, stdout: '', stderr: 'denied', timedOut: false }),
    }));
    expect(status.ok).toBe(false);
    expect(status.code).toBe('binary-not-runnable');
    expect(status.binary?.installedVersion).toBe(null);
  });

  test('退出码非零即使打印了版本号也判 binary-not-runnable', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async () => ({ code: 1, stdout: '{"version":"v1.1.6"}', stderr: '', timedOut: false }),
    }));
    expect(status.code).toBe('binary-not-runnable');
  });

  test('退出 0 但版本号解析不出：binary-not-runnable，不是未安装', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async () => ({ code: 0, stdout: 'hello world', stderr: '', timedOut: false }),
    }));
    expect(status.code).toBe('binary-not-runnable');
    expect(status.binary).not.toBe(null);
  });

  test('--output json 是能力缺失时回落不带 flag，仍算已安装', async () => {
    let plainCalls = 0;
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async (_file, args) => {
        if (args[0] === 'version' && args.includes('--output')) {
          return { code: 1, stdout: '', stderr: 'Error: unknown flag: --output', timedOut: false };
        }
        if (args[0] === 'version') {
          plainCalls += 1;
          return { code: 0, stdout: 'xuangene version v0.4.37\n', stderr: '', timedOut: false };
        }
        return { code: 0, stdout: JSON.stringify({ ok: true, status: 'stopped' }), stderr: '', timedOut: false };
      },
    }));
    expect(status.ok).toBe(true);
    expect(status.binary?.installedVersion).toBe('v0.4.37');
    expect(plainCalls).toBe(1);
  });

  test('成功但不是版本串、只认得 xuangene：cli-too-old', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async () => ({ code: 0, stdout: 'xuangene build ready', stderr: '', timedOut: false }),
    }));
    expect(status.ok).toBe(false);
    expect(status.code).toBe('cli-too-old');
  });

  test('自动启动 unsupported 原样透传', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/usr/local/bin/xuangene',
      runCli: async (_file, args) => ({
        code: 0,
        stdout: args[0] === 'version' ? VERSION : JSON.stringify({ status: 'stopped', autostart: { state: 'unsupported' } }),
        stderr: '',
        timedOut: false,
      }),
    }));
    expect(status.autostart.state).toBe('unsupported');
  });

  test('build 以 CLI 的构建标记为准，不猜版本号', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => 'C:\\x\\xuangene.exe',
      runCli: async (_file, args) => ({
        code: 0,
        stdout: args[0] === 'version'
          ? JSON.stringify({ version: 'v0.4.37', os: 'windows', arch: 'amd64' })
          : JSON.stringify({ ok: true, status: 'stopped', binary: { build: 'release', installed_version: 'v0.4.37' } }),
        stderr: '',
        timedOut: false,
      }),
    }));
    expect(status.binary?.installedVersion).toBe('v0.4.37');
    expect(status.binary?.build).toBe('release');
  });

  test('缺 build 标记时保持 unknown，版本号只交给升级闸判断', async () => {
    for (const version of ['dev', '1.2.0-rc1', 'v0.4.37']) {
      const status = await composeStatus(deps({
        resolveBinary: () => '/x/xuangene',
        runCli: async (_file, args) => ({
          code: 0,
          stdout: args[0] === 'version' ? JSON.stringify({ version }) : JSON.stringify({ status: 'stopped' }),
          stderr: '',
          timedOut: false,
        }),
      }));
      expect(status.binary?.build).toBe('unknown');
    }
  });

  test('缺键宽容：daemon 只回 {"ok":true}', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => 'C:\\x\\xuangene.exe',
      runCli: async (_file, args) => ({
        code: 0,
        stdout: args[0] === 'version' ? VERSION : '{"ok":true}',
        stderr: '',
        timedOut: false,
      }),
    }));
    expect(status.ok).toBe(true);
    expect(status.running?.running).toBe(false);
    expect(status.running?.state).toBe('unknown');
    expect(status.autostart.state).toBe('unknown');
  });
});

describe('normalizeAutostart', () => {
  test('未知输入落 unknown', () => {
    for (const input of [null, undefined, 'enabled', {}, { state: 'weird' }]) {
      expect(normalizeAutostart(input).state).toBe('unknown');
    }
  });

  test('只保留字符串字段', () => {
    expect(normalizeAutostart({ state: 'enabled', method: 1, detail: 'x' })).toEqual({ state: 'enabled', detail: 'x' });
  });
});

describe('isCapabilityMissing', () => {
  test('四个能力缺失串命中，大小写不敏感', () => {
    for (const stderr of [
      'unknown flag: --bogus',
      'unknown shorthand flag: -x',
      'unknown command "foo" for "xuangene"',
      'flag provided but not defined: -output',
      'Error: Unknown Flag: --x',
    ]) {
      expect(isCapabilityMissing(stderr)).toBe(true);
    }
  });

  test('业务失败不是能力缺失', () => {
    expect(isCapabilityMissing('cannot start xuangene: port 8080 in use')).toBe(false);
  });
});

describe('binary-not-runnable 只用于 version', () => {
  test('daemon 端口占用不落 binary-not-runnable', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async (_file, args) => (args[0] === 'version'
        ? { code: 0, stdout: VERSION, stderr: '', timedOut: false }
        : { code: 1, stdout: '', stderr: 'cannot start xuangene: port 8080 in use', timedOut: false }),
    }));
    expect(status.code).not.toBe('binary-not-runnable');
    expect(status.code).toBe('daemon-error');
  });

  test('daemon 真超时才落 daemon-timeout', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async (_file, args) => (args[0] === 'version'
        ? { code: 0, stdout: VERSION, stderr: '', timedOut: false }
        : { code: -1, stdout: '', stderr: '', timedOut: true }),
    }));
    expect(status.code).toBe('daemon-timeout');
    expect(status.detail).toBe('本地 CLI 3 秒未返回');
  });

  test('daemon status 的 code 与 message 原样透传（真实失败分支无 detail）', async () => {
    const status = await composeStatus(deps({
      resolveBinary: () => '/x/xuangene',
      runCli: async (_file, args) => (args[0] === 'version'
        ? { code: 0, stdout: VERSION, stderr: '', timedOut: false }
        : { code: 1, stdout: JSON.stringify({ ok: false, status: 'unresponsive', code: 'daemon-probe-failed', message: 'daemon health is not JSON: bad response' }), stderr: '', timedOut: false }),
    }));
    expect(status.code).toBe('daemon-probe-failed');
    expect(status.detail).toBe('daemon health is not JSON: bad response');
  });
});

describe('probeDetail', () => {
  const run = (over: Partial<{ code: number; stderr: string; timedOut: boolean }> = {}) => ({
    code: 1, stdout: '', stderr: '', timedOut: false, ...over,
  });

  test('message 优先（CLI 失败分支的真实字段）', () => {
    expect(probeDetail({ ok: false, code: 'daemon-probe-failed', message: 'connection refused' }, run())).toBe('connection refused');
  });

  test('message 缺失时退回 detail', () => {
    expect(probeDetail({ detail: 'inner detail' }, run())).toBe('inner detail');
  });

  test('message 压过 detail', () => {
    expect(probeDetail({ message: 'm', detail: 'd' }, run())).toBe('m');
  });

  test('超时且无消息时给固定说明', () => {
    expect(probeDetail(null, run({ timedOut: true }))).toBe('本地 CLI 3 秒未返回');
  });

  test('都没有时取 stderr 最后一行非空', () => {
    expect(probeDetail({ ok: false }, run({ stderr: 'line1\nport in use\n\n' }))).toBe('port in use');
  });

  test('全空返回 undefined', () => {
    expect(probeDetail({ ok: false }, run())).toBe(undefined);
  });
});

describe('upgradeGate', () => {
  test('release 构建不看版本号：1.1.6-hotfix 仍可升级', () => {
    expect(upgradeGate('release', 'v1.1.6-hotfix').ok).toBe(true);
    expect(upgradeGate('release', null).ok).toBe(true);
  });

  test('dev 构建拒绝自动升级', () => {
    const gate = upgradeGate('dev', '1.1.6');
    expect(gate.ok).toBe(false);
    expect(gate.ok ? '' : gate.code).toBe('non-release-build');
  });

  test('缺 build 才用版本号兜底', () => {
    expect(upgradeGate('unknown', 'v0.4.37').ok).toBe(true);
    const dirty = upgradeGate('unknown', 'dev');
    expect(dirty.ok).toBe(false);
    expect(dirty.ok ? '' : dirty.code).toBe('cli-too-old');
    expect(upgradeGate('unknown', null).ok).toBe(false);
  });
});
