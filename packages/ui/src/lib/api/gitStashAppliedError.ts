import { z } from 'zod';
import { notifyGitStatusInvalidated } from '../gitStatusInvalidation';

class GitStashAppliedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitStashAppliedError';
  }
}

const stashErrorBodySchema = z.object({
  error: z.string().min(1),
  applied: z.boolean().optional(),
});

export async function completeGitStashRequest<T>(
  request: Promise<Response>,
  directory: string,
  path: string,
  complete: (directory: string, response: Response) => Promise<T>,
  runtimeKey: string,
): Promise<T> {
  try {
    const response = await request;
    if (response.ok) return await complete(directory, response);
    const parsed = stashErrorBodySchema.safeParse(await response.json().catch(() => ({ error: response.statusText })));
    if (parsed.success) {
      throw parsed.data.applied === true
        ? new GitStashAppliedError(parsed.data.error)
        : new Error(parsed.data.error);
    }
    throw new Error(`Failed to ${path}`);
  } catch (error) {
    if (path !== 'stash/drop') notifyGitStatusInvalidated(directory, runtimeKey);
    throw error;
  }
}
