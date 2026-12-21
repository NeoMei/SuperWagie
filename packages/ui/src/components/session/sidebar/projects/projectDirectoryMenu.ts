import type { ProjectEntry } from '@/lib/api/types';
import { normalizePath } from '@/lib/pathNormalization';
import { useProjectsStore } from '@/stores/useProjectsStore';

/** The directory a project record is keyed by, whether it carries a cached normalized path or only `path`. */
export const projectDirectoryPath = (project: ProjectEntry): string => {
  // SAFETY: Project records restored from the settings cache may keep the persisted normalizedPath next to path.
  const normalizedPath = (project as ProjectEntry & { normalizedPath?: string }).normalizedPath;
  return normalizePath(normalizedPath ?? project.path) ?? normalizedPath ?? project.path;
};

export const findProjectForDirectory = (
  projects: readonly ProjectEntry[],
  directory: string,
): ProjectEntry | null => {
  const normalized = normalizePath(directory);
  if (!normalized) return null;
  return projects.find((project) => normalizePath(projectDirectoryPath(project)) === normalized) ?? null;
};

/** Resolves a directory's project, creating it with the row's current label only when an action needs a project record. */
export const ensureProjectForDirectory = async (
  directory: string,
  label: string,
): Promise<ProjectEntry | null> => {
  const normalized = normalizePath(directory);
  if (!normalized) return null;
  const existing = findProjectForDirectory(useProjectsStore.getState().projects, normalized);
  if (existing) return existing;
  return useProjectsStore.getState().addProject(normalized, { label });
};
