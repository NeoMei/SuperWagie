import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import type { ManagedBy, RunResult } from './cli.ts';
import { createIdentityLock, createIdentityService, parseHandoffCode, type GuardCode, type IdentityDeps } from './identity.ts';

const BINARY = 'C:\\xuangene\\bin\\xuangene.exe';
const CODE = 'h'.repeat(43);
const EXPECTED_USER = 'central-a';
const EXPECTED_SERVER = 'http://192.168.3.14:8080';

const run = (stdout: string, overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0, stdout, stderr: '', timedOut: false, ...overrides,
});

const statusJson = (value: JsonRow): string => JSON.stringify(value);

type Fake = {
  deps: IdentityDeps;
  cliCalls: Array<{ binary: string; args: string[]; timeoutMs: number; managedBy: ManagedBy }>;
  processCalls: Array<{ command: string; args: string[]; timeoutMs: number; env: NodeJS.ProcessEnv }>;
  setCli: (result: RunResult) => void;
  setProcess: (result: RunResult) => void;
  setBinary: (binary: string | null) => void;
  setFingerprint: (value: string) => void;
};

const fake = (overrides: Partial<IdentityDeps> = {}): Fake => {
  let binary: string | null = BINARY;
  let fingerprint = 'fp-1';
  let cliResult: RunResult = run(statusJson({ authenticated: false, code: 'not_authenticated' }));
  let processResult: RunResult = run('Authenticated as A (a@b)\n');
  const cliCalls: Fake['cliCalls'] = [];
  const processCalls: Fake['processCalls'] = [];
  const deps: IdentityDeps = {
    resolveBinary: () => binary,
    managedByOf: async () => 'download',
    runCli: async (target, args, timeoutMs, managedBy) => {
      cliCalls.push({ binary: target, args, timeoutMs, managedBy });
      return cliResult;
    },
    runProcess: async (command, args, timeoutMs, env) => {
      processCalls.push({ command, args, timeoutMs, env });
      return processResult;
    },
    binaryEnv: () => ({ PATH: 'C:\\bin' }),
    fingerprint: async () => fingerprint,
    statusTimeoutMs: 1234,
    loginTimeoutMs: 5678,
    ...overrides,
  };
  return {
    deps, cliCalls, processCalls,
    setCli: (result) => { cliResult = result; },
    setProcess: (result) => { processResult = result; },
    setBinary: (next) => { binary = next; },
    setFingerprint: (value) => { fingerprint = value; },
  };
};

describe('parseHandoffCode', () => {
  test('只接受 URL-safe 的 code', () => {
    expect(parseHandoffCode(CODE)).toBe(CODE);
    expect(parseHandoffCode(' short ')).toBe(null);
    expect(parseHandoffCode(`${CODE}\n`)).toBe(CODE);
    expect(parseHandoffCode('has space'.repeat(4))).toBe(null);
    expect(parseHandoffCode('a/b/cccccccccccccccccccccccccccccccc')).toBe(null);
    expect(parseHandoffCode(42)).toBe(null);
    expect(parseHandoffCode(undefined)).toBe(null);
  });
});

