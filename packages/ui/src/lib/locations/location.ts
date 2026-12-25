import { spaceIdOfDirectory } from '@/lib/spaces/space-route';
import { projectPathFromId } from '@/lib/projectId';

export type WorkLocation =
  | { kind: 'local'; directory: string; path: string }
  | { kind: 'space'; directory: string; path: string; spaceId: string }
  | { kind: 'node'; directory: string; path: string; nodeId: string };

const NODE_DIRECTORY = /^\/nodes\/([0-9a-f]{12})(?:(\/.*)|@settings)?$/;
const DRIVE_PATH = /^\/[A-Za-z]:(?:\/|$)/;

const machinePathOfRest = (rest: string | undefined): string => {
  if (!rest) return '/';
  return DRIVE_PATH.test(rest) ? rest.slice(1) : rest;
};

export const locationOf = (directory: string | null | undefined): WorkLocation => {
  const value = directory ?? '';
  const spaceId = spaceIdOfDirectory(value);
  if (spaceId !== null) return { kind: 'space', directory: value, path: value, spaceId };
  const node = NODE_DIRECTORY.exec(value);
  if (node) return { kind: 'node', directory: value, path: machinePathOfRest(node[2]), nodeId: node[1] };
  return { kind: 'local', directory: value, path: value };
};

export const nodeDirectoryKey = (nodeId: string, machinePath: string): string => {
  const path = machinePath.replace(/\\/g, '/');
  return `/nodes/${nodeId}${path.startsWith('/') ? path : `/${path}`}`;
};

export const machineProjectOf = (projectId: string, directory: string | null): { id: string; path: string } | null => {
  const path = projectPathFromId(projectId);
  const nodeId = nodeIdOfLocation(path);
  return nodeId !== null && nodeId === nodeIdOfLocation(directory) ? { id: projectId, path } : null;
};

export const machinePathOf = (directory: string): string => locationOf(directory).path;

export const nodeIdOfLocation = (directory: string | null | undefined): string | null => {
  const location = locationOf(directory);
  return location.kind === 'node' ? location.nodeId : null;
};

