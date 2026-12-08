// The machine-level install lock is the only thing install.ts still owns after
// the first-install download moved into the release's own installer script.
import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { InstallError, acquireInstallLock } from './install.ts';

const tempDir = async (): Promise<string> => fs.mkdtemp(path.join(os.tmpdir(), 'xg-lock-'));

const codeOf = async <T>(run: () => Promise<T>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    // SAFETY: every throw path here is InstallError.
    return (error as InstallError).code;
  }
  return '';
};

describe('acquireInstallLock', () => {
  test('同一目标只能占一个，第二个报 busy', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const release = await acquireInstallLock(target);
    const second = await codeOf(() => acquireInstallLock(target));
    expect(second).toBe('busy');
    await release();
    const third = await acquireInstallLock(target);
    await third();
  });

  test('mtime 超时但持有者还活着 → 仍然 busy（慢安装不能被抢）', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    await fs.writeFile(lock, `${process.pid}:slow-install`);
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    expect(await codeOf(() => acquireInstallLock(target))).toBe('busy');
  });

  test('持有者进程已退出 → 立刻接管，不等 mtime 过期', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const deadPid = child.pid ?? 0;
    await new Promise<void>((resolve) => { child.on('exit', () => resolve()); });
    await fs.writeFile(lock, `${deadPid}:crashed`);
    // Fresh mtime: only the pid check can tell this lock is abandoned.
    const release = await acquireInstallLock(target);
    await release();
    expect(await fs.access(lock).then(() => true, () => false)).toBe(false);
  });

  test('锁内容读不出来（旧格式 / 空文件）按 mtime 接管，不卡死', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    await fs.writeFile(lock, '');
    const old = new Date(Date.now() - 11 * 60_000);
    await fs.utimes(lock, old, old);
    const release = await acquireInstallLock(target);
    await release();
  });

  test('锁内容读不出来且刚写 → 按 mtime 判 busy', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    await fs.writeFile(`${target}.lock`, '');
    expect(await codeOf(() => acquireInstallLock(target))).toBe('busy');
  });

  test('release 只删自己写的锁', async () => {
    const target = path.join(await tempDir(), 'xuangene.exe');
    const lock = `${target}.lock`;
    const release = await acquireInstallLock(target);
    await fs.writeFile(lock, 'someone-else:token');
    await release();
    expect(await fs.access(lock).then(() => true, () => false)).toBe(true);
  });
});
