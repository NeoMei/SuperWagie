import { connectHost, type GuestLoadState, type GuestModelOption, type GuestProject, type HostReadyContext, type StartSessionRequest } from '@openchamber/sdk';
import { applyHostReady, mountSpinner } from '@openchamber/sdk/ui';

import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import { errorKey, joinSentences, noteFor, panelLocale, setPanelLocale, t, type MessageKey, type PanelPhase } from './i18n.ts';
import {
  archMismatch, jobOutcome, kindOf, normalizeCheck, normalizeJob, normalizeStatus, versionMismatch,
  type JobView, type PanelKind, type StatusView, type UpdateView,
} from './model.ts';
import { createFailureStore, type TaskFailure } from './failures.ts';
import {
  agoFrom, directoryCandidates, groupByDirectory, issueRef, normalizeDirectory, normalizeTaskList, promptNotDispatched, recentCompleted, runningRows,
  shortenPath, taskAvailability, taskData, taskRowTitle, taskTitle,
  HANDOFF_MAX_CHARS, taskShowPath,
  type RunningKind, type RunningRow, type TaskAction, type TaskBuckets, type TaskItem,
} from './tasks.ts';
import {
  attachmentPreview, beginHandoff, canCancel, conflictKey, detailFailed, detailLoaded, failuresToClear,
  formatSize, hydratePlan, normalizeHandoffDetail, retryConfirmInput, returnToTodo, retryBind, runHandoff,
  submitBlock, taskStatusFrom,
  type HandoffChoice, type HandoffDetail, type HandoffEffects, type HandoffView,
} from './handoff.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const POLL_MS = 30_000;
const FAST_MS = 2_000;
const JOB_POLL_MS = 1_500;
const STOP_CONFIRM_MS = 4_000;
const CHECK_TTL_MS = 30 * 60_000;
// Matches the host contract's cap for `open-task-detail`; anything longer is
// dropped by the host schema, so the button would appear to do nothing.
const DETAIL_BODY_MAX = 40_000;

