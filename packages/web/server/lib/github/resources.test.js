import { describe, expect, test, vi } from 'bun:test';

import { createGitHubResources } from './resources.js';
import { isGitHubRateLimitError } from './rate-limit.js';

const session = { instance: 'github.com' };

const openPull = {
  number: 42,
  state: 'open',
  merged: false,
  merged_at: null,
  title: 'Add a feature',
  html_url: 'https://github.com/acme/app/pull/42',
  body: '',
  draft: false,
  base: { ref: 'main' },
  head: { ref: 'feature', label: 'acme:feature' },
  user: { id: 2, login: 'contributor' },
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-02T00:00:00Z',
};

const httpError = (status, message) => Object.assign(new Error(message), {
  status,
  response: { status, data: { message } },
});

describe('renamed repository with an old-name remote', () => {
  const headSha = 'b'.repeat(40);
  const network = [{
    owner: 'acme', repo: 'app-renamed', host: 'github.com', url: 'https://github.com/acme/app-renamed',
    source: 'origin', renamedFrom: { owner: 'acme', repo: 'app' },
  }];
  const pull = {
    ...openPull,
    base: { ref: 'main', repo: { owner: { login: 'acme' }, name: 'app-renamed', html_url: 'https://github.com/acme/app-renamed' } },
    head: {
      ref: 'feature',
      sha: headSha,
      repo: {
        owner: { login: 'acme' },
        name: 'app-renamed',
        html_url: 'https://github.com/acme/app-renamed',
        clone_url: 'https://github.com/acme/app-renamed.git',
        ssh_url: 'git@github.com:acme/app-renamed.git',
      },
    },
  };

  test('a failed list of a repository renamed on GitHub fails the read even when its upstream answers', async () => {
    const list = vi.fn(async ({ repo }) => {
      if (repo === 'app-renamed') throw httpError(500, 'Server error');
      return { data: [], headers: {} };
    });
    const search = vi.fn(async () => ({ data: { total_count: 0, items: [] } }));
    const resources = createGitHubResources({
      load: async () => ({
        rateLimit: {
          isGitHubRateLimited: () => false,
          noteIfGitHubRateLimit: () => false,
          isGitHubRateLimitError,
        },
      }),
      accountOf: () => ({
        user: { login: 'octocat' },
        octokit: { rest: { pulls: { list, get: async () => ({ data: openPull }) }, search: { issuesAndPullRequests: search } } },
      }),
      resolveRepo: async () => ({ repo: { owner: 'acme', repo: 'app', host: 'github.com' } }),
      resolveNetwork: async () => [
        network[0],
        { owner: 'upstream', repo: 'app', host: 'github.com', source: 'upstream' },
      ],
      resolvePrStatus: async () => ({ repo: null }),
      readContributorProvenance: undefined,
      invalidateAccount: () => {},
    });

    await expect(resources.listChangeRequests({ session, directory: '/repo', page: 1, remote: 'origin' })).rejects.toThrow('Server error');
  });

  test('reads the pull request head and classifies its source under the name GitHub answers', async () => {
    const pullsGet = vi.fn(async () => ({ data: pull }));
    const resources = createGitHubResources({
      load: async () => ({ rateLimit: { isGitHubRateLimited: () => false } }),
      accountOf: () => ({ octokit: { rest: { pulls: { get: pullsGet } } } }),
      resolveRepo: async () => ({ repo: { owner: 'acme', repo: 'app', host: 'github.com' } }),
      resolveNetwork: async () => network,
    });

    const head = await resources.readChangeRequestHead({ session, directory: '/repo', remote: 'origin', number: 42 });
    expect(head).toEqual({
      project: { id: 'acme/app-renamed', owner: 'acme', name: 'app-renamed' },
      headSha,
      headBranch: 'feature',
      headOwner: 'acme',
    });
    expect(pullsGet).toHaveBeenLastCalledWith({ owner: 'acme', repo: 'app-renamed', pull_number: 42 });

    const source = await resources.resolveChangeRequestSource({
      session,
      context: { directory: '/repo', primaryRemote: 'origin' },
      project: { id: 'acme/app-renamed', owner: 'acme', name: 'app-renamed' },
      number: 42,
      expectedHeadSha: headSha,
      requestedRemoteName: 'origin',
    });
    expect(source).toMatchObject({
      sourceProject: { id: 'acme/app-renamed', owner: 'acme', name: 'app-renamed' },
      targetProject: { id: 'acme/app-renamed', owner: 'acme', name: 'app-renamed' },
      classification: 'same-repository',
    });
  });
});
