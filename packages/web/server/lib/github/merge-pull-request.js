import { readClassicMergeRules } from './classic-merge-rules.js';
import { invalidProviderPayload, isPlainObject, isProviderString } from './mappers.js';
import { failureFields, mutationError, providerRejection, statusOf } from './mutation-errors.js';

const MERGE_ASYNC_POLL_MS = 1000;
const MERGE_ASYNC_WAIT_MS = 20_000;
const MERGE_ASYNC_STATUSES = new Set(['pending', 'merged', 'enqueued', 'failed']);
const isMergeAsyncAnswer = (data) => isPlainObject(data) && MERGE_ASYNC_STATUSES.has(data.status);

const mergeAsyncAnswer = (data) => {
  if (!isMergeAsyncAnswer(data)) throw invalidProviderPayload('GitHub returned an invalid merge result');
  const details = isPlainObject(data.details) ? data.details : {};
  return {
    status: data.status,
    uuid: isProviderString(details.uuid) ? details.uuid : null,
    message: isProviderString(details.message) ? details.message : null,
  };
};

const mergeClassic = async (octokit, project, target, method) => {
  const merged = await octokit.rest.pulls.merge({
    owner: project.owner, repo: project.name, pull_number: target.number, merge_method: method, sha: target.headSha,
  });
  const data = merged?.data;
  if (!isPlainObject(data) || Object.prototype.toString.call(data.merged) !== '[object Boolean]'
    || (data.message !== undefined && !isProviderString(data.message))) {
    throw invalidProviderPayload('GitHub returned an invalid merge result');
  }
  return { merged: data.merged };
};

export const mergePullRequest = async ({ octokit, project, target, method, bypassRules }) => {
  const route = { owner: project.owner, repo: project.name, pull_number: target.number };
  const request = { ...route, merge_method: method, sha: target.headSha };
  let answer;
  try {
    const response = await octokit.request('PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async', bypassRules
      ? { ...request, merge_action: 'direct_merge', bypass_rules: true }
      : request);
    answer = mergeAsyncAnswer(response?.data);
  } catch (error) {
    const status = statusOf(error);
    if (status === 404) {
      const rules = bypassRules ? 'follows' : await readClassicMergeRules({
        octokit, owner: project.owner, repo: project.name, number: target.number,
      });
      if (rules === 'unknown') {
        throw mutationError('The branch rules could not be checked, so nothing was merged. Try again.', 'SOURCE_CONTROL_MUTATION_REJECTED', 409);
      }
      if (rules === 'would-bypass') {
        throw mutationError('Branch rules block this merge', 'SOURCE_CONTROL_MUTATION_REJECTED', 405);
      }
      try {
        return await mergeClassic(octokit, project, target, method);
      } catch (classicError) {
        throw providerRejection(classicError);
      }
    }
    const data = failureFields(failureFields(error)?.response)?.data;
    const answered = (status === 400 || status === 409) && isMergeAsyncAnswer(data);
    if (!answered) throw providerRejection(error);
    answer = mergeAsyncAnswer(data);
  }
  const deadline = Date.now() + MERGE_ASYNC_WAIT_MS;
  while (answer.status === 'pending' && answer.uuid && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, MERGE_ASYNC_POLL_MS));
    try {
      const response = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/merge-async/{uuid}', { ...route, uuid: answer.uuid });
      answer = mergeAsyncAnswer(response?.data);
    } catch {
      return { merged: false, outcome: 'merging' };
    }
  }
  if (answer.status === 'failed') {
    throw mutationError(answer.message ?? 'GitHub could not merge the pull request', 'SOURCE_CONTROL_MUTATION_REJECTED', 422);
  }
  if (answer.status === 'merged') return { merged: true };
  if (bypassRules && answer.status === 'enqueued') {
    throw mutationError('The pull request is in the merge queue. Take it out of the queue first, then merge past the rules.', 'SOURCE_CONTROL_MUTATION_REJECTED', 409);
  }
  return { merged: false, outcome: answer.status === 'enqueued' ? 'queued' : 'merging' };
};