const css = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow-wrap:anywhere}
button{font:inherit;color:inherit}
.panel{display:flex;flex-direction:column;gap:9px;padding:16px;height:100%;overflow:auto}
.head{display:flex;align-items:center;gap:7px;padding-bottom:9px;margin-bottom:1px;border-bottom:1px solid var(--oc-border)}
.head h2{margin:0;font-size:14px;font-weight:600}
.head .ver{margin-left:auto;font-size:11px;color:var(--oc-subtle);font-variant-numeric:tabular-nums;white-space:nowrap}
.card{display:flex;flex-direction:column;gap:5px;padding:12px 13px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.off{background:var(--oc-muted);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-muted) 14%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.err{background:var(--oc-error);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-error) 15%,transparent)}
.st{font-size:14px;font-weight:600;letter-spacing:-.01em}
.aside{margin-left:auto;flex:none;font-size:11px;color:var(--oc-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.meta{font-size:11.5px;color:var(--oc-muted)}
.path{font-family:var(--oc-mono);font-size:11px;color:var(--oc-subtle);word-break:break-all}
.warn{font-size:11.5px;color:var(--oc-warning-text)}
.error{font-size:11.5px;color:var(--oc-error-text)}
.hint{font-size:11.5px;color:var(--oc-muted)}
.acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px}
.btn{height:27px;padding:0 9px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;white-space:nowrap;cursor:pointer}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn:disabled{opacity:.45;cursor:default}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.btn.confirm{background:var(--oc-error);border-color:transparent;color:var(--oc-bg);font-weight:600}
.upd{display:flex;flex-direction:column;gap:4px;padding:12px 13px;border:1px solid color-mix(in srgb,var(--oc-warning) 36%,var(--oc-border));border-radius:9px;background:color-mix(in srgb,var(--oc-warning) 7%,var(--oc-elevated))}
.upd .t{font-size:12.5px;font-weight:600;color:var(--oc-warning-text)}
.upd .d{font-size:11px;color:var(--oc-muted)}
.upd .r{display:flex;align-items:center;gap:8px;margin-top:3px}
.upd .r .btn{margin-left:auto}
.upd .row .st{color:var(--oc-warning-text)}
.line{display:flex;align-items:center;gap:10px;padding:11px 13px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.line .l{min-width:0}
.line .t{font-size:12.5px;font-weight:600}
.line .d{font-size:11px;color:var(--oc-muted)}
.line .r{display:flex;align-items:center;gap:7px;margin-left:auto;flex:none;font-size:11.5px;color:var(--oc-muted)}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);box-shadow:0 1px 2px rgb(0 0 0/.2);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.sw:disabled{opacity:.45;cursor:default}
.progress{display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:var(--oc-muted)}
.bar{height:6px;border-radius:999px;background:var(--oc-muted-surface);overflow:hidden}
.bar span{display:block;height:100%;background:var(--oc-primary);transition:width .4s ease}
.foot{margin:auto 0 0;padding-top:9px;border-top:1px solid var(--oc-border);font-size:10.5px;color:var(--oc-subtle)}
.pre{white-space:pre-wrap;word-break:break-all;font-family:var(--oc-mono);font-size:11px;max-height:320px;overflow:auto;border:1px solid var(--oc-border);border-radius:8px;padding:8px;margin:0;background:var(--oc-bg)}
.code{font-family:var(--oc-mono);font-size:11px;border:1px solid var(--oc-border);border-radius:6px;padding:4px 8px;background:var(--oc-bg);user-select:all}
.banner{font-size:11.5px;color:var(--oc-warning-text)}
.sh{display:flex;align-items:baseline;gap:6px;margin:11px 0 5px}
.sh b{font-size:11.5px;font-weight:600}
.sh .n{font-size:10.5px;color:var(--oc-subtle)}
.sh .r{margin-left:auto;font-size:10px;color:var(--oc-subtle)}
.sh .r .sm{display:none}
.grp{font-family:var(--oc-mono);font-size:10px;color:var(--oc-subtle);margin:6px 0 3px 1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.it{border:1px solid var(--oc-border);background:var(--oc-elevated);border-radius:9px;padding:8px 10px;margin-bottom:5px}
.it .t{display:flex;align-items:center;gap:6px;min-width:0}
.it .t b{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.it .t .tag{margin-left:auto;flex:none;font-size:10px;color:var(--oc-muted);white-space:nowrap}
.it .m{font-size:10.5px;color:var(--oc-muted);margin-top:2px}
.it .w{font-size:10.5px;color:var(--oc-warning-text);margin-top:2px}
.it .e{font-size:10.5px;color:var(--oc-error-text);margin-top:2px}
.mask{position:fixed;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;padding:16px;background:rgb(0 0 0/.45)}
.dlg{width:100%;max-width:440px;max-height:100%;overflow:auto;display:flex;flex-direction:column;gap:9px;padding:14px;border:1px solid var(--oc-border);border-radius:10px;background:var(--oc-elevated)}
.dlg h3{margin:0;font-size:14px;font-weight:600}
.sum{display:flex;flex-direction:column;gap:4px;padding:10px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-bg)}
.sum .h{font-size:12px;font-weight:600}
.sum .k{font-size:11px;color:var(--oc-muted)}
.sum .c{font-size:11.5px;color:var(--oc-muted);white-space:pre-wrap;max-height:66px;overflow:auto}
.att{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;color:var(--oc-muted)}
.att .n{font-family:var(--oc-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--oc-muted)}
.field select,.field input{height:28px;min-width:0;padding:0 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);color:var(--oc-fg);font:inherit;font-size:12px}
.field .val{font-size:12px;color:var(--oc-fg)}
.steps{display:flex;gap:8px;font-size:11px;color:var(--oc-subtle)}
.steps .on{color:var(--oc-fg);font-weight:600}
.end{justify-content:flex-end;gap:6px}
@media (max-width:429px){
  .panel{padding:11px;gap:8px}
  .head{padding-bottom:8px}
  .head h2{font-size:13px}
  .head .ver{font-size:10.5px}
  .card{padding:10px 11px}
  .st{font-size:13px}
  .aside{font-size:10.5px}
  .aside .extra{display:none}
  .meta,.path,.line .d{display:none}
  .acts .btn{flex:1;min-width:0;height:25px;padding:0 8px;font-size:11px}
  .upd{padding:10px 11px}
  .upd .t{font-size:12px}
  .upd .d{font-size:10.5px}
  .upd .r .btn{width:100%;margin-left:0}
  .line{padding:10px 11px}
  .line .t{font-size:12px}
  .foot{font-size:10px}
}
@media (max-width:429px){
  .it .m{display:none}
  .it .t b{font-size:12px}
  .sh{margin:9px 0 4px}
  .grp{font-size:9.5px}
  .dlg{padding:11px}
  .sh .r .lg{display:none}
  .sh .r .sm{display:inline}
}
`;

const installStyles = (): void => {
  if (document.getElementById('xg-style')) return;
  const style = document.createElement('style');
  style.id = 'xg-style';
  style.textContent = css;
  document.head.append(style);
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const icon = (): SVGSVGElement => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M12 2.6l2.2 6.4 6.4 2.2-6.4 2.2L12 19.8l-2.2-6.4L3.4 11.2l6.4-2.2z');
  path.style.fill = 'var(--oc-primary)';
  svg.append(path);
  return svg;
};

const button = (label: string, className: string, onClick: () => void): HTMLButtonElement => {
  const node = el('button', `btn${className ? ` ${className}` : ''}`, label);
  node.addEventListener('click', onClick);
  return node;
};

type KindMeta = { key: MessageKey; tone: string };

const KINDS = {
  running: { key: 'kind.running', tone: 'ok' },
  stopped: { key: 'kind.stopped', tone: 'off' },
  'not-installed': { key: 'kind.notInstalled', tone: 'off' },
  unresponsive: { key: 'kind.unresponsive', tone: 'err' },
  error: { key: 'kind.error', tone: 'err' },
} satisfies Record<PanelKind, KindMeta>;

const PHASES = new Map<string, MessageKey>([
  ['download', 'phase.download'],
  ['verify', 'phase.verify'],
  ['extract', 'phase.extract'],
  ['place', 'phase.place'],
  ['start', 'phase.start'],
]);

const errorCopy = (code: string | null, phase: PanelPhase = 'update'): string => {
  const key = errorKey(code, phase);
  if (key) return t(key);
  return code ? t('err.code', { code }) : t('err.unknown');
};

const formatBytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// Version numbers get a `v`; non-numeric markers such as `dev` stay untouched.
const versionLabel = (value: string): string => {
  const text = value.trim();
  const stripped = text.replace(/^v/, '');
  return /^\d/.test(stripped) ? `v${stripped}` : text;
};

const clockText = (iso: string | null): string | null => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

let status: StatusView | null = null;
let update: UpdateView | null = null;
let lastCheck = 0;
let checking = false;
let job: JobView | null = null;
let jobTimer = 0;
let starting = false;
let loading = true;
let acting = false;
let confirmingStop = false;
let confirmTimer = 0;
let pollTimer = 0;
let inflight = false;
let firstConnected = false;
let pollingJobId: string | null = null;
let logsText: string | null = null;
let logsChecked = false;
let showLogs = false;
// Filled by the task data layer; until then the sections stay out of the panel.
type TaskState = { list: TaskBuckets | null };
const taskState: TaskState = { list: null };
const preparingTasks = new Set<string>();
const failuresById = new Map<string, TaskFailure>();
const failureStore = createFailureStore(host.storage);
let handoff: HandoffView | null = null;
let handoffChoice: HandoffChoice = { directory: '', directoryStatus: 'unknown', model: null, modelStatus: 'default' };
let projects: GuestProject[] = [];
let projectsState: GuestLoadState = 'loading';
/** The dialog's picker container; project snapshots rebuild only this node. */
let pickerMount: HTMLElement | null = null;
/** Models offered by the host; null until it answers (or when it has none). */
let modelOptions: GuestModelOption[] | null = null;
let submitting = false;
// Every task read spawns the CLI, so the fast poll must not drive one per tick.
const TASKS_TTL_MS = 5_000;
let lastTasks = 0;
let tasksInflight = false;
/** Last `/tasks` failure code, null when the last read worked. */
let tasksCode: string | null = null;
/** Tasks whose device-stored failure has been looked up in this panel session. */
const failureChecks = new Set<string>();

const toast = (message: string, kind: 'info' | 'success' | 'error' = 'info'): void => {
  void host.toast({ kind, message }).catch(() => {});
};

const requestJson = async (method: 'GET' | 'POST', path: string): Promise<JsonRow> => {
  const result = await host.serviceRequest({ method, path });
  const parsed: JsonValue | null = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

/** The stairs are already on screen: start is above, install/update in the version card. */
const tasksProblem = (): string | null => {
  if (tasksCode === null) return null;
  if (tasksCode === 'cli-too-old') return t('tasks.errorOld');
  if (tasksCode === 'daemon-unavailable') return t('tasks.errorDaemon');
  // A missing binary is the status card's story, not a second copy of it.
  if (tasksCode === 'cli-not-installed') return null;
  return t('tasks.errorLoad');
};

/**
 * A failure record survives a panel reload, but memory starts empty; without
 * this the claimed row would offer a fresh handoff and create a second session.
 * Pending rows are looked up too, only to retire a reason nobody can act on.
 */
const hydrateFailures = (view: TaskBuckets): void => {
  const plan = hydratePlan(view, failureChecks);
  for (const taskId of plan.retire) failureChecks.add(taskId);
  for (const taskId of plan.restore) failureChecks.add(taskId);
  for (const taskId of plan.restore) {
    void failureStore.read(taskId).then((stored) => {
      if (!stored || failuresById.has(taskId)) return;
      failuresById.set(taskId, stored);
      render();
    });
  }
  for (const taskId of plan.retire) {
    void failureStore.read(taskId).then((stored) => {
      if (stored) void handoffEffects.clearFailure(taskId);
    });
  }
};

const loadTasks = async (): Promise<void> => {
  if (tasksInflight) return;
  tasksInflight = true;
  lastTasks = Date.now();
  try {
    const payload = await requestJson('GET', '/tasks');
    // The service answers 200 even for a failed CLI run; `ok: false` is the
    // discriminant. Never turn this into a status-code check.
    if (payload.ok === false) {
      tasksCode = jsonText(payload.code) ?? 'task-list-failed';
      return;
    }
    tasksCode = null;
    const view = normalizeTaskList(taskData(payload));
    taskState.list = view;
    hydrateFailures(view);
    // Back in pending means somebody else's now; our old reason is stale.
    for (const taskId of failuresToClear(view.pending, failuresById)) void handoffEffects.clearFailure(taskId);
  } catch {
    tasksCode = 'service-unavailable';
  } finally {
    tasksInflight = false;
    render();
  }
};

/** A handoff just changed a row; do not wait out the task TTL for it. */
const refreshWithTasks = (): void => {
  lastTasks = 0;
  void refresh();
};

const schedule = (): void => {
  clearTimeout(pollTimer);
  // A dialog owns the interaction; polling under it would rebuild the input.
  if (document.visibilityState === 'hidden' || handoff !== null) return;
  const fast = acting || job !== null || status?.running.state === 'starting';
  pollTimer = window.setTimeout(() => { void refresh(); }, fast ? FAST_MS : POLL_MS);
};

const refresh = async (): Promise<void> => {
  // A close during an in-flight poll still has to leave a timer behind.
  if (inflight) {
    schedule();
    return;
  }
  inflight = true;
  try {
    let result;
    try {
      // Layer 1: transport. The service is spawned on demand and may not be up yet.
      result = await host.serviceRequest({ method: 'GET', path: '/status' });
      firstConnected = true;
    } catch {
      // One retry, always. The host restarts a dead runtime on the next request,
      // so a failure after the first connection recovers without waiting; during
      // cold start the runtime needs the extra moment.
      if (firstConnected) {
        result = await host.serviceRequest({ method: 'GET', path: '/status' });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        result = await host.serviceRequest({ method: 'GET', path: '/status' });
      }
      firstConnected = true;
    }
    starting = false;
    status = normalizeStatus(result.body ? parseJson(result.body) : null);
    const busyJob = status.busy;
    const busyId = busyJob ? jsonText(busyJob.id) : null;
    if (busyId) startJobPolling(busyId);
    else if (job && job.state !== 'running') job = null;
  } catch {
    starting = true;
    status = null;
  } finally {
    inflight = false;
    loading = false;
    render();
    schedule();
  }
  if (status?.binary && !logsChecked) void loadLogs(false);
  if (status?.binary && Date.now() - lastTasks > TASKS_TTL_MS) void loadTasks();
  if (status?.binary && (update === null || Date.now() - lastCheck > CHECK_TTL_MS)) void checkUpdate();
};

const checkUpdate = async (): Promise<void> => {
  lastCheck = Date.now();
  checking = true;
  render();
  try {
    update = normalizeCheck(await requestJson('GET', '/release/check'));
  } catch {
    update = { available: false, latest: null, checkReason: null, errorCode: 'release-check-failed' };
  }
  checking = false;
  render();
};

const loadLogs = async (show: boolean): Promise<void> => {
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/logs' });
    logsChecked = true;
    // A 404 carries `{"ok":false,"code":"log-unavailable"}` and a body is still
    // present: showing it as the log printed JSON to the user.
    if (result.status >= 400) {
      logsText = null;
      showLogs = false;
      if (show) toast(t('toast.noLog'), 'error');
    } else {
      logsText = result.body ?? '';
      showLogs = show;
    }
  } catch {
    logsChecked = true;
    logsText = null;
    showLogs = false;
    if (show) toast(t('toast.noLog'), 'error');
  }
  render();
};

const startJobPolling = (jobId: string): void => {
  if (job && job.state === 'running' && jobTimer) return;
  clearTimeout(jobTimer);
  pollingJobId = jobId;
  const poll = async (): Promise<void> => {
    jobTimer = 0;
    try {
      job = normalizeJob(await requestJson('GET', `/job/${jobId}`));
    } catch {
      job = { state: 'failed', phase: 'download', bytes: 0, total: null, errorCode: 'job-interrupted', errorMessage: null, errorNote: null };
    }
    render();
    if (job.state === 'running') {
      // Visibility can flip while the request above is in flight: clearing the
      // timer on hide is not enough, the reschedule has to check too.
      if (document.visibilityState !== 'hidden') {
        jobTimer = window.setTimeout(() => { void poll(); }, JOB_POLL_MS);
      }
      return;
    }
    const done = job.state === 'done';
    const phase: PanelPhase = status?.binary ? 'update' : 'install';
    const key = errorKey(job.errorCode, phase);
    const base = key ? t(key) : (job.errorMessage ?? errorCopy(job.errorCode, phase));
    // A note either replaces a code that carries no meaning, or adds a second
    // fact to one that does. Either way it must not disappear.
    const note = noteFor(job.errorNote);
    const reason = note ? (note.replacesReason ? t(note.key) : `${base} ${t(note.key)}`) : base;

    // The refreshed status decides the wording below, so refresh first.
    await refresh();
    if (done) {
      // Whether we stopped the daemon or the user did cannot be recovered after
      // a restart: that fact died with the previous process. So this only says
      // the daemon is down; it never starts one on the user's behalf.
      toast(jobOutcome(status) === 'done-stopped' ? t('job.doneNotRunning') : t('job.done'), 'success');
      void checkUpdate();
    } else {
      toast(t('job.failed', { reason }), 'error');
    }
  };
  void poll();
};

const runAction = async (path: string, okText: string, failText: string): Promise<void> => {
  acting = true;
  render();
  try {
    const payload = await requestJson('POST', path);
    if (payload.ok === true) {
      toast(okText, 'success');
      // A daemon that just started writes a new log file: let the button find it.
      if (path.startsWith('/daemon/')) logsChecked = false;
    } else {
      const code = jsonText(payload.code);
      const detail = jsonText(payload.detail);
      if (code === 'daemon-timeout') toast(errorCopy('daemon-timeout'), 'error');
      else if (detail) toast(t('toast.withDetail', { message: failText, detail }), 'error');
      else if (code) toast(t('toast.checkLog', { message: failText }), 'error');
      else toast(failText, 'error');
    }
  } catch {
    toast(t('toast.serviceDown'), 'error');
  } finally {
    acting = false;
    await refresh();
  }
};

const startInstall = async (): Promise<void> => {
  acting = true;
  render();
  try {
    const payload = await requestJson('POST', status?.binary ? '/update' : '/install');
    const jobId = jsonText(payload.jobId);
    if (payload.ok === true && jobId) {
      job = { state: 'running', phase: 'download', bytes: 0, total: null, errorCode: null, errorMessage: null, errorNote: null };
      startJobPolling(jobId);
    } else {
      toast(errorCopy(jsonText(payload.code)), 'error');
    }
  } catch {
    toast(t('toast.serviceDown'), 'error');
  } finally {
    acting = false;
    render();
  }
};

const toggleLogs = (): void => {
  if (showLogs) { showLogs = false; render(); return; }
  void loadLogs(true);
};

const stopButton = (busy: boolean): HTMLButtonElement => {
  const stop = button(confirmingStop ? t('action.stopConfirm') : t('action.stop'), confirmingStop ? 'confirm' : 'danger', () => {
    if (!confirmingStop) {
      confirmingStop = true;
      clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => { confirmingStop = false; render(); }, STOP_CONFIRM_MS);
      render();
      return;
    }
    confirmingStop = false;
    void runAction('/daemon/stop', t('toast.stopped'), t('toast.stopFailed'));
  });
  stop.dataset.role = 'stop';
  stop.disabled = busy;
  return stop;
};

const statusCard = (view: StatusView): HTMLElement => {
  const kind = kindOf(view);
  const card = el('div', 'card');
  const row = el('div', 'row');
  row.append(el('span', `dot ${KINDS[kind].tone}`), el('strong', 'st', t(KINDS[kind].key)));

  if (kind === 'running') {
    const started = clockText(view.running.startedAt);
    if (started) {
      const aside = el('span', 'aside', started);
      aside.append(el('span', 'extra', ` ${t('card.connected')}`));
      row.append(aside);
    }
  } else if (view.binary?.installedVersion) {
    row.append(el('span', 'aside', versionLabel(view.binary.installedVersion)));
  }
  card.append(row);

  if (kind === 'not-installed') {
    card.append(el('div', 'meta', t('card.noCli')));
    if (!view.installAvailable) {
      card.append(el('div', 'hint', view.probing ? t('card.probing') : t('card.installUnavailable')));
    }
    if (view.lastError) card.append(el('div', 'error', errorCopy(view.lastError.code, 'install')));
    const acts = el('div', 'acts');
    const install = button(t('action.install'), 'pri', () => { void startInstall(); });
    install.disabled = !view.installAvailable || acting || Boolean(job);
    acts.append(install);
    card.append(acts);
    return card;
  }

  const parts: string[] = [];
  if (view.binary?.installedVersion) parts.push(t('card.installed', { version: versionLabel(view.binary.installedVersion) }));
  if (view.running.version) parts.push(t('card.runningVersion', { version: versionLabel(view.running.version) }));
  if (parts.length) card.append(el('div', 'meta', parts.join(' · ')));
  if (view.binary) {
    card.append(el('div', 'path', t('card.using', { path: view.binary.path, managedBy: view.binary.managedBy ?? 'unknown' })));
  }

  const versions = versionMismatch(view);
  if (versions) {
    card.append(el('div', 'warn', t('card.versionDrift', {
      running: versionLabel(versions.running), disk: versionLabel(versions.disk),
    })));
  }

  const arch = archMismatch(view);
  if (arch) card.append(el('div', 'warn', t('card.archDrift', { binary: arch.binary, host: arch.host })));

  if (kind === 'stopped') card.append(el('div', 'meta', t('card.stoppedHint')));
  if (!view.ok) card.append(el('div', 'error', view.detail ? `${errorCopy(view.code)} ${view.detail}` : errorCopy(view.code)));

  const busy = acting || job?.state === 'running';
  const acts = el('div', 'acts');
  if (kind === 'running') {
    const restart = button(t('action.restart'), '', () => { void runAction('/daemon/restart', t('toast.restarted'), t('toast.restartFailed')); });
    restart.disabled = busy;
    acts.append(restart, stopButton(busy));
  } else if (kind === 'stopped') {
    const start = button(t('action.start'), 'pri', () => { void runAction('/daemon/start', t('toast.startRequested'), t('toast.startFailed')); });
    start.disabled = busy;
    acts.append(start);
  } else {
    const restart = button(t('action.restart'), 'pri', () => { void runAction('/daemon/restart', t('toast.restarted'), t('toast.restartFailed')); });
    restart.disabled = busy;
    acts.append(restart);
  }
  const logs = button(showLogs ? t('action.logsHide') : t('action.logs'), '', toggleLogs);
  logs.disabled = !logsChecked || logsText === null;
  acts.append(logs);
  card.append(acts);
  return card;
};

const updateCard = (view: StatusView): HTMLElement => {
  const card = el('div', 'upd');
  const latest = versionLabel(update?.latest ?? '');
  card.append(el('div', 't', t('upd.available', { version: latest })));
  const current = view.binary?.installedVersion;
  card.append(el('div', 'd', current ? t('upd.current', { version: versionLabel(current) }) : t('upd.currentUnknown')));
  const managed = view.binary?.managedBy ?? 'unknown';
  const canWrite = managed === 'download';
  const row = el('div', 'r');
  const upgrade = button(t('action.update', { version: latest }), 'pri', () => { void startInstall(); });
  upgrade.disabled = !canWrite || acting || job?.state === 'running';
  row.append(upgrade);
  card.append(row);
  if (managed === 'package') {
    card.append(el('div', 'hint', t('upd.packageHint')));
  } else if (managed === 'unknown') {
    card.append(el('div', 'hint', t('upd.unknownHint')));
  }
  return card;
};

const versionCard = (view: StatusView): HTMLElement => {
  if (update?.available && update.latest) return updateCard(view);
  const line = el('div', 'line');
  const left = el('div', 'l');
  left.append(el('div', 't', t('upd.rowTitle')));
  const current = view.binary?.installedVersion;
  let desc = t('upd.rowIdle');
  if (checking) desc = t('upd.rowChecking');
  else if (update?.errorCode) desc = t('upd.rowFailed');
  else if (current) desc = t('upd.rowLatest', { version: versionLabel(current) });
  left.append(el('div', 'd', desc));
  if (update?.errorCode) left.append(el('div', 'error', errorCopy(update.errorCode)));
  line.append(left);
  const right = el('div', 'r');
  const check = button(checking ? t('action.checking') : t('action.check'), '', () => { void checkUpdate(); });
  check.disabled = acting || checking || job?.state === 'running';
  right.append(check);
  line.append(right);
  return line;
};

const progressCard = (): HTMLElement => {
  const card = el('div', 'upd');
  const row = el('div', 'row');
  row.append(el('span', 'dot warn'));
  const phaseKey = PHASES.get(job?.phase ?? 'download') ?? 'phase.working';
  const verb = t(phaseKey);
  const latest = update?.latest ? ` ${versionLabel(update.latest)}` : '';
  row.append(el('strong', 'st', `${verb}${latest}`));
  card.append(row);
  const progress = el('div', 'progress');
  if (job?.total && job.bytes > 0) {
    progress.append(el('div', '', t('job.downloaded', { done: formatBytes(job.bytes), total: formatBytes(job.total) })));
    const bar = el('div', 'bar');
    const fill = el('span');
    fill.style.width = `${Math.min(100, Math.round((job.bytes / job.total) * 100))}%`;
    bar.append(fill);
    progress.append(bar);
  } else {
    mountSpinner(progress, { size: 'sm', label: verb });
    if (job?.bytes) progress.append(el('div', '', t('job.downloadedPartial', { done: formatBytes(job.bytes) })));
  }
  card.append(progress);
  return card;
};

const autostartRow = (view: StatusView): HTMLElement => {
  const line = el('div', 'line');
  const left = el('div', 'l');
  left.append(el('div', 't', t('cfg.title')));
  const state = view.autostart.state;
  const cliOld = state === 'unsupported' && view.autostart.detail === 'cli-too-old';
  const desc = cliOld
    ? t('cfg.cliUnsupported')
    : state === 'enabled'
      ? t('cfg.enabled')
      : state === 'disabled'
        ? t('cfg.disabled')
        : state === 'unsupported'
          ? t('cfg.unsupported')
          : t('cfg.unknown');
  left.append(el('div', 'd', desc));
  line.append(left);

  const right = el('div', 'r');
  if (state === 'enabled' || state === 'disabled') {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'sw';
    box.checked = state === 'enabled';
    box.disabled = acting || job?.state === 'running' || !view.binary;
    box.setAttribute('aria-label', t('action.autostart'));
    box.addEventListener('change', () => {
      const path = box.checked ? '/autostart/enable' : '/autostart/disable';
      void runAction(path, box.checked ? t('cfg.toastOn') : t('cfg.toastOff'), t('cfg.toastFailed'));
    });
    right.append(box);
  } else {
    right.append(el('span', '', cliOld ? t('cfg.cliUnsupportedShort') : state === 'unsupported' ? t('cfg.unsupportedShort') : t('cfg.unknownShort')));
  }
  line.append(right);
  return line;
};

const RUNNING_TAG = {
  confirmed: null,
  preparing: 'tasks.preparing',
  'unconfirmed-session': 'tasks.unconfirmedSession',
  'unconfirmed-none': 'tasks.unconfirmedNone',
  'create-failed': 'tasks.createFailed',
} satisfies Record<RunningKind, MessageKey | null>;

const ACTION_LABEL = {
  'open-session': 'tasks.action.openSession',
  'retry-confirm': 'tasks.action.retryConfirm',
  'return-todo': 'tasks.action.returnTodo',
  'retry-handoff': 'tasks.action.retryHandoff',
  take: 'tasks.action.take',
} satisfies Record<TaskAction, MessageKey>;

const PRIMARY_ACTIONS = new Set<TaskAction>(['take', 'retry-confirm', 'retry-handoff']);

type TaskHandlers = Partial<Record<TaskAction, (task: TaskItem, sessionId: string | null) => void>>;

const newAgoText = (iso: string | null, now: number): string | null => {
  const ago = agoFrom(iso, now);
  if (!ago) return null;
  switch (ago.kind) {
    case 'now': return t('time.now');
    case 'minutes': return t('time.minutes', { n: ago.value });
    case 'hours': return t('time.hours', { n: ago.value });
    case 'yesterday': return t('time.yesterday', { time: ago.clock });
    case 'days': return t('time.days', { n: ago.value });
  }
};

const sectionHead = (label: string, count: number, aside?: HTMLElement): HTMLElement => {
  const head = el('div', 'sh');
  head.append(el('b', '', label), el('span', 'n', String(count)));
  if (aside) head.append(aside);
  return head;
};

/** Both labels are in the DOM; CSS picks the one that fits the width. */
const recentAside = (): HTMLElement => {
  const aside = el('span', 'r');
  aside.append(el('span', 'lg', t('tasks.recent30')), el('span', 'sm', t('tasks.recent30Short')));
  return aside;
};

/** The group header shortens a deep path but keeps the full one on hover. */
const directoryHead = (directory: string): HTMLElement => {
  const head = el('div', 'grp', shortenPath(directory));
  head.title = directory;
  return head;
};

const taskRow = (
  task: TaskItem,
  tag: string | null,
  meta: string | null,
  note: string | null,
  failure: TaskFailure | null,
  actions: TaskAction[],
  handlers: TaskHandlers,
): HTMLElement => {
  const row = el('div', 'it');
  const top = el('div', 't');
  top.append(el('b', '', taskRowTitle(task)));
  if (tag) top.append(el('span', 'tag', tag));
  row.append(top);
  if (meta) row.append(el('div', 'm', meta));
  if (note) row.append(el('div', 'w', note));
  if (failure) row.append(el('div', 'e', t('tasks.handoffFailed', { reason: failure.message })));
  const acts = el('div', 'acts');
  for (const action of actions) {
    const handler = handlers[action];
    if (!handler) continue;
    acts.append(button(t(ACTION_LABEL[action]), PRIMARY_ACTIONS.has(action) ? 'pri' : '', () => handler(task, task.sessionId ?? failure?.sessionId ?? null)));
  }
  if (acts.childElementCount > 0) row.append(acts);
  return row;
};

const runningNote = (row: RunningRow): string | null => {
  if (row.kind === 'unconfirmed-session') return t('tasks.sessionBuilt');
  if (row.kind === 'create-failed') {
    // This row's reason belongs to the session, not to the queue: the create
    // failed and the release failed too, so the note carries the reason and the
    // row does not repeat it as "last handoff failed".
    return t('tasks.createFailedReason', { reason: row.failure?.message ?? t('tasks.createFailed') });
  }
  if (row.kind === 'unconfirmed-none') return t('tasks.claimedNoSession');
  // The session exists but the first prompt never landed; there is no resend
  // path in v1, so the copy says so instead of offering a dead button.
  if (!promptNotDispatched(row.task)) return null;
  return t('tasks.promptMissing', { ref: issueRef(row.task) });
};

const tasksView = (
  view: TaskBuckets,
  failures: ReadonlyMap<string, TaskFailure>,
  preparing: ReadonlySet<string>,
  handlers: TaskHandlers,
): HTMLElement => {
  const wrap = el('div');
  const availability = taskAvailability(view);
  if (availability !== 'online') {
    const key: MessageKey = availability === 'offline'
      ? 'tasks.offline'
      : availability === 'not-bound'
        ? 'tasks.notBound'
        : availability === 'not-found'
          ? 'tasks.notFound'
          : 'tasks.unknown';
    wrap.append(el('div', 'banner', t(key)));
  }
  const now = Date.now();

  if (view.pending.length > 0) {
    wrap.append(sectionHead(t('tasks.todo'), view.pending.length));
    for (const task of view.pending) {
      wrap.append(taskRow(
        task,
        newAgoText(task.createdAt, now),
        task.nodeName ? t('tasks.fromNode', { node: task.nodeName }) : null,
        null,
        failures.get(task.taskId) ?? null,
        ['take'],
        handlers,
      ));
    }
  }

  const running = runningRows(view, preparing, failures);
  if (running.length > 0) {
    wrap.append(sectionHead(t('tasks.running'), running.length));
    for (const group of groupByDirectory(
      running,
      (row) => row.task.directory,
      (row) => row.task.claimedAt ?? row.task.lastAgentCommentAt,
    )) {
      if (group.directory) wrap.append(directoryHead(group.directory));
      for (const row of group.items) {
        const marker = RUNNING_TAG[row.kind];
        const ago = newAgoText(row.task.lastAgentCommentAt, now);
        // create-failed already carries its reason inside the note.
        const failure = row.kind === 'create-failed' ? null : row.failure;
        wrap.append(taskRow(
          row.task, marker ? t(marker) : ago, marker ? ago : null, runningNote(row), failure, row.actions, handlers,
        ));
      }
    }
  }

  const done = recentCompleted(view.completed, now);
  if (done.length > 0) {
    wrap.append(sectionHead(t('tasks.done'), done.length, recentAside()));
    for (const group of groupByDirectory(done, (task) => task.directory, (task) => task.completedAt)) {
      if (group.directory) wrap.append(directoryHead(group.directory));
      for (const task of group.items) {
        wrap.append(taskRow(
          task, newAgoText(task.completedAt, now), null, null, null,
          task.sessionId ? ['open-session'] : [], handlers,
        ));
      }
    }
    wrap.append(el('div', 'hint', t('tasks.olderHidden')));
  }
  return wrap;
};

const coldStartCard = (): HTMLElement => {
  const card = el('div', 'card');
  const row = el('div', 'row');
  row.append(el('span', 'dot off'), el('strong', 'st', t('cold.title')));
  card.append(row);
  card.append(el('div', 'meta', t('cold.body')));
  if (starting) {
    const acts = el('div', 'acts');
    const retry = button(t('action.retry'), '', () => { void refresh(); });
    acts.append(retry);
    card.append(acts);
  }
  return card;
};

const postJson = async (path: string, body: JsonRow): Promise<JsonRow> => {
  const result = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
  const parsed: JsonValue | null = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

const handoffEffects = {
  claim: async (taskId: string) => {
    try {
      const payload = await postJson('/task/claim', { taskId });
      if (payload.ok === true) return { ok: true, issueId: jsonText(taskData(payload).issueId) };
      const code = jsonText(payload.code);
      const conflict = jsonRow(payload.conflict);
      // Only `code: conflict` carries a conflict block; the CLI's holder is
      // never read here because a conflict is always this machine's own state.
      return code === 'conflict'
        ? {
          ok: false,
          code,
          conflict: { taskStatus: taskStatusFrom(conflict?.taskStatus) },
        }
        : { ok: false, conflict: null, code };
    } catch {
      return { ok: false, conflict: null, code: null };
    }
  },
  create: async ({ taskId, detail, directory, model, text }: {
    taskId: string;
    detail: HandoffDetail;
    directory: string;
    model: string | null;
    text: string | null;
  }) => {
    const request: StartSessionRequest = {
      providerId: 'xuangene',
      id: taskId,
      title: taskTitle(detail.task),
      // start-session only accepts http(s); the task has no page URL of its own.
      url: `https://xuangene.local/task/${encodeURIComponent(taskId)}`,
      directory,
      navigation: 'preserve',
      metadata: { openchamber: { xuangene: { taskId } } },
    };
    if (model) request.model = model;
    if (text) request.text = text;
    try {
      return await host.startSession(request);
    } catch {
      return { sessionId: null, sent: 'skipped' as const, directory, failure: 'session-create-failed' as const };
    }
  },
  bind: async (input: { taskId: string; sessionId: string; directory: string; promptDispatched: boolean; rebind: boolean }) => {
    try {
      const body: JsonRow = {
        taskId: input.taskId,
        session: input.sessionId,
        directory: input.directory,
        promptDispatched: input.promptDispatched,
      };
      if (input.rebind) body.rebind = true;
      const payload = await postJson('/task/bind', body);
      return payload.ok !== false;
    } catch {
      return false;
    }
  },
  release: async (taskId: string) => {
    try {
      // Frozen contract: an empty --session releases the task back to pending.
      const payload = await postJson('/task/bind', { taskId, session: '' });
      return payload.ok !== false;
    } catch {
      return false;
    }
  },
  saveFailure: async (taskId: string, failure: TaskFailure) => {
    failuresById.set(taskId, failure);
    await failureStore.write(taskId, failure);
  },
  clearFailure: async (taskId: string) => {
    failuresById.delete(taskId);
    await failureStore.clear(taskId);
  },
  now: () => Date.now(),
  messages: {
    createFailed: t('handoff.failureCreate'),
    modelNotApplied: t('handoff.failureModel'),
    bindFailed: t('handoff.failureBind'),
  },
  onStep: (phase: 'claiming' | 'creating' | 'binding') => {
    if (!handoff) return;
    handoff = { ...handoff, phase };
    render();
  },
} satisfies HandoffEffects;

