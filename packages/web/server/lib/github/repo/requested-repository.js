import { isNetworkRepository, sameRepositoryName } from '../mappers.js';

export const selectRequestedRepository = (repo, network, requestedRepo) => {
  const origin = Array.isArray(network) ? network.find((entry) => entry.source === 'origin') ?? null : null;
  const canonical = origin ?? repo;
  if (!requestedRepo) return canonical;
  if (isNetworkRepository(canonical, requestedRepo)) {
    return sameRepositoryName(canonical, requestedRepo) ? requestedRepo : canonical;
  }
  return Array.isArray(network) && network.some((entry) => isNetworkRepository(entry, requestedRepo))
    ? requestedRepo
    : null;
};
