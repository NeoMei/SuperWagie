import type nodeFsPromises from 'node:fs/promises';
import type nodePath from 'node:path';

type UntrackedFolders = { untracked: string[]; ignored: string[] };

type RevertTurnInput = { since: number; until: number | null };

type RevertedFoldersInput = {
  directory: string;
  files: readonly string[];
  turns: readonly RevertTurnInput[];
};

type FolderPathDeps = {
  fsPromises: Pick<typeof nodeFsPromises, 'lstat' | 'readdir' | 'realpath' | 'rmdir'>;
  path: Pick<typeof nodePath, 'dirname' | 'join' | 'relative' | 'resolve' | 'isAbsolute' | 'sep'>;
};

type FolderDeps = FolderPathDeps & {
  listUntrackedFolders: (directory: string) => Promise<UntrackedFolders>;
};

type ParseResult<T> = { success: true; data: T } | { success: false };

export declare const revertRestorePathsSchema: {
  safeParse: <T>(value: T) => ParseResult<{ files: string[] }>;
};

export declare const revertedFoldersBodySchema: {
  safeParse: <T>(value: T) => ParseResult<{ files: string[]; turns: RevertTurnInput[] }>;
};

export declare const readUntrackedFolders: (
  readGit: (args: string[]) => Promise<string | null>,
) => Promise<UntrackedFolders>;

export declare function checkRevertRestorePaths(
  directory: string,
  files: readonly string[],
  deps: FolderPathDeps,
): Promise<{ collision: string | null; paths: string[] }>;

export declare function removeRevertedFolders(
  input: RevertedFoldersInput,
  deps: FolderDeps,
): Promise<string[]>;
