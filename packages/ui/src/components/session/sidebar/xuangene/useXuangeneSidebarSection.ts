import React from 'react';

import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestsStore } from '@/lib/guests/store';
import { getXuangeneTasks, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';

import {
  readDismissedTasks, subscribeXuangeneTasksDismissed,
} from './xuangeneDismissedTasks';
import { withoutDismissedTasks, XUANGENE_GUEST_ID, type XgSidebarSection } from './xuangeneSidebarModel';

/**
 * The sidebar's task section, read from the app-wide feed. The feed owns the
 * polling (and the background read); this hook only decides whether the
 * extension is on, drops locally deleted rows, and passes the rest through.
 */
export const useXuangeneSidebarSection = (): XgSidebarSection | null => {
  const guest = useGuestsStore((state) => state.guests.find((entry) => entry.id === XUANGENE_GUEST_ID));
  const available = guest !== undefined && isGuestActive(guest) && guest.service !== undefined;
  // An extension that is off must not start the shared poller; the old hook
  // only read while the guest was available, and that stays true.
  const subscribe = React.useCallback(
    (listener: () => void) => (available ? subscribeXuangeneTasks(listener) : () => {}),
    [available],
  );
  const snapshot = React.useSyncExternalStore(subscribe, getXuangeneTasks, getXuangeneTasks);
  const dismissed = React.useSyncExternalStore(
    subscribeXuangeneTasksDismissed,
    readDismissedTasks,
    readDismissedTasks,
  );
  const section = React.useMemo(
    () => (snapshot.section ? withoutDismissedTasks(snapshot.section, dismissed) : null),
    [snapshot.section, dismissed],
  );
  return available ? section : null;
};
