import React from 'react';

import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestsStore } from '@/lib/guests/store';
import { getXuangeneTasks, subscribeXuangeneTasks } from '@/lib/guests/xuangene/taskFeed';

import {
  readDismissedTasks, restoreXuangeneTasks, subscribeXuangeneTasksDismissed,
} from './xuangeneDismissedTasks';
import {
  withoutDismissedTasks, XUANGENE_GUEST_ID, xuangeneGroupTasks, type XgSidebarSection,
} from './xuangeneSidebarModel';

/**
 * The sidebar's task section, read from the app-wide feed. The feed owns the
 * polling (and the background read); this hook only decides whether the
 * extension is on, drops locally deleted rows, brings a deleted row back when
 * the task runs again, and passes the rest through.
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
  // A deleted task that comes back to the queue or to a run is not deleted any
  // more: drop its id once, so the next poll does not write storage again.
  React.useEffect(() => {
    const current = snapshot.section;
    if (!current || current.kind !== 'groups' || dismissed.size === 0) return;
    const revived = current.groups
      .filter((group) => group.id !== 'completed')
      .flatMap((group) => xuangeneGroupTasks(group))
      .map((task) => task.taskId)
      .filter((taskId) => dismissed.has(taskId));
    if (revived.length > 0) restoreXuangeneTasks(revived);
  }, [snapshot.section, dismissed]);
  return available ? section : null;
};
