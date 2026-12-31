import { z } from 'zod';

import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import {
  isSameRuntimeEndpoint, subscribeRuntimeEndpointChanged, type RuntimeEndpointChangedDetail,
} from '@/lib/runtime-switch';

const POLL_INTERVAL_MS = 15_000;

export type XuangeneWorkspaceInvite = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  inviterName: string;
  inviterEmail: string;
  role: string;
  expiresAt: string;
};

export type XuangeneWorkspaceInviteSnapshot = {
  invites: XuangeneWorkspaceInvite[];
  revision: number;
};

const inviteRowSchema = z.object({
  id: z.string().optional(),
  workspaceId: z.string().optional(),
  workspaceName: z.string().optional(),
  inviterName: z.string().optional(),
  inviterEmail: z.string().optional(),
  role: z.string().optional(),
  expiresAt: z.string().optional(),
});

const workspaceInvitesReplySchema = z.object({
  ok: z.boolean().optional(),
  disabled: z.literal(true).optional(),
  payload: z.object({ invitations: z.array(z.unknown()).optional() }).optional(),
});

type InvitesAnswer = Awaited<ReturnType<typeof proxyGuestServiceRequest>>;
type ReadOutcome =
  | { kind: 'rows'; rows: XuangeneWorkspaceInvite[] }
  | { kind: 'disabled' }
  | { kind: 'unavailable' };

type WorkspaceInviteFeedDeps = {
  readInvites: () => Promise<InvitesAnswer>;
  schedule: (callback: () => void, delay: number) => () => void;
  onVisible: (listener: () => void) => () => void;
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
};

const defaultWorkspaceInviteFeedDeps: WorkspaceInviteFeedDeps = {
  readInvites: () => proxyGuestServiceRequest(XUANGENE_GUEST_ID, { method: 'GET', path: '/workspace/invites' }),
  schedule: (callback, delay) => {
    const handle = globalThis.setTimeout(callback, delay);
    return () => globalThis.clearTimeout(handle);
  },
  onVisible: (listener) => {
    const handler = (): void => {
      if (document.visibilityState === 'hidden') return;
      listener();
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  },
  runtimeChanges: (listener) => subscribeRuntimeEndpointChanged(listener),
};

const parseInvitesReply = (body: string) => {
  try {
    return workspaceInvitesReplySchema.safeParse(body ? JSON.parse(body) : null);
  } catch {
    return null;
  }
};

const readInvites = async (deps: WorkspaceInviteFeedDeps): Promise<ReadOutcome> => {
  let answer: InvitesAnswer;
  try {
    answer = await deps.readInvites();
  } catch {
    return { kind: 'unavailable' };
  }
  if (!answer.ok || answer.result.status >= 400) return { kind: 'unavailable' };
  const reply = parseInvitesReply(answer.result.body);
  if (!reply?.success || reply.data.ok !== true) return { kind: 'unavailable' };
  if (reply.data.disabled === true) return { kind: 'disabled' };
  const rawRows = reply.data.payload?.invitations;
  if (!Array.isArray(rawRows)) return { kind: 'unavailable' };
  const rows: XuangeneWorkspaceInvite[] = [];
  for (const raw of rawRows) {
    const row = inviteRowSchema.safeParse(raw);
    if (!row.success) continue;
    const invite: XuangeneWorkspaceInvite = {
      id: (row.data.id ?? '').trim(),
      workspaceId: (row.data.workspaceId ?? '').trim(),
      workspaceName: (row.data.workspaceName ?? '').trim(),
      inviterName: (row.data.inviterName ?? '').trim(),
      inviterEmail: (row.data.inviterEmail ?? '').trim(),
      role: (row.data.role ?? '').trim(),
      expiresAt: (row.data.expiresAt ?? '').trim(),
    };
    if (!invite.id) continue;
    rows.push(invite);
  }
  return { kind: 'rows', rows };
};

const sameInvites = (left: XuangeneWorkspaceInvite[], right: XuangeneWorkspaceInvite[]): boolean => (
  left.length === right.length && left.every((row, index) => row.id === right[index]?.id
    && row.workspaceId === right[index]?.workspaceId
    && row.workspaceName === right[index]?.workspaceName
    && row.inviterName === right[index]?.inviterName
    && row.inviterEmail === right[index]?.inviterEmail
    && row.role === right[index]?.role
    && row.expiresAt === right[index]?.expiresAt)
);

let snapshot: XuangeneWorkspaceInviteSnapshot = { invites: [], revision: 0 };
let seen = new Set<string>();
let baselined = false;
let arrivals: XuangeneWorkspaceInvite[] = [];
const listeners = new Set<() => void>();
let active = false;
let generation = 0;
let timer: (() => void) | null = null;
let visibilityOff: (() => void) | null = null;
let runtimeOff: (() => void) | null = null;
let ticking = false;
let pendingTick = false;

export const getXuangeneWorkspaceInvites = (): XuangeneWorkspaceInviteSnapshot => snapshot;

const notify = (): void => {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error('Xuangene workspace invite feed listener failed', error);
    }
  }
};

