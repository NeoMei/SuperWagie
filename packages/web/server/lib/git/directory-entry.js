export const literalPathspec = (repoPath) => `:(literal)${repoPath}`;

export const PATHSPEC_MODE_ENV_NAMES = new Set([
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
]);
