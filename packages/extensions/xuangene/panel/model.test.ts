import { describe, expect, test } from 'bun:test';

import { archMismatch, kindOf, normalizeCheck, normalizeJob, normalizeStatus, versionMismatch } from './model.ts';

describe('normalizeStatus', () => {
  test('最小桩 {"ok":true,"binary":null} 不抛异常', () => {
    const status = normalizeStatus({ ok: true, binary: null });
    expect(status.ok).toBe(true);
    expect(status.binary).toBe(null);
    expect(status.running.running).toBe(false);
    expect(status.running.state).toBe('unknown');
    expect(status.autostart.state).toBe('unknown');
    expect(status.platform.hostname).toBe('');
    expect(status.busy).toBe(null);
    expect(status.installAvailable).toBe(false);
  });

  test('安装源已配置时 installAvailable 为 true', () => {
    expect(normalizeStatus({ ok: true, binary: null, installAvailable: true }).installAvailable).toBe(true);
  });

  test('非对象输入不抛异常', () => {
    for (const input of [null, undefined, 'x', 42, []]) {
      expect(normalizeStatus(input).ok).toBe(false);
    }
  });

  test('缺清 binary 内的键', () => {
    const status = normalizeStatus({ ok: true, binary: { path: 'C:\\x.exe' } });
    expect(status.binary?.path).toBe('C:\\x.exe');
    expect(status.binary?.installedVersion).toBe(null);
  });

  test('lastError 缺键为 null，有值按对象读取', () => {
    expect(normalizeStatus({ ok: true, binary: null }).lastError).toBe(null);
    expect(normalizeStatus({ ok: true, binary: null, lastError: { code: 'release-check-failed', message: 'HTTP 404' } }).lastError)
      .toEqual({ code: 'release-check-failed', message: 'HTTP 404' });
  });
});

describe('kindOf', () => {
  test('未安装', () => {
    expect(kindOf(normalizeStatus({ ok: true, binary: null, reason: 'cli-not-installed' }))).toBe('not-installed');
  });

  test('已停止', () => {
    expect(kindOf(normalizeStatus({ ok: true, binary: { path: 'x' }, running: { running: false } }))).toBe('stopped');
  });

  test('运行中', () => {
    expect(kindOf(normalizeStatus({ ok: true, binary: { path: 'x' }, running: { running: true } }))).toBe('running');
  });

  test('无响应', () => {
    expect(kindOf(normalizeStatus({ ok: false, code: 'daemon-timeout', binary: { path: 'x' } }))).toBe('unresponsive');
  });

  test('其它错误', () => {
    expect(kindOf(normalizeStatus({ ok: false, code: 'binary-not-runnable', binary: { path: 'x' } }))).toBe('error');
  });
});

describe('mismatch checks', () => {
  test('运行的比磁盘旧', () => {
    const status = normalizeStatus({ ok: true, binary: { installedVersion: '1.2.0' }, running: { running: true, version: '1.1.7' } });
    expect(versionMismatch(status)).toEqual({ running: '1.1.7', disk: '1.2.0' });
  });

  test('版本一致或任一缺失时不提示', () => {
    expect(versionMismatch(normalizeStatus({ ok: true, binary: { installedVersion: '1.2.0' }, running: { version: '1.2.0' } }))).toBe(null);
    expect(versionMismatch(normalizeStatus({ ok: true, binary: { installedVersion: null }, running: { version: '1.1.7' } }))).toBe(null);
  });

  test('架构不一致', () => {
    const status = normalizeStatus({ ok: true, binary: { arch: 'arm64' }, platform: { arch: 'amd64' } });
    expect(archMismatch(status)).toEqual({ binary: 'arm64', host: 'amd64' });
    expect(archMismatch(normalizeStatus({ ok: true, binary: { arch: 'amd64' }, platform: { arch: 'amd64' } }))).toBe(null);
  });
});

describe('normalizeCheck', () => {
  test('有新版本', () => {
    expect(normalizeCheck({ ok: true, update_available: true, latest: '0.4.37.1', reason: 'newer-available' }))
      .toEqual({ available: true, latest: '0.4.37.1', checkReason: 'newer-available', errorCode: null });
  });

  test('dev 构建不提示更新', () => {
    expect(normalizeCheck({ ok: true, update_available: false, latest: null, reason: 'dev-build' }).available).toBe(false);
  });

  test('payload 错误', () => {
    expect(normalizeCheck({ ok: false, code: 'release-check-failed' })).toEqual({ available: false, latest: null, checkReason: null, errorCode: 'release-check-failed' });
  });

  test('非对象输入不抛异常', () => {
    for (const input of [null, undefined, 3, 'x']) {
      expect(normalizeCheck(input).available).toBe(false);
    }
  });
});

describe('normalizeJob', () => {
  test('下载进度', () => {
    expect(normalizeJob({ state: 'running', phase: 'download', bytes: 1024, total: 2048 }))
      .toEqual({ state: 'running', phase: 'download', bytes: 1024, total: 2048, errorCode: null, errorMessage: null });
  });

  test('失败带 code 与文案', () => {
    const job = normalizeJob({ state: 'failed', phase: 'verify', error: { code: 'checksum-mismatch', message: 'x' } });
    expect(job.state).toBe('failed');
    expect(job.errorCode).toBe('checksum-mismatch');
    expect(job.errorMessage).toBe('x');
  });

  test('缺键宽容', () => {
    expect(normalizeJob(null)).toEqual({ state: 'unknown', phase: 'download', bytes: 0, total: null, errorCode: null, errorMessage: null });
  });

  test('job 404：顶层 code 必须读出来，否则面板只剩「状态未知」', () => {
    const job = normalizeJob({ ok: false, code: 'job-interrupted' });
    expect(job.state).toBe('unknown');
    expect(job.errorCode).toBe('job-interrupted');
    expect(job.errorMessage).toBe(null);
  });

  test('已知状态不读顶层 code（那是响应错误，不是 job 错误）', () => {
    expect(normalizeJob({ state: 'running', code: 'unauthorized' }).errorCode).toBe(null);
  });
});
