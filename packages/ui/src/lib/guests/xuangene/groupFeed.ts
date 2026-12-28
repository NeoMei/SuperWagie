import { z } from 'zod';

import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import {
  isSameRuntimeEndpoint, subscribeRuntimeEndpointChanged, type RuntimeEndpointChangedDetail,
} from '@/lib/runtime-switch';

const POLL_INTERVAL_MS = 5_000;

export type XuangeneGroupBinding = {
  groupId: string;
  groupName: string;
  memberId: string;
  memberName: string;
  workspaceId: string;
  sessionId: string;
  sessionTitle: string;
  directory: string;
  joinedAt: string;
};

const bindingRowSchema = z.object({
  groupId: z.string(),
  memberId: z.string(),
  sessionId: z.string(),
  workspaceId: z.string(),
  groupName: z.string().optional(),
  memberName: z.string().optional(),
  sessionTitle: z.string().optional(),
  directory: z.string().optional(),
  joinedAt: z.string().optional(),
});

const groupBindingsReplySchema = z.object({
  ok: z.boolean().optional(),
  disabled: z.literal(true).optional(),
  payload: z.object({ bindings: z.array(z.unknown()) }).optional(),
});

type BindingsAnswer = Awaited<ReturnType<typeof proxyGuestServiceRequest>>;
type ReadOutcome =
  | { kind: 'rows'; rows: XuangeneGroupBinding[] }
  | { kind: 'disabled' }
  | { kind: 'unavailable' };

type GroupFeedDeps = {
  readBindings: () => Promise<BindingsAnswer>;
  schedule: (callback: () => void, delay: number) => () => void;
  onVisible: (listener: () => void) => () => void;
  runtimeChanges: (listener: (detail: RuntimeEndpointChangedDetail) => void) => () => void;
};

const defaultGroupFeedDeps: GroupFeedDeps = {
  readBindings: () => proxyGuestServiceRequest(XUANGENE_GUEST_ID, { method: 'GET', path: '/group/bindings' }),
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

const parseBindingsReply = (body: string) => {
  try {
    return groupBindingsReplySchema.safeParse(body ? JSON.parse(body) : null);
  } catch {
    return null;
  }
};

const readBindings = async (deps: GroupFeedDeps): Promise<ReadOutcome> => {
  let answer: BindingsAnswer;
  try {
    answer = await deps.readBindings();
  } catch {
    return { kind: 'unavailable' };
  }
  if (!answer.ok || answer.result.status >= 400) return { kind: 'unavailable' };
  const reply = parseBindingsReply(answer.result.body);
  if (!reply?.success || reply.data.ok !== true) return { kind: 'unavailable' };
  if (reply.data.disabled === true) return { kind: 'disabled' };
  const rawRows = reply.data.payload?.bindings;
  if (!rawRows) return { kind: 'unavailable' };
  const rows: XuangeneGroupBinding[] = [];
  for (const raw of rawRows) {
    const row = bindingRowSchema.safeParse(raw);
    if (!row.success) continue;
    const binding: XuangeneGroupBinding = {
      groupId: row.data.groupId.trim(),
      groupName: (row.data.groupName ?? '').trim(),
      memberId: row.data.memberId.trim(),
      memberName: (row.data.memberName ?? '').trim(),
      workspaceId: row.data.workspaceId.trim(),
      sessionId: row.data.sessionId.trim(),
      sessionTitle: (row.data.sessionTitle ?? '').trim(),
      directory: (row.data.directory ?? '').trim(),
      joinedAt: (row.data.joinedAt ?? '').trim(),
    };
    if (!binding.groupId || !binding.memberId || !binding.workspaceId || !binding.sessionId) continue;
    rows.push(binding);
  }
  return { kind: 'rows', rows };
};

const sameBindings = (left: XuangeneGroupBinding[], right: XuangeneGroupBinding[]): boolean => (
  left.length === right.length && left.every((row, index) => row.sessionId === right[index]?.sessionId
    && row.groupId === right[index]?.groupId
    && row.groupName === right[index]?.groupName
    && row.memberId === right[index]?.memberId
    && row.memberName === right[index]?.memberName
    && row.workspaceId === right[index]?.workspaceId
    && row.sessionTitle === right[index]?.sessionTitle
    && row.directory === right[index]?.directory
    && row.joinedAt === right[index]?.joinedAt)
);

let snapshot: XuangeneGroupBinding[] = [];
const listeners = new Set<() => void>();
let active = false;
let generation = 0;
let timer: (() => void) | null = null;
let visibilityOff: (() => void) | null = null;
let runtimeOff: (() => void) | null = null;
let ticking = false;
let pendingTick = false;

export const getXuangeneGroupBindings = (): XuangeneGroupBinding[] => snapshot;

export const findXuangeneGroupBindingForSession = (
  bindings: XuangeneGroupBinding[],
  sessionId: string | null,
): XuangeneGroupBinding | null => {
  if (!sessionId) return null;
  return bindings.find((binding) => binding.sessionId === sessionId) ?? null;
};

const notify = (): void => {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error('Xuangene group feed listener failed', error);
    }
  }
};

const publish = (rows: XuangeneGroupBinding[]): void => {
  if (sameBindings(snapshot, rows)) return;
  snapshot = rows;
  notify();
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

const scheduleNext = (deps: GroupFeedDeps, runGeneration: number): void => {
  if (!active || runGeneration !== generation) return;
  timer = deps.schedule(() => { void tick(deps, runGeneration); }, POLL_INTERVAL_MS);
};

const wake = (deps: GroupFeedDeps, runGeneration: number): void => {
  if (!active || runGeneration !== generation) return;
  cancelTimer();
  void tick(deps, runGeneration);
};

const tick = async (deps: GroupFeedDeps, runGeneration: number): Promise<void> => {
  timer = null;
  if (!active || runGeneration !== generation) return;
  if (ticking) {
    pendingTick = true;
    return;
  }
  ticking = true;
  try {
    const outcome = await readBindings(deps);
    if (!active || runGeneration !== generation) return;
    if (outcome.kind === 'rows') publish(outcome.rows);
    else if (outcome.kind === 'disabled') publish([]);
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

const beginRun = (deps: GroupFeedDeps): void => {
  teardownSubscriptions();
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
    // Old rows belong to the previous machine; drop them before reading the new one.
    publish([]);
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

export const subscribeXuangeneGroupBindings = (
  listener: () => void,
  deps: GroupFeedDeps = defaultGroupFeedDeps,
): (() => void) => {
  listeners.add(listener);
  if (!active) beginRun(deps);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
};

export const resetXuangeneGroupBindingsForTests = (): void => {
  stop();
  listeners.clear();
  snapshot = [];
};
