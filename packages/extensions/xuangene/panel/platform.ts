// Pure display decisions for the task list. Kept out of main.ts so they can be
// tested without a DOM: the panel bundles these functions unchanged.
import { agoFrom, type RoleItem, type TaskDaemonStatus } from './tasks.ts';
import { t } from './i18n.ts';

export type AgoText = (iso: string | null, now: number) => string | null;

export const agoText: AgoText = (iso, now) => {
  const ago = agoFrom(iso, now);
  if (!ago) return null;
  switch (ago.kind) {
    case 'now': return t('time.now');
    case 'minutes': return t('time.minutes', { n: ago.value });
    case 'hours': return t('time.hours', { n: ago.value });
    case 'yesterday': return t('time.yesterday', { time: ago.clock });
    case 'days': return t('time.days', { n: ago.value });
  }
};

export type WorkflowEntry = { kind: 'open'; url: string } | { kind: 'copy'; id: string };

/** A URL wins; otherwise the id is still something the person can copy. */
export const workflowEntry = (role: RoleItem): WorkflowEntry | null => {
  if (role.workflowUrl) return { kind: 'open', url: role.workflowUrl };
  if (role.workflowId) return { kind: 'copy', id: role.workflowId };
  return null;
};

export type IdentityRow = {
  workflowName: string | null;
  nodeName: string | null;
  machineName: string | null;
  entry: WorkflowEntry | null;
};

/**
 * One row per role, same-named nodes included. Only when no role has a name to
 * show does the daemon host name stand in for the identity.
 */
export const identityRows = (roles: RoleItem[], daemonName: string | null): IdentityRow[] => {
  const rows: IdentityRow[] = [];
  for (const role of roles) {
    if (!role.workflowName && !role.nodeName) continue;
    rows.push({
      workflowName: role.workflowName,
      nodeName: role.nodeName,
      machineName: null,
      entry: workflowEntry(role),
    });
  }
  if (rows.length > 0) return rows;
  return daemonName ? [{ workflowName: null, nodeName: null, machineName: daemonName, entry: null }] : [];
};

/**
 * The state comes from the daemon, the time from lastSeenAt; both are facts, so
 * a fresh sync while offline still prints both instead of picking a winner.
 */
export const platformMeta = (
  status: TaskDaemonStatus,
  lastSeenAt: string | null,
  now: number,
): string => {
  const parts: string[] = [];
  if (status === 'online') parts.push(t('tasks.platformOnline'));
  else if (status === 'offline') parts.push(t('tasks.platformOffline'));
  const ago = lastSeenAt ? agoText(lastSeenAt, now) : null;
  if (ago) parts.push(t('tasks.syncedAt', { time: ago }));
  return parts.join(' · ');
};