/** The picker slot: a shortcut dropdown when there is one, or why there is none. */
const fillDirectoryPicker = (mount: HTMLElement, view: HandoffView): void => {
  mount.replaceChildren();
  const candidates = directoryCandidates({
    projects,
    tasks: taskState.list
      ? [...taskState.list.pending, ...taskState.list.claimed, ...taskState.list.running, ...taskState.list.completed]
      : [],
    current: handoffChoice.directory,
  });
  if (candidates.length > 0) {
    const select = document.createElement('select');
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t('handoff.directoryPick');
    select.append(placeholder);
    for (const candidate of candidates) {
      const option = document.createElement('option');
      option.value = candidate.directory;
      option.textContent = candidate.label;
      select.append(option);
    }
    const chosen = candidates.find((candidate) => (
      normalizeDirectory(candidate.directory) === normalizeDirectory(handoffChoice.directory)
    ));
    select.value = chosen?.directory ?? '';
    select.disabled = !canCancel(view);
    select.addEventListener('change', () => {
      if (!select.value) return;
      handoffChoice = { ...handoffChoice, directory: select.value, directoryStatus: 'unknown' };
      render();
    });
    mount.append(select);
  }
  if (projectsState === 'error') mount.append(el('div', 'hint', t('handoff.projectsError')));
  else if (projectsState === 'ready' && projects.length === 0) mount.append(el('div', 'hint', t('handoff.projectsEmpty')));
};

