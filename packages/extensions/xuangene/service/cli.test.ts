import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

import { describe, expect, test } from 'bun:test';

import {
  buildCliEnv, detectManagedBy, installRecordPath, isCleanReleaseVersion, parseCliVersion,
  resolveBinary, runProcess,
} from './cli.ts';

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
  test('用户 XUANGENE_* 不进子进程；渠道不由环境覆盖（读子进程真实 env）', async () => {
    const env = buildCliEnv(
      { ...process.env, XUANGENE_ADMIN_TOKEN: 'leak-me', XUANGENE_KF_RELEASE_API_BASE: 'http://127.0.0.1:8080/x' },
      '/x/xuangene',
      'unknown',
    );
    expect(env.XUANGENE_ADMIN_TOKEN).toBeUndefined();
    // The CLI's own baked channel is the only one; the environment never overrides it.
    expect(env.XUANGENE_KF_RELEASE_API_BASE).toBeUndefined();

    const run = await runProcess('node', ['-p', 'JSON.stringify(process.env)'], 8000, env);
    expect(run.code).toBe(0);
    expect(run.stdout).not.toContain('leak-me');
    expect(run.stdout).not.toContain('XUANGENE_ADMIN_TOKEN');
    expect(run.stdout).not.toContain('XUANGENE_KF_RELEASE_API_BASE');
  });

  test('PATH 仍透传，XUANGENE_* 一个都不透传', () => {
    const env = buildCliEnv(
      { PATH: '/usr/bin', XUANGENE_ADMIN_TOKEN: 't', XUANGENE_KF_RELEASE_API_BASE: 'http://x', XUANGENE_PORT: '1' },
      '/x/xuangene',
      'download',
    );
    expect(env.PATH).toBe(`/x${path.delimiter}/usr/bin`);
    expect(Object.keys(env).filter((key) => key.startsWith('XUANGENE_'))).toEqual([]);
  });

  test('代理变量放行：企业网下 setup 的 /config 与 daemon 预检才有路可走', () => {
    const env = buildCliEnv(
      { PATH: '/usr/bin', HTTPS_PROXY: 'http://proxy:8080', https_proxy: 'http://proxy:8080', NO_PROXY: 'localhost' },
      '/x/xuangene',
      'download',
    );
    expect(env.HTTPS_PROXY).toBe('http://proxy:8080');
    expect(env.https_proxy).toBe('http://proxy:8080');
    expect(env.NO_PROXY).toBe('localhost');
  });
});

const restoreEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

describe('官方安装脚本写的 install.json', () => {
  test('路径与记录一致时，managedBy 判成 download（升级入口靠它）', async () => {
    // installRecordPath only reads the APPDATA/LOCALAPPDATA pair on Windows.
    if (process.platform !== 'win32') return;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xg-record-'));
    const appData = path.join(root, 'Roaming');
    const localAppData = path.join(root, 'Local');
    const binary = path.join(localAppData, 'xuangene', 'bin', 'xuangene.exe');
    await fs.mkdir(path.dirname(binary), { recursive: true });
    await fs.writeFile(binary, 'bin');
    await fs.mkdir(path.join(appData, 'xuangene'), { recursive: true });
    // Exactly what kf_install.ps1 writes: compact UTF-8, no BOM, only `path`.
    await fs.writeFile(path.join(appData, 'xuangene', 'install.json'), JSON.stringify({ path: binary }));

    const savedAppData = process.env.APPDATA;
    const savedLocal = process.env.LOCALAPPDATA;
    process.env.APPDATA = appData;
    process.env.LOCALAPPDATA = localAppData;
    try {
      expect(installRecordPath()).toBe(path.join(appData, 'xuangene', 'install.json'));
      expect(resolveBinary()).toBe(binary);
      expect(await detectManagedBy(binary)).toBe('download');
    } finally {
      restoreEnv('APPDATA', savedAppData);
      restoreEnv('LOCALAPPDATA', savedLocal);
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
