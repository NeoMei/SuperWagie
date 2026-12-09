// Auto-update decision: one silent round per timer tick. The panel only runs
// while it is open, so the background entry owns this, like auto-resume.
//
// Order matters and is the contract: read the switch, then whether the machine
// is idle and updatable, and only then spend a network call on the release
// check. Everything degrades to "skip this round" — never an exception.
export type AutoUpdateStatus = {
  tasks: number;
  managedBy: string | null;
};

export type AutoUpdateRelease = {
  available: boolean;
  latest: string | null;
};

export type AutoUpdateStart =
  | { kind: 'started'; jobId: string }
  | { kind: 'busy' }
  | { kind: 'failed' };

export type AutoUpdatePoll = 'done' | 'failed' | 'timeout';

export type AutoUpdateEffects = {
  /** null when device storage cannot answer. */
  readEnabled: () => Promise<boolean | null>;
  /** null when `/status` cannot answer. */
  readStatus: () => Promise<AutoUpdateStatus | null>;
  /** null when the release check failed. */
  checkRelease: () => Promise<AutoUpdateRelease | null>;
  startUpdate: () => Promise<AutoUpdateStart>;
  pollJob: (jobId: string) => Promise<AutoUpdatePoll>;
};

export type AutoUpdateOutcome =
  | 'updated'
  | 'up-to-date'
  | 'disabled'
  | 'storage-unavailable'
  | 'status-unavailable'
  | 'task-running'
  | 'not-manageable'
  | 'check-failed'
  | 'another-job'
  | 'failed'
  | 'timeout';

export type AutoUpdate = { runOnce: () => Promise<AutoUpdateOutcome> };

export const createAutoUpdate = (effects: AutoUpdateEffects): AutoUpdate => ({
  runOnce: async (): Promise<AutoUpdateOutcome> => {
    const enabled = await effects.readEnabled().catch(() => null);
    if (enabled === null) return 'storage-unavailable';
    if (!enabled) return 'disabled';

    const status = await effects.readStatus().catch(() => null);
    if (!status) return 'status-unavailable';
    // The extension can only replace a CLI it downloaded itself.
    if (status.managedBy !== 'download') return 'not-manageable';
    // A restart would fail a task in flight; wait for an idle round instead.
    if (status.tasks > 0) return 'task-running';

    const release = await effects.checkRelease().catch(() => null);
    if (!release) return 'check-failed';
    if (!release.available) return 'up-to-date';

    const started = await effects.startUpdate().catch((): AutoUpdateStart => ({ kind: 'failed' }));
    if (started.kind === 'busy') return 'another-job';
    if (started.kind === 'failed') return 'failed';

    const polled = await effects.pollJob(started.jobId).catch((): AutoUpdatePoll => 'failed');
    if (polled === 'done') return 'updated';
    return polled === 'timeout' ? 'timeout' : 'failed';
  },
});
