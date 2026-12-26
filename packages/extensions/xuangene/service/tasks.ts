// Task commands. argv is built here and every CLI run is read the same way:
// success is "stdout parsed", failure is the one-line JSON on stderr. The
// panel never sees an exit code or a stderr string.
import fs from 'node:fs/promises';

import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { RunResult } from './cli.ts';

export type DirectoryKind = 'directory' | 'file' | 'other' | 'missing' | 'unknown';

type StatLike = { isDirectory: () => boolean; isFile: () => boolean };

/**
 * A handoff directory is checked before claim: a path the platform has already
 * handed out, but this machine cannot enter, would leave the task running with
 * nothing to recover it. `unknown` means the check itself failed; callers treat
 * anything but `directory` as unusable.
 */
export const statDirectory = async (
  target: string,
  stat: (path: string) => Promise<StatLike> = fs.stat,
): Promise<DirectoryKind> => {
  try {
    const entry = await stat(target);
    if (entry.isDirectory()) return 'directory';
    return entry.isFile() ? 'file' : 'other';
  } catch (error) {
    // SAFETY: fs rejects with an Error whose code is a string.
    const code = (error as { code?: string } | null)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown';
  }
};

export type TaskConflict = { taskStatus: string | null };

export type TaskFailure = {
  ok: false;
  code: string;
  message: string;
  /** Only for `conflict`: the server's fresh status. The holder is deliberately not forwarded. */
  conflict?: TaskConflict;
};

export type TaskReply = { ok: true; payload: JsonValue } | TaskFailure;

/**
 * Exit codes are business semantics here: 1 is "cobra ran out of ideas" and
 * must never be read as a reason, 4 is a missing daemon, 6 is a task that does
 * not exist or is not this machine's, and a stderr we cannot parse means the
 * binary predates these commands (capability, not version).
 */
export const failureReply = (run: RunResult): TaskFailure => {
  if (run.timedOut) return { ok: false, code: 'cli-timeout', message: 'task command timed out' };
  const parsed = jsonRow(parseJson(run.stderr.trim()));
  const message = jsonText(parsed?.error) ?? '';
  if (run.code === 4) return { ok: false, code: 'daemon-unavailable', message: message || 'daemon is not ready' };
  // 404 means "not yours any more", whatever the task's status is; it must not
  // reach the panel as a claim failure it can retry.
  if (run.code === 6) return { ok: false, code: 'not-found', message: message || 'task not found' };
  const code = jsonText(parsed?.code);
  if (!code) {
    // `unknown command "task"` and friends land here: cobra prints prose.
    return { ok: false, code: 'cli-too-old', message: message || 'task commands are unavailable' };
  }
  if (code !== 'conflict') return { ok: false, code, message: message || `exit ${run.code}` };
  // The holder is always this machine, so a cross-machine story cannot be told;
  // forwarding it would only invite a wrong branch.
  return {
    ok: false,
    code,
    message: message || 'conflict',
    conflict: { taskStatus: jsonText(parsed?.taskStatus) },
  };
};

/** Success is a parseable stdout; an empty one is a failure even at exit 0. */
export const interpretRun = (run: RunResult): TaskReply => {
  const payload = run.stdout.trim() ? parseJson(run.stdout) : null;
  if (payload !== null) return { ok: true, payload };
  // Silence at exit 0 is a broken build of the CLI, not an old one; telling the
  // user to upgrade would send them the wrong way.
  if (run.code === 0 && !run.timedOut) {
    return { ok: false, code: 'bad-output', message: 'task command returned no JSON' };
  }
  return failureReply(run);
};

/** The flag is root-level and optional: absent means the CLI's default workspace. */
const workspaceFlag = (workspaceId: string | null | undefined, args: string[]): string[] => (
  workspaceId ? [...args, '--workspace-id', workspaceId] : args
);

export const taskListArgs = (workspaceId?: string | null): string[] => workspaceFlag(workspaceId, ['task', 'list']);

export const workspaceListArgs = (): string[] => ['workspace', 'list', '--output', 'json'];

export type WorkspaceRef = { id: string | null; name: string | null; slug: string | null };

export type WorkspaceProbe =
  | { kind: 'list'; workspaces: WorkspaceRef[] }
  | { kind: 'too-old' }
  | { kind: 'failed'; reply: TaskFailure };

