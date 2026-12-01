// Task commands. argv is built here and every CLI run is read the same way:
// success is "stdout parsed", failure is the one-line JSON on stderr. The
// panel never sees an exit code or a stderr string.
import { jsonRow, jsonText, parseJson, type JsonValue } from '../shared/json.ts';
import type { RunResult } from './cli.ts';

export type TaskHolder = { daemonId: string | null; daemonName: string | null; sessionId: string | null };

export type TaskConflict = { taskStatus: string | null; holder: TaskHolder | null };

export type TaskFailure = {
  ok: false;
  code: string;
  message: string;
  /** Only for `conflict`: the server's fresh status and, when someone else holds it, who. */
  conflict?: TaskConflict;
};

export type TaskReply = { ok: true; payload: JsonValue } | TaskFailure;

const holderOf = (value: JsonValue | undefined): TaskHolder | null => {
  const row = jsonRow(value);
  if (!row) return null;
  return { daemonId: jsonText(row.daemonId), daemonName: jsonText(row.daemonName), sessionId: jsonText(row.sessionId) };
};

/**
 * Exit codes are business semantics here: 1 is "cobra ran out of ideas" and
 * must never be read as a reason, 4 is a missing daemon even when the CLI says
 * nothing useful, and a stderr we cannot parse means the binary predates these
 * commands (capability, not version).
 */
export const failureReply = (run: RunResult): TaskFailure => {
  if (run.timedOut) return { ok: false, code: 'cli-timeout', message: 'task command timed out' };
  const parsed = jsonRow(parseJson(run.stderr.trim()));
  const message = jsonText(parsed?.error) ?? '';
  if (run.code === 4) return { ok: false, code: 'daemon-unavailable', message: message || 'daemon is not ready' };
  const code = jsonText(parsed?.code);
  if (!code) {
    // `unknown command "task"` and friends land here: cobra prints prose.
    return { ok: false, code: 'cli-too-old', message: message || 'task commands are unavailable' };
  }
  if (code !== 'conflict') return { ok: false, code, message: message || `exit ${run.code}` };
  const holder = holderOf(parsed?.holder);
  return {
    ok: false,
    code,
    message: message || 'conflict',
    conflict: { taskStatus: jsonText(parsed?.taskStatus), holder },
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

export const taskListArgs = (): string[] => ['task', 'list'];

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

export const taskShowArgs = (taskId: string, maxChars: number): string[] => (
  ['task', 'show', taskId, '--max-chars', String(maxChars)]
);

export const taskClaimArgs = (taskId: string): string[] => ['task', 'claim', taskId];

export type BindRequest = {
  taskId: string;
  session: string;
  directory?: string;
  promptDispatched?: boolean;
  rebind?: boolean;
};

/**
 * Release is its own shape: `--session=` and nothing else, because the CLI
 * rejects `--dir` / `--prompt-dispatched` there instead of ignoring them.
 * The equals form keeps the empty value in one argv entry on Windows.
 */
export const taskBindArgs = (input: BindRequest): string[] | null => {
  if (!input.session) return ['task', 'bind', input.taskId, '--session='];
  const directory = input.directory?.trim();
  if (!directory) return null;
  const args = [
    'task', 'bind', input.taskId,
    '--session', input.session,
    '--dir', directory,
    `--prompt-dispatched=${input.promptDispatched === true}`,
  ];
  if (input.rebind) args.push('--rebind');
  return args;
};
