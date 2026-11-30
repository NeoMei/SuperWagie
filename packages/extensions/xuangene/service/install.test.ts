import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { assertSourceUrl, downloadToFile, fetchSafe, hasExecuteBit, replaceBinary, writeInstallRecord, InstallError } from './install.ts';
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

  test('装出来的版本与清单不一致 → version-mismatch 并回滚', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'xuangene.exe');
    const staged = path.join(dir, 'staged.exe');
    await fs.writeFile(target, 'old');
    await fs.writeFile(staged, 'new');
    let code = '';
    try {
      await replaceBinary({ staged, target, expectVersion: '1.1.7', runVersion: async () => 'v1.1.5' });
    } catch (error) {
      // SAFETY: replaceBinary only throws InstallError.
      code = (error as InstallError).code;
    }
    expect(code).toBe('version-mismatch');
    expect(await fs.readFile(target, 'utf8')).toBe('old');
    expect(await fs.access(`${target}.previous`).then(() => true, () => false)).toBe(false);
  });

  test('版本一致（v 前缀与大小写忽略）→ 正常替换', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'xuangene.exe');
    const staged = path.join(dir, 'staged.exe');
    await fs.writeFile(target, 'old');
    await fs.writeFile(staged, 'new');
    await replaceBinary({ staged, target, expectVersion: '1.1.7', runVersion: async () => 'V1.1.7' });
    expect(await fs.readFile(target, 'utf8')).toBe('new');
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

  test('回滚本身失败 → 原错误码不变，note 是 rollback-failed', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'xuangene.exe');
    const staged = path.join(dir, 'staged.exe');
    await fs.writeFile(target, 'old');
    await fs.writeFile(staged, 'new');
    let calls = 0;
    // target→backup, staged→target, then the rollback backup→target must fail.
    const renameImpl = async (from: string, to: string): Promise<void> => {
      calls += 1;
      if (calls === 3) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      await fs.rename(from, to);
    };
    let thrown: InstallError | null = null;
    try {
      await replaceBinary({ staged, target, expectVersion: '1.1.7', runVersion: async () => '1.1.5', renameImpl });
    } catch (error) {
      // SAFETY: replaceBinary only throws InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('version-mismatch');
    expect(thrown?.note).toBe('rollback-failed');
  });
});

describe('fetchSafe（逐跳检查）', () => {
  const serve = async (handler: http.RequestListener): Promise<{ origin: string; close: () => Promise<void> }> => {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = isAddressInfo(address) ? address.port : 0;
    return {
      origin: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  test('回环内跳转照常跟随', async () => {
    const server = await serve((req, res) => {
      if (req.url === '/a') { res.writeHead(302, { Location: '/b' }); res.end(); return; }
      res.writeHead(200);
      res.end('ok');
    });
    const response = await fetchSafe(`${server.origin}/a`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    await server.close();
  });

  test('第二跳是公网 http → 在跳之前就被拒（insecure-source）', async () => {
    const server = await serve((_req, res) => {
      // TEST-NET-1: unroutable. If the gate let this hop through we would get a
      // network error instead, so the code proves the hop was refused.
      res.writeHead(302, { Location: 'http://192.0.2.1/x.zip' });
      res.end();
    });
    let code = '';
    try {
      await fetchSafe(`${server.origin}/a`);
    } catch (error) {
      // SAFETY: fetchSafe only throws InstallError.
      code = (error as InstallError).code;
    }
    await server.close();
    expect(code).toBe('insecure-source');
  });

  test('跳转超过 5 跳 → download-failed', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(302, { Location: '/loop' });
      res.end();
    });
    let code = '';
    try {
      await fetchSafe(`${server.origin}/loop`);
    } catch (error) {
      // SAFETY: fetchSafe only throws InstallError.
      code = (error as InstallError).code;
    }
    await server.close();
    expect(code).toBe('download-failed');
  });

  test('产物下载同样在第二跳被拒，且不留下文件', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(302, { Location: 'http://192.0.2.1/x.zip' });
      res.end();
    });
    const dir = await tempDir();
    const destination = path.join(dir, 'artifact.zip');
    let code = '';
    try {
      await downloadToFile(`${server.origin}/artifact.zip`, destination);
    } catch (error) {
      // SAFETY: downloadToFile only throws InstallError.
      code = (error as InstallError).code;
    }
    await server.close();
    expect(code).toBe('insecure-source');
    expect(await fs.access(destination).then(() => true, () => false)).toBe(false);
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
    const result = selectArtifact({ ok: true, version: '1.0.0', artifacts: [{ os: 'windows', arch: 'amd64', format: 'zip', url: 'https://x/a.zip' }] }, 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('checksums-incomplete');
  });

  test('缺 version → release-inconsistent（否则装完的版本核对整条失效）', () => {
    const result = selectArtifact({
      ok: true,
      artifacts: [{ os: 'windows', arch: 'amd64', format: 'zip', url: 'https://x/a.zip', sha256: 'a'.repeat(64) }],
    }, 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('release-inconsistent');
  });

  test('CLI 失败原样透传 code', () => {
    const result = selectArtifact({ ok: false, code: 'release-check-failed', message: 'x' }, 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('release-check-failed');
  });
});
