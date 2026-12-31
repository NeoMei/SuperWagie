// Background auto-install decision: one silent round per timer tick. When no
// CLI is installed and the host is signed in with UniHub, install it, exchange
// a handoff code for a setup job, and let the service start the daemon and
// autostart. This path never falls back to the browser login.
//
// Order matters and is the contract: read the machine status, then the host
// sign-in, and only then spend network calls on install and setup. Everything
// degrades to an outcome — never an exception.
export type AutoInstallStatus = {
  ok: boolean;
  hasBinary: boolean;
  busy: boolean;
  installAvailable: boolean;
  probing: boolean;
};

export type StartReply =
  | { kind: 'started'; jobId: string }
  | { kind: 'busy' }
  | { kind: 'failed' };

export type JobPoll = 'done' | 'failed' | 'cancelled' | 'timeout';

export type HandoffReply = { kind: 'code'; code: string } | { kind: 'unavailable' };

export type AutoInstallEffects = {
  readStatus: () => Promise<AutoInstallStatus | null>;
  /** true = signed-in; false = signed-out/unsupported; null = read error. */
  readHostSignedIn: () => Promise<boolean | null>;
  fetchHandoff: () => Promise<HandoffReply>;
  startInstall: () => Promise<StartReply>;
  startSetup: (handoffCode: string) => Promise<StartReply>;
  pollJob: (jobId: string) => Promise<JobPoll>;
  /** Re-checks the binary after a failed install job (covers a PATH write failure with the exe already in place). */
  hasBinaryNow: () => Promise<boolean>;
  /** Reads the CLI login state (`GET /identity`); null when the service cannot answer. */
  readCliAuthenticated: () => Promise<boolean | null>;
};

export type AutoInstallOutcome =
  | 'installed'
  | 'already-installed'
  | 'cancelled'
  | 'gave-up'
  | 'failed'
  | 'signed-out'
  | 'status-unavailable'
  | 'busy'
  | 'install-unavailable';

export type AutoInstall = { runOnce: () => Promise<AutoInstallOutcome> };

export const MAX_AUTO_INSTALL_FAILURES = 5;

export const createAutoInstall = (effects: AutoInstallEffects): AutoInstall => {
  let failures = 0;
  let stopped = false;
  let inflight = false;
  // True once this task started an install and still owes the CLI a setup.
  let setupPending = false;

  const fail = (): AutoInstallOutcome => {
    failures += 1;
    if (failures >= MAX_AUTO_INSTALL_FAILURES) {
      stopped = true;
      return 'gave-up';
    }
    return 'failed';
  };

  const runOnce = async (): Promise<AutoInstallOutcome> => {
    if (inflight) return 'busy';
    if (stopped) return 'gave-up';
    inflight = true;
    try {
      const status = await effects.readStatus().catch(() => null);
      if (!status || !status.ok) return 'status-unavailable';
      if (status.busy) return 'busy';
      // An installed CLI keeps its own account unless this task already started
      // an install and still owes the setup step.
      if (status.hasBinary && !setupPending) {
        stopped = true;
        return 'already-installed';
      }

      if (!status.hasBinary) {
        if (status.probing || !status.installAvailable) return 'install-unavailable';

        const signedIn = await effects.readHostSignedIn().catch(() => null);
        if (signedIn !== true) return 'signed-out';

        const install = await effects.startInstall().catch((): StartReply => ({ kind: 'failed' }));
        if (install.kind === 'busy') return 'busy';
        if (install.kind === 'failed') return fail();
        setupPending = true;

        const installed = await effects.pollJob(install.jobId).catch((): JobPoll => 'failed');
        if (installed === 'cancelled') {
          stopped = true;
          return 'cancelled';
        }
        if (installed !== 'done') {
          // The script may have written the binary before failing on PATH.
          const binary = await effects.hasBinaryNow().catch(() => false);
          if (!binary) return fail();
        }
      } else {
        // Setup retry after the binary landed on an earlier round: another path
        // (the panel, for example) may already have finished the login.
        const authenticated = await effects.readCliAuthenticated().catch(() => null);
        if (authenticated === true) {
          stopped = true;
          return 'installed';
        }
      }

      const handoff = await effects.fetchHandoff().catch((): HandoffReply => ({ kind: 'unavailable' }));
      if (handoff.kind !== 'code' || !handoff.code.trim()) return fail();

      const setup = await effects.startSetup(handoff.code).catch((): StartReply => ({ kind: 'failed' }));
      if (setup.kind === 'busy') return 'busy';
      if (setup.kind === 'failed') return fail();

      const setupPoll = await effects.pollJob(setup.jobId).catch((): JobPoll => 'failed');
      if (setupPoll === 'done') {
        stopped = true;
        return 'installed';
      }
      if (setupPoll === 'cancelled') {
        stopped = true;
        return 'cancelled';
      }
      return fail();
    } finally {
      inflight = false;
    }
  };

  return { runOnce };
};
