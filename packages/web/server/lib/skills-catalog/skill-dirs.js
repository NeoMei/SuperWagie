import fs from 'node:fs';
import path from 'node:path';

export const listedEntries = (listing) => listing
  .split('\0')
  .filter(Boolean)
  .map((record) => ({ mode: record.slice(0, 6), path: record.slice(record.indexOf('\t') + 1) }));

export const sparseFolderPattern = (folder) => `/${folder.replace(/[\\*?[]/g, '\\$&')}/`;

export const isInstallableSkillDir = (dir, windowsNames = true) => dir.split('/').every((part) => (
  part && part !== '.' && part !== '..' && !part.startsWith('-')
  && !/[\0\r\n]/.test(part)
  && (!windowsNames || !/[\\:]/.test(part))
  && (process.platform !== 'win32' || !/[. ]$/.test(part))
));

export function repeatedNames(names) {
  const seen = new Set();
  const repeated = new Set();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    else seen.add(name);
  }
  return repeated;
}

export async function retrySkillCheckouts(git, repoDir, ref, selected, eligible) {
  const options = { timeoutMs: 60_000, maxBuffer: 64 * 1024 * 1024 };
  const tree = await git(['-C', repoDir, 'ls-tree', '-r', '-z', ref], options);
  const refusals = tree.ok
    ? await skillDirRefusals(git, repoDir, selected, { listing: tree.stdout, subpath: '', selectedOnly: true })
    : new Map(selected.map((dir) => [dir, 'Failed to read SKILL.md']));
  for (const dir of eligible) {
    if (refusals.has(dir)) continue;
    const result = await git(['-C', repoDir, 'checkout', '--ignore-skip-worktree-bits', ref, '--', `:(literal)${dir}`], options);
    if (!result.ok) refusals.set(dir, 'Failed to check out selected skill');
  }
  return refusals;
}

export async function selectedSkillDir(repoDir, repoRelPosixPath) {
  let current = repoDir;
  for (const part of repoRelPosixPath.split('/')) {
    current = path.join(current, part);
    const stat = await fs.promises.lstat(current).catch(() => null);
    if (!stat) return { reason: 'SKILL.md not found in selected directory' };
    if (!stat.isDirectory()) return { reason: 'Selected skill path is not a plain directory' };
  }
  const [root, resolved] = await Promise.all([fs.promises.realpath(repoDir), fs.promises.realpath(current)]);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return { reason: 'Selected skill path leaves the repository' };
  return { dir: resolved };
}

export async function skillDirRefusals(git, repoDir, dirs, tree) {
  const options = { timeoutMs: 30_000, maxBuffer: 64 * 1024 * 1024 };
  const flag = async (name) => (await git(['-C', repoDir, 'config', '--bool', name], options)).stdout.trim() === 'true';
  const ignoreCase = await flag('core.ignoreCase');
  const precompose = await flag('core.precomposeUnicode');
  const normalize = (value) => (precompose || process.platform === 'darwin' ? value.normalize('NFC') : value);
  const foldPath = (value) => normalize(ignoreCase ? normalize(value).toLowerCase().toUpperCase().toLowerCase() : value);
  const pathspec = (dir) => `:(literal${ignoreCase ? ',icase' : ''})${dir}`;
  const matchPathspec = (value) => (ignoreCase ? value.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : value);
  const selectedPaths = tree?.selectedOnly ? new Set(dirs.map(matchPathspec)) : null;
  const chunks = [];
  for (const dir of tree ? [] : dirs) {
    const last = chunks.at(-1);
    if (last && [...last, dir].map(pathspec).join(' ').length < 8_000) last.push(dir);
    else chunks.push([dir]);
  }
  const listings = tree ? [tree.listing] : [];
  const refusals = new Map();
  for (const chunk of chunks) {
    const listed = await git(['-C', repoDir, 'ls-files', '-s', '-z', '--', ...chunk.map(pathspec)], options);
    if (listed.ok) listings.push(listed.stdout);
    else chunk.forEach((dir) => refusals.set(dir, 'Failed to read SKILL.md'));
  }
  const subpathParts = tree && (ignoreCase || precompose) ? tree.subpath.split('/').filter(Boolean) : [];
  for (let depth = 1; depth <= subpathParts.length; depth += 1) {
    const prefix = subpathParts.slice(0, depth).join('/');
    const parent = subpathParts.slice(0, depth - 1).join('/');
    const siblings = await git(['-C', repoDir, 'ls-tree', '-z', '--name-only', 'HEAD', ...(parent ? ['--', `:(literal)${parent}/`] : [])], options);
    if (!siblings.ok) dirs.forEach((dir) => refusals.set(dir, 'Failed to read SKILL.md'));
    for (const twin of siblings.stdout.split('\0').filter((name) => name !== prefix && foldPath(name) === foldPath(prefix))) {
      const listed = await git(['-C', repoDir, 'ls-tree', '-r', '-z', 'HEAD', '--', `:(literal)${twin}`], options);
      if (listed.ok) listings.push(listed.stdout);
      else dirs.forEach((dir) => refusals.set(dir, 'Failed to read SKILL.md'));
    }
  }
  const spellings = new Map();
  const twinned = new Set();
  const spell = (raw) => {
    const key = foldPath(raw);
    const known = spellings.get(key);
    if (known === undefined) spellings.set(key, raw);
    else if (known !== raw) key.split('/').forEach((_, index, parts) => twinned.add(parts.slice(0, index + 1).join('/')));
    return key;
  };
  const owned = new Map(dirs.map((dir) => [spell(dir), []]));
  for (const entry of listings.flatMap(listedEntries)) {
    const parts = entry.path.split('/');
    const prefixes = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
    if (selectedPaths && !prefixes.some((prefix) => selectedPaths.has(matchPathspec(prefix)))) continue;
    for (const prefix of prefixes) owned.get(spell(prefix))?.push(entry);
  }
  for (const dir of dirs) {
    if (refusals.has(dir)) continue;
    const own = owned.get(foldPath(dir)) ?? [];
    if (own.some((entry) => entry.mode === '120000')) refusals.set(dir, 'Symlinks are not supported in skills');
    else if (precompose && dir.normalize('NFC') !== dir) refusals.set(dir, 'Selected skill path is not a plain directory');
    else if (!own.some((entry) => /^100(?:644|755)$/.test(entry.mode) && entry.path === `${dir}/SKILL.md`)) refusals.set(dir, 'SKILL.md not found in selected directory');
    else if (twinned.has(foldPath(dir))) refusals.set(dir, 'Selected skill path is not a plain directory');
  }
  return refusals;
}