/**
 * `workspace list` capability is decided here, not by `failureReply`: that one
 * folds every unparseable stderr into `cli-too-old`, which would turn a network
 * reset or a proxy 502 into "the CLI is old" and silently drop workspaces.
 * Cobra's unknown-subcommand prose is the one shape that is stable enough to
 * read: exit 1 with `unknown command`.
 */
export const interpretWorkspaceList = (run: RunResult): WorkspaceProbe => {
  if (run.code === 1 && /unknown command/.test(run.stderr)) return { kind: 'too-old' };
  const reply = interpretRun(run);
  if (!reply.ok) {
    return { kind: 'failed', reply: reply.code === 'cli-too-old' ? { ...reply, code: 'workspace-list-failed' } : reply };
  }
  if (!Array.isArray(reply.payload)) {
    return { kind: 'failed', reply: { ok: false, code: 'bad-output', message: 'workspace list returned no JSON array' } };
  }
  const workspaces: WorkspaceRef[] = [];
  for (const raw of reply.payload) {
    const row = jsonRow(raw);
    const id = jsonText(row?.id)?.trim() ?? '';
    if (!id) continue;
    workspaces.push({ id, name: jsonText(row?.name), slug: jsonText(row?.slug) });
  }
  return { kind: 'list', workspaces };
};

/** At most four CLI children at once; two workspaces today, room for a few more. */
const WORKSPACE_CONCURRENCY = 4;

const runPool = async <T>(items: T[], worker: (item: T, index: number) => Promise<void>): Promise<void> => {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item !== undefined) await worker(item, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WORKSPACE_CONCURRENCY, items.length) }, lane));
};

const emptyEntry = (identity: JsonRow, error: string): JsonRow => ({
  ...identity,
  error,
  runtimes: [], roles: [], pending: [], claimed: [], running: [], completed: [],
});

/**
 * One `task list` per workspace, shaped like the single-workspace answer plus
 * the identity we already had. A failed workspace stays in the list with its
 * code and empty buckets so the UI can keep its group and say it cannot read
 * it; only a successful read with no runtimes is dropped (this machine is not
 * registered there). Order is the `workspace list` order, not completion order.
 */
export const collectWorkspaceTasks = async (
  workspaces: WorkspaceRef[],
  run: (workspaceId: string | null) => Promise<TaskReply>,
): Promise<TaskReply> => {
  if (workspaces.length === 0) {
    return { ok: false, code: 'workspace-list-empty', message: 'no workspace to read tasks from' };
  }
  const slots: (JsonRow | null)[] = new Array(workspaces.length).fill(null);
  const failures: TaskFailure[] = [];
  let displayable = 0;
  /** First successful payload whose workspace had no runtimes; only used when nothing is displayable. */
  let emptySuccess: JsonRow | null = null;
  await runPool(workspaces, async (workspace, index) => {
    const identity = { workspaceId: workspace.id, workspaceName: workspace.name, workspaceSlug: workspace.slug };
    const reply = await run(workspace.id);
    if (!reply.ok) {
      failures.push(reply);
      slots[index] = emptyEntry(identity, reply.code);
      return;
    }
    const payload = jsonRow(reply.payload) ?? {};
    if (!Array.isArray(payload.runtimes) || payload.runtimes.length === 0) {
      emptySuccess ??= payload;
      return;
    }
    displayable += 1;
    // Identity last: the platform answer has no workspace fields, and if it
    // ever grows one, the workspace we actually asked must still win.
    slots[index] = { ...payload, ...identity };
  });
  if (displayable > 0) {
    return { ok: true, payload: { workspaces: slots.filter((entry): entry is JsonRow => entry !== null) } };
  }
  if (emptySuccess !== null && failures.length === 0) return { ok: true, payload: { workspaces: [emptySuccess] } };
  return failures[0] ?? { ok: false, code: 'task-list-failed', message: 'no workspace could be read' };
};

/**
 * Coalesces the two 5-second consumers and keeps one answer for a short while.
 * Claim/bind invalidate it: their answer describes the world before the change,
 * and a panel refresh right after a handoff must not paint the old queue.
 * Invalidating also drops an in-flight fan-out from the cache: its epoch check
 * keeps a result that started before the change from being stored afterwards.
 */
