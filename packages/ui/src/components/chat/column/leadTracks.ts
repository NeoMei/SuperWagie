import React from 'react';

import type { Session } from '@/lib/opencode/model';
import { readSessionReport, type SessionReport } from '@/lib/sessionLead';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useBackgroundShellsStore } from '@/sync/background-shells';
import { useGlobalBlockingRequestsStore } from '@/sync/global-blocking-requests';
import { useGlobalSessionStatusStore } from '@/sync/global-session-status';
import { useWorkflowActivityStore } from '@/sync/workflow-activity';

export type TrackState =
  | { kind: 'asksYou'; permission: boolean; form: boolean }
  | { kind: 'working' }
  | { kind: 'waiting'; waitingFor: string | undefined; at: number; minutes: number | undefined }
  | { kind: 'needsLead' }
  | { kind: 'failed' }
  | { kind: 'done' };

export type LeadChild = { session: Session; state: TrackState | null };

const ASKS_NOTHING = '';

export const trackState = (report: SessionReport | null, working: boolean, asks: { permission: boolean; form: boolean } | null): TrackState | null => {
  if (asks) return { kind: 'asksYou', ...asks };
  if (working) return { kind: 'working' };
  if (!report) return null;
  if (report.state === 'waiting') return { kind: 'waiting', waitingFor: report.waitingFor, at: report.at, minutes: report.minutes };
  if (report.state === 'needs-decision') return { kind: 'needsLead' };
  return { kind: report.state };
};

export function useLeadChildren(sessionIds: readonly string[]): ReadonlyMap<string, LeadChild> {
  const key = [...new Set(sessionIds)].join('\n');
  const ids = React.useMemo(() => (key ? key.split('\n') : []), [key]);
  const entityById = useGlobalSessionsStore((state) => state.entityById);
  const running = useGlobalSessionStatusStore((state) => ids.filter((id) => state.activeSessionIds.has(id)).join('\n'));
  const shellWork = useBackgroundShellsStore((state) => ids.filter((id) => state.sessionIds.has(id)).join('\n'));
  const workflowWork = useWorkflowActivityStore((state) => ids.filter((id) => state.runningSessionIds.has(id)).join('\n'));
  const asking = useGlobalBlockingRequestsStore((state) => ids.map((id) => {
    const pending = state.bySession.get(id);
    if (!pending) return ASKS_NOTHING;
    return `${pending.permissions.length > 0 ? 'p' : ''}${pending.forms.length + pending.pages.length > 0 ? 'f' : ''}`;
  }).join('\n'));
  return React.useMemo(() => {
    const workingIds = new Set([
      ...(running ? running.split('\n') : []),
      ...(shellWork ? shellWork.split('\n') : []),
      ...(workflowWork ? workflowWork.split('\n') : []),
    ]);
    const asks = asking.split('\n');
    const children = new Map<string, LeadChild>();
    ids.forEach((id, index) => {
      const session = entityById.get(id);
      if (!session) return;
      const ask = asks[index] ?? ASKS_NOTHING;
      children.set(id, {
        session,
        state: trackState(
          readSessionReport(session),
          workingIds.has(id),
          ask ? { permission: ask.includes('p'), form: ask.includes('f') } : null,
        ),
      });
    });
    return children;
  }, [asking, entityById, ids, running, shellWork, workflowWork]);
}
