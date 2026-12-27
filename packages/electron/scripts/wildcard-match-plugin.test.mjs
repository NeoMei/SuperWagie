import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { replaceWildcardMatch } from './wildcard-match-plugin.mjs';

const resolvePackageDir = (name, fromDir) => {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', ...name.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) throw new Error(`Cannot find installed package ${name} from ${fromDir}`);
  }
};

test('replaces the wildcard regex of the installed OpenCode once', () => {
  const serverDir = resolvePackageDir('@opencode/server', path.resolve(import.meta.dirname, '..'));
  const coreDir = resolvePackageDir('@opencode/core', serverDir);
  const chunks = path.join(coreDir, 'dist', 'chunks');
  const rewritten = fs.readdirSync(chunks)
    .filter((name) => name.endsWith('.js'))
    .map((name) => replaceWildcardMatch(fs.readFileSync(path.join(chunks, name), 'utf8')))
    .filter((code) => code !== undefined);
  assert.equal(rewritten.length, 1);
  assert.ok(rewritten[0].includes('return __ocMatchWildcard(input, pattern, ignoreCase);'));
  assert.ok(!rewritten[0].includes('new RegExp("^" + escaped'));
});

test('refuses a wildcard function that changed, and leaves other code alone', () => {
  assert.throws(() => replaceWildcardMatch('// src/util/wildcard.ts\nfunction match(input, pattern) {}'), /Cannot find the OpenCode wildcard regex/);
  assert.equal(replaceWildcardMatch('const a = 1;'), undefined);
});
