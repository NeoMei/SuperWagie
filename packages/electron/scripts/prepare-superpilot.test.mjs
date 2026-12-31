import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { stageSuperPilotResource } from './prepare-superpilot.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superpilot-pack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destDir = path.join(root, 'dest');
  fs.mkdirSync(destDir);
  return { sourceDir: root, destDir, target: 'darwin-arm64', kwsDir: '', vadDir: '', tinyAsrDir: '' };
}

test('rejects a missing or changed explicit stop model before replacing the engine', (t) => {
  const options = fixture(t);
  const engine = path.join(options.destDir, 'superpilot');
  fs.writeFileSync(engine, 'existing');
  const stage = () => stageSuperPilotResource({ ...options, kwsDir: options.sourceDir });
  assert.throws(stage, /stop model/);
  fs.writeFileSync(path.join(options.sourceDir, 'tokens.txt'), 'unexpected');
  assert.throws(stage, /stop model/);
  assert.equal(fs.readFileSync(engine, 'utf8'), 'existing');
});

test('a partial cached model cannot silently travel with a new package', (t) => {
  const options = fixture(t);
  fs.writeFileSync(path.join(options.destDir, 'stop-tokens.txt'), 'partial');
  assert.throws(() => stageSuperPilotResource(options), /stop model/);
});

test('speech detection requires a pinned model and its license as a pair', (t) => {
  const options = fixture(t);
  fs.writeFileSync(path.join(options.destDir, 'silero_vad.onnx'), 'changed');
  assert.throws(() => stageSuperPilotResource(options), /speech detector/);
  assert.throws(() => stageSuperPilotResource({ ...options, vadDir: options.sourceDir }), /speech detector/);
});

test('tinyasr model requires pinned zh.tzf.gz and silero_vad.onnx.gz as a pair', (t) => {
  const options = fixture(t);
  fs.writeFileSync(path.join(options.destDir, 'zh.tzf.gz'), 'corrupted');
  assert.throws(() => stageSuperPilotResource(options), /tinyasr model/);
  assert.throws(() => stageSuperPilotResource({ ...options, tinyAsrDir: options.sourceDir }), /tinyasr model/);
});

test('an explicit missing release never reuses a cached build', (t) => {
  const options = fixture(t);
  const sourceBinary = path.join(options.sourceDir, 'missing');
  assert.throws(() => stageSuperPilotResource({ ...options, sourceBinary }), /Missing explicit/);
});

test('failed Developer ID signing preserves the entire previous resource set', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const options = fixture(t);
  const sourceBinary = path.join(options.sourceDir, 'bad-binary');
  fs.writeFileSync(sourceBinary, 'invalid binary');
  const files = ['superpilot', 'manifest.json', 'superpilot.default.toml', 'LICENSE'];
  for (const file of files) fs.writeFileSync(path.join(options.destDir, file), 'original-' + file);
  const oldIdentity = process.env.SUPERPILOT_CODESIGN_IDENTITY;
  try {
    process.env.SUPERPILOT_CODESIGN_IDENTITY = 'SuperPilot nonexistent test identity';
    assert.throws(() => stageSuperPilotResource({ ...options, sourceBinary }), /Developer ID/);
    process.env.SUPERPILOT_CODESIGN_IDENTITY = '-';
    assert.throws(() => stageSuperPilotResource({ ...options, sourceBinary }), /requires a Developer ID/);
  } finally {
    if (oldIdentity === undefined) delete process.env.SUPERPILOT_CODESIGN_IDENTITY;
    else process.env.SUPERPILOT_CODESIGN_IDENTITY = oldIdentity;
  }
  for (const file of files) assert.equal(fs.readFileSync(path.join(options.destDir, file), 'utf8'), 'original-' + file);
  assert.deepEqual(fs.readdirSync(options.sourceDir).sort(), ['bad-binary', 'dest']);
});

test('the replacement contains its own manifest and supports verified cache reuse', (t) => {
  const options = fixture(t);
  const sourceBinary = path.join(options.sourceDir, 'release');
  fs.writeFileSync(sourceBinary, 'replacement');
  fs.writeFileSync(path.join(options.sourceDir, 'LICENSE'), 'current license');
  fs.writeFileSync(path.join(options.destDir, 'manifest.json'), 'old manifest');
  const calls = [];
  if (process.platform === 'darwin') {
    // Exercise the file transaction independently of the machine's signing key.
    t.mock.method(childProcess, 'spawnSync', (exe, args) => {
      assert.equal(exe, '/usr/bin/codesign');
      assert.ok(args.at(-1).startsWith(options.sourceDir + path.sep));
      calls.push(args[0]);
      return { status: 0 };
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
  }
  const stage = () => stageSuperPilotResource({ ...options, sourceBinary });
  const first = stage();
  assert.equal(first.reused, false);
  const manifest = JSON.parse(fs.readFileSync(path.join(options.destDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest, first.manifest);
  assert.equal(fs.readFileSync(path.join(options.destDir, manifest.binary), 'utf8'), 'replacement');
  assert.equal(stage().reused, true);
  if (process.platform === 'darwin') assert.deepEqual(calls, ['--force', '--verify', '--verify']);
  fs.writeFileSync(path.join(options.destDir, 'LICENSE'), 'corrupt cache');
  assert.equal(stage().reused, false);
  assert.equal(fs.readFileSync(path.join(options.destDir, 'LICENSE'), 'utf8'), 'current license');
  const rename = fs.renameSync;
  const swap = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from) === 'next') throw new Error('simulated swap failure');
    return rename(from, to);
  });
  fs.writeFileSync(sourceBinary, 'next version');
  assert.throws(stage, /simulated swap failure/);
  swap.mock.restore();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(options.destDir, 'manifest.json'), 'utf8')), manifest);
  assert.equal(fs.readFileSync(path.join(options.destDir, manifest.binary), 'utf8'), 'replacement');
  assert.deepEqual(fs.readdirSync(options.sourceDir).sort(), ['LICENSE', 'dest', 'release']);
});
