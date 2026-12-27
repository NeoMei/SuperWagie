import { normalizeFilePath } from '@/lib/path-utils';

type GitBaselineTarget = { directory: string; relativePath: string };

const EXACT_FILE_NAME = { preserveWhitespace: true } as const;

const toComparablePath = (normalized: string): string => (
  /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase()
    : normalized
);

const isWithinExact = (normalizedFile: string, normalizedDir: string): boolean => {
  if (!normalizedFile || !normalizedDir) return false;
  const file = toComparablePath(normalizedFile);
  const dir = toComparablePath(normalizedDir);
  return file === dir || file.startsWith(dir === '/' ? '/' : `${dir}/`);
};

const relativeExact = (normalizedFile: string, normalizedDir: string): string => {
  if (toComparablePath(normalizedFile) === toComparablePath(normalizedDir)) return '.';
  return normalizedFile.slice(normalizedDir === '/' ? 1 : normalizedDir.length + 1);
};

export const gitBaselineTarget = (
  filePath: string | null | undefined,
  projectDirectory: string,
  selectedRepository: string | null,
): GitBaselineTarget | null => {
  if (!filePath) return null;
  const normalizedFile = normalizeFilePath(filePath, EXACT_FILE_NAME);
  if (!normalizedFile) return null;
  const normalizedSelected = selectedRepository ? normalizeFilePath(selectedRepository, EXACT_FILE_NAME) : '';
  const normalizedProject = normalizeFilePath(projectDirectory, EXACT_FILE_NAME);
  const directory = normalizedSelected && isWithinExact(normalizedFile, normalizedSelected)
    ? normalizedSelected
    : normalizedProject;
  if (!directory || !isWithinExact(normalizedFile, directory)) return null;
  return { directory, relativePath: relativeExact(normalizedFile, directory) };
};
