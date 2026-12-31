// Background identity guard: one silent round per timer tick. When the signed-in
// UniHub account differs from the local CLI login, switch safely: wait for an
// idle daemon, stop it, exchange a fresh handoff code, log in, and start it
// again under the new identity. Everything degrades to an outcome — never an
// exception.
export type HostIdentity =
  | { kind: 'signed-in'; centralUserId: string; serverUrl: string }
  | { kind: 'other' };

export type SyncStatus = {
  ok: boolean;
  hasBinary: boolean;
  busy: boolean;
  running: boolean;
  state: string;
  activeTasks: number | null;
};

export type CliIdentity =
  | { kind: 'authenticated'; unihubUserId: string | null; serverUrl: string }
  | { kind: 'unauthenticated'; code: string }
  | { kind: 'unknown' };

export type HandoffReply = { kind: 'code'; code: string } | { kind: 'unavailable' };
export type LoginReply = { ok: true } | { ok: false; code: string };
export type ExpectedIdentity = { expectedUserId: string; expectedServerUrl: string };

export type IdentitySyncEffects = {
  readHostIdentity: () => Promise<HostIdentity>;
  readStatus: () => Promise<SyncStatus | null>;
  readCliIdentity: () => Promise<CliIdentity>;
  stopDaemon: () => Promise<boolean>;
  confirmStopped: () => Promise<boolean>;
  fetchHandoff: () => Promise<HandoffReply>;
  loginIdentity: (input: ExpectedIdentity & { handoffCode: string }) => Promise<LoginReply>;
  startDaemon: (expected?: ExpectedIdentity) => Promise<boolean>;
};

export type IdentitySyncOutcome =
  | 'in-sync' | 'switched' | 'signed-out' | 'cli-missing'
  | 'task-busy' | 'busy' | 'status-unavailable' | 'cooldown' | 'failed';

export const SYNC_FAILURE_RETRY_MS = 5 * 60_000;
export type IdentitySync = { runOnce: () => Promise<IdentitySyncOutcome> };

const normalizeServerUrl = (value: string): string => value.trim().replace(/\/+$/, '');

export const createIdentitySync = (effects: IdentitySyncEffects, now: () => number = Date.now): IdentitySync => {
  let inflight = false;
  let lastFailureAt = 0;
  let pendingGuardedStart: ExpectedIdentity | null = null;

  const fail = (): IdentitySyncOutcome => {
    lastFailureAt = now();
    return 'failed';
  };

  const run = async (): Promise<IdentitySyncOutcome> => {
    const host = await effects.readHostIdentity().catch((): HostIdentity => ({ kind: 'other' }));
    if (host.kind !== 'signed-in' || !host.centralUserId.trim()) return 'signed-out';
    if (lastFailureAt > 0 && now() - lastFailureAt < SYNC_FAILURE_RETRY_MS) return 'cooldown';
    if (pendingGuardedStart !== null) {
      // A host switch during the cooldown invalidates the owed start: never
      // bring the daemon up under the previous account's identity.
      const sameUser = pendingGuardedStart.expectedUserId === host.centralUserId;
      const sameServer = host.serverUrl.trim() === ''
        || normalizeServerUrl(pendingGuardedStart.expectedServerUrl) === normalizeServerUrl(host.serverUrl);
      if (!sameUser || !sameServer) pendingGuardedStart = null;
    }

    const status = await effects.readStatus().catch(() => null);
    if (!status || !status.ok) return 'status-unavailable';
    if (!status.hasBinary) return 'cli-missing';
    if (status.busy) return 'busy';

    const cli = await effects.readCliIdentity().catch((): CliIdentity => ({ kind: 'unknown' }));
    if (cli.kind === 'unknown') return 'status-unavailable';

    if (pendingGuardedStart === null && cli.kind === 'authenticated') {
      const userId = cli.unihubUserId;
      const sameUser = userId !== null && userId.trim() !== '' && userId === host.centralUserId;
      const sameServer = host.serverUrl.trim() === ''
        || normalizeServerUrl(cli.serverUrl) === normalizeServerUrl(host.serverUrl);
      if (sameUser && sameServer) return 'in-sync';
    }

    if (pendingGuardedStart !== null) {
      const started = await effects.startDaemon(pendingGuardedStart).catch(() => false);
      if (!started) return fail();
      pendingGuardedStart = null;
      return 'switched';
    }

    if (status.running) {
      // Only a running daemon with a known zero active-task count is safe to stop.
      if (status.state !== 'running' || status.activeTasks !== 0) return 'task-busy';
    } else if (status.state !== 'stopped') {
      return 'task-busy';
    }

    const wasRunning = status.running;
    if (wasRunning) {
      const stopped = await effects.stopDaemon().catch(() => false);
      if (!stopped) return fail();
      const confirmed = await effects.confirmStopped().catch(() => false);
      if (!confirmed) return fail();
    }

    const handoff = await effects.fetchHandoff().catch((): HandoffReply => ({ kind: 'unavailable' }));
    if (handoff.kind !== 'code' || !handoff.code.trim()) {
      if (wasRunning) await effects.startDaemon().catch(() => false);
      return fail();
    }

    const login = await effects.loginIdentity({
      handoffCode: handoff.code,
      expectedUserId: host.centralUserId,
      expectedServerUrl: host.serverUrl,
    }).catch((): LoginReply => ({ ok: false, code: 'login_failed' }));
    if (!login.ok) {
      if (wasRunning) await effects.startDaemon().catch(() => false);
      return fail();
    }

    const expected: ExpectedIdentity = {
      expectedUserId: host.centralUserId,
      expectedServerUrl: host.serverUrl,
    };
    pendingGuardedStart = expected;
    const started = await effects.startDaemon(pendingGuardedStart).catch(() => false);
    if (!started) return fail();
    pendingGuardedStart = null;
    return 'switched';
  };

  return {
    runOnce: async (): Promise<IdentitySyncOutcome> => {
      if (inflight) return 'busy';
      inflight = true;
      try {
        return await run();
      } catch {
        return fail();
      } finally {
        inflight = false;
      }
    },
  };
};
