export const GUEST_SESSION_ACTIVITIES_MAX = 256;

/**
 * What keeps a session's turn open, the same vocabulary the sidebar uses:
 * the session runs itself, a workflow run it proposed runs, a subagent below
 * it runs, or a background command it started runs. Inactive sessions have no
 * entry in the snapshot.
 */
export type GuestSessionTurnActivity = 'running' | 'workflow' | 'subagent' | 'shell';

export type GuestSessionActivitiesSnapshot = {
  kind: 'session-activities';
  /** Only sessions with a non-null activity; an id not listed is inactive. */
  activities: Record<string, GuestSessionTurnActivity>;
};

export type GuestSessionActivitiesSubscription = { subscriptionId: string; sessionIds: string[] };