/**
 * The project registry is live: a snapshot can land while the dialog is open,
 * and `loading` is a state, not an empty list. Rebuild only the picker so a
 * snapshot arriving mid-typing leaves the caret in the text field.
 */
const applyProjects = (state: GuestLoadState, list: GuestProject[]): void => {
  projectsState = state;
  projects = list;
  if (handoff?.detail && pickerMount?.isConnected) fillDirectoryPicker(pickerMount, handoff);
  else render();
};

const subscribeProjects = (): void => {
  void host.onProjects((snapshot) => { applyProjects(snapshot.state, snapshot.projects); })
    .catch(() => { applyProjects('error', []); });
};

/** One question per dialog: the host's visible models, or null when it cannot answer. */
const readModelOptions = async (): Promise<GuestModelOption[] | null> => {
  if (!canPickModels) return null;
  try {
    const { models } = await host.listModels();
    return models.length > 0 ? models : null;
  } catch {
    return null;
  }
};

const openHandoff = async (taskId: string, directory: string | null = null): Promise<void> => {
  if (submitting) return;
  handoff = beginHandoff(taskId);
  handoffChoice = { directory: directory ?? '', directoryStatus: 'unknown', model: null, modelStatus: 'default' };
  modelOptions = null;
  render();
  try {
    const [payload, stored, models] = await Promise.all([
      requestJson('GET', taskShowPath(taskId, HANDOFF_MAX_CHARS)),
      failureStore.read(taskId),
      readModelOptions(),
    ]);
    if (!handoff || handoff.taskId !== taskId) return;
    modelOptions = models;
    if (stored) failuresById.set(taskId, stored);
    const detail = normalizeHandoffDetail(taskData(payload));
    if (!detail) {
      if (jsonText(payload.code) === 'not-found') { taskGone(); return; }
      handoff = detailFailed(handoff);
      render();
      return;
    }
    handoff = detailLoaded(handoff, detail);
    // The host's directory hint wins; the task's own directory fills the gap.
    handoffChoice = { ...handoffChoice, directory: handoffChoice.directory || detail.task.directory || '' };
    render();
  } catch {
    if (handoff?.taskId === taskId) {
      handoff = detailFailed(handoff);
      render();
    }
  }
};

