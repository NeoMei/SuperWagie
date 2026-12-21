import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const payload = fileURLToPath(new URL('../../builtin-skills/', import.meta.url));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const snapshots = [
  ['skills/obsidian-excalidraw', '2.0.0', '8d6663e9405ae289a1d26aeccf1b95dcbaa68029', 230],
  ['superppt', '0.3.11', 'bd0a4b9ef3188381edea2211c139da11a5b4e8de'],
  ['skills/superweb', '1.2.0', '0edbf5787c518abcfd199254182be7a5661bb1b9'],
  ['skills/WPSComposer', '0.10.0', '8e6ddbc0943aa04d4292fe26ce9d5deba5ea3046'],
  ['skills/superwriter', '0.2.9', 'f279b87fe1f826e50cda140707f821f5a8da0f8f'],
  ...['grilling', 'grill-me', 'grill-with-docs', 'to-spec', 'domain-modeling'].map((name) =>
    [`skills/${name}`, '1.3.2', 'd1478fcb140db0b93c0c8df17bcfd311844749d0', 2]),
  ['skills/cua-driver', '0.82.1', '9daf84643781286443a1fcb949c0e76abfa9bd75', 10],
  ['skills/browser-skill', '0.7.1', 'e311bc6d8d057e08551ef2efde761b9c17e96968', 14],
];

describe('bundled component snapshots', () => {
  for (const [directory, version, commit, minimumFiles = 20] of snapshots) {
    it(`keeps ${directory} pinned with every shipped file verified`, async () => {
      const root = path.join(payload, directory);
      const receipt = await json(path.join(root, 'VENDOR-SNAPSHOT.json'));
      expect(receipt.version).toBe(version);
      expect(receipt.commit).toBe(commit);
      expect(receipt.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(receipt)).not.toMatch(/\/Users\/|[A-Z]:\\/);
      expect(receipt.files.length).toBeGreaterThan(minimumFiles);
      for (const file of receipt.files) {
        expect(file.path.split('/')).not.toContain('..');
        const bytes = await readFile(path.join(root, file.path));
        expect(createHash('sha256').update(bytes).digest('hex'), file.path).toBe(file.shippedSha256);
      }
    });
  }

  it('retains the complete official SuperPPT catalog and shared dependency graph', async () => {
    const catalog = await json(path.join(payload, 'superppt/skills/superppt/assets/styles/catalog.json'));
    expect(catalog.styles).toHaveLength(12);
    expect(catalog.styles.reduce((count, style) => count + style.previews.length, 0)).toBe(99);
    const manifest = await json(path.join(payload, 'skills/superweb/package.json'));
    const lock = await json(path.join(payload, 'skills/superweb/package-lock.json'));
    expect(lock.packages[''].dependencies).toEqual(manifest.dependencies);
    expect(lock.version).toBe(manifest.version);
  });
});
