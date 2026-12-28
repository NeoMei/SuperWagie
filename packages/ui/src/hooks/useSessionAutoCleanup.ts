import React from 'react';
import type { Session } from '@/lib/opencode/model';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { ensureGlobalSessionsLoaded, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useGlobalSessionStatusStore } from '@/sync/global-session-status';
import {
  buildSessionRetentionCandidates,
  currentRetentionAbsences,
  isSessionKeptByUser,
  lastRetentionRunAt,
  RETENTION_INTERVAL_MS,
  RETENTION_KEEP_RECENT,
  runSessionRetentionCleanup,
  useSessionRetentionRunStore,
} from '@/sync/session-retention';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionPinnedStore } from '@/stores/useSessionPinnedStore';

const EMPTY_SESSIONS: Session[] = [];
type CleanupOptions = { autoRun?: boolean; enabled?: boolean };

const isRunDue = (storedLastRunAt: number | null) => {
  const lastRunAt = lastRetentionRunAt(storedLastRunAt);
  return lastRunAt === null || !Number.isFinite(lastRunAt) || lastRunAt <= 0 || Date.now() - lastRunAt >= RETENTION_INTERVAL_MS;
};

export const useSessionAutoCleanup = ({ autoRun = true, enabled = true }: CleanupOptions = {}) => {
  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const isLoading = useSessionUIStore((state) => state.isLoading);
  const autoDeleteEnabled = useUIStore((state) => state.autoDeleteEnabled);
  const autoDeleteAfterDays = useUIStore((state) => state.autoDeleteAfterDays);
  const onlyArchived = useUIStore((state) => state.sessionRetentionOnlyArchived);
  const action = useUIStore((state) => state.sessionRetentionOnlyArchived ? 'delete' : state.sessionRetentionAction);
  const autoDeleteLastRunAt = useUIStore((state) => state.autoDeleteLastRunAt);
  const needsGlobalSessions = enabled && (!autoRun || autoDeleteEnabled);
  const activeSessions = useGlobalSessionsStore((state) => needsGlobalSessions ? state.activeSessions : EMPTY_SESSIONS);
  const archivedSessions = useGlobalSessionsStore((state) => needsGlobalSessions ? state.archivedSessions : EMPTY_SESSIONS);
  const status = useGlobalSessionsStore((state) => state.status);
  const activeSessionIds = useGlobalSessionStatusStore((state) => state.activeSessionIds);
  const isRunning = useSessionRetentionRunStore((state) => state.isRunning);
  // Pin changes must refresh the Settings preview of what cleanup would take.
  const pinnedIds = useSessionPinnedStore((state) => state.ids);
  const [runtimeKey, setRuntimeKey] = React.useState(getRuntimeKey);
  const backoffRef = React.useRef({ failedAt: 0 });
  const attemptBackedOff = () => Date.now() - backoffRef.current.failedAt < RETENTION_INTERVAL_MS;

  React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
    setRuntimeKey(getRuntimeKey());
  }), []);

  React.useEffect(() => {
    if (!needsGlobalSessions) return;
    if (autoRun && !isRunDue(autoDeleteLastRunAt)) return;
    void ensureGlobalSessionsLoaded();
  }, [autoDeleteLastRunAt, autoRun, needsGlobalSessions, runtimeKey]);

  const candidates = React.useMemo(() => {
    const now = Date.now();
    return buildSessionRetentionCandidates({
      sessions: [...activeSessions, ...archivedSessions],
      currentSessionId,
      cutoffDays: autoDeleteAfterDays,
      action,
      onlyArchived,
      activeSessionIds,
      isKept: (session) => isSessionKeptByUser(session, pinnedIds),
      absences: autoDeleteEnabled ? currentRetentionAbsences({
        storedLastRunAt: autoDeleteLastRunAt,
        cutoffDays: autoDeleteAfterDays,
        now,
      }) : [],
      now,
    });
  }, [activeSessions, archivedSessions, currentSessionId, autoDeleteAfterDays, action, onlyArchived, activeSessionIds, pinnedIds, autoDeleteEnabled, autoDeleteLastRunAt, runtimeKey]);

  React.useEffect(() => {
    if (!autoDeleteEnabled) backoffRef.current = { failedAt: 0 };
  }, [autoDeleteEnabled]);

  React.useEffect(() => {
    if (!enabled || !autoRun || !autoDeleteEnabled || autoDeleteAfterDays <= 0
      || isLoading || status !== 'ready' || isRunning) return;
    if (!isRunDue(autoDeleteLastRunAt) || attemptBackedOff()) return;
    const backoff = backoffRef.current;
    void runSessionRetentionCleanup().catch((error) => {
      backoff.failedAt = Date.now();
      console.error('[SessionRetention] Cleanup failed', error);
    });
  }, [enabled, autoRun, autoDeleteEnabled, autoDeleteAfterDays, isLoading, status, isRunning, autoDeleteLastRunAt, runtimeKey]);

  return {
    candidates,
    isRunning,
    status,
    runCleanup: runSessionRetentionCleanup,
    keepRecentCount: RETENTION_KEEP_RECENT,
    action,
  };
};
