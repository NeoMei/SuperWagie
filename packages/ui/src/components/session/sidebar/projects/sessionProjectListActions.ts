import { formatDirectoryName } from '@/lib/utils';
import { formatProjectLabel } from '../utils';
import type { ProjectSection } from './sessionProjectRender';

export const getProjectLabel = (project: ProjectSection['project'], homeDirectory: string | null): string => formatProjectLabel(
  project.label?.trim() || formatDirectoryName(project.normalizedPath, homeDirectory) || project.normalizedPath,
);
