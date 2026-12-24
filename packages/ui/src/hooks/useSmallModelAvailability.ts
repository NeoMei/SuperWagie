import React from 'react';
import { selectSmallModelAvailability, selectTitleModelAvailability, useSmallModelStore, type SmallModelAvailability } from '@/stores/useSmallModelStore';

const useAvailability = (
  select: typeof selectSmallModelAvailability,
  directory: string | null | undefined,
  active: boolean,
): SmallModelAvailability => {
  const availability = useSmallModelStore(
    React.useCallback((state) => select(state, directory), [directory, select]),
  );
  const ensureFresh = useSmallModelStore((state) => state.ensureFresh);
  React.useEffect(() => {
    if (!active) return;
    void ensureFresh(directory);
  }, [active, directory, ensureFresh]);
  return availability;
};

/**
 * Whether the background model can run for `directory`. Fetches on mount and
 * whenever `active` flips to true (a menu opening, a dialog showing), so a
 * closed menu never polls.
 */
export function useSmallModelAvailability(directory: string | null | undefined, active = true): SmallModelAvailability {
  return useAvailability(selectSmallModelAvailability, directory, active);
}

/** Whether AI session renaming can run for `directory` (honors `titleModelOverride`). */
export function useTitleModelAvailability(directory: string | null | undefined, active = true): SmallModelAvailability {
  return useAvailability(selectTitleModelAvailability, directory, active);
}