describe('identity probe', () => {
  test('已登录返回 ID 与去尾斜杠 serverUrl，不返回 token', async () => {
    const fixture = fake();
    fixture.setCli(run(statusJson({
      authenticated: true,
      server_url: `${EXPECTED_SERVER}/`,
      user: { id: 'x', name: 'A', email: 'a@b', unihub_user_id: EXPECTED_USER },
      token: 'must-not-leak',
    })));
    const result = await createIdentityService(fixture.deps).getIdentity();
    expect(result).toEqual({
      ok: true, authenticated: true, unihubUserId: EXPECTED_USER, serverUrl: EXPECTED_SERVER,
    });
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
    expect(fixture.cliCalls).toEqual([{
      binary: BINARY, args: ['auth', 'status', '--output', 'json'], timeoutMs: 1234, managedBy: 'download',
    }]);
  });

  test('未登录与 token 失效映射为 service 错误码', async () => {
    const cases: Array<[string, GuardCode]> = [
      ['not_authenticated', 'identity_required'],
      ['invalid_token', 'token_invalid'],
      ['server_unreachable', 'auth_status_failed'],
      ['request_failed', 'auth_status_failed'],
      ['no_server_configured', 'auth_status_failed'],
      ['something_else', 'auth_status_failed'],
    ];
    for (const [raw, expected] of cases) {
      const fixture = fake();
      fixture.setCli(run(statusJson({ authenticated: false, code: raw })));
      const result = await createIdentityService(fixture.deps).getIdentity();
      expect(result).toEqual({ ok: true, authenticated: false, code: expected });
    }
  });

  test('旧 CLI 结论按 binary fingerprint 缓存，二进制变化后重新探测', async () => {
    const fixture = fake();
    fixture.setCli(run('', { code: 1, stderr: 'Error: unknown flag: --output' }));
    const service = createIdentityService(fixture.deps);
    expect(await service.getIdentity()).toEqual({ ok: false, code: 'cli-too-old' });
    expect(await service.getIdentity()).toEqual({ ok: false, code: 'cli-too-old' });
    expect(fixture.cliCalls).toHaveLength(1);

    fixture.setFingerprint('fp-2');
    fixture.setCli(run(statusJson({ authenticated: true, server_url: EXPECTED_SERVER, user: { unihub_user_id: EXPECTED_USER } })));
    expect(await service.getIdentity()).toEqual({
      ok: true, authenticated: true, unihubUserId: EXPECTED_USER, serverUrl: EXPECTED_SERVER,
    });
    expect(fixture.cliCalls).toHaveLength(2);
  });

  test('JSON 缺 authenticated 字段算旧 CLI；超时不算旧 CLI 且不缓存', async () => {
    const missing = fake();
    missing.setCli(run('{}'));
    expect(await createIdentityService(missing.deps).getIdentity()).toEqual({ ok: false, code: 'cli-too-old' });

    const timeout = fake();
    timeout.setCli(run('', { timedOut: true, code: -1 }));
    const service = createIdentityService(timeout.deps);
    expect(await service.getIdentity()).toEqual({ ok: false, code: 'auth_status_failed' });
    expect(await service.getIdentity()).toEqual({ ok: false, code: 'auth_status_failed' });
    expect(timeout.cliCalls).toHaveLength(2);
  });
});