export type ReplyCache<T> = {
  /** Drops the cached answer and forgets the in-flight run; epoch moves on. */
  invalidate: () => void;
  /** The cached answer, the in-flight fan-out for the same key, or a new run. */
  get: (key: string, run: () => Promise<T>) => Promise<T>;
};

export type TaskReplyCache = ReplyCache<TaskReply>;

export const createTaskReplyCache = <T = TaskReply>(
  ttlMs: number,
  now: () => number = Date.now,
): ReplyCache<T> => {
  let cached: { key: string; at: number; reply: T } | null = null;
  let inflight: { key: string; promise: Promise<T> } | null = null;
  let epoch = 0;
  return {
    invalidate: () => {
      epoch += 1;
      cached = null;
      inflight = null;
    },
    get: (key, run) => {
      if (cached && cached.key === key && now() - cached.at < ttlMs) return Promise.resolve(cached.reply);
      if (inflight && inflight.key === key) return inflight.promise;
      const startEpoch = epoch;
      const promise = run().then((reply) => {
        if (startEpoch === epoch) cached = { key, at: now(), reply };
        return reply;
      });
      const current = { key, promise };
      inflight = current;
      void promise.finally(() => { if (inflight === current) inflight = null; }).catch(() => {});
      return promise;
    },
  };
};

export type WorkspaceCooldown = {
  record: (workspaceId: string) => void;
  isCooling: (workspaceId: string) => boolean;
};

/** Wrong-instance NOT_FOUND ack backs this workspace off so the next 12s poll does not steal its lease. */
export const createWorkspaceCooldown = (
  durationMs = 60_000,
  now: () => number = Date.now,
): WorkspaceCooldown => {
  const until = new Map<string, number>();
  return {
    record: (workspaceId) => {
      if (workspaceId) until.set(workspaceId, now() + durationMs);
    },
    isCooling: (workspaceId) => {
      const deadline = until.get(workspaceId);
      if (deadline === undefined) return false;
      if (now() >= deadline) {
        until.delete(workspaceId);
        return false;
      }
      return true;
    },
  };
};

export const isNotFoundRetryableAck = (request: DeliveryAckRequest | null): boolean => (
  request !== null && request.status === 'failed' && request.retryable === true && request.code === 'NOT_FOUND'
);

/**
 * Team-message delivery pull. Workspaces are isolated: one failing or slow CLI
 * only drops that workspace's batch; the others still deliver and ack. A
 * dropped workspace's leases expire on the server and are offered again.
 */
export const collectWorkspaceDeliveries = async (
  workspaces: WorkspaceRef[],
  run: (workspaceId: string) => Promise<TaskReply>,
  isCooling?: (workspaceId: string) => boolean,
): Promise<TaskReply> => {
  if (workspaces.length === 0) {
    return { ok: false, code: 'workspace-list-empty', message: 'no workspace to read deliveries from' };
  }
  const active = isCooling ? workspaces.filter((workspace) => !isCooling(workspace.id ?? '')) : workspaces;
  if (active.length === 0) return { ok: true, payload: { deliveries: [] } };
  const slots = Array.from({ length: active.length }, (): JsonValue[] => []);
  const failures: TaskFailure[] = [];
  await runPool(active, async (workspace, index) => {
    const reply = await run(workspace.id);
    if (!reply.ok) {
      failures.push(reply);
      return;
    }
    const payload = jsonRow(reply.payload);
    const list = payload?.deliveries;
    if (Array.isArray(list)) slots[index] = list;
  });
  if (failures.length === active.length) {
    return failures[0] ?? { ok: false, code: 'deliveries-failed', message: 'no workspace could be read' };
  }
  return { ok: true, payload: { deliveries: slots.flat() } };
};

export const DEFAULT_MAX_CHARS = 2000;
/**
 * Truncation belongs to the side that does it: pass the number through so the
 * server can still answer `truncated` truthfully. Only a value we cannot read
 * as a number falls back to the default (that is our own bad client, not a
 * request to change the size). `0` means the whole text; negatives are the
 * CLI's to reject.
 */
export const maxCharsFrom = (raw: string | null): number => {
  if (raw === null) return DEFAULT_MAX_CHARS;
  const value = Number(raw);
  return Number.isFinite(value) ? value : DEFAULT_MAX_CHARS;
};

