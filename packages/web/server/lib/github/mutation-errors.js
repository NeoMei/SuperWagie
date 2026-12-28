import { isProviderString } from './mappers.js';

const hasFailureFields = (value) => value != null;
export const failureFields = (cause) => (hasFailureFields(cause) ? cause : undefined);
export const statusOf = (cause) => {
  const error = failureFields(cause);
  return failureFields(error?.response)?.status ?? error?.status;
};

export const mutationError = (message, code = 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT', status = 400) => Object.assign(new Error(message), { code, status });

export const providerRejection = (cause) => {
  const status = statusOf(cause);
  if (status !== 403 && status !== 404 && status !== 405 && status !== 409 && status !== 422) return cause;
  const data = failureFields(failureFields(failureFields(cause)?.response)?.data);
  const first = Array.isArray(data?.errors) ? data.errors[0] : undefined;
  const detail = [first, failureFields(first)?.message, data?.message].find((value) => isProviderString(value) && Boolean(value.trim()));
  return mutationError(detail ?? 'GitHub refused the change', 'SOURCE_CONTROL_MUTATION_REJECTED', status);
};

// external: https://docs.github.com/en/graphql/overview/resource-limitations GraphQL can report a refused write in errors with HTTP 200.
export const graphqlRejection = (cause) => {
  const errors = failureFields(cause)?.errors;
  const matching = Array.isArray(errors) ? errors.find((entry) => isProviderString(failureFields(entry)?.message)) : undefined;
  const message = failureFields(matching)?.message;
  return isProviderString(message) && message ? mutationError(message, 'SOURCE_CONTROL_MUTATION_REJECTED', 422) : providerRejection(cause);
};