describe('daemon guard', () => {
  const validStatus = statusJson({
    authenticated: true,
    server_url: `${EXPECTED_SERVER}/`,
    user: { unihub_user_id: EXPECTED_USER },
  });

  test('身份与 server 一致放行', async () => {
    const fixture = fake();
    fixture.setCli(run(validStatus));
    expect(await createIdentityService(fixture.deps).guard({
      expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toEqual({ ok: true });
  });

  test('server_url 不一致优先返回 server_mismatch，不取码不重登', async () => {
    const fixture = fake();
    fixture.setCli(run(statusJson({
      authenticated: true,
      server_url: 'http://other.test:8080',
      user: { unihub_user_id: 'someone-else' },
    })));
    expect(await createIdentityService(fixture.deps).guard({
      expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toEqual({ ok: false, code: 'server_mismatch' });
  });

  test('unihub_user_id 缺失或不等返回 identity_mismatch', async () => {
    for (const user of [{}, { unihub_user_id: 'other' }]) {
      const fixture = fake();
      fixture.setCli(run(statusJson({ authenticated: true, server_url: EXPECTED_SERVER, user })));
      expect(await createIdentityService(fixture.deps).guard({
        expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
      })).toEqual({ ok: false, code: 'identity_mismatch' });
    }
  });

  test('未登录、失效、网络失败分别映射到可重登或可重试错误', async () => {
    const cases: Array<[string, GuardCode]> = [
      ['not_authenticated', 'identity_required'],
      ['invalid_token', 'token_invalid'],
      ['server_unreachable', 'auth_status_failed'],
      ['no_server_configured', 'auth_status_failed'],
    ];
    for (const [raw, expected] of cases) {
      const fixture = fake();
      fixture.setCli(run(statusJson({ authenticated: false, code: raw })));
      expect(await createIdentityService(fixture.deps).guard({
        expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
      })).toEqual({ ok: false, code: expected });
    }
  });

  test('旧 CLI 跳过守卫；超时返回 auth_status_failed；无二进制跳过', async () => {
    const old = fake();
    old.setCli(run('', { code: 1, stderr: 'unknown flag: --output' }));
    expect(await createIdentityService(old.deps).guard({
      expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toEqual({ ok: true, skipped: true });

    const timeout = fake();
    timeout.setCli(run('', { timedOut: true }));
    expect(await createIdentityService(timeout.deps).guard({
      expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toEqual({ ok: false, code: 'auth_status_failed' });

    const missing = fake();
    missing.setBinary(null);
    expect(await createIdentityService(missing.deps).guard({
      expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toEqual({ ok: true, skipped: true });
  });
});

describe('identity login', () => {
  test('code 只进单次 spawn 的 env，不进 argv、不注入 server/app env；复检一致才成功', async () => {
    const fixture = fake();
    fixture.setCli(run(statusJson({
      authenticated: true,
      server_url: `${EXPECTED_SERVER}/`,
      user: { unihub_user_id: EXPECTED_USER },
    })));
    const result = await createIdentityService(fixture.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    });
    expect(result).toEqual({
      ok: true,
      identity: { authenticated: true, unihubUserId: EXPECTED_USER, serverUrl: EXPECTED_SERVER },
    });
    expect(fixture.processCalls).toHaveLength(1);
    const call = fixture.processCalls[0];
    expect(call?.command).toBe(BINARY);
    expect(call?.args).toEqual(['login', '--unihub-handoff']);
    expect(call?.timeoutMs).toBe(5678);
    expect(call?.env.XUANGENE_UNIHUB_HANDOFF).toBe(CODE);
    expect(call?.env.PATH).toBe('C:\\bin');
    expect(call?.env.XUANGENE_SERVER_URL).toBeUndefined();
    expect(call?.env.XUANGENE_APP_URL).toBeUndefined();
    expect(call?.args.join(' ')).not.toContain(CODE);
    expect(JSON.stringify(result)).not.toContain(CODE);
  });

  test('复检仍不一致返回错误码，不做第二轮登录', async () => {
    const fixture = fake();
    fixture.setCli(run(statusJson({
      authenticated: true,
      server_url: EXPECTED_SERVER,
      user: { unihub_user_id: 'other' },
    })));
    const mismatch = await createIdentityService(fixture.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    });
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) throw new Error('expected failure');
    expect(mismatch.code).toBe('identity_mismatch');
    expect(mismatch.message.length).toBeGreaterThan(0);
    expect(fixture.processCalls).toHaveLength(1);

    fixture.setCli(run(statusJson({
      authenticated: true,
      server_url: 'http://other.test',
      user: { unihub_user_id: EXPECTED_USER },
    })));
    expect(await createIdentityService(fixture.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toMatchObject({ ok: false, code: 'server_mismatch' });
  });

  test('CLI 非 0 输出含 code 时 detail/message 脱敏，结果不含 code', async () => {
    const fixture = fake();
    fixture.setProcess(run('', { code: 1, stderr: `exchange failed for ${CODE}\n` }));
    const result = await createIdentityService(fixture.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    });
    expect(result).toMatchObject({ ok: false, code: 'login_failed' });
    if (result.ok) throw new Error('expected failure');
    expect(result.detail).toContain('***');
    expect(result.detail).not.toContain(CODE);
    expect(result.message).not.toContain(CODE);
    expect(JSON.stringify(result)).not.toContain(CODE);
  });

  test('超时、无二进制与未登录复检都返回明确失败', async () => {
    const timeout = fake();
    timeout.setProcess(run('', { timedOut: true, code: -1 }));
    expect(await createIdentityService(timeout.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toMatchObject({ ok: false, code: 'login_failed' });

    const missing = fake();
    missing.setBinary(null);
    expect(await createIdentityService(missing.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toMatchObject({ ok: false, code: 'cli-not-installed' });

    const statusMissing = fake();
    statusMissing.setCli(run(statusJson({ authenticated: false, code: 'not_authenticated' })));
    expect(await createIdentityService(statusMissing.deps).login({
      handoffCode: CODE, expectedUserId: EXPECTED_USER, expectedServerUrl: EXPECTED_SERVER,
    })).toMatchObject({ ok: false, code: 'identity_required' });
  });

  test('单飞锁：并发的第二个身份操作拿 busy，不消耗第二个 code', async () => {
    const lock = createIdentityLock();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let runs = 0;
    const first = lock({ ok: false, code: 'identity_busy' }, async () => {
      runs += 1;
      await gate;
      return { ok: true, id: 1 };
    });
    const second = await lock({ ok: false, code: 'identity_busy' }, async () => {
      runs += 1;
      return { ok: true, id: 2 };
    });
    expect(second).toEqual({ ok: false, code: 'identity_busy' });
    release();
    expect(await first).toEqual({ ok: true, id: 1 });
    expect(runs).toBe(1);
    // The lock is released for the next real action.
    expect(await lock({ ok: false }, async () => 'next')).toBe('next');
  });
});
