export const readGitName: (token: string) => { name: string | null; key: string };

export const parseDiffHeaderPaths: (line: string) => {
  from: { name: string | null; key: string };
  to: { name: string | null; key: string };
} | null;

export const patchLinePath: (line: string) => string | null;

export const splitPatchByFile: (diff: string) => Map<string, string>;
