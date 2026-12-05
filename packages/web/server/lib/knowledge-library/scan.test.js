import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { MAX_FILE_BYTES, shouldIndex, summarizeLibrary, walkLibrary } from './scan.js';

describe('shouldIndex', () => {
  it('accepts the supported formats', () => {
    for (const name of ['a.pdf', 'b.DOCX', 'c.md', 'd.txt', 'e.csv', 'f.pptx']) {
      expect(shouldIndex(`docs/${name}`, { size: 10 })).toEqual({ ok: true });
    }
  });

  it('rejects dependency, build, hidden and temp paths', () => {
    for (const relPath of ['node_modules/a.md', 'docs/dist/a.md', 'docs/.hidden/a.md', 'docs/~$a.docx', 'a.exe']) {
      expect(shouldIndex(relPath, { size: 10 })).toMatchObject({ ok: false });
    }
  });

  it('distinguishes unsupported from too large', () => {
    expect(shouldIndex('a.exe', { size: 1 })).toEqual({ ok: false, code: 'unsupported' });
    expect(shouldIndex('a.pdf', { size: MAX_FILE_BYTES + 1 })).toEqual({ ok: false, code: 'too_large' });
    expect(shouldIndex('a.pdf', { size: MAX_FILE_BYTES })).toEqual({ ok: true });
  });
});

describe('walkLibrary', () => {
  it('walks files, skips ignored directories and never follows symlinks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-scan-'));
    await fs.mkdir(path.join(root, 'sub'));
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.mkdir(path.join(root, '.hidden'));
    await fs.writeFile(path.join(root, 'a.md'), 'x');
    await fs.writeFile(path.join(root, 'sub', 'b.txt'), 'y');
    await fs.writeFile(path.join(root, 'node_modules', 'c.md'), 'z');
    await fs.writeFile(path.join(root, '.hidden', 'd.md'), 'z');
    await fs.symlink(path.join(root, 'a.md'), path.join(root, 'link.md'));

    const files = await walkLibrary(root);
    expect(files.map((file) => file.relPath)).toEqual(['a.md', 'sub/b.txt']);
    expect(files[0]).toMatchObject({ absPath: path.join(root, 'a.md'), size: 1 });
    expect(typeof files[0].mtimeMs).toBe('number');
  });

  it('skips unreadable subdirectories instead of failing the whole library walk', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-scan-eacces-'));
    const blocked = path.join(root, 'blocked');
    await fs.mkdir(blocked);
    await fs.writeFile(path.join(root, 'ok.md'), 'readable');
    await fs.writeFile(path.join(blocked, 'secret.md'), 'unreadable');
    await fs.chmod(blocked, 0o000);
    try {
      const files = await walkLibrary(root);
      expect(files.map((file) => file.relPath)).toEqual(['ok.md']);
    } finally {
      await fs.chmod(blocked, 0o755);
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('summarizeLibrary', () => {
  it('separates skipped files and estimates tokens, time and image-heavy documents', () => {
    const summary = summarizeLibrary([
      { relPath: 'notes.md', size: 6_000 },
      { relPath: 'report.pdf', size: 80_000 },
      { relPath: 'tool.exe', size: 100 },
    ]);

    expect(summary).toMatchObject({ total: 3, indexable: 2, skipped: 1 });
    expect(summary.estimate.imageHeavyFiles).toBe(1);
    expect(summary.estimate.tokensMin).toBeGreaterThan(1_000);
    expect(summary.estimate.tokensMax).toBeGreaterThan(summary.estimate.tokensMin);
    expect(summary.estimate.secondsMin).toBeGreaterThan(0);
    expect(summary.estimate.secondsMax).toBeGreaterThan(summary.estimate.secondsMin);
  });

  it('does not invent remote usage for an empty preview', () => {
    expect(summarizeLibrary([{ relPath: 'tool.exe', size: 100 }])).toEqual({
      total: 1,
      indexable: 0,
      skipped: 1,
      estimate: { tokensMin: 0, tokensMax: 0, secondsMin: 0, secondsMax: 0, imageHeavyFiles: 0 },
    });
  });
});
