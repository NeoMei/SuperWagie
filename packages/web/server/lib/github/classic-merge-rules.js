import { z } from 'zod';

const NEWER_FIELDS = new Map([['viewerCanMergeAsAdmin', 'viewerCanMergeAsAdmin'], ['mergeQueue', 'mergeQueue { id }']]);

const rulesQuery = (newerFields) => `
query ClassicMergeRules($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { ${['mergeStateStatus', ...newerFields].join(' ')} }
  }
}
`;

const rulesSchema = z.object({
  repository: z.object({
    pullRequest: z.object({
      mergeStateStatus: z.string(),
      viewerCanMergeAsAdmin: z.boolean().optional(),
      mergeQueue: z.object({ id: z.string() }).nullish(),
    }),
  }),
});

const undefinedFieldsSchema = z.object({
  errors: z.array(z.object({
    message: z.string().transform((message, context) => {
      const field = /^Field '(\w+)' doesn't exist on type 'PullRequest'/.exec(message)?.[1];
      if (field && NEWER_FIELDS.has(field)) return field;
      context.addIssue({ code: 'custom', message: 'Not a newer pull request field' });
      return z.NEVER;
    }),
  })).min(1),
});

const queryRules = async ({ octokit, ...query }) => {
  try {
    return await octokit.graphql(rulesQuery([...NEWER_FIELDS.values()]), query);
  } catch (error) {
    const unsupported = undefinedFieldsSchema.safeParse(error);
    if (!unsupported.success) throw error;
    const missing = new Set(unsupported.data.errors.map(({ message }) => message));
    return octokit.graphql(rulesQuery([...NEWER_FIELDS].filter(([name]) => !missing.has(name)).map(([, selection]) => selection)), query);
  }
};

export async function readClassicMergeRules(query) {
  try {
    const { mergeStateStatus, viewerCanMergeAsAdmin, mergeQueue } = rulesSchema.parse(await queryRules(query)).repository.pullRequest;
    if (viewerCanMergeAsAdmin === false) return 'follows';
    if (mergeStateStatus === 'UNKNOWN') return 'unknown';
    return mergeStateStatus === 'BLOCKED' || mergeStateStatus === 'BEHIND' || mergeQueue ? 'would-bypass' : 'follows';
  } catch {
    return 'unknown';
  }
}