const expandHandoff = async (): Promise<void> => {
  const current = handoff;
  if (!current || !current.detail) return;
  try {
    const payload = await requestJson('GET', taskShowPath(current.taskId, HANDOFF_MAX_CHARS));
    if (!handoff || handoff.taskId !== current.taskId) return;
    const detail = normalizeHandoffDetail(taskData(payload));
    if (detail) {
      handoff = { ...handoff, detail };
      render();
    }
  } catch {
    // Keep the shortened text.
  }
};

const closeHandoff = (): void => {
  if (handoff && !canCancel(handoff)) return;
  handoff = null;
  render();
  // schedule() stops while a dialog is open; refresh restarts the poll loop.
  refreshWithTasks();
};

/** 404 means the task is not this machine's any more; a dialog over it would lie. */
const taskGone = (): void => {
  toast(t('handoff.taskGone'), 'error');
  closeHandoff();
};

const submitHandoff = async (): Promise<void> => {
  const current = handoff;
  if (!current || !current.detail || submitting || submitBlock(handoffChoice) !== null) return;
  submitting = true;
  try {
    const outcome = await runHandoff({
      taskId: current.taskId,
      detail: current.detail,
      choice: handoffChoice,
    }, handoffEffects);
    if (outcome.ok) {
      handoff = null;
      toast(t('handoff.done'), 'success');
      refreshWithTasks();
      // The handoff is bound, so the panel can hand the user over: this closes
      // the panel, hence it runs after the state updates.
      void host.openSession(outcome.sessionId).catch(() => {});
      return;
    }
    // The task left this machine between show and claim; do not leave a
    // retryable-looking failure over something we can no longer claim.
    if (outcome.error.kind === 'claim-failed' && outcome.error.code === 'not-found') {
      handoff = null;
      toast(t('handoff.taskGone'), 'error');
      refreshWithTasks();
      return;
    }
    if (handoff?.taskId === current.taskId) handoff = { ...handoff, phase: 'failed', error: outcome.error };
  } catch {
    // A rejected service call must not leave the dialog locked in a step.
    if (handoff?.taskId === current.taskId) handoff = { ...handoff, phase: 'failed', error: { kind: 'submit-failed' } };
  } finally {
    submitting = false;
    render();
  }
};

