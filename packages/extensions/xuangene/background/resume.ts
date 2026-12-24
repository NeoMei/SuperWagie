// Auto-resume for reworked tasks. The panel only runs while it is open, so the
// extension's background entry owns this loop: a pending task that came back
// (attempt > 1) with an earlier session is claimed and that session continues.
//
// Three decisions live in their own small functions so the platform's answers
// can change them without touching the loop or the UI:
//   autoResumeCandidate() — whether this task may start on its own
//   reworkPrompt()        — what the resumed session is told (panel/prompt.ts)
//   fallbackDirectory()   — what to do when the session cannot continue
import type { JsonRow } from '../shared/json.ts';
import { reworkPrompt } from '../panel/prompt.ts';
import { normalizeTaskList, taskAvailability, type TaskItem } from '../panel/tasks.ts';

export type ClaimOutcome =
  | { kind: 'ok'; issueId: string | null }
  /** Not this machine's any more: gone (404) or taken (409). Never retried. */
  | { kind: 'gone' }
  | { kind: 'failed' };

export type PromptOutcome =
  | 'sent'
  /** The session cannot continue: missing, not ours, or its directory is gone. */
  | 'unavailable'
  /** Anything else. Leave the task claimed; the platform's TTL recycles it. */
  | 'failed';

export type BindOutcome = 'ok' | 'conflict' | 'failed';

export type BindInput = {
  taskId: string;
  sessionId: string;
  directory: string;
  promptDispatched: boolean;
  workspaceId: string | null;
};

export type ResumeEffects = {
  /** The `/tasks` payload, or null when the read failed. */
  readTasks: () => Promise<JsonRow | null>;
  claim: (taskId: string, workspaceId: string | null) => Promise<ClaimOutcome>;
  /** True only when the task's directory exists and is a directory. */
  directoryUsable: (directory: string) => Promise<boolean>;
  prompt: (sessionId: string, text: string) => Promise<PromptOutcome>;
  startSession: (task: TaskItem, text: string) => Promise<{
    sessionId: string | null;
    sent: boolean;
    directory: string | null;
  }>;
  bind: (input: BindInput) => Promise<BindOutcome>;
};

/** A session we cannot continue is replaced in the task's own directory. */
export const fallbackDirectory = (task: TaskItem): string | null => task.directory?.trim() || null;

/** The only tasks that may start without a person clicking: a comeback round. */
export const autoResumeCandidate = (
  pending: TaskItem[],
  /** Tasks this loop already gave up on for the current listing. */
  skipped: ReadonlySet<string> = new Set(),
): TaskItem | null => (
  pending.find((task) => !skipped.has(task.taskId)
    && task.attempt !== null && task.attempt > 1
    && Boolean(task.resumeSessionId)
    && Boolean(fallbackDirectory(task))) ?? null
);

// shortcut: retry after TTL may redeliver the prompt, upgrade when the platform exposes a delivery id
const bindResumed = async (
  effects: ResumeEffects,
  task: TaskItem,
  sessionId: string,
  directory: string,
  promptDispatched: boolean,
): Promise<void> => {
  const outcome = await effects.bind({
    taskId: task.taskId,
    sessionId,
    directory,
    promptDispatched,
    workspaceId: task.workspaceId,
  });
  // 409 means another process bound or finished it; a second bind would only
  // repeat the delivery, so re-read once and stop.
  if (outcome === 'conflict') await effects.readTasks().catch(() => null);
};

export type AutoResume = { runOnce: () => Promise<void> };

export const createAutoResume = (effects: ResumeEffects): AutoResume => {
  // A `gone` task stays out until a listing no longer contains it, so a stale
  // list cannot spam the platform. A transient claim failure is retried on the
  // next tick: dropping it until the listing changes would leave a row the panel
  // shows as the background's own with nobody able to start it.
  const dropped = new Set<string>();
  let running = false;
  let pending = false;

  const resume = async (task: TaskItem, issueId: string | null): Promise<void> => {
    const sessionId = task.resumeSessionId;
    const directory = fallbackDirectory(task);
    // The candidate already requires a directory; binding an empty work_dir
    // would overwrite the platform's own field, so never fall back to ''.
    if (!sessionId || !directory) return;
    const identity = {
      issueId,
      issueNumber: task.issueNumber,
      issueTitle: task.issueTitle,
      nodeName: task.nodeName,
      workspaceId: task.workspaceId,
    };
    const text = reworkPrompt({ ...identity, attempt: task.attempt, reworkReason: task.reworkReason });
    if (!text) return;
    const outcome = await effects.prompt(sessionId, text);
    if (outcome === 'sent') {
      await bindResumed(effects, task, sessionId, directory, true);
      return;
    }
    if (outcome === 'failed') return;

    // A replacement session still needs the round and the reason: the resumed
    // text already carries both, so it is the first thing the new session reads.
    const started = await effects.startSession(task, text);
    // A session that never received its prompt looks busy forever; leave the
    // task claimed and let the platform's TTL bring it back instead of binding it.
    if (!started.sessionId || !started.sent) return;
    await bindResumed(effects, task, started.sessionId, started.directory ?? directory, true);
  };

  const pass = async (): Promise<void> => {
    const payload = await effects.readTasks().catch(() => null);
    if (!payload) return;
    const view = normalizeTaskList(payload);
    // No daemon, no machine identity, no list: stay quiet until it answers.
    if (taskAvailability(view) !== 'online') return;
    const pendingIds = new Set(view.pending.map((task) => task.taskId));
    for (const id of [...dropped]) {
      if (!pendingIds.has(id)) dropped.delete(id);
    }
    // A directory that is gone would claim the task and leave it hanging;
    // check first and leave it pending for a person to fix.
    let task: TaskItem | null = null;
    for (const candidate of view.pending) {
      if (autoResumeCandidate([candidate], dropped) === null) continue;
      const directory = fallbackDirectory(candidate);
      if (!directory) continue;
      if (!await effects.directoryUsable(directory).catch(() => false)) continue;
      task = candidate;
      break;
    }
    if (!task) return;

    const claim = await effects.claim(task.taskId, task.workspaceId);
    if (claim.kind === 'gone') {
      dropped.add(task.taskId);
      return;
    }
    if (claim.kind !== 'ok') return;
    await resume(task, claim.issueId);
  };

  const runOnce = async (): Promise<void> => {
    // A wake during the running pass merges into one extra pass afterwards,
    // so a change that arrived mid-read is never swallowed.
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      do {
        pending = false;
        await pass();
      } while (pending);
    } finally {
      running = false;
    }
  };

  return { runOnce };
};
