import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  readExecutableArchitecture,
  stageComputerUseRuntimes,
  verifyComputerUseResources,
} from './prepare-computer-use-runtimes.mjs';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const fakeMachOBinary = (arch = 'arm64') => {
  const buf = Buffer.alloc(64);
  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
  return buf;
};

const fakeElfBinary = (arch = 'x64') => {
  const buf = Buffer.alloc(64);
  buf.write('\x7fELF', 0, 'latin1');
  buf[4] = 2;
  buf[5] = 1;
  buf.writeUInt16LE(arch === 'x64' ? 62 : 183, 18);
  return buf;
};

test('readExecutableArchitecture detects Mach-O and ELF architectures', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cu-arch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const macho = path.join(root, 'cua-driver');
  fs.writeFileSync(macho, fakeMachOBinary('arm64'));
  assert.equal(readExecutableArchitecture(macho, 'darwin'), 'arm64');

  const elf = path.join(root, 'bsk');
  fs.writeFileSync(elf, fakeElfBinary('x64'));
  assert.equal(readExecutableArchitecture(elf, 'linux'), 'x64');
  assert.equal(readExecutableArchitecture(elf, 'darwin'), null);
});

test('stageComputerUseRuntimes verifies archive digests, excludes app bundle bloat, and rejects tampering', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cu-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const archiveSrc = path.join(root, 'archive-src');
  const cuaSubdir = path.join(archiveSrc, 'cua-driver-rs-0.73.7-darwin-arm64');
  fs.mkdirSync(path.join(cuaSubdir, 'CuaDriver.app', 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(cuaSubdir, 'cua-driver'), fakeMachOBinary('arm64'));
  fs.writeFileSync(path.join(cuaSubdir, 'cua-cursor-theme'), fakeMachOBinary('arm64'));
  fs.writeFileSync(path.join(cuaSubdir, 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'), fakeMachOBinary('arm64'));
  fs.writeFileSync(path.join(cuaSubdir, 'libcua_driver_sdk.dylib'), 'unused sdk dylib');
  fs.writeFileSync(path.join(cuaSubdir, 'LICENSE'), 'MIT Cua');
  fs.writeFileSync(path.join(cuaSubdir, 'THIRD_PARTY_NOTICES.md'), 'Notices');

  const cuaTar = path.join(root, 'cua-driver-rs-0.73.7-darwin-arm64.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', cuaTar, '-C', archiveSrc, 'cua-driver-rs-0.73.7-darwin-arm64']).status, 0);

  const bskSrc = path.join(root, 'bsk-src');
  fs.mkdirSync(bskSrc, { recursive: true });
  fs.writeFileSync(path.join(bskSrc, 'bsk'), fakeMachOBinary('arm64'));
  const bskTar = path.join(root, 'bsk-v0.6.0-aarch64-apple-darwin.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', bskTar, '-C', bskSrc, 'bsk']).status, 0);

  const licensesDir = path.join(root, 'licenses');
  fs.mkdirSync(licensesDir, { recursive: true });
  fs.writeFileSync(path.join(licensesDir, 'CuaDriver-LICENSE'), 'MIT Cua Fallback');
  fs.writeFileSync(path.join(licensesDir, 'BrowserSkill-LICENSE'), 'MIT Tencent');

  const lockFile = path.join(root, 'runtimes.lock.json');
  fs.writeFileSync(lockFile, JSON.stringify({
    schemaVersion: 1,
    cuaDriver: {
      version: '0.73.7',
      tag: 'cua-driver-rs-v0.73.7',
      repository: 'https://github.com/trycua/cua',
      targets: {
        'darwin-arm64': {
          filename: 'cua-driver-rs-0.73.7-darwin-arm64.tar.gz',
          url: 'https://example.invalid/cua.tar.gz',
          sha256: sha256(fs.readFileSync(cuaTar)),
        },
      },
    },
    browserskill: {
      version: '0.6.0',
      tag: 'cli-v0.6.0',
      repository: 'https://github.com/Tencent/BrowserSkill',
      targets: {
        'darwin-arm64': {
          filename: 'bsk-v0.6.0-aarch64-apple-darwin.tar.gz',
          url: 'https://example.invalid/bsk.tar.gz',
          sha256: sha256(fs.readFileSync(bskTar)),
        },
      },
    },
  }));

  const resourcesRoot = path.join(root, 'resources');
  const cacheRoot = path.join(root, 'cache');
  fs.mkdirSync(path.join(resourcesRoot, 'cua-driver'), { recursive: true });
  fs.writeFileSync(path.join(resourcesRoot, 'cua-driver', '.gitkeep'), '');
  fs.mkdirSync(path.join(resourcesRoot, 'browserskill'), { recursive: true });
  fs.writeFileSync(path.join(resourcesRoot, 'browserskill', '.gitkeep'), '');

  const download = async (url, destination) => {
    fs.copyFileSync(url.includes('cua') ? cuaTar : bskTar, destination);
  };

  const staged = await stageComputerUseRuntimes({
    platform: 'darwin',
    architecture: 'arm64',
    resourcesRoot,
    cacheRoot,
    lockFile,
    licensesDir,
    download,
    skipRuntimeProbe: true,
  });

  assert.equal(staged.cua.reused, false);
  assert.equal(staged.browserskill.reused, false);
  assert.equal(fs.existsSync(path.join(resourcesRoot, 'cua-driver', '.gitkeep')), true);
  assert.equal(fs.existsSync(path.join(resourcesRoot, 'cua-driver', 'CuaDriver.app')), false);
  assert.equal(fs.existsSync(path.join(resourcesRoot, 'cua-driver', 'libcua_driver_sdk.dylib')), false);
  assert.equal(fs.existsSync(path.join(resourcesRoot, 'cua-driver', 'cua-cursor-theme')), true);
  assert.equal(fs.readFileSync(path.join(resourcesRoot, 'browserskill', 'LICENSE'), 'utf8'), 'MIT Tencent');

  const second = await stageComputerUseRuntimes({
    platform: 'darwin',
    architecture: 'arm64',
    resourcesRoot,
    cacheRoot,
    lockFile,
    licensesDir,
    download: async () => { throw new Error('Should reuse verified staged resources'); },
    skipRuntimeProbe: true,
  });
  assert.equal(second.cua.reused, true);
  assert.equal(second.browserskill.reused, true);

  assert.throws(
    () => verifyComputerUseResources(resourcesRoot, { platform: 'darwin', arch: 'x64', lockFile }),
    /does not match expected darwin-x64/,
  );

  fs.appendFileSync(path.join(resourcesRoot, 'browserskill', 'bsk'), 'tampered');
  assert.throws(
    () => verifyComputerUseResources(resourcesRoot, { platform: 'darwin', arch: 'arm64', lockFile }),
    /integrity mismatch|hash mismatch/,
  );
});