const retryConfirm = async (task: TaskItem, sessionId: string | null): Promise<void> => {
  const input = retryConfirmInput(task, failuresById.get(task.taskId), sessionId);
  if (!input) {
    toast(t('handoff.retryFailed'), 'error');
    return;
  }
  const ok = await retryBind(input, handoffEffects);
  toast(ok ? t('handoff.retryOk') : t('handoff.retryFailed'), ok ? 'success' : 'error');
  if (ok) {
    render();
    refreshWithTasks();
  }
};

const returnTask = async (task: TaskItem): Promise<void> => {
  const ok = await returnToTodo(task.taskId, handoffEffects);
  toast(ok ? t('tasks.action.returned') : t('tasks.action.returnFailed'), ok ? 'success' : 'error');
  if (ok) {
    render();
    refreshWithTasks();
  }
};

const handoffErrorText = (view: HandoffView): string => {
  const error = view.error;
  if (!error) return '';
  switch (error.kind) {
    case 'show-failed': return t('handoff.loadFailed');
    case 'claim-failed':
      if (error.code === 'daemon-unavailable') return t('handoff.daemonDown');
      if (error.code === 'cli-too-old') return t('handoff.cliTooOld');
      return t('handoff.claimFailed');
    case 'submit-failed': return t('handoff.submitFailed');
    case 'conflict': return t(conflictKey(error.conflict));
    case 'create-failed':
      return joinSentences(error.failure.message, error.released ? t('handoff.createReleased') : t('handoff.createHeld'));
    case 'bind-failed': return error.failure.message;
  }
};

