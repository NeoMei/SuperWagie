import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';

import { assertGitAvailable, looksLikeAuthError, runGit } from './git.js';
import { literalPathspec } from '../git/directory-entry.js';
import { parseSkillRepoSource } from './source.js';
import { isInstallableSkillDir, listedEntries, skillDirRefusals, sparseFolderPattern } from './skill-dirs.js';
import { removeDirectory, removeStaleCatalogFolders } from './remove-directory.js';
import { isString } from '../shared/guards.js';

const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/;

function validateSkillName(skillName) {
  if (typeof skillName !== 'string') return false;
  if (skillName.length < 1 || skillName.length > 64) return false;
  return SKILL_NAME_PATTERN.test(skillName);
}

function parseSkillMd(content) {
  const text = typeof content === 'string' ? content : '';
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return {
      ok: true,
      frontmatter: {},
      warnings: ['Invalid SKILL.md: missing YAML frontmatter delimiter'],
    };
  }

  try {
    const frontmatter = yaml.parse(match[1]) || {};
    return { ok: true, frontmatter, warnings: [] };
  } catch {
    return {
      ok: true,
      frontmatter: {},
      warnings: ['Invalid SKILL.md: failed to parse YAML frontmatter'],
    };
  }
}

async function cloneRepo({ cloneUrl, identity, credentialResolver, tempDir, ref = null }) {
  // A `#ref` on the source picks the branch or tag; otherwise the default branch.
  const branch = ref ? ['--branch', ref] : [];
  const preferred = ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', ...branch, cloneUrl, tempDir];
  const fallback = ['clone', '--depth', '1', '--no-checkout', ...branch, cloneUrl, tempDir];

  const options = { identity, credentialResolver, timeoutMs: 60_000 };
  const result = await runGit(preferred, options);
  if (result.ok) return { ok: true };
  if (looksLikeAuthError(`${result.stderr || ''}\n${result.message || ''}`)) {
    return { ok: false, error: result };
  }

  const fallbackResult = await runGit(fallback, options);
  if (fallbackResult.ok) return { ok: true };

  return {
    ok: false,
    error: fallbackResult,
  };
}

