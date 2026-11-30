import { describe, expect, test } from 'bun:test';

import { isCleanReleaseVersion, parseCliVersion } from './cli.ts';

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
