type ListGit = (args: string[], options: { timeoutMs: number; maxBuffer: number }) => Promise<{ ok: boolean; stdout: string }>;

export const listedEntries: (listing: string) => Array<{ mode: string; path: string }>;

export const sparseFolderPattern: (folder: string) => string;

export const isInstallableSkillDir: (dir: string, windowsNames?: boolean) => boolean;

export function repeatedNames(names: string[]): Set<string>;

export function retrySkillCheckouts(
  git: ListGit,
  repoDir: string,
  ref: string,
  selected: string[],
  eligible: string[],
): Promise<Map<string, string>>;

export function selectedSkillDir(
  repoDir: string,
  repoRelPosixPath: string,
): Promise<{ reason: string } | { dir: string }>;

export function skillDirRefusals(
  git: ListGit,
  repoDir: string,
  dirs: string[],
  tree?: { listing: string; subpath: string; selectedOnly?: boolean },
): Promise<Map<string, string>>;
