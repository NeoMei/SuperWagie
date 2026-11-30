import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { assertSourceUrl, downloadToFile, hasExecuteBit, replaceBinary, writeInstallRecord, InstallError } from './install.ts';
import { selectArtifact } from './release.ts';

const tempDir = async (): Promise<string> => fs.mkdtemp(path.join(os.tmpdir(), 'xg-test-'));

describe('assertSourceUrl', () => {
  test('https 放行', () => {
    expect(assertSourceUrl('https://example.com/a.zip').host).toBe('example.com');
  });

  test('回环 http 放行', () => {
    for (const url of ['http://127.0.0.1:19800/x', 'http://127.0.0.2/x', 'http://localhost/x', 'http://localhost./x', 'http://[::1]:1/x']) {
      expect(assertSourceUrl(url).protocol).toBe('http:');
    }
  });

  test('其它 http 与 file 拒绝', () => {
    for (const url of ['http://192.168.1.2/x', 'http://example.com/x', 'file:///etc/passwd']) {
      let code = '';
      try { assertSourceUrl(url); } catch (error) {
        // SAFETY: the only throw path in assertSourceUrl is InstallError.
        code = (error as InstallError).code;
      }
      expect(code).toBe('insecure-source');
    }
  });

  test('解析不了就拒，不猜', () => {
    for (const url of ['', 'not a url', 'https://']) {
      let code = '';
      try { assertSourceUrl(url); } catch (error) {
        // SAFETY: the only throw path in assertSourceUrl is InstallError.
        code = (error as InstallError).code;
      }
      expect(code).toBe('insecure-source');
    }
  });
});

describe('hasExecuteBit', () => {
  test('官方 tar.gz 的 000666 判为不可执行', () => {
    expect(hasExecuteBit(0o666)).toBe(false);
    expect(hasExecuteBit(0o644)).toBe(false);
  });

  test('chmod 后的 0755 判为可执行', () => {
    expect(hasExecuteBit(0o755)).toBe(true);
    expect(hasExecuteBit(0o744)).toBe(true);
  });
});

const isAddressInfo = (address: string | AddressInfo | null): address is AddressInfo => (
  address !== null && String(address) !== address
);

describe('downloadToFile', () => {
  const serve = async (handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> => {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = isAddressInfo(address) ? address.port : 0;
    return {
      url: `http://127.0.0.1:${port}/artifact.zip`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  test('流式写盘并返回 sha256，进度带总量', async () => {
    const payload = Buffer.from('x'.repeat(4096));
    const server = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Length': String(payload.length) });
      res.end(payload);
    });
    const dir = await tempDir();
    const destination = path.join(dir, 'artifact.bin');
    const progress: Array<{ bytes: number; total: number | null }> = [];
    const digest = await downloadToFile(server.url, destination, { progress: (phase, bytes, total) => { if (phase === 'download') progress.push({ bytes, total }); } });
    await server.close();
    expect(digest).toBe(createHash('sha256').update(payload).digest('hex'));
    expect((await fs.readFile(destination)).length).toBe(4096);
    expect(progress.at(-1)?.bytes).toBe(4096);
    expect(progress.at(-1)?.total).toBe(4096);
  });

  test('空闲超时 → download-failed', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200);
      res.write('partial');
      // Never finish: the client must give up after the idle window.
    });
    const dir = await tempDir();
    let code = '';
    try {
      await downloadToFile(server.url, path.join(dir, 'x.bin'), { idleMs: 150 });
    } catch (error) {
      // SAFETY: downloadToFile only throws InstallError.
      code = (error as InstallError).code;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    await server.close();
    expect(code).toBe('download-failed');
    expect(fs.access(path.join(dir, 'x.bin')).then(() => true, () => false)).resolves.toBe(false);
  });

  test('HTTP 错误 → download-failed', async () => {
    const server = await serve((_req, res) => { res.writeHead(503); res.end('no'); });
    const dir = await tempDir();
    let code = '';
    try { await downloadToFile(server.url, path.join(dir, 'x.bin')); } catch (error) {
      // SAFETY: downloadToFile only throws InstallError.
      code = (error as InstallError).code;
    }
    await server.close();
    expect(code).toBe('download-failed');
  });
});

describe('replaceBinary', () => {
  test('新二进制验不过 → 回滚旧文件并报 binary-not-runnable', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'xuangene.exe');
    const staged = path.join(dir, 'staged.exe');
    await fs.writeFile(target, 'old');
    await fs.writeFile(staged, 'new');
    let code = '';
    try {
      await replaceBinary({ staged, target, runVersion: async () => null });
    } catch (error) {
      // SAFETY: replaceBinary only throws InstallError.
      code = (error as InstallError).code;
    }
    expect(code).toBe('binary-not-runnable');
    expect(await fs.readFile(target, 'utf8')).toBe('old');
  });

  test('验得过 → 替换并清掉备份', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'xuangene.exe');
    const staged = path.join(dir, 'staged.exe');
    await fs.writeFile(target, 'old');
    await fs.writeFile(staged, 'new');
    await replaceBinary({ staged, target, runVersion: async () => '0.4.37.1' });
    expect(await fs.readFile(target, 'utf8')).toBe('new');
    expect(await fs.access(`${target}.previous`).then(() => true, () => false)).toBe(false);
  });
});

describe('writeInstallRecord', () => {
  test('只写 path 字段', async () => {
    const dir = await tempDir();
    const record = path.join(dir, 'xuangene', 'install.json');
    await writeInstallRecord(record, 'C:\\x\\xuangene.exe');
    expect(JSON.parse(await fs.readFile(record, 'utf8'))).toEqual({ path: 'C:\\x\\xuangene.exe' });
  });
});

describe('selectArtifact', () => {
  const manifest = {
    ok: true,
    version: '0.4.37.1',
    artifacts: [
      { os: 'windows', arch: 'amd64', format: 'zip', url: 'http://127.0.0.1:19800/a.zip', sha256: 'A'.repeat(64) },
      { os: 'linux', arch: 'arm64', format: 'tar.gz', url: 'https://x/b.tgz', sha256: 'b'.repeat(64) },
    ],
  };

  test('按宿主平台选一条', () => {
    const result = selectArtifact(manifest, 'windows', 'amd64');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.artifact.url).toBe('http://127.0.0.1:19800/a.zip');
      expect(result.artifact.sha256).toBe('a'.repeat(64));
      expect(result.version).toBe('0.4.37.1');
    }
  });

  test('没有宿主平台 → unsupported-platform', () => {
    const result = selectArtifact(manifest, 'macos', 'arm64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported-platform');
  });

  test('缺 sha256 → checksums-incomplete', () => {
    const result = selectArtifact({ ok: true, artifacts: [{ os: 'windows', arch: 'amd64', format: 'zip', url: 'https://x/a.zip' }] }, 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('checksums-incomplete');
  });

  test('CLI 失败原样透传 code', () => {
    const result = selectArtifact({ ok: false, code: 'release-check-failed', message: 'x' }, 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('release-check-failed');
  });
});
