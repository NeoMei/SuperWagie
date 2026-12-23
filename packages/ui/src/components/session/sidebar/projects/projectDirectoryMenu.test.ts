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

  test('ensure reuses a registered project and creates a missing one with the current label', async () => {
    const added: Array<[string, { label?: string } | undefined]> = [];
    const existing: ProjectEntry = { id: 'existing', path: '/repo' };
    useProjectsStore.setState({
      projects: [existing],
      addProject: async (directory: string, options?: { label?: string }) => {
        added.push([directory, options]);
        return { id: 'new', path: directory, label: options?.label };
      },
    });

    expect(await ensureProjectForDirectory('/repo/', 'repo')).toBe(existing);
    expect(added).toEqual([]);
    expect((await ensureProjectForDirectory('/new/t4', 'new/t4'))?.id).toBe('new');
    expect(added).toEqual([['/new/t4', { label: 'new/t4' }]]);

    useProjectsStore.setState({ addProject: async () => null });
    expect(await ensureProjectForDirectory('/missing', 'missing')).toBeNull();
  });
});
