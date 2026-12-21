import { afterEach, describe, expect, test } from 'bun:test';

import type { ProjectEntry } from '@/lib/api/types';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { ensureProjectForDirectory, findProjectForDirectory } from './projectDirectoryMenu';

describe('projectDirectoryMenu', () => {
  const original = useProjectsStore.getState();

  afterEach(() => {
    useProjectsStore.setState({ projects: original.projects, addProject: original.addProject });
  });

  test('matches projects by normalized path and cached normalizedPath', () => {
    const cached: ProjectEntry & { normalizedPath?: string } = { id: 'cached', path: 'raw/path', normalizedPath: '/cache/Repo' };
    const projects: ProjectEntry[] = [
      { id: 'win', path: 'c:\\Repo\\App\\' },
      cached,
    ];
    expect(findProjectForDirectory(projects, 'C:/Repo/App')?.id).toBe('win');
    expect(findProjectForDirectory(projects, '/cache/Repo/')?.id).toBe('cached');
    expect(findProjectForDirectory(projects, '/other')).toBeNull();
    expect(findProjectForDirectory(projects, '')).toBeNull();
  });

  test('ensureProjectForDirectory reuses a registered project and registers a missing one', async () => {
    const added: string[] = [];
    const existing: ProjectEntry = { id: 'existing', path: '/repo' };
    useProjectsStore.setState({
      projects: [existing],
      addProject: async (directory: string) => {
        added.push(directory);
        return { id: 'new', path: directory };
      },
    });

    expect(await ensureProjectForDirectory('/repo/')).toBe(existing);
    expect(added).toEqual([]);
    expect((await ensureProjectForDirectory('/new'))?.id).toBe('new');
    expect(added).toEqual(['/new']);

    useProjectsStore.setState({ addProject: async () => null });
    expect(await ensureProjectForDirectory('/missing')).toBeNull();
  });
});
