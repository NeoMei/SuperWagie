import { describe, expect, test } from 'bun:test';

import { buildCliEnv, isCleanReleaseVersion, parseCliVersion, runProcess } from './cli.ts';
import { RELEASE_BASE } from './release.ts';

describe('parseCliVersion', () => {
  test('JSON 输出取 version 字段', () => {
    expect(parseCliVersion(JSON.stringify({ version: 'v0.4.37' }))).toBe('v0.4.37');
    expect(parseCliVersion(JSON.stringify({ version: '0.4.37.1' }))).toBe('0.4.37.1');
  });

  test('纯文本输出抓第一个版本号 token', () => {
    expect(parseCliVersion('xuangene version v0.4.37\n')).toBe('v0.4.37');
    expect(parseCliVersion('xuangene 0.4.37.1 (commit 5be2c4f3)')).toBe('v0.4.37.1');
  });

  test('没有版本号时返回 null', () => {
    expect(parseCliVersion('dev')).toBe(null);
    expect(parseCliVersion('')).toBe(null);
  });
});

describe('isCleanReleaseVersion', () => {
  test('允许干净的发布版号（含前导 v）', () => {
    expect(isCleanReleaseVersion('v0.4.37.1')).toBe(true);
    expect(isCleanReleaseVersion(' 0.4.37 ')).toBe(true);
    expect(isCleanReleaseVersion('0.4.37.1')).toBe(true);
  });

  test('dev / rc / 哈希 / dirty / 缺失一律不自动升', () => {
    for (const version of ['dev', '1.2.0-rc1', '0.4.37-3-g5be2c4f3', '0.4.37-dirty', 'v0.4', '', null]) {
      expect(isCleanReleaseVersion(version)).toBe(false);
    }
  });
});

describe('buildCliEnv 信任边界', () => {
  test('用户 XUANGENE_* 不进子进程；base 只来自显式参数（读子进程真实 env）', async () => {
    const env = buildCliEnv(
      { ...process.env, XUANGENE_ADMIN_TOKEN: 'leak-me', XUANGENE_KF_RELEASE_API_BASE: 'http://127.0.0.1:8080/x' },
      '/x/xuangene',
      'unknown',
      'https://base.test/api',
    );
    expect(env.XUANGENE_ADMIN_TOKEN).toBeUndefined();
    // The environment is not a channel: the explicit argument wins, always.
    expect(env.XUANGENE_KF_RELEASE_API_BASE).toBe('https://base.test/api');

    const run = await runProcess('node', ['-p', 'JSON.stringify(process.env)'], 8000, env);
    expect(run.code).toBe(0);
    expect(run.stdout).not.toContain('leak-me');
    expect(run.stdout).not.toContain('XUANGENE_ADMIN_TOKEN');
    expect(run.stdout).toContain('XUANGENE_KF_RELEASE_API_BASE');
  });

  test('生产调用点传的就是编进包的常量', () => {
    const env = buildCliEnv({ PATH: 'C:\\bin' }, '/x/xuangene', 'unknown', RELEASE_BASE);
    expect(env.XUANGENE_KF_RELEASE_API_BASE).toBe(RELEASE_BASE);
  });
});
