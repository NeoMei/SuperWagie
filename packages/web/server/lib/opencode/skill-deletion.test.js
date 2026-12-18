import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertValidSkillFolderName,
  defaultSkillDeletionDirectory,
  selectedSkillDirectory,
} from './skill-deletion.js';

describe('skill-deletion', () => {
  it('rejects traversal, separators, and whitespace-padded skill names', () => {
    for (const bad of ['', '.', '..', '../other', 'a/b', 'a\\b', 'a:b', ' foo', 'foo ']) {
      expect(() => assertValidSkillFolderName(bad)).toThrow('Invalid skill folder name');
    }
    expect(() => assertValidSkillFolderName('valid-skill')).not.toThrow();
  });

  it('deletes only the selected opencode root and rejects symlinks escaping the root', async () => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oc-skill-del-')));
    try {
      const config = path.join(tmp, 'config');
      const project = path.join(tmp, 'project');
      const outside = path.join(tmp, 'outside');
      const projectSkills = path.join(project, '.opencode', 'skills', 'demo');
      const projectLegacy = path.join(project, '.opencode', 'skill', 'demo');
      await fs.mkdir(projectSkills, { recursive: true });
      await fs.mkdir(projectLegacy, { recursive: true });
      await fs.mkdir(outside, { recursive: true });
      await fs.writeFile(path.join(projectSkills, 'SKILL.md'), '---\nname: demo\n---\n');
      await fs.writeFile(path.join(projectLegacy, 'SKILL.md'), '---\nname: demo\n---\n');
      await fs.writeFile(path.join(outside, 'SKILL.md'), '---\nname: linked\n---\n');
      await fs.symlink(outside, path.join(project, '.opencode', 'skills', 'linked'));

      const rootId = `root:${path.join(project, '.opencode', 'skill').split(path.sep).join('/')}`;
      expect(selectedSkillDirectory({ scope: 'project', source: 'opencode', installationId: rootId }, 'demo', project, config))
        .toBe(projectLegacy);

      expect(() => selectedSkillDirectory(
        { scope: 'project', source: 'opencode', installationId: `root:${outside.split(path.sep).join('/')}` },
        'linked',
        project,
        config,
      )).toThrow('Invalid skill root');

      expect(() => defaultSkillDeletionDirectory(
        'linked',
        project,
        { scope: 'project', source: 'opencode' },
        config,
      )).toThrow('Invalid skill directory');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