const handoffDialog = (view: HandoffView): HTMLElement => {
  const mask = el('div', 'mask');
  const dialog = el('div', 'dlg');
  dialog.append(el('h3', '', t('handoff.title')));

  if (view.detail) {
    const summary = el('div', 'sum');
    const project = view.detail.task.projectTitle;
    if (project) summary.append(el('div', 'h', project));
    const line = [
      view.detail.task.issueNumber ? `issue #${view.detail.task.issueNumber}` : null,
      view.detail.task.nodeName,
    ].filter((part): part is string => Boolean(part));
    if (line.length > 0) summary.append(el('div', 'k', line.join(' · ')));
    if (view.detail.context) summary.append(el('div', 'c', view.detail.context));
    if (canOpenTaskDetail && view.detail.context) {
      // The host renders it at full size; the panel has no Markdown of its own.
      summary.append(button(t('handoff.detailExpand'), '', () => {
        void host.openTaskDetail({
          taskId: view.taskId,
          title: taskTitle(view.detail.task),
          body: view.detail.context.slice(0, DETAIL_BODY_MAX),
        }).catch(() => {});
      }));
    }
    if (view.detail.truncated) {
      summary.append(button(t('handoff.contextExpand'), '', () => { void expandHandoff(); }));
    }
    const attachments = attachmentPreview(view.detail.attachments);
    for (const file of attachments.shown) {
      const line = el('div', 'att');
      line.append(el('span', 'n', file.name));
      const size = formatSize(file.sizeBytes);
      if (size) line.append(el('span', '', size));
      summary.append(line);
    }
    if (attachments.more > 0) summary.append(el('div', 'att', t('handoff.attachmentsMore', { n: attachments.more })));
    dialog.append(summary);
    const previous = failuresById.get(view.taskId);
    if (previous) dialog.append(el('div', 'error', t('tasks.handoffFailed', { reason: previous.message })));
  }

  const error = handoffErrorText(view);
  if (error) dialog.append(el('div', 'error', error));
  if (view.phase === 'loading') dialog.append(el('div', 'hint', t('handoff.loading')));
  if (view.phase === 'claiming' || view.phase === 'creating' || view.phase === 'binding') {
    const steps = el('div', 'steps');
    steps.append(
      el('span', view.phase === 'claiming' ? 'on' : '', t('handoff.step.claim')),
      el('span', view.phase === 'creating' ? 'on' : '', t('handoff.step.session')),
      el('span', view.phase === 'binding' ? 'on' : '', t('handoff.step.bind')),
    );
    dialog.append(steps);
  }

  const confirm = button(t('handoff.confirm'), 'pri', () => { void submitHandoff(); });
  const confirmable = Boolean(view.detail);
  confirm.disabled = !confirmable || submitBlock(handoffChoice) !== null || !canCancel(view);

  if (view.detail) {
    const directory = el('label', 'field');
    directory.append(el('span', '', t('handoff.directory')));
    const input = document.createElement('input');
    input.type = 'text';
    input.value = handoffChoice.directory;
    input.placeholder = t('handoff.directoryPlaceholder');
    input.disabled = !canCancel(view);
    input.addEventListener('input', () => {
      handoffChoice = { ...handoffChoice, directory: input.value, directoryStatus: 'unknown' };
      confirm.disabled = submitBlock(handoffChoice) !== null || !canCancel(view);
    });
    directory.append(input);
    if (canPickDirectory) {
      const browse = button(t('handoff.browse'), 'browse', () => {
        void host.pickDirectory().then((result) => {
          // Cancel is not an error: the field keeps what the user typed.
          if (!result.path) return;
          handoffChoice = { ...handoffChoice, directory: result.path, directoryStatus: 'unknown' };
          render();
        }).catch(() => {});
      });
      browse.disabled = !canCancel(view);
      directory.append(browse);
    }
    const picker = el('div');
    pickerMount = picker;
    fillDirectoryPicker(picker, view);
    directory.append(picker);
    if (handoffChoice.directoryStatus === 'missing') directory.append(el('div', 'error', t('handoff.directoryMissing')));
    dialog.append(directory);

    const model = el('div', 'field model');
    model.append(el('span', '', t('handoff.model')));
    if (modelOptions && modelOptions.length > 0) {
      const select = document.createElement('select');
      const fallback = document.createElement('option');
      fallback.value = '';
      fallback.textContent = t('handoff.modelDefault');
      select.append(fallback);
      for (const option of modelOptions) {
        const item = document.createElement('option');
        item.value = option.id;
        item.textContent = `${option.providerName} — ${option.name}`;
        item.title = item.textContent;
        select.append(item);
      }
      select.value = handoffChoice.model ?? '';
      select.disabled = !canCancel(view);
      select.addEventListener('change', () => {
        // Empty means "keep the host default": start-session must not receive ''.
        handoffChoice = {
          ...handoffChoice,
          model: select.value || null,
          modelStatus: select.value ? 'ok' : 'default',
        };
      });
      model.append(select);
    } else {
      model.append(el('div', 'val', t('handoff.modelDefault')));
    }
    model.append(el('div', 'hint', t('handoff.modelHint')));
    dialog.append(model);
  }

  const footer = el('div', 'row end');
  if (view.error?.kind === 'show-failed') {
    footer.append(button(t('handoff.retry'), '', () => { void openHandoff(view.taskId); }));
  }
  const cancel = button(t('handoff.cancel'), '', closeHandoff);
  cancel.disabled = !canCancel(view);
  footer.append(cancel);
  if (view.detail) footer.append(confirm);
  dialog.append(footer);

  mask.append(dialog);
  return mask;
};