const publish = (invites: XuangeneWorkspaceInvite[]): void => {
  if (sameInvites(snapshot.invites, invites)) return;
  snapshot = { invites, revision: snapshot.revision + 1 };
  notify();
};

const applyList = (invites: XuangeneWorkspaceInvite[]): void => {
  if (!baselined) {
    // The first successful list (even an empty or disabled one) is the
    // baseline, so a cold start does not replay invites that were already there.
    baselined = true;
    for (const invite of invites) seen.add(invite.id);
  } else {
    for (const invite of invites) {
      if (seen.has(invite.id)) continue;
      seen.add(invite.id);
      arrivals.push(invite);
    }
  }
  publish(invites);
};

const teardownSubscriptions = (): void => {
  if (visibilityOff !== null) {
    visibilityOff();
    visibilityOff = null;
  }
  if (runtimeOff !== null) {
    runtimeOff();
    runtimeOff = null;
  }
};

const cancelTimer = (): void => {
  if (timer !== null) {
    timer();
    timer = null;
  }
};

const scheduleNext = (deps: WorkspaceInviteFeedDeps, runGeneration: number): void => {
  if (!active || runGeneration !== generation) return;
  timer = deps.schedule(() => { void tick(deps, runGeneration); }, POLL_INTERVAL_MS);
};

const wake = (deps: WorkspaceInviteFeedDeps, runGeneration: number): void => {
  if (!active || runGeneration !== generation) return;
  cancelTimer();
  void tick(deps, runGeneration);
};

const tick = async (deps: WorkspaceInviteFeedDeps, runGeneration: number): Promise<void> => {
  timer = null;
  if (!active || runGeneration !== generation) return;
  if (ticking) {
    pendingTick = true;
    return;
  }
  ticking = true;
  try {
    const outcome = await readInvites(deps);
    if (!active || runGeneration !== generation) return;
    if (outcome.kind === 'rows') applyList(outcome.rows);
    else if (outcome.kind === 'disabled') applyList([]);
  } finally {
    if (runGeneration === generation) ticking = false;
    if (active && runGeneration === generation) {
      if (pendingTick) {
        pendingTick = false;
        void tick(deps, runGeneration);
      } else {
        scheduleNext(deps, runGeneration);
      }
    }
  }
};

const clearState = (): void => {
  snapshot = { invites: [], revision: snapshot.revision + 1 };
  seen = new Set();
  baselined = false;
  arrivals = [];
  notify();
};

const beginRun = (deps: WorkspaceInviteFeedDeps): void => {
  teardownSubscriptions();
  cancelTimer();
  active = true;
  ticking = false;
  pendingTick = false;
  generation += 1;
  const runGeneration = generation;
  visibilityOff = deps.onVisible(() => {
    if (!active || runGeneration !== generation) return;
    wake(deps, runGeneration);
  });
  runtimeOff = deps.runtimeChanges((detail) => {
    if (!active || runGeneration !== generation || isSameRuntimeEndpoint(detail)) return;
    // Old invites belong to the previous machine; drop the snapshot, baseline
    // and queue before reading the new one.
    clearState();
    if (!active || runGeneration !== generation) return;
    beginRun(deps);
  });
  void tick(deps, runGeneration);
};

const stop = (): void => {
  active = false;
  generation += 1;
  ticking = false;
  pendingTick = false;
  cancelTimer();
  teardownSubscriptions();
};

export const subscribeXuangeneWorkspaceInvites = (
  listener: () => void,
  deps: WorkspaceInviteFeedDeps = defaultWorkspaceInviteFeedDeps,
): (() => void) => {
  listeners.add(listener);
  if (!active) beginRun(deps);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
};

/** Takes the queued invite arrivals and empties the queue. */
export const takeXuangeneWorkspaceInviteArrivals = (): XuangeneWorkspaceInvite[] => {
  const taken = arrivals;
  arrivals = [];
  return taken;
};

export const resetXuangeneWorkspaceInvitesForTests = (): void => {
  stop();
  listeners.clear();
  snapshot = { invites: [], revision: 0 };
  seen = new Set();
  baselined = false;
  arrivals = [];
};
