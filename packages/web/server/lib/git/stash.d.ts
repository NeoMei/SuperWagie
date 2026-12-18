import type { ChildProcess } from 'node:child_process';

type StashGit = { raw(args: string[]): Promise<string> };
type OpenRepository = (directory: string) => Promise<{ git: StashGit }>;
type StartGit = (directory: string, args: string[]) => Promise<ChildProcess>;
type StashEntry = { ref: string; hash: string; message: string; relativeTime: string };
type StashHashActionReason = 'multiple-stashes' | 'git-too-old' | 'git-version-unknown';
type StashHashActions =
  | { available: true }
  | { available: false; reason: StashHashActionReason; version?: string };
type StashListState = { stashes: StashEntry[]; hashActions: StashHashActions };
type StashOptions = { ref?: string };

export function createStashOperations(openRepository: OpenRepository, startGit: StartGit): {
  listStashes(directory: string): Promise<StashEntry[]>;
  listStashesWithActions(directory: string): Promise<StashListState>;
  countStashFiles(directory: string, refs?: string[]): Promise<Record<string, number>>;
  stashApply(directory: string, options?: StashOptions): Promise<{ success: boolean; ref: string }>;
  stashDrop(directory: string, options?: StashOptions): Promise<{ success: boolean; ref: string }>;
  stashPop(directory: string, options?: StashOptions): Promise<{ success: boolean; ref: string }>;
};
