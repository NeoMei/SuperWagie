type GitResult = { exitCode: number | null; stdout: string };

type GitReadOptions = {
  input?: string;
  indexFile?: string;
  timeoutMs: number;
  signal?: AbortSignal;
};

type ReadGit = (args: string[], input?: string) => Promise<string | null>;
type ReadGitWithIndex = (
  indexFile: string,
  args: string[],
  input: string,
  started: (read: Promise<GitResult | null>) => void,
) => Promise<GitResult | null>;
type InTime = <T>(work: (timeLeft: number, ended?: AbortSignal) => Promise<T>) => Promise<T | null>;
type RunGit = (cwd: string, args: string[], options: GitReadOptions & { local: boolean }) => Promise<GitResult>;

export declare const gitAnswer: (result: GitResult) => string | null;

export declare const listIgnoredPaths: (
  readGit: ReadGit,
  paths: readonly string[],
  readWithIndex?: ReadGitWithIndex,
  inTime?: InTime,
) => Promise<string[]>;

export declare const listIgnoredPathsWithin: (
  readGit: (args: string[], options: GitReadOptions) => Promise<GitResult | null>,
  paths: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<string[]>;

export declare const isGitIgnored: (
  git: RunGit,
  cwd: string,
  file: string,
  timeoutMs?: number,
) => Promise<boolean>;