const taskHandlers = {
  'open-session': (_task: TaskItem, sessionId: string | null) => {
    if (!sessionId) return;
    void host.openSession(sessionId).catch((error) => {
      console.warn('openSession failed', error);
      toast(t('tasks.openSessionFailed'), 'error');
    });
  },
  take: (task: TaskItem) => { void openHandoff(task.taskId); },
  'retry-handoff': (task: TaskItem) => { void openHandoff(task.taskId); },
  'retry-confirm': (task: TaskItem, sessionId: string | null) => { void retryConfirm(task, sessionId); },
  'return-todo': (task: TaskItem) => { void returnTask(task); },
} satisfies TaskHandlers;

const render = (): void => {
  installStyles();
  // The whole tree is rebuilt on every poll; keep the reader where they were.
  const scrolled = root.querySelector<HTMLElement>('.panel')?.scrollTop ?? 0;
  root.replaceChildren();
  const panel = el('div', 'panel');

  const head = el('div', 'head');
  head.append(icon(), el('h2', '', t('title')));
  const version = status?.binary?.installedVersion;
  if (version) head.append(el('span', 'ver', versionLabel(version)));
  panel.append(head);

  if (loading || starting) {
    panel.append(coldStartCard());
  } else if (status) {
    panel.append(statusCard(status));
    const problem = tasksProblem();
    if (problem) panel.append(el('div', 'error', problem));
    if (taskState.list) panel.append(tasksView(taskState.list, failuresById, preparingTasks, taskHandlers));
    if (status.binary) {
      panel.append(job?.state === 'running' ? progressCard() : versionCard(status));
      panel.append(autostartRow(status));
    }
    if (confirmingStop) panel.append(el('div', 'hint', t('card.stopWarning')));
    if (showLogs && logsText !== null) {
      const pre = el('pre', 'pre');
      pre.textContent = logsText;
      panel.append(pre);
    }
  }

  panel.append(el('p', 'foot', t('footer')));
  root.append(panel);
  panel.scrollTop = scrolled;
  if (handoff) panel.append(handoffDialog(handoff));
};

let readySeen = false;
// The host picks the folder itself; only a host that can reach the desktop
// shell advertises it, so web and remote frames never see the button.
let canPickDirectory = false;
// Only a host that can answer list-models gets a dropdown; otherwise the row
// stays the static "current default" line.
let canPickModels = false;
let canOpenTaskDetail = false;
// A sidebar click may land before this frame was ready, so the host holds it
// until hello and pushes it once. There is no replay: a repeated subscription
// must not reopen a dialog that was already handled.
host.onOpenTask((intent) => {
  void openHandoff(intent.taskId, intent.directory);
});
host.onReady((context: HostReadyContext) => {
  canPickDirectory = context.features?.nativeDirectoryPicker === true;
  canPickModels = context.features?.modelPicker === true;
  canOpenTaskDetail = context.features?.taskDetail === true;
  applyHostReady(context, document.documentElement);
  const languageChanged = setPanelLocale(context.locale);
  document.documentElement.lang = panelLocale();
  document.title = t('title');
  if (readySeen) {
    // A repeated ready with the same language must not rebuild the DOM; the
    // panel polls by itself and a rebuild would only flicker.
    if (languageChanged) render();
    return;
  }
  readySeen = true;
  subscribeProjects();
  void refresh();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearTimeout(pollTimer);
    // A hidden panel must not keep polling the job either.
    clearTimeout(jobTimer);
    jobTimer = 0;
    return;
  }
  void refresh();
  // The job may have finished while hidden, and refresh alone would leave a
  // stale "running" job card; one poll settles it.
  if (job?.state === 'running' && pollingJobId) startJobPolling(pollingJobId);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !handoff) return;
  closeHandoff();
});

document.addEventListener('click', (event) => {
  if (!confirmingStop) return;
  // SAFETY: click targets in this panel are elements; null covers detached nodes.
  const target = event.target as HTMLElement | null;
  if (target?.closest('[data-role="stop"]')) return;
  confirmingStop = false;
  render();
});

window.addEventListener('pagehide', () => {
  clearTimeout(jobTimer);
  host.dispose();
});

render();
