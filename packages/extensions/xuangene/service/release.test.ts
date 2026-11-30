import { describe, expect, test } from 'bun:test';

import { RELEASE_BASE, selectStaticArtifact } from './release.ts';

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
    const result = selectStaticArtifact(manifest, 'https://example.test', 'v0.4.37.1', 'linux', 'arm64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported-platform');
  });

  test('清单缺 version 就拒装（否则装完的版本核对整条失效）', () => {
    const result = selectStaticArtifact({ artifacts: manifest.artifacts }, 'https://example.test', 'v0.4.37.1', 'windows', 'amd64');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('release-inconsistent');
  });

  test('清单 version 与 tag 不一致就拒装', () => {
    for (const version of ['1.0.1', 'v2.0.0', '']) {
      const result = selectStaticArtifact({ ...manifest, version }, 'https://example.test', 'v0.4.37.1', 'windows', 'amd64');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('release-inconsistent');
    }
  });

  test('version 与 tag 只差前导 v 与大小写时仍接受', () => {
    const result = selectStaticArtifact({ ...manifest, version: 'V0.4.37.1' }, 'https://example.test', 'v0.4.37.1', 'windows', 'amd64');
    expect(result.ok).toBe(true);
  });

  test('file 含路径分隔符或 .. 一律拒装', () => {
    for (const file of ['../x.exe', 'dir/x.exe', 'dir\\x.exe', '..']) {
      const result = selectStaticArtifact(artifactWith({ file }), 'https://example.test', 'v1.0.0', 'windows', 'amd64');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('checksums-incomplete');
    }
  });

  test('sha256 必须是小写 64 位 hex', () => {
    for (const sha256 of ['A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(63)}g`, '']) {
      const result = selectStaticArtifact(artifactWith({ sha256 }), 'https://example.test', 'v1.0.0', 'windows', 'amd64');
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

test('渠道只有一个常量，且是 https', () => {
  expect(RELEASE_BASE).toBe('https://xuangene.quukk.com/api/kf/cli/releases');
});

// 现在跑会红：manifest.json 404 时 `update --manifest` 走 assets 回落，url 是
// latest.json 里的绝对地址 `http://113.249.120.24:8981/...`，不经过 base。
// 渠道上传 v1.1.5/manifest.json 后启用；届时断言 count === 6 且每条 host 为
// xuangene.quukk.com、scheme 为 https。红的原因不是 base 没传，而是回落路径
// 不经过 base —— 不要为了变绿把期望值改成 http。
test.skip('渠道上传 manifest 后：--manifest 的 6 条 url 全为 https://xuangene.quukk.com', () => {
  // 需要真实 CLI 与已上传的渠道；保持 skip 直到上传完成。
});

