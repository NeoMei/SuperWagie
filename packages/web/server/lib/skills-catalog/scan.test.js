import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createSettingsNormalizationRuntime } from '../opencode/settings-normalization-runtime.js';
import { isRecord } from '../shared/guards.js';
import { clearCache, getCacheKey, scanWithCache } from './cache.js';
import { scanSkillsRepository } from './scan.js';

const GIT_ENV_KEYS = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
const savedEnv = {};
let root;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=lab', '-c', 'user.email=lab@example.com', ...args], { cwd, stdio: 'pipe' });

const writeSkill = (repoDir, skillDir) => {
  const dir = path.join(repoDir, ...skillDir.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const name = path.posix.basename(skillDir);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\nBody\n`);
};

const publish = (name, skillDirs, addFiles = () => {}) => {
  const work = path.join(root, `work-${name}`);
  fs.mkdirSync(work);
  git(work, 'init', '-q');
  for (const skillDir of skillDirs) writeSkill(work, skillDir);
  addFiles(work);
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'skills');
  const bare = path.join(root, 'remote', 'acme', `${name}.git`);
  git(root, 'clone', '-q', '--bare', work, bare);
  git(bare, 'config', 'uploadpack.allowFilter', 'true');
};

// Commits a tree `git add` would refuse; a string starting with `link:` is a symbolic link,
// and one starting with `commit:` names a submodule commit.
const publishTree = (name, files) => {
  const work = path.join(root, `work-${name}`);
  fs.mkdirSync(work);
  const run = (args, input) => execFileSync('git', args, { cwd: work, input, encoding: 'utf8' }).trim();
  run(['init', '-q']);
  const writeTree = (entries) => run(['mktree'], Object.entries(entries).map(([entry, value]) => {
    if (isRecord(value)) return `040000 tree ${writeTree(value)}\t${entry}\n`;
    if (value.startsWith('commit:')) return `160000 commit ${value.slice('commit:'.length)}\t${entry}\n`;
    return `${value.startsWith('link:') ? '120000' : '100644'} blob ${run(['hash-object', '-w', '--stdin'], value.replace(/^link:/, ''))}\t${entry}\n`;
  }).join(''));
  run(['update-ref', 'refs/heads/main', run(['-c', 'user.name=lab', '-c', 'user.email=lab@example.com', 'commit-tree', writeTree(files), '-m', name])]);
  run(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(root, 'clone', '-q', '--bare', work, path.join(root, 'remote', 'acme', `${name}.git`));
};

// Puts a `git` first on PATH that records each command, and returns the `git show` commands it saw.
const recordGitShows = () => {
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'git.log');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  fs.rmSync(log, { force: true });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  return () => fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.includes(' show '));
};

// A local bare repository stands in for github.com/acme/skills: Git rewrites
// the clone URL through the environment, and the partial clone fetches its
// blobs from it the way it would from GitHub.
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-scan-fixture-'));
  publish('skills', ['skills/alpha', 'skills/beta', 'plugins/bundle/skills/gamma', 'other/delta']);

  for (const key of GIT_ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(path.join(root, 'remote')).href}/.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/';
});

afterEach(() => vi.unstubAllEnvs());

afterAll(() => {
  for (const key of GIT_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('scanSkillsRepository', () => {
  it.each(['skills', 'skills/', './skills'])('lists only the skills under the source subpath %j from its checkout', async (defaultSubpath) => {
    const gitShows = recordGitShows();
    const result = await scanSkillsRepository({ source: 'acme/skills', defaultSubpath });
    expect(gitShows()).toEqual([]);

    expect(result.ok).toBe(true);
    expect(result.items.map((item) => item.skillDir)).toEqual(['skills/alpha', 'skills/beta']);
    expect(result.items.map((item) => item.description)).toEqual(['alpha skill', 'beta skill']);
    expect(result.items.every((item) => item.warnings === undefined)).toBe(true);
  });

  it('lists the skills under the source subpath when the server inherits Git literal pathspec mode', async () => {
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    const result = await scanSkillsRepository({ source: 'acme/skills', defaultSubpath: 'skills' });
    expect(result.items.map((item) => item.skillDir)).toEqual(['skills/alpha', 'skills/beta']);
  });

  it.runIf(path.sep === '/')('keeps spaces at either end of an explicit or default subpath', async () => {
    publish('spaced-subpath', [' team /review', 'team/wrong']);
    for (const options of [{ subpath: ' team ' }, { defaultSubpath: ' team ' }]) {
      const result = await scanSkillsRepository({ source: 'acme/spaced-subpath', ...options });
      expect(result.items.map((item) => item.skillDir)).toEqual([' team /review']);
    }
  });

  it.runIf(path.sep === '/')('keeps spaced and unspaced saved subpaths in separate cache entries', async () => {
    const source = 'acme/saved-subpaths';
    publish('saved-subpaths', [' team /review', 'team/other']);
    const normalizers = createSettingsNormalizationRuntime({
      os, path, processLike: process,
      realpathSync: fs.realpathSync, readdirSync: fs.readdirSync,
      canonicalPaths: { getCanonicalPath: (value) => value },
      tunnelBootstrapTtlDefaultMs: 120_000, tunnelBootstrapTtlMinMs: 10_000, tunnelBootstrapTtlMaxMs: 180_000,
      tunnelSessionTtlDefaultMs: 120_000, tunnelSessionTtlMinMs: 10_000, tunnelSessionTtlMaxMs: 180_000,
    });
    const catalogs = normalizers.sanitizeSkillCatalogs([
      { id: 'ordinary', label: 'Ordinary', source, subpath: 'team' },
      { id: 'spaced', label: 'Spaced', source, subpath: ' team ' },
    ]);
    expect(catalogs.map(({ subpath }) => subpath)).toEqual(['team', ' team ']);

    vi.stubEnv('OPENCHAMBER_DATA_DIR', root);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const load = ({ source: catalogSource, subpath }) => scanWithCache(
        getCacheKey({ normalizedRepo: `https://github.com/${catalogSource}.git`, subpath }),
        () => scanSkillsRepository({ source: catalogSource, subpath }),
      );
      const ordinary = await load(catalogs[0]);
      const spaced = await load(catalogs[1]);
      expect(ordinary.items.map((item) => item.skillDir)).toEqual(['team/other']);
      expect(spaced.items.map((item) => item.skillDir)).toEqual([' team /review']);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      clearCache();
    }
  });

  it.each([undefined, '.', './'])('lists every skill of the repository with the subpath %j', async (defaultSubpath) => {
    const result = await scanSkillsRepository({ source: 'acme/skills', defaultSubpath });

    expect(result.ok).toBe(true);
    expect(result.items.map((item) => item.skillDir).sort()).toEqual([
      'other/delta',
      'plugins/bundle/skills/gamma',
      'skills/alpha',
      'skills/beta',
    ]);
  });

  it('marks a decomposed folder not installable under core.precomposeUnicode', async () => {
    publishTree('decomposed', { 'Cafe\u0301': { review: { 'SKILL.md': '---\nname: review\ndescription: NFD\n---\n' } } });
    vi.stubEnv('GIT_CONFIG_COUNT', '2');
    vi.stubEnv('GIT_CONFIG_KEY_1', 'core.precomposeUnicode');
    vi.stubEnv('GIT_CONFIG_VALUE_1', 'true');
    const result = await scanSkillsRepository({ source: 'acme/decomposed' });
    expect(result.items.map((item) => [item.skillDir, item.installable])).toEqual([['Cafe\u0301/review', false]]);
  });

  it.each([['Team', 'true', false], ['Team', 'false', true], ['', 'true', false]])('marks a skill by its folder\'s twin, with subpath "%s" and core.ignoreCase=%s, also when the checkout failed', async (subpath, ignoreCase, installable) => {
    publishTree(`case-fallback-${subpath}-${ignoreCase}`, {
      a: { '.git': { 'SKILL.md': '---\nname: a\n---\n' } },
      Team: { review: { 'SKILL.md': '---\nname: review\ndescription: Upper\n---\n' } },
      team: { review: { 'helper.sh': 'echo\n' } },
    });
    vi.stubEnv('GIT_CONFIG_COUNT', '2');
    vi.stubEnv('GIT_CONFIG_KEY_1', 'core.ignoreCase');
    vi.stubEnv('GIT_CONFIG_VALUE_1', ignoreCase);
    const gitShows = recordGitShows();
    const result = await scanSkillsRepository({ source: `acme/case-fallback-${subpath}-${ignoreCase}`, subpath });
    expect(gitShows()).not.toEqual([]);
    expect(result.items.filter((item) => item.skillDir !== 'a/.git').map((item) => [item.skillDir, item.installable])).toEqual([['Team/review', installable]]);
  });

  it('marks a skill not installable when its SKILL.md is a submodule, not a file', async () => {
    publishTree('module', {
      module: { 'SKILL.md': 'commit:1111111111111111111111111111111111111111' },
      plain: { 'SKILL.md': '---\nname: plain\ndescription: Plain\n---\n' },
    });
    const result = await scanSkillsRepository({ source: 'acme/module' });
    expect(Object.fromEntries(result.items.map((item) => [item.skillDir, item.installable]))).toEqual({ module: false, plain: true });
  });

  describe.runIf(path.sep === '/')('in a folder whose name Git could read as a pattern', () => {
    beforeAll(() => publish('names', ['skills1/one', 'skills[1]/two', ':/three', '\u00fcnicode/four', 'dir\\name/five', 'withlink'], (work) => {
      fs.writeFileSync(path.join(root, 'outside-secret.md'), '---\nname: linked\ndescription: Outside secret\n---\n');
      fs.mkdirSync(path.join(work, 'linked'));
      fs.symlinkSync(path.join(root, 'outside-secret.md'), path.join(work, 'linked', 'SKILL.md'));
      fs.symlinkSync('/etc/hosts', path.join(work, 'withlink', 'notes.md'));
    }));

    it('offers to install only the skills the installer accepts, and never shows what a SKILL.md link points to', async () => {
      const result = await scanSkillsRepository({ source: 'acme/names' });
      expect(result.items.map((item) => [item.skillDir, item.installable, item.description])).toEqual([
        ['dir\\name/five', false, 'five skill'],
        ['\u00fcnicode/four', true, 'four skill'],
        ['linked', false, undefined],
        ['skills1/one', true, 'one skill'],
        [':/three', false, 'three skill'],
        ['skills[1]/two', true, 'two skill'],
        ['withlink', false, 'withlink skill'],
      ]);
    });

    it.each([
      [':', ':/three'],
      ['\u00fcnicode', '\u00fcnicode/four'],
    ])('lists only the skills of the folder %s', async (subpath, skillDir) => {
      const result = await scanSkillsRepository({ source: 'acme/names', subpath });
      expect(result.items.map((item) => [item.skillDir, item.description])).toEqual([[skillDir, `${path.posix.basename(skillDir)} skill`]]);
    });

    it('checks out the skills of a bracketed folder instead of reading each one with git show', async () => {
      const gitShows = recordGitShows();
      const result = await scanSkillsRepository({ source: 'acme/names', subpath: 'skills[1]' });
      expect(result.items.map((item) => item.skillDir)).toEqual(['skills[1]/two']);
      expect(gitShows()).toEqual([]);
    });
  });
});
