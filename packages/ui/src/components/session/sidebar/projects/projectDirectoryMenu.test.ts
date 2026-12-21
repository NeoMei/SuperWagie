import { describe, expect, test } from 'bun:test';

import type { ProjectEntry } from '@/lib/api/types';
import { findProjectForDirectory } from './projectDirectoryMenu';

describe('projectDirectoryMenu', () => {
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
});