export const taskShowArgs = (taskId: string, maxChars: number, workspaceId?: string | null): string[] => (
  workspaceFlag(workspaceId, ['task', 'show', taskId, '--max-chars', String(maxChars)])
);

export const taskClaimArgs = (taskId: string, workspaceId?: string | null): string[] => (
  workspaceFlag(workspaceId, ['task', 'claim', taskId])
);

export type BindRequest = {
  taskId: string;
  session: string;
  directory?: string;
  promptDispatched?: boolean;
  rebind?: boolean;
  workspaceId?: string | null;
};

/**
 * Release is its own shape: `--session=` and nothing else, because the CLI
 * rejects `--dir` / `--prompt-dispatched` there instead of ignoring them.
 * The equals form keeps the empty value in one argv entry on Windows.
 */
export const taskBindArgs = (input: BindRequest): string[] | null => {
  if (!input.session) return workspaceFlag(input.workspaceId, ['task', 'bind', input.taskId, '--session=']);
  const directory = input.directory?.trim();
  if (!directory) return null;
  const args = workspaceFlag(input.workspaceId, [
    'task', 'bind', input.taskId,
    '--session', input.session,
    '--dir', directory,
    `--prompt-dispatched=${input.promptDispatched === true}`,
  ]);
  if (input.rebind) args.push('--rebind');
  return args;
};

export type DeliveryAckStatus = 'delivered' | 'failed';

export type DeliveryAckRequest = {
  messageId: string;
  workspaceId: string;
  leaseToken: string;
  status: DeliveryAckStatus;
  /** failed only; delivered must omit it. */
  retryable?: boolean;
  code?: string | null;
  error?: string | null;
};

/** Service-side body validation shared by task and project-group delivery acks. */
export const parseDeliveryAckRequest = (body: JsonRow | null): DeliveryAckRequest | null => {
  const messageId = jsonText(body?.messageId)?.trim() ?? '';
  const workspaceId = jsonText(body?.workspaceId)?.trim() ?? '';
  const leaseToken = jsonText(body?.leaseToken)?.trim() ?? '';
  if (!messageId || !workspaceId || !leaseToken) return null;
  const status = jsonText(body?.status);
  if (status === 'delivered') return { messageId, workspaceId, leaseToken, status };
  if (status !== 'failed') return null;
  const retryable = body?.retryable;
  if (retryable !== true && retryable !== false) return null;
  const request: DeliveryAckRequest = { messageId, workspaceId, leaseToken, status, retryable };
  const code = jsonText(body?.code)?.trim();
  if (code) request.code = code;
  const error = jsonText(body?.error)?.trim();
  if (error) request.error = error;
  return request;
};

/**
 * `--workspace-id` is mandatory for both delivery commands: a delivery is
 * leased under the workspace it came from, and the ack must name that same one.
 */
export const taskDeliveriesArgs = (workspaceId: string): string[] | null => {
  const workspace = workspaceId.trim();
  if (!workspace) return null;
  return ['task', 'deliveries', '--workspace-id', workspace, '--output', 'json'];
};

export const taskDeliveryAckArgs = (input: DeliveryAckRequest): string[] | null => {
  const messageId = input.messageId.trim();
  const workspaceId = input.workspaceId.trim();
  const leaseToken = input.leaseToken.trim();
  if (!messageId || !workspaceId || !leaseToken) return null;
  const code = input.code?.trim() ?? '';
  const error = input.error?.trim() ?? '';
  const base = ['task', 'delivery-ack', messageId, '--workspace-id', workspaceId, '--lease-token', leaseToken];
  if (input.status === 'delivered') {
    if (input.retryable !== undefined || code || error) return null;
    return [...base, '--status', 'delivered', '--output', 'json'];
  }
  if (input.status !== 'failed') return null;
  if (input.retryable !== true && input.retryable !== false) return null;
  if (code && !/^[A-Z0-9_]{1,64}$/.test(code)) return null;
  // Permanent failures must name a code; retryable ones without a code must
  // carry the host error text so the server can keep something readable.
  if (!input.retryable && !code) return null;
  if (input.retryable && !code && !error) return null;
  const args = [...base, '--status', 'failed', `--retryable=${input.retryable}`];
  if (code) args.push('--code', code);
  if (error) args.push('--error', error);
  args.push('--output', 'json');
  return args;
};
