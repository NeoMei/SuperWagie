import { useSpaceDirectoryStopped } from '@/lib/spaces/spaces-store';
import { isNodeUnreachable, nodeMarkOf, useNodesStore } from './nodes-store';
import { traitsOf } from './traits';

const useDirectoryUnreachable = (directory: string | null | undefined): boolean => (
  useNodesStore((state) => traitsOf(directory).liveness === 'nodes-mark' && isNodeUnreachable(nodeMarkOf(state.nodes, directory)))
);

export const useDirectoryOffline = (directory: string | null | undefined): boolean => {
  const spaceStopped = useSpaceDirectoryStopped(directory);
  const nodeUnreachable = useDirectoryUnreachable(directory);
  return spaceStopped || nodeUnreachable;
};
