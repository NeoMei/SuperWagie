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

export type WorkflowRow = {
  /** The workflow id, or a per-role key when the platform gave none. */
  key: string;
  workflowName: string | null;
  /** Node names in appearance order, deduped. */
  nodeNames: string[];
  entry: WorkflowEntry | null;
};

/**
 * One row per workflow: the platform links this machine to a node inside a
 * workflow, so several roles may share one workflow. Same-named workflows with
 * different ids stay apart, and a role without an id is never guessed into
 * another's row.
 */
export const workflowRows = (roles: RoleItem[]): WorkflowRow[] => {
  const rows: WorkflowRow[] = [];
  const byId = new Map<string, WorkflowRow>();
  roles.forEach((role, index) => {
    // The platform lets a name be blank; a whitespace name is still no name.
    const workflowName = role.workflowName?.trim() || null;
    const nodeName = role.nodeName?.trim() || null;
    if (!workflowName && !nodeName) return;
    const entry = workflowEntry(role);
    const existing = role.workflowId ? byId.get(role.workflowId) : undefined;
    const row = existing ?? {
      key: role.workflowId ?? `role-${index}`,
      workflowName,
      nodeNames: [],
      entry,
    };
    if (!existing) {
      if (role.workflowId) byId.set(role.workflowId, row);
      rows.push(row);
    }
    if (!row.workflowName && workflowName) row.workflowName = workflowName;
    if (nodeName && !row.nodeNames.includes(nodeName)) row.nodeNames.push(nodeName);
    // Roles of one workflow can disagree about the URL; opening beats copying.
    if (entry && (!row.entry || (row.entry.kind === 'copy' && entry.kind === 'open'))) row.entry = entry;
  });
  return rows;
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
