import { z } from 'zod';
import { isRecord } from '../shared/guards.js';

const RECOVERY_SESSION_LIMIT = 50;
const RECOVERY_RETRY_MS = 1_000;
const RECOVERY_MAX_RETRIES = 6;

const recoverySessionSchema = z.object({
  id: z.string().min(1),
  parentID: z.string().nullish(),
  location: z.object({ directory: z.string().optional() }).optional(),
});

export const createGoalRecovery = ({
  fetchSessions,
  canRun,
  isTracked,
  isActiveGoal,
  arm,
  warn,
}) => {
  let controller = null;
  let retryTimer = null;

  const cancel = () => {
    controller?.abort();
    controller = null;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const runAttempt = async (signal, attempt) => {
    if (signal.aborted || !canRun()) return;
    let sessions;
    try {
      const page = await fetchSessions(
        { parentID: 'null', archived: 'false', order: 'desc', limit: String(RECOVERY_SESSION_LIMIT) },
        signal,
      );
      const data = Array.isArray(page) ? page : (isRecord(page) ? page.data : undefined);
      if (!Array.isArray(data)) throw new Error('Unexpected session list payload');
      sessions = data;
    } catch (cause) {
      if (signal.aborted || !canRun()) return;
      warn('[session-goal] recovery: session list failed:', cause);
      if (attempt >= RECOVERY_MAX_RETRIES) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void runAttempt(signal, attempt + 1);
      }, RECOVERY_RETRY_MS * 2 ** attempt);
      retryTimer?.unref?.();
      return;
    }

    for (const candidate of sessions.slice(0, RECOVERY_SESSION_LIMIT)) {
      if (signal.aborted || !canRun()) return;
      const parsed = recoverySessionSchema.safeParse(candidate);
      if (!parsed.success || parsed.data.parentID) continue;
      const session = parsed.data;
      const sessionId = session.id;
      if (isTracked(sessionId)) continue;
      let active = false;
      try {
        active = await isActiveGoal(sessionId);
      } catch (cause) {
        warn(`[session-goal] recovery: metadata read failed for ${sessionId}:`, cause);
        continue;
      }
      if (signal.aborted || !canRun()) return;
      if (!active || isTracked(sessionId)) continue;
      const directory = session.location?.directory ?? '';
      arm(sessionId, directory);
    }
  };

  const recover = async () => {
    cancel();
    if (!canRun()) return;
    const nextController = new AbortController();
    controller = nextController;
    await runAttempt(nextController.signal, 0);
  };

  return { recover, cancel };
};
