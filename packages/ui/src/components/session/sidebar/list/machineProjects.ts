import type { NodeMark } from '@/lib/locations/nodes-store';
import { normalizePath } from '@/lib/pathNormalization';
import { createProjectIdFromPath } from '@/lib/projectId';
import { formatDirectoryName } from '@/lib/utils';

type MachineProjectEntry = {
  id: string;
  path: string;
  label: string;
  online: boolean;
  icon?: string;
  color?: string;
};

export const matchSidebarHubProject = (project: NodeMark['projects'][number], hubRoots: ReadonlySet<string>): string | null => {
  for (const directory of [project.hubProjectDirectory, ...project.hubProjectDirectories]) {
    const root = normalizePath(directory);
    if (root && hubRoots.has(root)) return root;
  }
  return null;
};

const sortedNodes = (nodes: ReadonlyMap<string, NodeMark>): NodeMark[] => (
  Array.from(nodes.values()).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
);

export const unmatchedMachineProjects = (nodes: ReadonlyMap<string, NodeMark>, hubRoots: ReadonlySet<string>): MachineProjectEntry[] => (
  sortedNodes(nodes).flatMap((node) => node.projects.flatMap((project) => {
    const key = normalizePath(project.directory);
    if (!key || matchSidebarHubProject(project, hubRoots)) return [];
    return [{
      id: createProjectIdFromPath(key),
      path: key,
      label: project.name || formatDirectoryName(project.path, null) || project.path,
      online: node.reach === 'online',
      icon: project.icon,
      color: project.color,
    }];
  }))
);
