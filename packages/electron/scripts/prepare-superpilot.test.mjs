import assert from 'node:assert/strict';
import fs from 'node:fs';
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
