import { afterEach, describe, expect, test } from 'bun:test';

import { RELEASE_BASE, releaseBase, selectStaticArtifact } from './release.ts';

const SHA = 'a'.repeat(64);
const manifest = {
  version: '0.4.37.1',
  artifacts: [
    { os: 'windows', arch: 'amd64', format: 'zip', file: 'xuangene-cli-0.4.37.1-windows-amd64.zip', sha256: SHA },
    { os: 'macos', arch: 'arm64', format: 'tar.gz', file: 'xuangene-cli-0.4.37.1-darwin-arm64.tar.gz', sha256: SHA },
  ],
};

type ArtifactPatch = {
  os?: string;
  arch?: string;
  format?: string;
  file?: string;
  sha256?: string;
};

const artifactWith = (patch: ArtifactPatch) => ({
  version: '1.0.0',
  artifacts: [{ os: 'windows', arch: 'amd64', format: 'zip', file: 'x.zip', sha256: SHA, ...patch }],
});

describe('selectStaticArtifact', () => {
  test('裸文件名拼出完整 URL', () => {
    const result = selectStaticArtifact(manifest, 'https://example.test', 'v0.4.37.1', 'windows', 'amd64');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe('0.4.37.1');
      expect(result.artifact.url).toBe('https://example.test/v0.4.37.1/xuangene-cli-0.4.37.1-windows-amd64.zip');
      expect(result.artifact.format).toBe('zip');
      expect(result.artifact.sha256).toBe(SHA);
    }
  });

  test('本平台没有产物是 unsupported-platform，不是错误', () => {
    const result = selectStaticArtifact(manifest, 'https://example.test', 'v1', 'linux', 'arm64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported-platform');
  });

  test('file 含路径分隔符或 .. 一律拒装', () => {
    for (const file of ['../x.exe', 'dir/x.exe', 'dir\\x.exe', '..']) {
      const result = selectStaticArtifact(artifactWith({ file }), 'https://example.test', 'v1', 'windows', 'amd64');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('checksums-incomplete');
    }
  });

  test('sha256 必须是小写 64 位 hex', () => {
    for (const sha256 of ['A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(63)}g`, '']) {
      const result = selectStaticArtifact(artifactWith({ sha256 }), 'https://example.test', 'v1', 'windows', 'amd64');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('checksums-incomplete');
    }
  });

  test('tag 必须是安全的路径段', () => {
    for (const tag of ['../evil', 'v1/2', '..', '']) {
      const result = selectStaticArtifact(manifest, 'https://example.test', tag, 'windows', 'amd64');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('release-check-failed');
    }
  });
});

describe('releaseBase', () => {
  const previous = process.env.XUANGENE_KF_RELEASE_API_BASE;

  afterEach(() => {
    if (previous === undefined) delete process.env.XUANGENE_KF_RELEASE_API_BASE;
    else process.env.XUANGENE_KF_RELEASE_API_BASE = previous;
  });

  test('没有环境变量时用编进包的常量', () => {
    delete process.env.XUANGENE_KF_RELEASE_API_BASE;
    expect(releaseBase()).toBe(RELEASE_BASE);
    expect(releaseBase()).not.toBe(null);
  });

  test('环境变量覆盖并去掉尾部斜杠', () => {
    process.env.XUANGENE_KF_RELEASE_API_BASE = 'http://127.0.0.1:19800/';
    expect(releaseBase()).toBe('http://127.0.0.1:19800');
  });
});

// 现在跑会红：manifest.json 404 时 `update --manifest` 走 assets 回落，url 是
// latest.json 里的绝对地址 `http://113.249.120.24:8981/...`，不经过 base。
// 渠道上传 v1.1.5/manifest.json 后启用；届时断言 count === 6 且每条 host 为
// xuangene.quukk.com、scheme 为 https。红的原因不是 base 没传，而是回落路径
// 不经过 base —— 不要为了变绿把期望值改成 http。
test.skip('渠道上传 manifest 后：--manifest 的 6 条 url 全为 https://xuangene.quukk.com', () => {
  // 需要真实 CLI 与已上传的渠道；保持 skip 直到上传完成。
});

