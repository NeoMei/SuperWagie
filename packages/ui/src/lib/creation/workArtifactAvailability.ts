import React from 'react';
import { normalizePath } from '@/lib/pathNormalization';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { hasFinalWorkArtifactFile } from './openWorkArtifact';

type CacheEntry = {
  available: boolean;
  lastToken: number | undefined;
  inflight: Promise<boolean> | null;
};

const cache = new Map<string, CacheEntry>();
const listeners = new Set<() => void>();

const keyFor = (directory: string, runtimeKey = getRuntimeKey()): string => (
  JSON.stringify([runtimeKey, directory])
);

const notify = (): void => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getCached = (directory: string | null | undefined): boolean => {
  const normalized = normalizePath(directory ?? null);
  if (!normalized) return false;
  return cache.get(keyFor(normalized))?.available ?? false;
};

export const setWorkArtifactAvailable = (directory: string | null | undefined, available: boolean): void => {
  const normalized = normalizePath(directory ?? null);
  if (!normalized) return;
  const key = keyFor(normalized);
  const existing = cache.get(key);
  if (existing && existing.available === available && existing.inflight === null) return;
  cache.set(key, {
    available,
    lastToken: existing?.lastToken,
    inflight: existing?.inflight ?? null,
  });
  notify();
};

export const ensureWorkArtifactAvailability = (
  directory: string | null | undefined,
  refreshToken?: number | undefined,
): Promise<boolean> => {
  const normalized = normalizePath(directory ?? null);
  if (!normalized) return Promise.resolve(false);
  const key = keyFor(normalized);
  const existing = cache.get(key);
  if (existing?.inflight) return existing.inflight;
  // Re-check once after a session turn finishes (`refreshToken` changed) so a
  // newly delivered final work appears without polling.
  if (existing && existing.lastToken === refreshToken) {
    return Promise.resolve(existing.available);
  }
  const isCurrent = captureRuntimeInstance();
  const entry: CacheEntry = {
    available: existing?.available ?? false,
    lastToken: refreshToken,
    inflight: null,
  };
  cache.set(key, entry);
  const request = hasFinalWorkArtifactFile(normalized)
    .catch(() => false)
    .then((available) => {
      if (!isCurrent()) return false;
      const latest = cache.get(key);
      if (latest !== entry) return latest?.available ?? available;
      const changed = latest.available !== available;
      latest.available = available;
      latest.inflight = null;
      if (changed) notify();
      return available;
    });
  entry.inflight = request;
  return request;
};

/**
 * Returns true only once a final (non-intermediate) deliverable file has been
 * confirmed inside `directory`. Starts false so incomplete creation works never
 * flash a premature `作品` shortcut, and re-checks when `refreshToken` advances.
 */
export const useHasFinalWorkArtifact = (
  directory: string | null | undefined,
  enabled: boolean,
  refreshToken?: number | undefined,
): boolean => {
  const normalized = enabled ? normalizePath(directory ?? null) : null;
  const available = React.useSyncExternalStore(
    subscribe,
    React.useCallback(() => (normalized ? getCached(normalized) : false), [normalized]),
    () => false,
  );
  React.useEffect(() => {
    if (!normalized) return;
    void ensureWorkArtifactAvailability(normalized, refreshToken);
  }, [normalized, refreshToken]);
  return available;
};

export const resetWorkArtifactAvailabilityForTests = (): void => {
  cache.clear();
  listeners.clear();
};