export async function scanSkillsRepository({
  source,
  subpath,
  defaultSubpath,
  identity,
  credentialResolver,
} = {}) {
  const gitCheck = await assertGitAvailable();
  if (!gitCheck.ok) {
    return { ok: false, error: gitCheck.error };
  }

  const parsed = parseSkillRepoSource(source, { subpath });
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const effectiveSubpath = parsed.effectiveSubpath || (isString(defaultSubpath) && defaultSubpath ? defaultSubpath : null);
  const cloneUrl = identity?.transport === 'ssh' ? parsed.cloneUrlSsh : parsed.cloneUrlHttps;
  // Only commands that reach the remote get the identity: the clone, and the
  // checkout or `show` that lazily fetch blobs from the partial clone.
  const remoteGitOptions = { identity, credentialResolver };

  void removeStaleCatalogFolders();
  const tempBase = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'openchamber-skills-scan-')));

  try {
    const cloned = await cloneRepo({ cloneUrl, identity, credentialResolver, tempDir: tempBase, ref: parsed.ref });
    if (!cloned.ok) {
      const msg = `${cloned.error?.stderr || ''}\n${cloned.error?.message || ''}`.trim();
      if (looksLikeAuthError(msg)) {
        return { ok: false, error: { kind: 'authRequired', message: 'Authentication required to access this repository' } };
      }
      return { ok: false, error: { kind: 'networkError', message: msg || 'Failed to clone repository' } };
    }

    const toFsPath = (posixPath) => path.join(tempBase, ...String(posixPath || '').split('/').filter(Boolean));

    const subpath = effectiveSubpath ? path.posix.normalize(effectiveSubpath.split(path.sep).join('/')).replace(/\/+$/, '').replace(/^\.$/, '') : '';
    const patterns = subpath
      ? [`${sparseFolderPattern(subpath)}SKILL.md`, `${sparseFolderPattern(subpath)}**/SKILL.md`]
      : ['SKILL.md', '**/SKILL.md'];

    const skillMdEntries = (listing) => listedEntries(listing)
      .filter((entry) => (entry.path.endsWith('/SKILL.md') || entry.path === 'SKILL.md') && (!subpath || `${entry.path}/`.startsWith(`${subpath}/`)));
    let skillMds = null;

    // Fast path: sparse checkout only SKILL.md files, then parse from disk.
    // This avoids one `git show` per skill.
    const sparseInit = /[\r\n]/.test(subpath)
      ? null
      : await runGit(['-C', tempBase, 'sparse-checkout', 'init', '--no-cone'], { timeoutMs: 15_000 });
    if (sparseInit?.ok) {
      const sparseSet = await runGit(['-C', tempBase, 'sparse-checkout', 'set', ...patterns], { timeoutMs: 30_000 });
      if (sparseSet.ok) {
        const checkout = await runGit(['-C', tempBase, 'checkout', '--force', 'HEAD'], { ...remoteGitOptions, timeoutMs: 60_000 });
        if (checkout.ok) {
          const lsFiles = await runGit(['-C', tempBase, 'ls-files', '-s', '-z', '--', ':(glob)**/SKILL.md'], { timeoutMs: 15_000 });
          if (lsFiles.ok) {
            skillMds = skillMdEntries(lsFiles.stdout);
          }
        }
      }
    }

    // Fallback: list tree and read SKILL.md blobs via git.
    const checkedOut = Array.isArray(skillMds);
    let tree;
    if (!Array.isArray(skillMds)) {
      const listArgs = ['-C', tempBase, 'ls-tree', '-r', '-z', 'HEAD'];
      if (subpath) {
        listArgs.push('--', literalPathspec(subpath));
      }

      const listResult = await runGit(listArgs, { timeoutMs: 30_000, maxBuffer: 64 * 1024 * 1024 });
      if (!listResult.ok) {
        // If subpath doesn't exist, treat as empty scan.
        return {
          ok: true,
          normalizedRepo: parsed.normalizedRepo,
          effectiveSubpath,
          items: [],
        };
      }

      tree = { listing: listResult.stdout, subpath };
      skillMds = skillMdEntries(tree.listing);
    }

    // Root-level SKILL.md doesn't map cleanly to OpenCode's "skill name == folder name" convention.
    const regularSkillMds = new Set(skillMds.filter((entry) => /^100(?:644|755)$/.test(entry.mode)).map((entry) => entry.path));
    const uniqueSkillDirs = Array.from(
      new Set(
        skillMds
          .map((entry) => entry.path)
          .filter((p) => p !== 'SKILL.md' && (path.sep === '/' || !p.includes('\\')))
          .map((p) => path.posix.dirname(p))
      )
    );
    const refusals = await skillDirRefusals(runGit, tempBase, uniqueSkillDirs.filter((dir) => isInstallableSkillDir(dir)), tree);

    const items = [];
    const maxParallel = 10;
    let idx = 0;

    const worker = async () => {
      while (idx < uniqueSkillDirs.length) {
        const skillDir = uniqueSkillDirs[idx++];
        const skillName = path.posix.basename(skillDir);
        const skillMdPath = path.posix.join(skillDir, 'SKILL.md');

        const warnings = [];
        let skillMdContent = '';

        // Prefer filesystem reads when sparse checkout succeeded.
        const filePath = toFsPath(skillMdPath);
        const regular = regularSkillMds.has(skillMdPath);
        const real = regular && checkedOut && isInstallableSkillDir(skillDir, path.sep === '\\')
          ? await fs.promises.realpath(filePath).catch(() => null)
          : null;
        const onDisk = real === filePath ? await fs.promises.readFile(filePath, 'utf8').catch(() => null) : null;
        const shown = !regular || onDisk !== null ? null : await runGit(['-C', tempBase, 'show', `HEAD:${skillMdPath}`], { ...remoteGitOptions, timeoutMs: 15_000 });
        if (onDisk !== null) skillMdContent = onDisk;
        else if (shown?.ok) skillMdContent = shown.stdout;
        else warnings.push('Failed to read SKILL.md');

        const parsedMd = parseSkillMd(skillMdContent);
        warnings.push(...(parsedMd.warnings || []));

        const description = isString(parsedMd.frontmatter?.description) ? parsedMd.frontmatter.description : undefined;
        const frontmatterName = isString(parsedMd.frontmatter?.name) ? parsedMd.frontmatter.name : undefined;

        const validName = validateSkillName(skillName);
        if (!validName) {
          warnings.push('Skill directory name is not a valid OpenCode skill name');
        }
        const refusal = isInstallableSkillDir(skillDir) ? refusals.get(skillDir) : 'Invalid skill repository path';
        if (refusal) warnings.push(refusal);
        const installable = validName && !refusal;

        items.push({
          repoSource: source,
          repoSubpath: effectiveSubpath || undefined,
          skillDir,
          skillName,
          frontmatterName,
          description,
          installable,
          warnings: warnings.length ? warnings : undefined,
        });
      }
    };

    await Promise.all(Array.from({ length: Math.min(maxParallel, uniqueSkillDirs.length || 1) }, () => worker()));

    // Stable ordering for UX
    items.sort((a, b) => a.skillName.localeCompare(b.skillName));

    return {
      ok: true,
      normalizedRepo: parsed.normalizedRepo,
      effectiveSubpath,
      items,
    };
  } finally {
    await removeDirectory(tempBase);
  }
}
