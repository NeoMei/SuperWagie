import {
  GUEST_SESSION_ACTIVITIES_MAX,
  HostRequestError,
  type GuestSessionActivitiesSnapshot,
  type GuestSessionTurnActivity,
} from '@openchamber/sdk';
import { useBackgroundShellsStore } from '@/sync/background-shells';
import { getSessionTurnActivity, useGlobalSessionStatusStore } from '@/sync/global-session-status';
import { useWorkflowActivityStore } from '@/sync/workflow-activity';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';

/** The turn activities of the requested ids; inactive ids are left out. */
export const readGuestSessionActivities = (sessionIds: readonly string[]): GuestSessionActivitiesSnapshot => {
  const activities: Record<string, GuestSessionTurnActivity> = {};
  for (const sessionId of new Set(sessionIds)) {
    const activity = getSessionTurnActivity(sessionId);
    if (activity !== null) activities[sessionId] = activity;
  }
  return { kind: 'session-activities', activities };
};

const sameActivities = (left: GuestSessionActivitiesSnapshot, right: GuestSessionActivitiesSnapshot): boolean => {
  const leftKeys = Object.keys(left.activities);
  if (leftKeys.length !== Object.keys(right.activities).length) return false;
  return leftKeys.every((key) => left.activities[key] === right.activities[key]);
};

type Observer = {
  listeners: Set<(snapshot: GuestSessionActivitiesSnapshot) => void>;
  snapshot: GuestSessionActivitiesSnapshot;
  dispose: () => void;
};
const observers = new Map<string, Observer>();

/**
 * One shared observer per runtime and requested id set. Store updates are
 * filtered to the requested ids and only pushed when an activity changed.
 */
export const observeGuestSessionActivities = (
  sessionIds: readonly string[],
  listener: (snapshot: GuestSessionActivitiesSnapshot) => void,
): (() => void) => {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0 || ids.length > GUEST_SESSION_ACTIVITIES_MAX) {
    throw new HostRequestError('HOST_REJECTED', `Session ids must contain 1 to ${GUEST_SESSION_ACTIVITIES_MAX} entries.`);
  }
  const key = `${getRuntimeKey()}|${JSON.stringify([...ids].sort())}`;
  let observer = observers.get(key);
  if (!observer) {
    const listeners = new Set<(snapshot: GuestSessionActivitiesSnapshot) => void>();
    const current: Observer = { listeners, snapshot: readGuestSessionActivities(ids), dispose: () => {} };
    let queued = false;
    let disposed = false;
    const update = () => {
      if (queued || disposed) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (disposed) return;
        const next = readGuestSessionActivities(ids);
        if (sameActivities(current.snapshot, next)) return;
        current.snapshot = next;
        for (const notify of [...listeners]) notify(next);
      });
    };
    const unsubs = [
      useBackgroundShellsStore.subscribe((state, previous) => { if (state.sessionIds !== previous.sessionIds) update(); }),
      useGlobalSessionStatusStore.subscribe((state, previous) => { if (state.activeSessionIds !== previous.activeSessionIds) update(); }),
      useWorkflowActivityStore.subscribe((state, previous) => { if (state.runningSessionIds !== previous.runningSessionIds) update(); }),
    ];
    current.dispose = () => { disposed = true; for (const unsubscribe of unsubs) unsubscribe(); observers.delete(key); };
    unsubs.push(subscribeRuntimeEndpointChanged(current.dispose));
    observers.set(key, current);
    observer = current;
  }
  observer.listeners.add(listener);
  listener(observer.snapshot);
  const current = observer;
  return () => { current.listeners.delete(listener); if (current.listeners.size === 0) current.dispose(); };
};
