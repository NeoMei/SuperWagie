import { connectHost, GUEST_SESSION_ACTIVITIES_MAX, HostRequestError, type GuestLoadState, type GuestModelOption, type GuestProject, type GuestSessionActivitiesSnapshot, type GuestSessionTurnActivity, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady, mountSpinner } from '@openchamber/sdk/ui';

import { readAutoUpdate, writeAutoUpdate } from '../shared/auto-update.ts';
import { jsonNumber, jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import { errorKey, joinSentences, noteFor, panelLocale, setPanelLocale, t, type MessageKey, type PanelPhase } from './i18n.ts';
import {
  archMismatch, jobOutcome, kindOf, normalizeCheck, normalizeJob, normalizeStatus, versionMismatch,
  type JobView, type PanelKind, type StatusView, type UpdateView,
} from './model.ts';
import { createFailureStore, type TaskFailure } from './failures.ts';
import {
  completedBusyRows, directoryCandidates, directoryTails, groupByDirectory, hasNewPending, normalizeDirectory, normalizeTaskList, pendingWork,
  pathTail, runningRows, taskAvailability, taskData, taskRowTitle, taskTitle, watchedSessionIds, withXuangeneRunFocus,
  HANDOFF_MAX_CHARS, taskShowPath,
  type RunningKind, type RunningRow, type TaskAction, type TaskBuckets, type TaskItem, type WorkspaceView,
} from './tasks.ts';
import { agoText, platformMeta, projectAware, projectGroups, workflowRows, type ProjectGroup, type WorkflowRow } from './platform.ts';
import { previewText } from './preview.ts';
import {
  attachmentPreview, beginHandoff, canCancel, conflictKey, detailFailed, detailLoaded, failuresToClear,
  formatSize, handoffDiagnostic, hydratePlan, normalizeHandoffDetail, retryConfirmInput, returnToTodo, retryBind, retryInNewDirectory, runHandoff,
  submitBlock, taskSessionRequest, taskStatusFrom,
  type HandoffChoice, type HandoffDetail, type HandoffEffects, type HandoffView, type RetryDirectoryEffects,
} from './handoff.ts';
import {
  retryGroupBind, runGroupJoin,
  type GroupBinding, type GroupInviteDetail, type GroupJoinEffects,
} from './groups.ts';
import {
  applyGroupBindings, applyGroupInvites, bindingRoleLabel, createGroupListsState, groupBindingTitle, groupBindings,
  normalizeGroupInviteDetail,
} from './groupsView.ts';
import {
  applyWorkspaceInvites, createInitialWorkspaceInvitesState, workspaceInviteExpiry, workspaceInviteRoleLabel,
  type PanelWorkspaceInvite, type WorkspaceInvitesState,
} from './workspaceInvites.ts';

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
.card{display:flex;flex-direction:column;gap:5px;padding:12px 13px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.wrap{flex-wrap:wrap}
.divider{height:1px;background:var(--oc-border);margin:1px 0}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.off{background:var(--oc-muted);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-muted) 14%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.err{background:var(--oc-error);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-error) 15%,transparent)}
.st{font-size:14px;font-weight:600;letter-spacing:-.01em}
.state{font-size:11.5px;color:var(--oc-muted)}
.meta{font-size:11.5px;color:var(--oc-muted)}
.facts{font-size:11.5px;color:var(--oc-muted);min-width:0}
.facts.warn{color:var(--oc-warning-text)}
.lbl{font-size:11.5px;color:var(--oc-muted);white-space:nowrap}
.warn{font-size:11.5px;color:var(--oc-warning-text)}
.error{font-size:11.5px;color:var(--oc-error-text)}
.hint{font-size:11.5px;color:var(--oc-muted)}
.qempty{margin-top:10px}
.acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px}
.acts.right{margin:0 0 0 auto;justify-content:flex-end}
.btn{height:27px;padding:0 9px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;white-space:nowrap;cursor:pointer}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn:disabled{opacity:.45;cursor:default}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.btn.confirm{background:var(--oc-error);border-color:transparent;color:var(--oc-bg);font-weight:600}
.link{border:none;background:none;padding:2px 0;font-size:11.5px;color:var(--oc-muted);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.link:hover:not(:disabled){color:var(--oc-fg)}
.link:disabled{opacity:.45;cursor:default;text-decoration:none}
.link.warn{color:var(--oc-warning-text)}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);box-shadow:0 1px 2px rgb(0 0 0/.2);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.sw:disabled{opacity:.45;cursor:default}
.progress{display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:var(--oc-muted)}
.bar{height:6px;border-radius:999px;background:var(--oc-muted-surface);overflow:hidden}
.bar span{display:block;height:100%;background:var(--oc-primary);transition:width .4s ease}
.bar.indet span{width:38%;animation:indet 1.4s ease-in-out infinite}
@keyframes indet{0%{transform:translateX(-100%)}100%{transform:translateX(360%)}}
@media (prefers-reduced-motion: reduce){.bar.indet span{animation:none}}
.foot{margin:auto 0 0;padding-top:9px;border-top:1px solid var(--oc-border);font-size:10.5px;color:var(--oc-muted)}
.code{font-family:var(--oc-mono);font-size:11px;border:1px solid var(--oc-border);border-radius:6px;padding:4px 8px;background:var(--oc-bg);user-select:all}
.banner{font-size:11.5px;color:var(--oc-warning-text)}
.sh{display:flex;align-items:center;gap:7px;margin:12px 0 6px}
.sh b{font-size:11.5px;font-weight:600}
.sh .sdot{width:6px;height:6px}
.sh .n{font-size:10.5px;color:var(--oc-muted);background:var(--oc-muted-surface);border-radius:8px;padding:0 6px;line-height:16px}
.sh .rule{flex:1;height:1px;background:var(--oc-border)}
.sdot.quiet{background:var(--oc-muted)}
.it{border:1px solid var(--oc-border);background:var(--oc-elevated);border-radius:9px;padding:8px 10px;margin-bottom:5px}
.it .t{display:flex;align-items:center;gap:6px;min-width:0}
.it .t b{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.it .t .tags{margin-left:auto;flex:0 1 auto;min-width:0;display:flex;flex-wrap:wrap;gap:5px;justify-content:flex-end}
.it .t .tag{font-size:10px;color:var(--oc-muted);white-space:nowrap}
.it .t .tag.stale{color:var(--oc-warning-text)}
.it .m{font-size:10.5px;color:var(--oc-muted);margin-top:2px}
.wsinv-role{font-size:10px;color:var(--oc-muted);background:var(--oc-muted-surface);border-radius:5px;padding:0 5px;line-height:16px}
.wsinv-meta{font-size:10.5px;color:var(--oc-muted);margin-top:2px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.it .w{font-size:10.5px;color:var(--oc-warning-text);margin-top:2px}
.it .e{font-size:10.5px;color:var(--oc-error-text);margin-top:2px}
.sdot{width:8px;height:8px;border-radius:50%;background:var(--oc-success);flex:none}
.sdot.warn{background:var(--oc-warning)}
.it.run{padding:9px 10px}
.rk-head{display:flex;align-items:flex-start;gap:7px;min-width:0}
.rk-head .sdot{margin-top:5px}
.rk-title{flex:1;min-width:0;font-size:12.5px;font-weight:600;line-height:1.35;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.rk-head .btn{flex:none}
.rk-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.rk-tags .tag{font-size:10px;color:var(--oc-muted);white-space:nowrap}
.rk-tags .tag.stale{color:var(--oc-warning-text)}
.rk-meta{display:flex;align-items:center;gap:5px;min-width:0;margin:4px 0 0 15px;font-size:10.5px;color:var(--oc-muted);white-space:nowrap}
.rk-dir{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;background:var(--oc-muted-surface);border-radius:5px;padding:0 5px;line-height:16px}
.rk-meta-rest{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.rk-stat{margin:3px 0 0 15px;font-size:10.5px;color:var(--oc-muted);overflow-wrap:anywhere}
.rgroup + .rgroup{margin-top:4px}
.rk-stat.warn{color:var(--oc-warning-text)}
.rhead{display:flex;align-items:center;gap:6px;width:100%;padding:2px 4px;margin:-2px -4px;border:none;border-radius:6px;background:none;color:var(--oc-fg);text-align:left;cursor:pointer}
.rhead:hover{background:var(--oc-hover)}
.rchev{flex:none;width:12px;font-size:12px;color:var(--oc-muted)}
.rhead b{font-size:11.5px;font-weight:600}
.rhead .n{font-size:10.5px;color:var(--oc-muted);background:var(--oc-muted-surface);border-radius:6px;padding:1px 5px;margin-left:2px}
.whead{display:flex;align-items:center;gap:6px;width:100%;min-width:0;padding:2px 0;border:none;background:none;color:var(--oc-fg);text-align:left;cursor:pointer}
.whead:hover{background:var(--oc-hover)}
.wchev{flex:none;width:12px;font-size:12px;color:var(--oc-muted)}
.wtag{flex:none;font-size:10.5px;color:var(--oc-muted);font-weight:400}
.wname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:600}
.wcount{margin-left:auto;flex:none;font-size:10.5px;color:var(--oc-muted)}
.wlist{display:flex;flex-direction:column;gap:4px;padding-left:15px}
.wlist[hidden]{display:none}
.wsep{height:1px;background:var(--oc-border);margin:3px 0}
.rw{display:flex;align-items:center;gap:6px;min-width:0}
.rlnk{display:flex;align-items:center;gap:3px;min-width:0;max-width:100%;border:none;background:none;padding:0;font-size:12px;font-weight:600;color:var(--oc-fg);text-align:left;cursor:pointer}
.rlnk:hover:not(.static){text-decoration:underline;text-underline-offset:2px}
.rlnk.static{cursor:default}
.rlnk .nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rlnk .ar{flex:none;font-size:10px;font-weight:400;color:var(--oc-muted)}
.chips{display:flex;align-items:center;gap:4px;margin-left:auto;min-width:0;max-width:55%;flex:none;overflow:hidden}
.chip{flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:var(--oc-muted);background:var(--oc-muted-surface);border-radius:6px;padding:1px 4px}
.rmore{align-self:flex-start;border:none;background:none;padding:0;font-size:10.5px;color:var(--oc-muted);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.rmore:hover{color:var(--oc-fg)}
.pgroups{display:flex;flex-direction:column;gap:6px}
.grole{display:flex;align-items:center;gap:8px;min-width:0;padding:6px 0 2px}
.grole .gnm{flex:1 1 auto;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.grole .acts{flex:none;flex-wrap:nowrap;margin:0 0 0 auto;justify-content:flex-end}
.gsep{height:1px;background:var(--oc-border);margin:0}
/* padding and the negative margin must stay equal (7/7): the block's content
   then lines up with an ungrouped row and the fill reaches into the card. */
.pblock{display:flex;flex-direction:column;gap:4px;padding:5px 7px;margin:0 -7px;border-radius:7px;background:color-mix(in srgb,var(--oc-fg) 4%,transparent)}
.pblock.acc{box-shadow:inset 2px 0 0 color-mix(in srgb,var(--oc-primary) 46%,transparent)}
.phead{display:flex;align-items:center;gap:6px;padding:0 0 4px;border-bottom:1px solid color-mix(in srgb,var(--oc-border) 72%,transparent);margin-bottom:1px}
.phead .pnm{font-size:10.5px;font-weight:600;color:var(--oc-muted);letter-spacing:.03em}
.phead.muted .pnm{color:var(--oc-muted);font-weight:500}
.pcnt{margin-left:auto;flex:none;font-size:9.5px;color:var(--oc-muted);font-variant-numeric:tabular-nums}
.rempty{font-size:11px;color:var(--oc-muted)}
.rfoot{font-size:10.5px;color:var(--oc-muted)}
.settings{order:99;display:flex;flex-direction:column;gap:2px;margin-top:2px}
.set{display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 10px;padding-top:7px;border-top:1px solid var(--oc-border)}
.set .lbl{font-size:11.5px;font-weight:600;color:var(--oc-fg);white-space:normal}
.set .why{grid-column:1/-1;font-size:10.5px;color:var(--oc-muted);white-space:normal;min-width:0;overflow-wrap:anywhere}
.set.dis .lbl{color:var(--oc-muted)}
.save{font-size:10px;color:var(--oc-muted);padding-top:7px}
.consequences{display:flex;flex-direction:column;gap:2px}
.set-btn{position:relative}
.btn.on{border-color:color-mix(in srgb,var(--oc-primary) 55%,var(--oc-border));color:var(--oc-primary);background:color-mix(in srgb,var(--oc-primary) 12%,transparent)}
.pip{position:absolute;top:-3px;right:-3px;width:7px;height:7px;border-radius:50%;background:var(--oc-warning);border:1.5px solid var(--oc-elevated)}
.mask{position:fixed;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;padding:16px;background:rgb(0 0 0/.45)}
.dlg{width:100%;max-width:440px;max-height:100%;overflow:auto;display:flex;flex-direction:column;gap:9px;padding:14px;border:1px solid var(--oc-border);border-radius:10px;background:var(--oc-elevated)}
.dlg h3{margin:0;font-size:14px;font-weight:600}
.sum{display:flex;flex-direction:column;gap:4px;padding:10px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-bg)}
.sum .h{font-size:12px;font-weight:600}
.sum .k{font-size:11px;color:var(--oc-muted)}
.sum .k b,.sum .k .v{color:var(--oc-fg)}
.sum .k b{font-weight:600}
.sum .c{font-size:11.5px;color:var(--oc-muted);white-space:pre-wrap;max-height:66px;overflow:auto}
.att{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;color:var(--oc-muted)}
.att .n{font-family:var(--oc-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--oc-muted)}
.field select,.field input{height:28px;min-width:0;padding:0 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);color:var(--oc-fg);font:inherit;font-size:12px}
.field .val{font-size:12px;color:var(--oc-fg)}
.steps{display:flex;gap:8px;font-size:11px;color:var(--oc-muted)}
.steps .on{color:var(--oc-fg);font-weight:600}
.wiz-steps{flex-direction:column;gap:3px;font-size:12px}
.wiz-step{display:flex;align-items:center;gap:7px}
.wiz-step .ic{width:12px;flex:none;text-align:center}
.wiz-step.on{color:var(--oc-fg);font-weight:600}
.wiz-step.ok{color:var(--oc-fg)}
.wiz-step.err{color:var(--oc-error-text);font-weight:600}
.mk{font-size:10.5px;color:var(--oc-muted);margin-left:19px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wiz-login{display:flex;flex-direction:column;gap:3px;margin:2px 0 2px 19px}
.wiz-fail details{font-size:11px;color:var(--oc-muted)}
.wiz-fail pre{max-height:150px;overflow:auto;white-space:pre-wrap;font-family:var(--oc-mono);font-size:10.5px;margin:4px 0 0}
.svc.clickable{cursor:pointer}
.end{justify-content:flex-end;gap:6px}
@media (max-width:429px){
  .panel{padding:11px;gap:8px}
  .card{padding:10px 11px}
  .st{font-size:13px}
  .meta{display:none}
  .acts .btn{height:25px;padding:0 8px;font-size:11px}
  .foot{font-size:10px}
}
@media (max-width:429px){
  .it .m{display:none}
  .it .t b{font-size:12px}
  .rk-title{font-size:12px}
  .rk-head .btn{height:25px;padding:0 8px;font-size:11px}
  .sh{margin:9px 0 4px}
  .rk-meta,.rk-stat{margin-left:0}
  .rk-dir{max-width:55%}
  .dlg{padding:11px}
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
  ['script', 'phase.script'],
  ['setup', 'phase.setup'],
  ['login', 'phase.login'],
  ['workspace', 'phase.workspace'],
  ['daemon', 'phase.daemon'],
  ['done', 'phase.done'],
  ['start', 'phase.start'],
  ['update', 'phase.update'],
]);

const errorCopy = (code: string | null, phase: PanelPhase = 'update'): string => {
  const key = errorKey(code, phase);
  if (key) return t(key);
  return code ? t('err.code', { code }) : t('err.unknown');
};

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
/** Auto-update switch mirrored from device storage; the default is on. */
let autoUpdateOn = true;
/** Storage is read once per panel session; a repeated ready must not re-read it. */
let autoUpdateLoaded = false;
/** The two rarely touched switches live behind the card's gear; open state only. */
let settingsOpen = false;
/** The version the cached release check describes; an upgrade invalidates it. */
let checkedVersion: string | null = null;
let checking = false;
let job: JobView | null = null;
let jobTimer = 0;
let starting = false;
let loading = true;
let acting = false;
let syncing = false;
/** One automatic start per stopped state; reset once running or the binary is gone. */
let autoStartAttempted = false;
/** Set before the user-confirmed stop request; reset once running is observed again. */
let userStopped = false;
let stopInFlight = false;
let pendingSetupAfterScript = false;
let confirmingStop = false;
let confirmTimer = 0;
let pollTimer = 0;
let tasksTimer = 0;
let inflight = false;
let firstConnected = false;
let pollingJobId: string | null = null;
// The install wizard owns the screen while it is up: no status poll, no input
// rebuilds, and its own 1.5s job poll repaints only the dialog.
let wizardOpen = false;
// The current setup signs in with the host handoff instead of a browser.
let setupByHandoff = false;
let wizardNode: HTMLElement | null = null;
// A finished manual install/setup closes the wizard after this brief pause so
// the done screen can be read; failures and cancellations stay on screen.
const WIZARD_AUTO_CLOSE_MS = 2_000;
let wizardAutoCloseTimer = 0;
const clearWizardAutoClose = (): void => {
  clearTimeout(wizardAutoCloseTimer);
  wizardAutoCloseTimer = 0;
};
let cancelArmed = false;
// Filled by the task data layer; until then the sections stay out of the panel.
type TaskState = { list: TaskBuckets | null };
const taskState: TaskState = { list: null };
const preparingTasks = new Set<string>();
const openingTasks = new Set<string>();
const failuresById = new Map<string, TaskFailure>();
const failureStore = createFailureStore(host.storage);
let handoff: HandoffView | null = null;
let handoffChoice: HandoffChoice = { directory: '', directoryStatus: 'unknown', model: null, modelStatus: 'default' };
/** A task whose bound session never got its first prompt; retry in a new directory. */
let retryTarget: TaskItem | null = null;
// Re-login opens the browser, so it asks first: a stray click must not start it.
let reloginConfirm = false;
let retryDirectory = '';
let retryError: string | null = null;
let retryBusy = false;
let projects: GuestProject[] = [];
let projectsState: GuestLoadState = 'loading';
/** The dialog's picker container; project snapshots rebuild only this node. */
let pickerMount: HTMLElement | null = null;
/** Models offered by the host; null until it answers (or when it has none). */
let modelOptions: GuestModelOption[] | null = null;
let submitting = false;
let groupLists = createGroupListsState();
let workspaceInvitesState: WorkspaceInvitesState = createInitialWorkspaceInvitesState();
let wsInviteBusyId: string | null = null;
let wsInvitesInflight = false;
let wsInvitesEpoch = 0;
type GroupJoinTarget = {
  memberId: string;
  workspaceId: string;
  rebind: boolean;
  title: string;
  directory: string;
};
type GroupJoinRetry = { sessionId: string; directory: string; rebind: boolean };
type GroupJoinState = {
  id: number;
  target: GroupJoinTarget;
  phase: 'loading' | 'shown' | 'submitting' | 'failed';
  detail: GroupInviteDetail | null;
  choice: HandoffChoice;
  modelOptions: GuestModelOption[] | null;
  error: string | null;
  retry: GroupJoinRetry | null;
};
let groupJoin: GroupJoinState | null = null;
let groupJoinSeq = 0;
let groupPickerMount: HTMLElement | null = null;
// Every task read spawns the CLI, so the fast poll must not drive one per tick.
const TASKS_TTL_MS = 5_000;
// `/tasks` cannot ride the status poll: at 30s idle it would show an arrival a
// half-minute late. This timer is independent and screened while a dialog is up.
const TASKS_TICK_MS = 5_000;
const TASK_EVENTS_WAIT_MS = 8_000;
const TASK_EVENTS_UNAVAILABLE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
let lastTasks = 0;
/** Last successful `/tasks` body; an unchanged body must not repaint the panel. */
let lastTasksBody: string | null = null;
/** Pending ids from the last read; null until the first read records a baseline. */
let pendingIds: Set<string> | null = null;
let tasksInflight = false;
let pendingTaskRefresh = false;
let taskEventsActive = false;
let taskEventsGeneration = 0;
let taskEventsRetryTimer = 0;
let taskEventsSleepResolve: (() => void) | null = null;
let taskEventsSeq: number | null = null;
/** Pending rows already checked for a rework round: taskId → directory usable. */
const pendingDirectories = new Map<string, boolean>();
/** Last `/tasks` failure code, null when the last read worked. */
let tasksCode: string | null = null;
/** Tasks whose device-stored failure has been looked up in this panel session. */
const failureChecks = new Set<string>();

const toast = (message: string, kind: 'info' | 'success' | 'error' = 'info'): void => {
  void host.toast({ kind, message }).catch(() => {});
};

const requestJson = async (method: 'GET' | 'POST', path: string, body?: JsonRow): Promise<JsonRow> => {
  const payload = body ? { method, path, body: JSON.stringify(body) } : { method, path };
  const result = await host.serviceRequest(payload);
  const parsed: JsonValue | null = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

type CliIdentity =
  | { status: 'signed-in'; centralUserId: string; serverUrl: string }
  | { status: 'signed-out' }
  | { status: 'unsupported' }
  | { status: 'error' };

type CliHandoff =
  | { status: 'handoff'; handoffCode: string }
  | { status: 'signed-out' }
  | { status: 'unavailable' };

const hostJson = async (method: 'GET' | 'POST', path: string): Promise<JsonRow | null> => {
  try {
    const result = await host.request({ method, path });
    if (result.status !== 200) return null;
    return jsonRow(result.body ? parseJson(result.body) : null);
  } catch {
    return null;
  }
};

const fetchCliIdentity = async (): Promise<CliIdentity> => {
  const payload = await hostJson('GET', '/api/xuangene/cli-identity');
  if (!payload) return { status: 'error' };
  const status = jsonText(payload.status);
  if (status === 'signed-in') {
    const centralUserId = jsonText(payload.centralUserId)?.trim() ?? '';
    const serverUrl = jsonText(payload.serverUrl)?.trim() ?? '';
    return centralUserId && serverUrl
      ? { status: 'signed-in', centralUserId, serverUrl }
      : { status: 'error' };
  }
  if (status === 'signed-out' || status === 'unsupported') return { status };
  return { status: 'error' };
};

const fetchCliHandoff = async (): Promise<CliHandoff> => {
  const payload = await hostJson('POST', '/api/xuangene/cli-handoff');
  if (!payload) return { status: 'unavailable' };
  const status = jsonText(payload.status);
  if (status === 'signed-out') return { status: 'signed-out' };
  if (status === 'handoff') {
    const handoffCode = jsonText(payload.handoffCode)?.trim() ?? '';
    return handoffCode ? { status: 'handoff', handoffCode } : { status: 'unavailable' };
  }
  return { status: 'unavailable' };
};

/** The stairs are already on screen: start is above, install/update in the version card. */
const tasksProblem = (): string | null => {
  if (tasksCode === null) return null;
  if (tasksCode === 'cli-too-old') return t('tasks.errorOld');
  if (tasksCode === 'daemon-unavailable') return t('tasks.errorDaemon');
  // A missing binary is the status card's story, not a second copy of it.
  if (tasksCode === 'cli-not-installed') return null;
  // A daemon that just started briefly returns 404 (`not-found`) before the
  // platform side sees its record; the 5s retry heals it, so do not show it as
  // a failure banner. Returning null leaves no `.error` node; the next ok read
  // renders the task view normally.
  if (tasksCode === 'not-found') return null;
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

/** A dialog or a hidden tab owns the screen: no poll, no repaint underneath it. */
const screenOwned = (): boolean => (
  document.visibilityState === 'hidden' || settingsOpen || handoff !== null || retryTarget !== null || groupJoin !== null
  || reloginConfirm || wizardOpen
);

// Turn activity of completed tasks' sessions: a collaboration message can wake
// the session again, so the panel watches those ids while it is visible.
let canWatchSessionActivity = false;
let activities: Readonly<Record<string, GuestSessionTurnActivity>> = {};
let releaseSessionActivities: (() => void) | null = null;
let watchedSessionKey: string | null = null;
let activityGeneration = 0;

const sameActivityRecord = (
  left: Readonly<Record<string, GuestSessionTurnActivity>>,
  right: Readonly<Record<string, GuestSessionTurnActivity>>,
): boolean => {
  const leftKeys = Object.keys(left);
  return leftKeys.length === Object.keys(right).length
    && leftKeys.every((key) => Object.hasOwn(right, key) && left[key] === right[key]);
};

const stopSessionActivities = (): void => {
  activityGeneration += 1;
  releaseSessionActivities?.();
  releaseSessionActivities = null;
  watchedSessionKey = null;
  activities = {};
};

const syncSessionActivities = (view: TaskBuckets): void => {
  if (!canWatchSessionActivity || screenOwned()) return;
  const ids = watchedSessionIds(view, GUEST_SESSION_ACTIVITIES_MAX);
  const key = JSON.stringify([...ids].sort());
  if (key === watchedSessionKey) return;
  const generation = ++activityGeneration;
  releaseSessionActivities?.();
  releaseSessionActivities = null;
  watchedSessionKey = key;
  activities = {};
  if (ids.length === 0) return;
  void host.onSessionActivities(ids, (snapshot: GuestSessionActivitiesSnapshot) => {
    if (generation !== activityGeneration) return;
    if (sameActivityRecord(activities, snapshot.activities)) return;
    activities = snapshot.activities;
    if (!screenOwned()) render();
  }).then((release) => {
    if (generation !== activityGeneration) { release(); return; }
    releaseSessionActivities = release;
  }).catch(() => {
    // A failed subscribe retries on the next task read.
    if (generation === activityGeneration) watchedSessionKey = null;
  });
};

const loadGroups = async (): Promise<boolean> => {
  const [invitesReply, bindingsReply] = await Promise.all([
    requestJson('GET', '/group/invites').catch((): JsonRow => ({})),
    requestJson('GET', '/group/bindings').catch((): JsonRow => ({})),
  ]);
  const invites = applyGroupInvites(groupLists, invitesReply);
  const bindings = applyGroupBindings(invites.state, bindingsReply);
  groupLists = bindings.state;
  return invites.changed || bindings.changed;
};

const loadWorkspaceInvites = async (): Promise<boolean> => {
  if (wsInvitesInflight) return false;
  wsInvitesInflight = true;
  const epoch = wsInvitesEpoch;
  try {
    const reply = await requestJson('GET', '/workspace/invites').catch((): JsonRow => ({}));
    if (epoch !== wsInvitesEpoch) return false;
    const update = applyWorkspaceInvites(workspaceInvitesState, reply);
    workspaceInvitesState = update.state;
    return update.changed;
  } finally {
    wsInvitesInflight = false;
  }
};

const removeWorkspaceInvite = (id: string): void => {
  wsInvitesEpoch += 1;
  workspaceInvitesState = {
    ...workspaceInvitesState,
    items: workspaceInvitesState.items.filter((item) => item.id !== id),
  };
  render();
};

const loadTasks = async (): Promise<void> => {
  // A dialog must never repaint under itself: its inputs would lose focus.
  if (tasksInflight || screenOwned()) return;
  tasksInflight = true;
  pendingTaskRefresh = false;
  lastTasks = Date.now();
  // Failures always repaint; a successful body that has not changed does not.
  let changed = true;
  const groupsPromise = loadGroups().catch(() => false);
  const wsInvitesPromise = loadWorkspaceInvites().catch(() => false);
  try {
    const payload = await requestJson('GET', '/tasks');
    const groupsChanged = await groupsPromise;
    const wsInvitesChanged = await wsInvitesPromise;
    // The service answers 200 even for a failed CLI run; `ok: false` is the
    // discriminant. Never turn this into a status-code check.
    if (payload.ok === false) {
      const code = jsonText(payload.code) ?? 'task-list-failed';
      // The same code in a row has nothing new to draw.
      changed = code !== tasksCode || groupsChanged || wsInvitesChanged;
      tasksCode = code;
      return;
    }
    const body = JSON.stringify(payload);
    // A recovered read repaints too: the error line has to go away.
    changed = body !== lastTasksBody || tasksCode !== null || groupsChanged || wsInvitesChanged;
    lastTasksBody = body;
    tasksCode = null;
    const view = normalizeTaskList(taskData(payload));
    taskState.list = view;
    syncSessionActivities(view);
    // A task that was not in the last read is an arrival: fold the workflow
    // card so the queue stays above the fold. The first read only sets the
    // baseline (the card starts open and its queue was already visible).
    if (pendingIds !== null && hasNewPending(pendingIds, view.pending)) workflowsOpen = false;
    pendingIds = new Set(view.pending.map((task) => task.taskId));
    await probePendingDirectories(view.pending);
    hydrateFailures(view);
    // Back in pending means somebody else's now; our old reason is stale.
    for (const taskId of failuresToClear(view.pending, failuresById)) void handoffEffects.clearFailure(taskId);
  } catch {
    await groupsPromise;
    await wsInvitesPromise;
    tasksCode = 'service-unavailable';
  } finally {
    tasksInflight = false;
    if (changed && !screenOwned()) render();
    if (pendingTaskRefresh && !screenOwned()) scheduleTasks();
  }
};

/**
 * Only a later round with its earlier session can be the background's own; ask
 * the service about that row's directory so the row knows whether a person is
 * still needed. Every other pending row asks nothing.
 */
const probePendingDirectories = async (pending: TaskItem[]): Promise<void> => {
  const rework = pending.filter((task) => (
    task.attempt !== null && task.attempt > 1
    && Boolean(task.resumeSessionId) && Boolean(task.directory?.trim())
  ));
  const current = new Set(rework.map((task) => task.taskId));
  for (const taskId of [...pendingDirectories.keys()]) {
    if (!current.has(taskId)) pendingDirectories.delete(taskId);
  }
  await Promise.all(rework.map(async (task) => {
    const usable = await probeDirectory(task.directory ?? '');
    if (usable === null) pendingDirectories.delete(task.taskId);
    else pendingDirectories.set(task.taskId, usable);
  }));
};

/** A handoff just changed a row; do not wait out the task TTL for it. */
const refreshWithTasks = (): void => {
  lastTasks = 0;
  void refresh();
};

const scheduleTasks = (): void => {
  clearTimeout(tasksTimer);
  if (screenOwned() || !status?.binary) return;
  if (pendingTaskRefresh && !tasksInflight) {
    pendingTaskRefresh = false;
    lastTasks = 0;
    void loadTasks().finally(scheduleTasks);
    return;
  }
  tasksTimer = window.setTimeout(() => {
    // The dialog may have opened during the wait; never read under it.
    if (Date.now() - lastTasks >= TASKS_TTL_MS) void loadTasks().finally(scheduleTasks);
    else scheduleTasks();
  }, TASKS_TICK_MS);
};

const wakeTasks = (): void => {
  lastTasks = 0;
  clearTimeout(tasksTimer);
  pendingTaskRefresh = true;
  scheduleTasks();
};

const sleepTaskEvents = (ms: number, generation: number): Promise<void> => new Promise((resolve) => {
  if (!taskEventsActive || generation !== taskEventsGeneration) {
    resolve();
    return;
  }
  taskEventsSleepResolve = resolve;
  taskEventsRetryTimer = window.setTimeout(() => {
    taskEventsRetryTimer = 0;
    taskEventsSleepResolve = null;
    resolve();
  }, ms);
});

const stopTaskEvents = (): void => {
  taskEventsGeneration += 1;
  taskEventsActive = false;
  if (taskEventsRetryTimer) clearTimeout(taskEventsRetryTimer);
  taskEventsRetryTimer = 0;
  const resolveSleep = taskEventsSleepResolve;
  taskEventsSleepResolve = null;
  resolveSleep?.();
};

const runTaskEvents = async (generation: number): Promise<void> => {
  let backoff = 0;
  const nextUnavailableDelay = (): number => {
    const index = Math.min(backoff, TASK_EVENTS_UNAVAILABLE_BACKOFF_MS.length - 1);
    const delay = TASK_EVENTS_UNAVAILABLE_BACKOFF_MS[index] ?? 30_000;
    backoff += 1;
    return delay;
  };
  while (taskEventsActive && generation === taskEventsGeneration) {
    const query = taskEventsSeq === null
      ? `/task/events?wait=${TASK_EVENTS_WAIT_MS}`
      : `/task/events?after=${taskEventsSeq}&wait=${TASK_EVENTS_WAIT_MS}`;
    let delay = 0;
    try {
      const payload = await requestJson('GET', query);
      if (!taskEventsActive || generation !== taskEventsGeneration) return;
      const rawSeq = jsonNumber(payload.seq);
      const seq = rawSeq !== null && rawSeq >= 0 ? Math.trunc(rawSeq) : null;
      if (payload.disabled === true) {
        backoff = 0;
        delay = 30_000;
      } else if (payload.ok === true && seq !== null) {
        backoff = 0;
        const changed = taskEventsSeq === null ? seq > 0 : seq !== taskEventsSeq;
        taskEventsSeq = seq;
        if (changed) wakeTasks();
        continue;
      } else {
        delay = nextUnavailableDelay();
      }
    } catch {
      if (!taskEventsActive || generation !== taskEventsGeneration) return;
      delay = nextUnavailableDelay();
    }
    if (delay > 0) await sleepTaskEvents(delay, generation);
  }
};

const startTaskEvents = (): void => {
  if (taskEventsActive || document.visibilityState === 'hidden' || !status?.binary) return;
  taskEventsActive = true;
  const generation = ++taskEventsGeneration;
  void runTaskEvents(generation);
};

const schedule = (): void => {
  clearTimeout(pollTimer);
  // Cleared on every pass so a re-arm never stacks a second timer.
  scheduleTasks();
  // A dialog owns the interaction; polling under it would rebuild the input.
  if (screenOwned()) return;
  const fast = acting || job !== null || status?.running.state === 'starting' || status?.probing === true;
  pollTimer = window.setTimeout(() => { void refresh(); }, fast ? FAST_MS : POLL_MS);
};

/** The installed version, or the running one when the binary is not on disk. */
const statusVersion = (view: StatusView | null): string | null =>
  view?.binary?.installedVersion ?? view?.running?.version ?? null;

/** `v1.1.14` and `1.1.14` are the same release; a leading v is decoration. */
const sameVersion = (left: string, right: string): boolean =>
  left.trim().replace(/^v/i, '') === right.trim().replace(/^v/i, '');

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
    const kind = kindOf(status);
    if (kind === 'running' || !status.binary) autoStartAttempted = false;
    if (kind === 'running' && !stopInFlight) userStopped = false;
    const busyJob = status.busy;
    const busyId = busyJob ? jsonText(busyJob.id) : null;
    // A stale /status (read before the job ended) must not restart a poll on a
    // terminal job: the reply would refresh again, forever.
    const localTerminal = busyId !== null && job?.id === busyId && job.state !== 'running';
    if (busyId && !localTerminal) {
      startJobPolling(busyId);
      // The wizard for a locally started job is opened by startJob; an external
      // or not-yet-started job only shows progress on the status card, where a
      // click reopens the wizard.
      if (!job || job.id !== busyId) job = normalizeJob(busyJob);
    } else if (!busyId && job && job.state !== 'running' && !wizardOpen) job = null;
  } catch {
    starting = true;
    status = null;
  } finally {
    inflight = false;
    loading = false;
    render();
    schedule();
  }
  if (status?.binary) {
    startTaskEvents();
    // A check is about the binary it ran against. An upgrade elsewhere (or by
    // the job below) leaves a verdict about the previous version; the panel then
    // says "update to vX" while already running vX.
    const currentVersion = statusVersion(status);
    if (currentVersion && checkedVersion && currentVersion !== checkedVersion) {
      update = null;
      lastCheck = 0;
    }
  } else if (status) {
    stopTaskEvents();
  }
  if (status?.binary && Date.now() - lastTasks > TASKS_TTL_MS) void loadTasks();
  if (status?.binary && (update === null || Date.now() - lastCheck > CHECK_TTL_MS)) void checkUpdate();
  if (
    status
    && status.ok
    && status.binary
    && status.busy === null
    && kindOf(status) === 'stopped'
    && !autoStartAttempted
    && !userStopped
    && !screenOwned()
    && !acting
    && !syncing
    && !starting
    && job === null
  ) {
    autoStartAttempted = true;
    void guardedDaemonAction('start', t('toast.startRequested'), t('toast.startFailed'));
  }
};

const checkUpdate = async (): Promise<void> => {
  lastCheck = Date.now();
  checkedVersion = statusVersion(status);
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

/** Read the switch once per session; null (storage unavailable) keeps the default. */
const loadAutoUpdate = async (): Promise<void> => {
  if (autoUpdateLoaded) return;
  autoUpdateLoaded = true;
  const stored = await readAutoUpdate(host.storage);
  if (stored === null || stored === autoUpdateOn) return;
  autoUpdateOn = stored;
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
      job = normalizeJob({ id: jobId, state: 'unknown', code: 'job-interrupted' });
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
    // The refreshed status decides the wording below, so refresh first.
    await refresh();
    if (pendingSetupAfterScript) {
      pendingSetupAfterScript = false;
      if (job.state === 'done' && job.kind === 'install') {
        await startSetupWithIdentity();
        return;
      }
    }
    if (wizardOpen && job?.state === 'done' && job.kind !== 'update') {
      // The install script and any follow-up setup are both done; close after
      // a short pause unless the wizard was reopened or replaced meanwhile.
      const expectedJobId = job.id;
      clearWizardAutoClose();
      wizardAutoCloseTimer = window.setTimeout(() => {
        wizardAutoCloseTimer = 0;
        if (wizardOpen && job?.state === 'done' && job.id === expectedJobId) closeWizard();
      }, WIZARD_AUTO_CLOSE_MS);
    }
    // The wizard shows the ending; a toast would be the same news twice.
    if (wizardOpen) return;
    if (job.state === 'done') {
      // An install or update just replaced the binary: whatever the last check
      // said describes the version that is no longer running.
      update = null;
      lastCheck = 0;
      // Whether we stopped the daemon or the user did cannot be recovered after
      // a restart: that fact died with the previous process. So this only says
      // the daemon is down; it never starts one on the user's behalf.
      toast(jobOutcome(status) === 'done-stopped' ? t('job.doneNotRunning') : t('job.done'), 'success');
      void checkUpdate();
    } else if (job.state === 'cancelled') {
      toast(t('installwiz.cancelled'), 'error');
    } else {
      const phase: PanelPhase = status?.binary ? 'update' : 'install';
      const key = errorKey(job.errorCode, phase);
      const base = key ? t(key) : (job.errorMessage ?? errorCopy(job.errorCode, phase));
      // A note either replaces a code that carries no meaning, or adds a second
      // fact to one that does. Either way it must not disappear.
      const note = noteFor(job.errorNote);
      const reason = note ? (note.replacesReason ? t(note.key) : `${base} ${t(note.key)}`) : base;
      toast(t('job.failed', { reason }), 'error');
    }
  };
  void poll();
};

const actionFailureToast = (payload: JsonRow, failText: string): void => {
  const code = jsonText(payload.code);
  const detail = jsonText(payload.detail);
  const key = code ? errorKey(code) : null;
  if (key) {
    const base = t(key);
    toast(code === 'login_failed' && detail ? t('toast.withDetail', { message: base, detail }) : base, 'error');
  } else if (detail) {
    toast(t('toast.withDetail', { message: failText, detail }), 'error');
  } else if (code) {
    toast(t('toast.checkLog', { message: failText }), 'error');
  } else {
    toast(failText, 'error');
  }
};

const runAction = async (path: string, okText: string, failText: string): Promise<boolean> => {
  acting = true;
  render();
  let ok = false;
  try {
    const payload = await requestJson('POST', path);
    if (payload.ok === true) {
      ok = true;
      toast(okText, 'success');
    } else {
      actionFailureToast(payload, failText);
    }
  } catch {
    toast(t('toast.serviceDown'), 'error');
  } finally {
    acting = false;
    await refresh();
  }
  return ok;
};

const RELOGIN_CODES = new Set(['identity_mismatch', 'identity_required', 'token_invalid']);

const reportDaemon = (payload: JsonRow, okText: string, failText: string): boolean => {
  if (payload.ok === true) {
    toast(okText, 'success');
    return true;
  }
  actionFailureToast(payload, failText);
  return false;
};

const guardedDaemonAction = async (action: 'start' | 'restart', okText: string, failText: string): Promise<boolean> => {
  if (action === 'start') autoStartAttempted = true;
  acting = true;
  syncing = true;
  render();
  let ok = false;
  try {
    const identity = await fetchCliIdentity();
    if (identity.status === 'signed-out' || identity.status === 'unsupported') {
      syncing = false;
      const payload = await requestJson('POST', `/daemon/${action}`);
      ok = reportDaemon(payload, okText, failText);
      return ok;
    }
    if (identity.status !== 'signed-in') {
      toast(t('identity.unavailable'), 'error');
      return false;
    }
    const expected = { expectedUserId: identity.centralUserId, expectedServerUrl: identity.serverUrl };
    let payload = await requestJson('POST', `/daemon/${action}`, expected);
    const initialCode = jsonText(payload.code);
    if (payload.ok !== true && initialCode !== null && RELOGIN_CODES.has(initialCode)) {
      const handoff = await fetchCliHandoff();
      if (handoff.status !== 'handoff') {
        toast(handoff.status === 'signed-out' ? t('err.identity_required') : t('identity.handoffFailed'), 'error');
        return false;
      }
      const login = await requestJson('POST', '/identity/login', {
        handoffCode: handoff.handoffCode,
        expectedUserId: identity.centralUserId,
        expectedServerUrl: identity.serverUrl,
      });
      if (login.ok !== true) {
        actionFailureToast(login, t('identity.loginFailed'));
        return false;
      }
      payload = await requestJson('POST', `/daemon/${action}`, expected);
    }
    ok = reportDaemon(payload, okText, failText);
    return ok;
  } catch {
    toast(t('toast.serviceDown'), 'error');
    return false;
  } finally {
    syncing = false;
    acting = false;
    await refresh();
  }
};

type JobStart = { path: '/install' | '/reinstall' | '/update' | '/setup'; kind: 'install' | 'update' | 'setup'; body?: JsonRow };

const startJob = async ({ path, kind, body }: JobStart): Promise<void> => {
  if (kind !== 'setup') setupByHandoff = false;
  acting = true;
  render();
  try {
    const payload = await requestJson('POST', path, body);
    const jobId = jsonText(payload.jobId);
    if (payload.ok === true && jobId) {
      if (path === '/install' || path === '/reinstall') pendingSetupAfterScript = true;
      job = normalizeJob({ id: jobId, kind, state: 'running', phase: kind === 'setup' ? 'setup' : kind === 'update' ? 'update' : 'script' });
      if (kind !== 'update') openWizard();
      startJobPolling(jobId);
    } else {
      if (path === '/install' || path === '/reinstall') pendingSetupAfterScript = false;
      actionFailureToast(payload, errorCopy(jsonText(payload.code), kind === 'update' ? 'update' : 'install'));
    }
  } catch {
    if (path === '/install' || path === '/reinstall') pendingSetupAfterScript = false;
    toast(t('toast.serviceDown'), 'error');
  } finally {
    acting = false;
    render();
  }
};

const reportSetupFailure = (key: MessageKey): void => {
  if (wizardOpen && job && job.state !== 'running') {
    job = {
      ...job,
      state: 'failed',
      phase: 'setup',
      errorCode: null,
      errorMessage: t(key),
      errorNote: null,
      tail: [],
    };
    render();
  }
  toast(t(key), 'error');
};

/**
 * Setup with the platform identity: old CLI falls back to browser login, a
 * signed-in host gets a fresh one-time code, and a signed-in host whose code
 * cannot be obtained fails explicitly instead of silently opening a browser.
 */
const startSetupWithIdentity = async (): Promise<void> => {
  acting = true;
  syncing = true;
  render();
  try {
    const identityState = await requestJson('GET', '/identity');
    if (identityState.ok === false) {
      const code = jsonText(identityState.code);
      if (code === 'cli-too-old') {
        syncing = false;
        setupByHandoff = false;
        render();
        await startJob({ path: '/setup', kind: 'setup' });
        return;
      }
      if (code === 'cli-not-installed') {
        reportSetupFailure('err.cli-not-installed');
      } else if (code === 'auth_status_failed') {
        reportSetupFailure('err.auth_status_failed');
      } else {
        reportSetupFailure('identity.unavailable');
      }
      return;
    }
    const identity = await fetchCliIdentity();
    if (identity.status === 'signed-out' || identity.status === 'unsupported') {
      syncing = false;
      setupByHandoff = false;
      toast(t('identity.setupFallback'), 'info');
      render();
      await startJob({ path: '/setup', kind: 'setup' });
      return;
    }
    if (identity.status !== 'signed-in') {
      reportSetupFailure('identity.unavailable');
      return;
    }
    const handoff = await fetchCliHandoff();
    if (handoff.status !== 'handoff') {
      reportSetupFailure('identity.handoffFailed');
      return;
    }
    syncing = false;
    setupByHandoff = true;
    render();
    await startJob({
      path: '/setup',
      kind: 'setup',
      body: { handoffCode: handoff.handoffCode },
    });
  } catch {
    toast(t('toast.serviceDown'), 'error');
  } finally {
    syncing = false;
    acting = false;
    render();
  }
};

const openLogs = (): void => {
  // The window is host-owned and keeps refreshing after this panel closes; an
  // old host drops the message, so the timeout has to surface as a toast.
  void host.openLogs().catch(() => { toast(t('toast.logFailed'), 'error'); });
};

const stopButton = (busy: boolean): HTMLButtonElement => {
  const stop = button(confirmingStop ? t('action.stopConfirm') : t('action.stop'), confirmingStop ? 'confirm' : 'danger', () => {
    collapseSettings(false);
    if (!confirmingStop) {
      confirmingStop = true;
      clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => { confirmingStop = false; render(); }, STOP_CONFIRM_MS);
      render();
      return;
    }
    clearTimeout(confirmTimer);
    confirmingStop = false;
    userStopped = true;
    stopInFlight = true;
    void runAction('/daemon/stop', t('toast.stopped'), t('toast.stopFailed')).finally(() => {
      stopInFlight = false;
    });
  });
  stop.dataset.role = 'stop';
  stop.disabled = busy;
  return stop;
};

const updateAvailable = (): boolean => {
  if (update?.available !== true || !update.latest) return false;
  const current = statusVersion(status);
  // A check that outlived an upgrade can claim the installed version is newer.
  // Two identical numbers side by side is the one thing never worth showing.
  return !(current !== null && sameVersion(update.latest, current));
};

/** "检查" / "更新到 vX" as a text action at the end of the version sentence. */
const versionAction = (view: StatusView): HTMLButtonElement => {
  const updating = updateAvailable();
  const label = checking
    ? t('action.checking')
    : updating
      ? t('action.update', { version: versionLabel(update?.latest ?? '') })
      : t('action.check');
  const action = el('button', `link${updating ? ' warn' : ''}`, label);
  if (update?.errorCode) action.title = errorCopy(update.errorCode);
  action.disabled = acting || checking || job?.state === 'running'
    || (updating && view.binary?.managedBy !== 'download');
  action.addEventListener('click', afterSettings(() => { void (updating ? startJob({ path: '/update', kind: 'update' }) : checkUpdate()); }));
  return action;
};

/** Why the login switch cannot be flipped; the same words go on the card. */
const autostartReason = (view: StatusView): string => {
  const { state, detail } = view.autostart;
  if (state === 'unsupported' && detail === 'cli-too-old') return t('cfg.cliUnsupportedShort');
  return state === 'unsupported' ? t('cfg.unsupportedShort') : t('cfg.unknownShort');
};

/** Row 2: when it started, which version, whether that is the latest, and the check. */
const factsRow = (view: StatusView, kind: PanelKind): HTMLElement => {
  const row = el('div', 'row wrap');
  const parts: string[] = [];
  if (kind === 'running') {
    const started = clockText(view.running.startedAt);
    if (started) parts.push(t('card.started', { time: started }));
  }
  const version = view.binary?.installedVersion;
  if (version) parts.push(versionLabel(version));
  if (updateAvailable()) parts.push(t('upd.available', { version: versionLabel(update?.latest ?? '') }));
  else if (update?.errorCode) parts.push(t('upd.rowFailed'));
  else if (update && !update.available) parts.push(t('upd.latest'));
  // An update the extension cannot apply explains itself in the same sentence:
  // a third line here would appear only after the check returns.
  if (updateAvailable() && view.binary?.managedBy !== 'download') {
    parts.push(view.binary?.managedBy === 'package' ? t('upd.packageHint') : t('upd.unknownHint'));
  }
  const facts = el('span', updateAvailable() ? 'facts warn' : 'facts');
  if (parts.length > 0) facts.append(document.createTextNode(`${parts.join(' · ')} · `));
  facts.append(versionAction(view));
  row.append(facts);
  if (view.binary) {
    row.title = t('card.using', { path: view.binary.path, managedBy: view.binary.managedBy ?? 'unknown' });
  }
  return row;
};

const SETTINGS_ID = 'xg-cli-settings';

/** Decoration only: the consequence row above the actions carries the meaning. */
const settingsPip = (): HTMLElement => {
  const pip = el('span', 'pip');
  pip.setAttribute('aria-hidden', 'true');
  return pip;
};

/**
 * What the card owes the reader when a switch is not doing its job. Empty when
 * both are fine, when the CLI is missing, or when the status itself failed: an
 * unreadable status is not a settings problem and must not pretend to be one.
 */
const consequenceLines = (view: StatusView, kind: PanelKind): string[] => {
  if (!view.ok || kind === 'not-installed' || !view.binary) return [];
  const lines: string[] = [];
  if (view.binary.managedBy === 'download' && !autoUpdateOn) lines.push(t('consequence.autoUpdateOff'));
  const state = view.autostart.state;
  if (state === 'disabled') lines.push(t('consequence.autostartOff'));
  else if (state !== 'enabled') {
    lines.push(t('consequence.autostartUnavailable', { reason: autostartReason(view) }));
  }
  return lines;
};

const consequenceNode = (view: StatusView, kind: PanelKind): HTMLElement | null => {
  const lines = consequenceLines(view, kind);
  if (lines.length === 0) return null;
  const box = el('div', 'consequences');
  box.setAttribute('data-role', 'consequences');
  for (const line of lines) box.append(el('div', 'warn', line));
  return box;
};

/**
 * While the region is open the panel never repaints, so the three pieces of
 * feedback a switch change needs are updated where they already sit.
 */
const syncConsequences = (): void => {
  if (!status) return;
  const kind = kindOf(status);
  const card = root.querySelector<HTMLElement>('.svc');
  if (!card) return;
  card.querySelector('[data-role="consequences"]')?.remove();
  const node = consequenceNode(status, kind);
  if (node) card.append(node);
  const gear = card.querySelector<HTMLButtonElement>('[data-focus="settings"]');
  if (!gear) return;
  const pip = gear.querySelector('.pip');
  if (node && !pip) gear.append(settingsPip());
  else if (!node && pip) pip.remove();
};

const collapseSettings = (refresh: boolean): void => {
  if (!settingsOpen) return;
  settingsOpen = false;
  render();
  root.querySelector<HTMLElement>('[data-focus="settings"]')?.focus();
  // Polling paused while the region was open; pick up whatever moved meanwhile.
  if (refresh) refreshWithTasks();
};

/** Any real action leaves the region first: its result cannot paint while open. */
const afterSettings = (run: () => void): (() => void) => () => {
  collapseSettings(false);
  run();
};

const settingsButton = (view: StatusView, kind: PanelKind): HTMLButtonElement => {
  const node = button(t('action.settings'), `set-btn${settingsOpen ? ' on' : ''}`, () => {
    if (settingsOpen) collapseSettings(true);
    else {
      settingsOpen = true;
      render();
    }
  });
  node.setAttribute('aria-expanded', String(settingsOpen));
  node.setAttribute('aria-controls', SETTINGS_ID);
  node.dataset.focus = 'settings';
  if (consequenceLines(view, kind).length > 0) node.append(settingsPip());
  return node;
};

/** The rarely touched switches, shown in place at the bottom of the card. */
const settingsRegion = (view: StatusView): HTMLElement => {
  const region = el('div', 'settings');
  region.id = SETTINGS_ID;
  region.setAttribute('role', 'group');
  region.setAttribute('aria-label', t('settings.region'));

  const supported = view.binary !== null && view.binary.managedBy === 'download';
  const autoRow = el('div', supported ? 'set' : 'set dis');
  const autoBox = document.createElement('input');
  autoBox.type = 'checkbox';
  autoBox.className = 'sw';
  autoBox.checked = autoUpdateOn;
  autoBox.disabled = !supported || acting || job?.state === 'running';
  autoBox.setAttribute('aria-label', t('autoUpdate.label'));
  autoBox.addEventListener('change', () => {
    autoUpdateOn = autoBox.checked;
    syncConsequences();
    void writeAutoUpdate(host.storage, autoUpdateOn).catch(() => {
      // A switch that could not be persisted must not claim it was.
      autoUpdateOn = !autoUpdateOn;
      autoBox.checked = autoUpdateOn;
      syncConsequences();
      toast(t('autoUpdate.toastFailed'), 'error');
    });
  });
  autoRow.append(
    el('span', 'lbl', t('autoUpdate.label')),
    autoBox,
    el('span', 'why', supported ? t('autoUpdate.why') : t('autoUpdate.unsupported')),
  );

  const state = view.autostart.state;
  const usable = state === 'enabled' || state === 'disabled';
  const loginRow = el('div', usable ? 'set' : 'set dis');
  const loginBox = document.createElement('input');
  loginBox.type = 'checkbox';
  loginBox.className = 'sw';
  loginBox.checked = state === 'enabled';
  loginBox.disabled = !usable || acting || job?.state === 'running';
  loginBox.setAttribute('aria-label', t('action.autostart'));
  loginBox.addEventListener('change', () => {
    const next = loginBox.checked;
    const path = next ? '/autostart/enable' : '/autostart/disable';
    void runAction(path, next ? t('cfg.toastOn') : t('cfg.toastOff'), t('cfg.toastFailed'))
      .then((ok) => {
        // Nothing repaints while the region is open, so roll back here rather
        // than waiting for a render that will not happen.
        if (!ok) loginBox.checked = !next;
        syncConsequences();
      });
  });
  loginRow.append(
    el('span', 'lbl', t('action.autostart')),
    loginBox,
    el('span', 'why', usable ? t('autostart.why') : autostartReason(view)),
  );

  region.append(autoRow, loginRow, el('div', 'save', t('settings.savedHint')));
  return region;
};

const jobProgress = (): HTMLElement => {
  const wrap = el('div', 'progress');
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');
  const phaseKey = PHASES.get(job?.phase ?? 'start') ?? 'phase.working';
  const verb = t(phaseKey);
  const latest = job?.kind === 'update' && update?.latest ? ` ${versionLabel(update.latest)}` : '';
  const heading = el('div', 'row');
  // Decoration only: the sentence next to it carries the phase for screen readers.
  const spinner = el('span');
  spinner.setAttribute('aria-hidden', 'true');
  mountSpinner(spinner, { size: 'sm', label: verb });
  heading.append(spinner, el('span', '', `${verb}${latest}`));
  wrap.append(heading);
  // The CLI reports no progress, so the bar moves without claiming a percentage.
  const bar = el('div', 'bar indet');
  bar.setAttribute('aria-hidden', 'true');
  bar.append(el('span'));
  wrap.append(bar);
  if (job?.marker) wrap.append(el('div', 'mk', job.marker));
  return wrap;
};

/** The one status line under the card; facts that apply together share it. */
const noteRow = (view: StatusView, kind: PanelKind): HTMLElement | null => {
  const notes: Array<{ text: string; tone: 'error' | 'warn' | 'hint' }> = [];
  if (kind === 'not-installed') {
    // The channel hint explains the disabled install button; a failed first
    // install is a second fact, not a replacement for it.
    if (!view.installAvailable) {
      const reason = view.installReason;
      const text = view.probing
        ? t('card.probing')
        : reason?.startsWith('HTTP ')
          ? t('card.installHttp', { status: reason.slice(5) })
          : reason
            ? t('card.installNetwork', { reason })
            : t('card.installUnavailable');
      notes.push({ text, tone: 'hint' });
    }
    if (view.lastError) notes.push({ text: errorCopy(view.lastError.code, 'install'), tone: 'error' });
  } else if (!view.ok) {
    const copy = errorCopy(view.code);
    notes.push({ text: view.detail ? `${copy} ${view.detail}` : copy, tone: 'error' });
  } else {
    const drift = versionMismatch(view);
    if (drift) {
      notes.push({
        text: t('card.versionDrift', { running: versionLabel(drift.running), disk: versionLabel(drift.disk) }),
        tone: 'warn',
      });
    }
    const arch = archMismatch(view);
    if (arch) notes.push({ text: t('card.archDrift', { binary: arch.binary, host: arch.host }), tone: 'warn' });
    // A stopped daemon accepts nothing; that is the answer to "why is nothing happening".
    if (kind === 'stopped') notes.push({ text: t('card.stoppedHint'), tone: 'warn' });
    // A failed job leaves the card looking untouched once its toast is gone.
    // A mapped code already says what happened; repeating the CLI's own
    // message would state the same failure twice.
    if (view.lastError) {
      const copy = errorCopy(view.lastError.code);
      const detail = errorKey(view.lastError.code) ? '' : view.lastError.message;
      notes.push({ text: `${copy} ${detail}`.trim(), tone: 'error' });
    }
  }
  if (notes.length === 0) return null;
  const tone = notes.some((note) => note.tone === 'error')
    ? 'error'
    : notes.some((note) => note.tone === 'warn') ? 'warn' : 'hint';
  return el('div', tone, notes.map((note) => note.text).join(' · '));
};

const cardActions = (view: StatusView, kind: PanelKind, busy: boolean): HTMLElement => {
  const acts = el('div', 'acts right');
  if (kind === 'not-installed') {
    const install = button(t('action.install'), 'pri', () => { void startJob({ path: '/install', kind: 'install' }); });
    install.disabled = !view.installAvailable || acting || Boolean(job);
    acts.append(install);
    return acts;
  }
  if (kind === 'running') {
    const restart = button(t('action.restart'), '', afterSettings(() => { void guardedDaemonAction('restart', t('toast.restarted'), t('toast.restartFailed')); }));
    restart.disabled = busy;
    acts.append(restart, stopButton(busy));
  } else if (kind === 'stopped') {
    const start = button(t('action.start'), 'pri', afterSettings(() => { void guardedDaemonAction('start', t('toast.startRequested'), t('toast.startFailed')); }));
    start.disabled = busy;
    // Re-running setup is the supported repair for a stale login or config.
    const relogin = button(t('card.relogin'), 'link', afterSettings(() => { reloginConfirm = true; render(); }));
    relogin.disabled = busy;
    acts.append(start, relogin);
  } else if (kind === 'unresponsive') {
    const restart = button(t('action.restart'), 'pri', afterSettings(() => { void guardedDaemonAction('restart', t('toast.restarted'), t('toast.restartFailed')); }));
    restart.disabled = busy;
    acts.append(restart);
  } else {
    // Reading the status can fail transiently (retry) or because the daemon is
    // unhealthy (restart); the panel cannot tell which, so it offers both.
    const retry = button(t('action.retry'), 'pri', afterSettings(() => { void refresh(); }));
    retry.disabled = busy;
    const restart = button(t('action.restart'), '', afterSettings(() => { void guardedDaemonAction('restart', t('toast.restarted'), t('toast.restartFailed')); }));
    restart.disabled = busy;
    acts.append(retry, restart);
  }
  const logs = button(t('action.logs'), '', afterSettings(openLogs));
  acts.append(logs);
  if (view.binary) acts.append(settingsButton(view, kind));
  return acts;
};

const serviceCard = (view: StatusView): HTMLElement => {
  const kind = kindOf(view);
  const jobRunning = job?.state === 'running';
  const card = el('div', 'card svc');

  const top = el('div', 'row wrap');
  top.append(el('span', `dot ${jobRunning ? 'warn' : KINDS[kind].tone}`));
  top.append(el('strong', 'st', t('card.name')));
  top.append(el('span', 'state', t(jobRunning ? (kind === 'not-installed' ? 'kind.installing' : 'kind.updating') : KINDS[kind].key)));
  if (!jobRunning) top.append(cardActions(view, kind, acting));
  card.append(top);
  if (syncing) {
    const sync = el('div', 'hint', t('identity.syncing'));
    sync.setAttribute('data-role', 'identity-sync');
    card.append(sync);
  }
  // DOM order keeps Tab moving from 设置 straight into the region; the `order`
  // rule in CSS still paints it at the bottom of the card.
  if (!jobRunning && settingsOpen && view.binary && kind !== 'not-installed') {
    card.append(settingsRegion(view));
  }

  if (view.binary && !jobRunning) {
    card.append(el('div', 'divider'), factsRow(view, kind));
  }

  if (jobRunning) {
    card.append(jobProgress());
    if (job?.kind !== 'update') {
      // Closing the wizard leaves the job running; the card is the way back in.
      card.append(el('div', 'hint', t('card.wizardHint')));
      card.classList.add('clickable');
      card.addEventListener('click', () => { openWizard(); });
    }
  } else {
    // Says what the button will do; hidden while the probe is still deciding,
    // where the hint line already explains the wait or the failure.
    if (kind === 'not-installed' && view.installAvailable && !view.probing) {
      card.append(el('div', 'hint', t('card.installPromise')));
    }
    const note = noteRow(view, kind);
    if (note) card.append(note);
  }
  // Its own line, also while a job runs: noteRow() is not reached in that branch.
  const consequence = consequenceNode(view, kind);
  if (consequence) card.append(consequence);
  return card;
};

const RUNNING_TAG = {
  confirmed: null,
  preparing: 'tasks.preparing',
  'unconfirmed-session': 'tasks.unconfirmedSession',
  'unconfirmed-none': 'tasks.unconfirmedNone',
  'create-failed': 'tasks.createFailed',
  'prompt-missing': 'tasks.promptMissingTag',
  'completed-busy': 'tasks.completedTag',
} satisfies Record<RunningKind, MessageKey | null>;

const ACTION_LABEL = {
  'open-session': 'tasks.action.openSession',
  'retry-confirm': 'tasks.action.retryConfirm',
  'return-todo': 'tasks.action.returnTodo',
  'retry-handoff': 'tasks.action.retryHandoff',
  'retry-directory': 'tasks.action.retryDirectory',
  take: 'tasks.action.take',
} satisfies Record<TaskAction, MessageKey>;

const PRIMARY_ACTIONS = new Set<TaskAction>(['take', 'retry-confirm', 'retry-handoff', 'retry-directory']);

type TaskHandlers = Partial<Record<TaskAction, (task: TaskItem, sessionId: string | null) => void>>;

type RowTag = { text: string; tone?: 'stale' };

/** One header for both sections: dot, label, count, then a rule to the edge. */
const sectionHead = (label: string, count: number, live: boolean): HTMLElement => {
  const head = el('div', 'sh');
  head.append(el('span', live ? 'sdot' : 'sdot quiet'), el('b', '', label), el('span', 'n', String(count)), el('span', 'rule'));
  return head;
};

const taskRow = (
  task: TaskItem,
  tags: RowTag[],
  meta: string | null,
  note: string | null,
  failure: TaskFailure | null,
  actions: TaskAction[],
  handlers: TaskHandlers,
  link: { label: string; onClick: () => void } | null = null,
  /** A second meta line (plain note, `.m`), e.g. why a task came back. */
  info: string | null = null,
  /** A tag before the title; the round a reworked task is on. */
  leading: string | null = null,
  /** The pending row's take action says something else on a rework round. */
  actionLabel: MessageKey | null = null,
): HTMLElement => {
  const row = el('div', 'it');
  const top = el('div', 't');
  if (leading) top.append(el('span', 'tag lead', leading));
  top.append(el('b', '', taskRowTitle(task)));
  if (tags.length > 0) {
    const list = el('div', 'tags');
    for (const tag of tags) list.append(el('span', tag.tone === 'stale' ? 'tag stale' : 'tag', tag.text));
    top.append(list);
  }
  row.append(top);
  if (meta) row.append(el('div', 'm', meta));
  if (info) row.append(el('div', 'm', info));
  if (note) row.append(el('div', 'w', note));
  if (failure) row.append(el('div', 'e', t('tasks.handoffFailed', { reason: failure.message })));
  const acts = el('div', 'acts');
  for (const action of actions) {
    const handler = handlers[action];
    if (!handler) continue;
    acts.append(button(t(action === 'take' && actionLabel ? actionLabel : ACTION_LABEL[action]), PRIMARY_ACTIONS.has(action) ? 'pri' : '', () => handler(task, task.sessionId ?? failure?.sessionId ?? null)));
  }
  if (link) {
    const node = el('button', 'link', link.label);
    node.addEventListener('click', link.onClick);
    acts.append(node);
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
  // The first prompt never landed. A running task cannot go back to the queue,
  // so the row offers a directory swap instead of a dead open-session button.
  if (row.kind === 'prompt-missing') return t('tasks.promptMissing');
  return null;
};

// Ten minutes without a word from the agent is the "needs a look" line. One
// named constant, so tuning it is a one-line change.
const RUNNING_STALL_MS = 10 * 60 * 1000;

const timeOfIso = (iso: string | null): number | null => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** The span itself, without 「已运行」; null while it is still under a minute. */
const durationText = (ms: number): string | null => {
  if (ms < 60_000) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return t('time.durationMinutes', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('time.durationHours', { n: hours });
  return t('time.durationDays', { n: Math.floor(hours / 24) });
};

/** 「已运行 12 分钟」; a task claimed less than a minute ago says so instead. */
const runningStartedLine = (task: TaskItem, now: number): string | null => {
  const started = timeOfIso(task.claimedAt) ?? timeOfIso(task.createdAt);
  if (started === null) return null;
  const duration = durationText(Math.max(now - started, 0));
  return duration === null ? t('time.started') : t('tasks.runningFor', { duration });
};

const runningActivityLine = (task: TaskItem, now: number): string | null => {
  const ago = agoText(task.lastAgentCommentAt, now);
  return ago === null ? null : t('tasks.runActivity', { ago });
};

const runningStatusLine = (task: TaskItem, now: number): string | null => {
  const parts = [runningStartedLine(task, now), runningActivityLine(task, now)]
    .filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
};

type DirectoryTag = { text: string; title: string };

/** 目录标签 · 项目 · 节点 · 执行者, skipping whatever the task does not carry. */
const runningMetaLine = (task: TaskItem, directory: DirectoryTag | null): HTMLElement | null => {
  const project = task.projectTitle?.trim();
  const node = task.nodeName?.trim();
  const runtime = task.runtimeName?.trim();
  const rest = [
    project || null,
    node || null,
    runtime ? t('tasks.byRuntime', { name: runtime }) : null,
  ].filter((part): part is string => part !== null).join(' · ');
  if (!directory && rest.length === 0) return null;
  const meta = el('div', 'rk-meta');
  if (directory) {
    const tag = el('span', 'rk-dir', directory.text);
    tag.title = directory.title;
    meta.append(tag);
  }
  if (rest) meta.append(el('span', 'rk-meta-rest', rest));
  return meta;
};

/**
 * The running variant of taskRow(): what the task is, whether it is still
 * moving, and the one button people click. 待办 and 已结束 keep taskRow().
 */
const runningRow = (
  row: RunningRow,
  link: { label: string; onClick: () => void } | null,
  handlers: TaskHandlers,
  now: number,
  directory: DirectoryTag | null,
): HTMLElement => {
  const task = row.task;
  const completedBusy = row.kind === 'completed-busy';
  const card = el('div', 'it run');
  // The fallback chain is the same one the status dot uses: the last thing that
  // happened is the best sign of whether the task is still alive.
  const lastActivity = timeOfIso(task.lastAgentCommentAt)
    ?? timeOfIso(task.claimedAt)
    ?? timeOfIso(task.createdAt);
  const stalled = !completedBusy && lastActivity !== null && now - lastActivity >= RUNNING_STALL_MS;

  const head = el('div', 'rk-head');
  head.append(el('span', stalled ? 'sdot warn' : 'sdot'), el('b', 'rk-title', taskRowTitle(task)));
  const open = handlers['open-session'];
  if (task.sessionId && open && row.actions.includes('open-session')) {
    const sessionId = task.sessionId;
    const opening = openingTasks.has(task.taskId);
    const node = button(t(opening ? 'tasks.action.openingSession' : 'tasks.action.openSession'), '', () => open(task, sessionId));
    node.disabled = opening;
    head.append(node);
  }
  card.append(head);

  const labels: RowTag[] = [];
  // A later round says so before the title did; it is the same round value a
  // resumed session and a replacement one carry.
  if (!completedBusy && task.attempt !== null && task.attempt > 1) {
    labels.push({ text: t('tasks.resumedRound', { count: task.attempt }) });
  }
  const marker = RUNNING_TAG[row.kind];
  if (marker) labels.push({ text: t(marker) });
  if (!completedBusy && task.status === 'stale') labels.push({ text: t('tasks.stale'), tone: 'stale' });
  if (labels.length > 0) {
    const tags = el('div', 'rk-tags');
    for (const label of labels) tags.append(el('span', label.tone === 'stale' ? 'tag stale' : 'tag', label.text));
    card.append(tags);
  }

  const meta = runningMetaLine(task, directory);
  if (meta) card.append(meta);
  const status = completedBusy ? t('tasks.sessionWorking') : runningStatusLine(task, now);
  if (status) card.append(el('div', stalled ? 'rk-stat warn' : 'rk-stat', status));

  const note = runningNote(row);
  if (note) card.append(el('div', 'w', note));
  // create-failed already carries its reason inside the note.
  const failure = row.kind === 'create-failed' ? null : row.failure;
  if (failure) card.append(el('div', 'e', t('tasks.handoffFailed', { reason: failure.message })));

  const acts = el('div', 'acts');
  for (const action of row.actions) {
    // The one action that belongs in the title row is not repeated below.
    if (action === 'open-session') continue;
    const handler = handlers[action];
    if (!handler) continue;
    acts.append(button(t(ACTION_LABEL[action]), PRIMARY_ACTIONS.has(action) ? 'pri' : '', () => handler(task, task.sessionId ?? failure?.sessionId ?? null)));
  }
  if (link) {
    const node = el('button', 'link', link.label);
    node.title = t('tasks.viewRunHint');
    node.addEventListener('click', link.onClick);
    acts.append(node);
  }
  if (acts.childElementCount > 0) card.append(acts);
  return card;
};

type WorkspaceGroupState = { open: boolean; all: boolean };
// render() rebuilds the DOM and the 5-second poll redraws it, so this state has
// to live outside both. A missing key reads as collapsed: the workspace summary
// row is what the card shows by default, and a person opens only the one needed.
const workspaceGroups = new Map<string, WorkspaceGroupState>();
// The card starts open so the queue's workspaces are visible without a click;
// like the per-workspace state this lives for the panel session only.
let workflowsOpen = true;
const groupState = (key: string): WorkspaceGroupState => workspaceGroups.get(key) ?? { open: false, all: false };
const setGroupState = (key: string, patch: Partial<WorkspaceGroupState>): void => {
  workspaceGroups.set(key, { ...groupState(key), ...patch });
};
const WORKSPACE_PREVIEW = 4;

const workspaceHead = (workspace: WorkspaceView, rows: number): HTMLButtonElement => {
  const state = groupState(workspace.key);
  const head = el('button', 'whead');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(state.open));
  head.setAttribute('aria-controls', `xw-${workspace.workspaceId ?? 'default'}`);
  head.append(el('span', 'wchev', state.open ? '▾' : '▸'));
  const label = workspace.workspaceName?.trim() || workspace.workspaceSlug?.trim() || t('tasks.workspaceUntitled');
  head.append(
    el('span', 'wtag', `${t('tasks.workspacePrefix')} · `),
    el('span', 'wname', label),
    el('span', 'wcount', String(rows)),
  );
  head.addEventListener('click', () => {
    setGroupState(workspace.key, { open: !state.open });
    render();
  });
  return head;
};

const workflowList = (workspaceId: string | null): HTMLElement => {
  const list = el('div', 'wlist');
  list.id = `xw-${workspaceId ?? 'default'}`;
  return list;
};

/** A project header is text, not a control: it cannot be collapsed. */
const projectLabel = (group: ProjectGroup): string => (
  group.projectId === null
    ? t('tasks.noProject')
    : group.projectTitle === null
      ? t('tasks.untitledProject')
      : t('tasks.projectGroup', { name: group.projectTitle })
);

const projectHead = (group: ProjectGroup): HTMLElement => {
  const head = el('div', group.projectId === null ? 'phead muted' : 'phead');
  head.append(el('span', 'pnm', projectLabel(group)), el('span', 'pcnt', String(group.rows.length)));
  return head;
};

const moreButton = (key: string, n: number): HTMLButtonElement => {
  const more = el('button', 'rmore', t('tasks.rolesMore', { n }));
  more.addEventListener('click', () => { setGroupState(key, { all: true }); render(); });
  return more;
};

/**
 * One preview for both branches. Flat rows keep today's four-row preview; two or
 * more projects cap each group's preview instead, and the workspace-level "N
 * more" counts every row the preview left out, whole groups included, so
 * expanding always yields preview + N.
 */
const renderRows = (container: HTMLElement, rows: WorkflowRow[], key: string): void => {
  const all = groupState(key).all;
  const groups = projectAware(rows) ? projectGroups(rows) : [];
  if (groups.length < 2) {
    const shown = all ? rows : rows.slice(0, WORKSPACE_PREVIEW);
    for (const row of shown) container.append(workflowRowNode(row));
    if (shown.length < rows.length) container.append(moreButton(key, rows.length - shown.length));
    return;
  }
  const perGroup = groups.length <= 3 ? 2 : 1;
  const visible = all ? groups : groups.slice(0, 6);
  const wrap = el('div', 'pgroups');
  let rendered = 0;
  for (const group of visible) {
    const inner = all ? group.rows : group.rows.slice(0, perGroup);
    const block = el('div', group.projectId === null ? 'pblock' : 'pblock acc');
    block.setAttribute('role', 'group');
    block.setAttribute('aria-label', projectLabel(group));
    block.append(projectHead(group));
    for (const row of inner) block.append(workflowRowNode(row));
    wrap.append(block);
    rendered += inner.length;
  }
  container.append(wrap);
  if (rendered < rows.length) container.append(moreButton(key, rows.length - rendered));
};

/** Who this machine is in the platform, independent of what is queued. */
const workflowsCard = (view: TaskBuckets, now: number): HTMLElement => {
  const card = el('div', 'card');
  const groups = view.workspaces;
  // A workspace that left the list (runtime or account switch) takes its
  // collapse/preview state with it.
  const keys = new Set(groups.map((workspace) => workspace.key));
  for (const key of [...workspaceGroups.keys()]) {
    if (!keys.has(key)) workspaceGroups.delete(key);
  }
  const rowCounts = groups.map((workspace) => workflowRows(workspace.roles).length);
  const total = rowCounts.reduce((sum, count) => sum + count, 0);
  const head = el('button', 'rhead');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(workflowsOpen));
  head.append(
    el('span', 'rchev', workflowsOpen ? '▾' : '▸'),
    el('b', '', t('tasks.roles')),
    el('span', 'n', String(total)),
  );
  head.addEventListener('click', () => { workflowsOpen = !workflowsOpen; render(); });
  card.append(head);

  // The body exists only while open: a collapsed card must not point
  // `aria-controls` at a node that is not there.
  if (workflowsOpen) {
    if (groups.length > 1) {
      groups.forEach((workspace, index) => {
        const rows = workflowRows(workspace.roles);
        if (index > 0) card.append(el('div', 'wsep'));
        card.append(workspaceHead(workspace, rows.length));
        const state = groupState(workspace.key);
        // The list always exists: `aria-controls` must point at a real element
        // even while the group is collapsed.
        const list = workflowList(workspace.workspaceId);
        list.hidden = !state.open;
        if (workspace.error) {
          list.append(el('div', 'rempty', t('tasks.workspaceError')));
        } else if (rows.length === 0) {
          list.append(el('div', 'rempty', t('tasks.workspaceEmpty')));
        } else {
          renderRows(list, rows, workspace.key);
        }
        card.append(list);
      });
    } else {
      const workspace = groups[0];
      const rows = workspace ? workflowRows(workspace.roles) : [];
      if (workspace?.error) {
        card.append(el('div', 'rempty', t('tasks.workspaceError')));
      } else if (rows.length === 0) {
        card.append(el('div', 'rempty', t('tasks.rolesEmpty')));
      } else {
        // The card itself, not a .wlist: a list indent would cost 15px of row
        // width that the ungrouped single-workspace view does not pay.
        renderRows(card, rows, workspace?.key ?? 'default');
      }
    }
  }

  const facts = [view.daemon.name, platformMeta(view.daemon.status, view.daemon.lastSeenAt, now)]
    .filter((part): part is string => Boolean(part)).join(' · ');
  if (facts) card.append(el('div', 'rfoot', facts));
  return card;
};

const workflowRowNode = (row: WorkflowRow): HTMLElement => {
  const line = el('div', 'rw');
  // A role can name only its node; that name is then the row itself.
  const label = row.workflowName ?? row.nodeNames.join(' · ');
  const name = el('span', 'nm', label);
  // The row truncates, so the full text is still reachable on hover.
  name.title = label;
  const entry = row.entry;
  if (entry) {
    const action = t(entry.kind === 'open' ? 'tasks.openWorkflow' : 'tasks.copyWorkflowId');
    const link = el('button', 'rlnk');
    link.title = action;
    // The visible name is overridden by aria-label, so it has to be repeated.
    link.setAttribute('aria-label', `${label} — ${action}`);
    link.append(name);
    if (entry.kind === 'open') link.append(el('span', 'ar', '↗'));
    link.addEventListener('click', entry.kind === 'open'
      ? () => { void host.openUrl(entry.url).catch(() => toast(t('tasks.openFailed'), 'error')); }
      : () => {
        void host.writeClipboard(entry.id)
          .then(() => toast(t('tasks.copiedWorkflowId'), 'success'))
          .catch(() => toast(t('tasks.copyFailed'), 'error'));
      });
    line.append(link);
  } else {
    const plain = el('span', 'rlnk static');
    plain.append(name);
    line.append(plain);
  }
  const chips = row.workflowName ? row.nodeNames : [];
  if (chips.length > 0) {
    const box = el('div', 'chips');
    box.title = row.nodeNames.join(' · ');
    for (const node of chips) box.append(el('span', 'chip', node));
    line.append(box);
  }
  return line;
};

const tasksView = (
  view: TaskBuckets,
  failures: ReadonlyMap<string, TaskFailure>,
  preparing: ReadonlySet<string>,
  directories: ReadonlyMap<string, boolean>,
  handlers: TaskHandlers,
  sessionActivities: Readonly<Record<string, GuestSessionTurnActivity>>,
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
  const running = [...runningRows(view, preparing, failures), ...completedBusyRows(view, sessionActivities)];

  // Who this machine is does not depend on the queue: the card stays while
  // tasks are waiting, and an empty queue is its own one-line fact below it.
  if (availability === 'online') {
    wrap.append(workflowsCard(view, now));
    if (view.pending.length === 0 && running.length === 0) {
      wrap.append(el('div', 'hint qempty', t('tasks.emptyQueue')));
    }
  }

  if (view.pending.length > 0) {
    wrap.append(sectionHead(t('tasks.todo'), view.pending.length, false));
    for (const task of view.pending) {
      const meta = [
        task.workflowName ? t('tasks.fromWorkflow', { workflow: task.workflowName }) : null,
        task.nodeName ? t('tasks.fromNode', { node: task.nodeName }) : null,
        agoText(task.createdAt, now),
      ].filter((part): part is string => part !== null).join(' · ');
      const round = task.attempt !== null && task.attempt > 1
        ? t('tasks.attempt', { count: task.attempt })
        : null;
      const reason = task.reworkReason ? t('tasks.reworkReason', { reason: task.reworkReason }) : null;
      const work = pendingWork(task, directories.get(task.taskId) ?? null);
      // The queue is flat and time-ordered; the workspace is a tag on the row.
      const tags: RowTag[] = task.workspaceName ? [{ text: task.workspaceName }] : [];
      wrap.append(taskRow(
        task,
        tags,
        meta || null,
        work.note ? t(work.note) : null,
        failures.get(task.taskId) ?? null,
        work.actions,
        handlers,
        null,
        reason,
        round,
        work.label,
      ));
    }
  }

  if (running.length > 0) {
    wrap.append(sectionHead(t('tasks.running'), running.length, true));
    const groups = groupByDirectory(
      running,
      (row) => row.task.directory,
      (row) => (row.kind === 'completed-busy' ? row.task.completedAt : row.task.claimedAt ?? row.task.lastAgentCommentAt),
    ).map((group) => ({
      ...group,
      // Same directory: real running rows stay above completed-busy rows.
      items: [
        ...group.items.filter((row) => row.kind !== 'completed-busy'),
        ...group.items.filter((row) => row.kind === 'completed-busy'),
      ],
    }));
    const tails = directoryTails(groups
      .map((group) => group.directory)
      .filter((directory): directory is string => directory !== null));
    for (const group of groups) {
      // Without the old directory line this seam is what still says "another
      // directory starts here", so it is one wrapper per group, not per card.
      const box = el('div', 'rgroup');
      const tag = group.directory
        ? { text: tails.get(group.directory) ?? pathTail(group.directory), title: group.directory }
        : null;
      for (const row of group.items) {
        const runUrl = row.task.runUrl;
        const runLink = runUrl ? {
          label: t('tasks.viewRun'),
          onClick: () => {
            void host.openUrl(withXuangeneRunFocus(runUrl)).catch(() => toast(t('tasks.openFailed'), 'error'));
          },
        } : null;
        box.append(runningRow(row, runLink, handlers, now, tag));
      }
      wrap.append(box);
    }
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

/** The service owns the filesystem check: the panel has no file grant. */
const probeDirectory = async (path: string): Promise<boolean | null> => {
  if (!path.trim()) return false;
  try {
    const reply = await postJson('/fs/stat', { path });
    return jsonText(reply.kind) === 'directory';
  } catch {
    // The request failing says nothing about the directory; callers must not
    // turn that into a repair button.
    return null;
  }
};

const directoryUsable = async (path: string): Promise<boolean> => (await probeDirectory(path)) === true;

const handoffEffects = {
  claim: async (taskId: string, workspaceId: string | null) => {
    try {
      const body: JsonRow = { taskId };
      if (workspaceId) body.workspaceId = workspaceId;
      const payload = await postJson('/task/claim', body);
      if (payload.ok === true) return { ok: true, issueId: jsonText(taskData(payload).issueId) };
      const code = jsonText(payload.code);
      const message = jsonText(payload.message);
      const conflict = jsonRow(payload.conflict);
      // Only `code: conflict` carries a conflict block; the CLI's holder is
      // never read here because a conflict is always this machine's own state.
      return code === 'conflict'
        ? {
          ok: false,
          code,
          conflict: { taskStatus: taskStatusFrom(conflict?.taskStatus) },
        }
        : { ok: false, conflict: null, code, message };
    } catch (err) {
      return {
        ok: false,
        conflict: null,
        code: null,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  },
  create: async ({ detail, directory, model, text }: {
    taskId: string;
    detail: HandoffDetail;
    directory: string;
    model: string | null;
    text: string | null;
  }) => {
    const request = taskSessionRequest(detail.task, text, directory, model);
    try {
      return await host.startSession(request);
    } catch {
      return { sessionId: null, sent: 'skipped' as const, directory, failure: 'session-create-failed' as const };
    }
  },
  bind: async (input: {
    taskId: string;
    sessionId: string;
    directory: string;
    promptDispatched: boolean;
    rebind: boolean;
    workspaceId: string | null;
  }) => {
    try {
      const body: JsonRow = {
        taskId: input.taskId,
        session: input.sessionId,
        directory: input.directory,
        promptDispatched: input.promptDispatched,
      };
      if (input.rebind) body.rebind = true;
      if (input.workspaceId) body.workspaceId = input.workspaceId;
      const payload = await postJson('/task/bind', body);
      return { ok: payload.ok !== false, code: jsonText(payload.code), message: jsonText(payload.message) };
    } catch (err) {
      return { ok: false, code: null, message: err instanceof Error ? err.message : String(err) };
    }
  },
  release: async (taskId: string, workspaceId: string | null) => {
    try {
      // Frozen contract: an empty --session releases the task back to pending.
      const body: JsonRow = { taskId, session: '' };
      if (workspaceId) body.workspaceId = workspaceId;
      const payload = await postJson('/task/bind', body);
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
  directoryUsable,
  messages: {
    get createFailed() { return t('handoff.failureCreate'); },
    get modelNotApplied() { return t('handoff.failureModel'); },
    get bindFailed() { return t('handoff.failureBind'); },
    get promptNotSent() { return t('handoff.promptNotSent'); },
  },
  onStep: (phase: 'claiming' | 'creating' | 'binding') => {
    if (!handoff) return;
    handoff = { ...handoff, phase };
    render();
  },
} satisfies HandoffEffects;

const retryEffects: RetryDirectoryEffects = {
  directoryUsable,
  bind: handoffEffects.bind,
  clearFailure: handoffEffects.clearFailure,
  saveFailure: handoffEffects.saveFailure,
  now: handoffEffects.now,
  startSession: async (task, text, directory) => {
    try {
      const started = await host.startSession(taskSessionRequest(task, text, directory, null));
      return { sessionId: started.sessionId, sent: started.sent === 'sent', directory: started.directory ?? directory };
    } catch {
      return { sessionId: null, sent: false, directory };
    }
  },
  messages: {
    get createFailed() { return t('handoff.failureCreate'); },
    get bindFailed() { return t('handoff.failureBind'); },
    get promptNotSent() { return t('handoff.promptNotSent'); },
  },
};

type ChoiceController = {
  get: () => HandoffChoice;
  /** rerender=false keeps the caret in an input being typed in. */
  set: (next: HandoffChoice, rerender: boolean) => void;
  disabled: boolean;
};

/** The picker slot: a shortcut dropdown when there is one, or why there is none. */
const fillDirectoryPicker = (
  mount: HTMLElement,
  choice: { directory: string },
  disabled: boolean,
  onChange: (directory: string) => void,
): void => {
  mount.replaceChildren();
  const candidates = directoryCandidates({
    projects,
    tasks: taskState.list
      ? [...taskState.list.pending, ...taskState.list.claimed, ...taskState.list.running, ...taskState.list.completed]
      : [],
    current: choice.directory,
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
      normalizeDirectory(candidate.directory) === normalizeDirectory(choice.directory)
    ));
    select.value = chosen?.directory ?? '';
    select.disabled = disabled;
    select.addEventListener('change', () => {
      if (!select.value) return;
      onChange(select.value);
    });
    mount.append(select);
  }
  if (projectsState === 'error') mount.append(el('div', 'hint', t('handoff.projectsError')));
  else if (projectsState === 'ready' && projects.length === 0) mount.append(el('div', 'hint', t('handoff.projectsEmpty')));
};

const directoryField = (
  controller: ChoiceController,
  setPickerMount: (mount: HTMLElement) => void,
  onValidityChange?: () => void,
): HTMLElement => {
  const field = el('label', 'field');
  field.append(el('span', '', t('handoff.directory')));
  const input = document.createElement('input');
  input.type = 'text';
  input.value = controller.get().directory;
  input.placeholder = t('handoff.directoryPlaceholder');
  input.disabled = controller.disabled;
  input.addEventListener('input', () => {
    const current = controller.get();
    controller.set({ ...current, directory: input.value, directoryStatus: 'unknown' }, false);
    onValidityChange?.();
  });
  field.append(input);
  if (canPickDirectory) {
    const browse = button(t('handoff.browse'), 'browse', () => {
      void host.pickDirectory().then((result) => {
        // Cancel is not an error: the field keeps what the user typed.
        if (!result.path) return;
        const current = controller.get();
        controller.set({ ...current, directory: result.path, directoryStatus: 'unknown' }, true);
      }).catch(() => {});
    });
    browse.disabled = controller.disabled;
    field.append(browse);
  }
  const picker = el('div');
  setPickerMount(picker);
  fillDirectoryPicker(picker, controller.get(), controller.disabled, (directory) => {
    const current = controller.get();
    controller.set({ ...current, directory, directoryStatus: 'unknown' }, true);
  });
  field.append(picker);
  if (controller.get().directoryStatus === 'missing') field.append(el('div', 'error', t('handoff.directoryMissing')));
  return field;
};

const modelField = (controller: ChoiceController, options: GuestModelOption[] | null): HTMLElement => {
  const field = el('div', 'field model');
  field.append(el('span', '', t('handoff.model')));
  if (options && options.length > 0) {
    const select = document.createElement('select');
    const fallback = document.createElement('option');
    fallback.value = '';
    fallback.textContent = t('handoff.modelDefault');
    select.append(fallback);
    for (const option of options) {
      const item = document.createElement('option');
      item.value = option.id;
      item.textContent = `${option.providerName} — ${option.name}`;
      item.title = item.textContent;
      select.append(item);
    }
    select.value = controller.get().model ?? '';
    select.disabled = controller.disabled;
    select.addEventListener('change', () => {
      // Empty means "keep the host default": start-session must not receive ''.
      const current = controller.get();
      controller.set({
        ...current,
        model: select.value || null,
        modelStatus: select.value ? 'ok' : 'default',
      }, false);
    });
    field.append(select);
  } else {
    field.append(el('div', 'val', t('handoff.modelDefault')));
  }
  field.append(el('div', 'hint', t('handoff.modelHint')));
  return field;
};

/**
 * The project registry is live: a snapshot can land while the dialog is open,
 * and `loading` is a state, not an empty list. Rebuild only the picker so a
 * snapshot arriving mid-typing leaves the caret in the text field.
 */
const applyProjects = (state: GuestLoadState, list: GuestProject[]): void => {
  projectsState = state;
  projects = list;
  let updatedPicker = false;
  if (handoff?.detail && pickerMount?.isConnected) {
    fillDirectoryPicker(pickerMount, handoffChoice, !canCancel(handoff), (directory) => {
      handoffChoice = { ...handoffChoice, directory, directoryStatus: 'unknown' };
      render();
    });
    updatedPicker = true;
  }
  if (groupJoin?.detail && groupPickerMount?.isConnected) {
    const current = groupJoin;
    fillDirectoryPicker(groupPickerMount, current.choice, groupFieldsDisabled(current), (directory) => {
      if (!groupJoin || groupJoin.id !== current.id) return;
      groupJoin = { ...groupJoin, choice: { ...groupJoin.choice, directory, directoryStatus: 'unknown' } };
      render();
    });
    updatedPicker = true;
  }
  if (!updatedPicker) render();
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

const openHandoff = async (
  taskId: string,
  directory: string | null = null,
  workspaceId: string | null = null,
): Promise<void> => {
  if (submitting) return;
  clearTimeout(pollTimer);
  handoff = beginHandoff(taskId, workspaceId);
  handoffChoice = { directory: directory ?? '', directoryStatus: 'unknown', model: null, modelStatus: 'default' };
  modelOptions = null;
  render();
  try {
    const [payload, stored, models] = await Promise.all([
      requestJson('GET', taskShowPath(taskId, HANDOFF_MAX_CHARS, workspaceId)),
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
    const payload = await requestJson('GET', taskShowPath(current.taskId, HANDOFF_MAX_CHARS, current.workspaceId));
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

const openRetry = (task: TaskItem): void => {
  if (handoff || retryBusy) return;
  clearTimeout(pollTimer);
  retryTarget = task;
  retryDirectory = task.directory ?? '';
  retryError = null;
  render();
};

const closeRetry = (): void => {
  if (retryBusy) return;
  retryTarget = null;
  retryError = null;
  render();
  refreshWithTasks();
};

const submitRetry = async (): Promise<void> => {
  const task = retryTarget;
  if (!task || retryBusy || !retryDirectory.trim()) return;
  retryBusy = true;
  retryError = null;
  render();
  try {
    const outcome = await retryInNewDirectory({ task, directory: retryDirectory }, retryEffects);
    if (outcome.ok) {
      retryTarget = null;
      toast(t('retry.ok'), 'success');
      refreshWithTasks();
      return;
    }
    retryError = outcome.error.kind === 'directory-missing'
      ? t('handoff.directoryMissing')
      : outcome.error.kind === 'prompt-not-sent' || outcome.error.kind === 'bind-failed'
        ? outcome.error.failure.message
        : t('retry.failed');
  } catch {
    retryError = t('retry.failed');
  } finally {
    retryBusy = false;
    render();
  }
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
      workspaceId: current.workspaceId,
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
    if (outcome.error.kind === 'directory-missing') {
      handoffChoice = { ...handoffChoice, directoryStatus: 'missing' };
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
  const ok = await returnToTodo(task.taskId, task.workspaceId, handoffEffects);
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
    case 'claim-failed': {
      const text = error.code === 'daemon-unavailable'
        ? t('handoff.daemonDown')
        : error.code === 'cli-too-old'
          ? t('handoff.cliTooOld')
          : t('handoff.claimFailed');
      return `${text}${handoffDiagnostic(error.code, error.message)}`;
    }
    case 'submit-failed': return t('handoff.submitFailed');
    case 'directory-missing': return t('handoff.directoryMissing');
    case 'prompt-not-sent': return error.failure.message;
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
    if (project) {
      const projectLine = el('div', 'k', t('handoff.projectLabel'));
      projectLine.append(el('b', '', project));
      projectLine.title = project;
      summary.append(projectLine);
    }
    const workflow = view.detail.task.workflowName?.trim();
    if (workflow) {
      const workflowLine = el('div', 'k', t('handoff.workflowLabel'));
      workflowLine.append(el('span', 'v', workflow));
      // The summary is narrow; the full name stays reachable on hover.
      workflowLine.title = workflow;
      summary.append(workflowLine);
    }
    const line = [
      view.detail.task.issueNumber ? `issue #${view.detail.task.issueNumber}` : null,
      view.detail.task.nodeName,
    ].filter((part): part is string => Boolean(part));
    if (line.length > 0) summary.append(el('div', 'k', line.join(' · ')));
    if (view.detail.context) summary.append(el('div', 'c', previewText(view.detail.context)));
    if (canOpenTaskDetail && view.detail.context) {
      // The host renders it at full size; the panel has no Markdown of its own.
      const { task, context } = view.detail;
      summary.append(button(t('handoff.detailExpand'), '', () => {
        void host.openTaskDetail({
          taskId: view.taskId,
          title: taskTitle(task),
          body: context.slice(0, DETAIL_BODY_MAX),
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
    const controller: ChoiceController = {
      get: () => handoffChoice,
      set: (next, rerender) => {
        handoffChoice = next;
        if (rerender) render();
      },
      disabled: !canCancel(view),
    };
    dialog.append(directoryField(
      controller,
      (mount) => { pickerMount = mount; },
      () => { confirm.disabled = submitBlock(handoffChoice) !== null || !canCancel(view); },
    ));
    dialog.append(modelField(controller, modelOptions));
  }

  const footer = el('div', 'row end');
  if (view.error?.kind === 'show-failed') {
    footer.append(button(t('handoff.retry'), '', () => { void openHandoff(view.taskId, null, view.workspaceId); }));
  }
  const cancel = button(t('handoff.cancel'), '', closeHandoff);
  cancel.disabled = !canCancel(view);
  footer.append(cancel);
  if (view.detail) footer.append(confirm);
  dialog.append(footer);

  mask.append(dialog);
  return mask;
};

const retryDirectoryDialog = (task: TaskItem): HTMLElement => {
  const mask = el('div', 'mask');
  const dialog = el('div', 'dlg');
  dialog.append(el('h3', '', t('retry.title')));
  dialog.append(el('div', 'hint', t('retry.hint')));
  dialog.append(el('div', 'k', taskRowTitle(task)));

  const directory = el('label', 'field');
  directory.append(el('span', '', t('handoff.directory')));
  const input = document.createElement('input');
  input.type = 'text';
  input.value = retryDirectory;
  input.placeholder = t('handoff.directoryPlaceholder');
  input.disabled = retryBusy;
  input.addEventListener('input', () => {
    retryDirectory = input.value;
    retryError = null;
    confirm.disabled = !retryDirectory.trim() || retryBusy;
  });
  directory.append(input);
  if (canPickDirectory) {
    const browse = button(t('handoff.browse'), 'browse', () => {
      void host.pickDirectory().then((result) => {
        if (!result.path) return;
        retryDirectory = result.path;
        retryError = null;
        render();
      }).catch(() => {});
    });
    browse.disabled = retryBusy;
    directory.append(browse);
  }
  if (retryError) directory.append(el('div', 'error', retryError));
  dialog.append(directory);

  const footer = el('div', 'row end');
  const cancel = button(t('handoff.cancel'), '', closeRetry);
  cancel.disabled = retryBusy;
  const confirm = button(t('retry.confirm'), 'pri', () => { void submitRetry(); });
  confirm.disabled = !retryDirectory.trim() || retryBusy;
  footer.append(cancel, confirm);
  dialog.append(footer);

  mask.append(dialog);
  return mask;
};

const closeRelogin = (): void => {
  reloginConfirm = false;
  render();
  // schedule() stops while a dialog is open; refresh restarts the poll loop.
  refreshWithTasks();
};

const reloginConfirmDialog = (): HTMLElement => {
  const mask = el('div', 'mask');
  mask.setAttribute('data-role', 'relogin-confirm');
  const dialog = el('div', 'dlg');
  dialog.append(el('h3', '', t('card.reloginConfirmTitle')));
  dialog.append(el('div', 'hint', t('card.reloginConfirmBody')));

  const footer = el('div', 'row end');
  footer.append(button(t('handoff.cancel'), '', closeRelogin));
  footer.append(button(t('card.reloginConfirmOk'), 'pri', () => {
    reloginConfirm = false;
    void startSetupWithIdentity();
  }));
  dialog.append(footer);

  mask.append(dialog);
  return mask;
};

// ---- install wizard: script → setup/login → daemon, then a summary

const WIZARD_STEPS: MessageKey[] = ['installwiz.step.script', 'installwiz.step.login', 'installwiz.step.daemon'];

/** Which drawn step a service phase belongs to; unknown phases read as the setup step. */
const stepOfPhase = (phase: string): number => (
  phase === 'script' ? 0 : phase === 'daemon' || phase === 'done' ? 2 : 1
);

const installFailureCopy = (view: JobView): string => {
  const last = view.tail[view.tail.length - 1] ?? view.errorMessage ?? '';
  switch (view.errorCode) {
    case 'installer-script-failed': return t('installwiz.fail.script', { detail: last });
    case 'binary-not-runnable': return t('installwiz.fail.binary');
    case 'setup-failed': return t('installwiz.fail.setup');
    case 'login-timeout': return t('installwiz.fail.timeout');
    case 'daemon-not-running': return t('installwiz.fail.daemon');
    case 'release-check-failed': return t('installwiz.fail.channel');
    // A spawn that failed outside the script's control still carries the reason.
    case 'install-failed': return view.errorMessage ?? errorCopy(view.errorCode);
    // The service's own message is already written for a person.
    case null: return view.errorMessage ?? t('err.unknown');
    default: return errorCopy(view.errorCode);
  }
};

const wizardLogin = (view: StatusView | null): HTMLElement => {
  const wrap = el('div', 'wiz-login');
  const hint = job?.phase === 'workspace'
    ? t('installwiz.workspace.hint')
    : job?.kind === 'setup' && setupByHandoff
      ? t('installwiz.login.handoffHint')
      : t('installwiz.login.hint');
  wrap.append(el('div', 'hint', hint));
  if (view?.desktopSession === false) wrap.append(el('div', 'hint', t('installwiz.remote')));
  const url = job?.loginUrl;
  if (url) {
    wrap.append(button(t('installwiz.login.reopen'), 'link', () => {
      void host.openUrl(url).catch(() => { toast(t('tasks.openFailed'), 'error'); });
    }));
    wrap.append(el('div', 'hint', t('installwiz.login.expiry')));
  }
  return wrap;
};

const wizardSteps = (view: StatusView | null): HTMLElement => {
  const steps = el('div', 'steps wiz-steps');
  const running = job?.state === 'running';
  const finished = job?.state === 'done';
  const failed = job !== null && !running && !finished;
  const current = job ? stepOfPhase(job.phase) : 0;
  WIZARD_STEPS.forEach((key, index) => {
    const state = finished || index < current
      ? 'ok'
      : failed && index === current ? 'err' : index === current ? 'on' : '';
    const row = el('div', `wiz-step${state ? ` ${state}` : ''}`);
    row.append(el('span', 'ic', state === 'ok' ? '✓' : state === 'err' ? '✗' : state === 'on' ? '◐' : '○'));
    row.append(el('span', '', t(key)));
    steps.append(row);
    if (index !== current) return;
    if (running && job?.marker) {
      const marker = el('div', 'mk', job.marker);
      marker.title = job.marker;
      steps.append(marker);
    }
    // The login link stays reachable after a timeout: the browser may still be open.
    if (index === 1 && (running || job?.errorCode === 'login-timeout')) steps.append(wizardLogin(view));
  });
  return steps;
};

const wizardDone = (view: StatusView | null): HTMLElement => {
  const summary = el('div', 'sum');
  const parts: string[] = [];
  const version = view?.binary?.installedVersion ?? view?.running.version;
  if (version) parts.push(versionLabel(version));
  if (job?.account) parts.push(job.account);
  if (view?.running.running) parts.push(t('installwiz.done.running'));
  if (view?.autostart.state === 'enabled') parts.push(t('installwiz.done.autostart'));
  else if (view?.autostart.state === 'disabled') parts.push(t('installwiz.done.autostartOff'));
  summary.append(el('div', 'h', parts.join(' · ')));
  // The daemon kept its old configuration on purpose; nothing is broken, but the
  // new login is not live yet.
  if (job?.note === 'daemon-busy') summary.append(el('div', 'k', t('installwiz.busy')));
  else if (job?.note === 'autostart-failed') summary.append(el('div', 'k', t('installwiz.autostartFailed')));
  summary.append(el('div', 'hint', t('installwiz.done.autoClose')));
  return summary;
};

const wizardFailure = (view: JobView): HTMLElement => {
  const wrap = el('div', 'wiz-fail');
  if (view.state === 'cancelled') {
    wrap.append(el('div', 'hint', t('installwiz.cancelled')));
    return wrap;
  }
  wrap.append(el('div', 'error', installFailureCopy(view)));
  if (view.tail.length > 0) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = t('installwiz.outputs');
    const pre = document.createElement('pre');
    // Text only: the script prints colour escapes and URLs, not markup.
    pre.textContent = view.tail.slice(-12).join('\n');
    details.append(summary, pre);
    wrap.append(details);
  }
  return wrap;
};

const cancelJob = async (): Promise<void> => {
  const id = job?.id;
  if (!id) return;
  try {
    const payload = await requestJson('POST', `/job/${id}/cancel`);
    if (payload.ok !== true) toast(errorCopy(jsonText(payload.code)), 'error');
  } catch {
    toast(t('toast.serviceDown'), 'error');
  }
  // Settle the screen on what the service says, not on what was asked for.
  clearTimeout(jobTimer);
  jobTimer = 0;
  startJobPolling(id);
};

const closeWizard = (): void => {
  clearWizardAutoClose();
  wizardOpen = false;
  setupByHandoff = false;
  cancelArmed = false;
  if (job?.state !== 'running') job = null;
  wizardNode?.remove();
  wizardNode = null;
  void refresh();
};

const openWizard = (): void => {
  clearWizardAutoClose();
  cancelArmed = false;
  wizardOpen = true;
  // The status poll would rebuild the tree under the dialog.
  clearTimeout(pollTimer);
  renderWizard();
};

const renderWizard = (): void => {
  const mask = el('div', 'mask');
  mask.setAttribute('data-role', 'install-wizard');
  const dialog = el('div', 'dlg wiz');
  dialog.append(el('h3', '', t('installwiz.title')));
  const view = status;
  const failed = job !== null && job.state !== 'running' && job.state !== 'done';
  dialog.append(wizardSteps(view));
  if (syncing) dialog.append(el('div', 'hint', t('identity.syncing')));
  if (job?.state === 'done') dialog.append(wizardDone(view));
  if (job && failed) dialog.append(wizardFailure(job));

  const footer = el('div', 'row end');
  if (job && failed) {
    const phase = job.phase;
    const retry = button(t('installwiz.retry'), '', () => {
      // The script stage may have left a half-installed binary, so /install would
      // turn into an upgrade; /reinstall runs the script again regardless.
      void (phase === 'script' ? startJob({ path: '/reinstall', kind: 'install' }) : startSetupWithIdentity());
    });
    retry.disabled = acting;
    footer.append(retry);
  }
  // The daemon step has no child to kill: a cancel there would be a lie.
  if (job?.state === 'running' && job.phase !== 'daemon') {
    if (!job.account) {
      footer.append(button(t('installwiz.cancel'), 'danger', () => { void cancelJob(); }));
    } else if (!cancelArmed) {
      footer.append(button(t('installwiz.cancel'), 'link', () => { cancelArmed = true; renderWizard(); }));
    } else {
      footer.append(el('span', 'hint', t('installwiz.cancelLogin')));
      footer.append(button(t('installwiz.cancelConfirm'), 'confirm', () => { void cancelJob(); }));
    }
  }
  footer.append(button(t('installwiz.close'), '', closeWizard));
  dialog.append(footer);

  mask.append(dialog);
  if (wizardNode) wizardNode.replaceWith(mask);
  else root.append(mask);
  wizardNode = mask;
};

const groupFieldsDisabled = (view: GroupJoinState): boolean => view.phase === 'submitting' || view.retry !== null;

const groupJoinEffects: GroupJoinEffects = {
  directoryUsable,
  create: async (request) => {
    try {
      return await host.startSession(request);
    } catch {
      return { sessionId: null, sent: 'skipped', directory: request.directory ?? '', failure: 'session-create-failed' };
    }
  },
  bind: async (input) => {
    try {
      const body: JsonRow = {
        memberId: input.memberId,
        sessionId: input.sessionId,
        directory: input.directory,
        promptDispatched: input.promptDispatched,
        rebind: input.rebind,
        workspaceId: input.workspaceId,
      };
      const payload = await postJson('/group/bind', body);
      return { ok: payload.ok !== false, code: jsonText(payload.code), message: jsonText(payload.message) };
    } catch (err) {
      return { ok: false, code: null, message: err instanceof Error ? err.message : String(err) };
    }
  },
};

const openGroupJoinDialog = (target: GroupJoinTarget): void => {
  if (groupJoin?.phase === 'submitting') return;
  clearTimeout(pollTimer);
  groupJoinSeq += 1;
  const id = groupJoinSeq;
  groupJoin = {
    id,
    target,
    phase: 'loading',
    detail: null,
    choice: { directory: target.directory, directoryStatus: 'unknown', model: null, modelStatus: 'default' },
    modelOptions: null,
    error: null,
    retry: null,
  };
  groupPickerMount = null;
  render();
  void (async () => {
    const [reply, models] = await Promise.all([
      requestJson('POST', '/group/invite', { memberId: target.memberId, workspaceId: target.workspaceId })
        .catch((): JsonRow => ({})),
      readModelOptions(),
    ]);
    if (!groupJoin || groupJoin.id !== id) return;
    const outcome = normalizeGroupInviteDetail(reply);
    if (outcome.kind !== 'ok') {
      groupJoin = {
        ...groupJoin,
        phase: 'failed',
        error: `${t('group.loadFailed')}${handoffDiagnostic(outcome.code, outcome.message)}`,
      };
      render();
      return;
    }
    groupJoin = { ...groupJoin, phase: 'shown', detail: outcome.detail, modelOptions: models };
    render();
  })().catch(() => {
    if (groupJoin?.id === id) {
      groupJoin = { ...groupJoin, phase: 'failed', error: t('group.loadFailed') };
      render();
    }
  });
};

const closeGroupJoin = (): void => {
  if (groupJoin?.phase === 'submitting') return;
  groupJoin = null;
  groupPickerMount = null;
  render();
  // schedule() stops while a dialog is open; refresh restarts the poll loop.
  refreshWithTasks();
};

const submitGroupJoin = async (): Promise<void> => {
  const current = groupJoin;
  if (!current || current.phase !== 'shown' || !current.detail || current.retry) return;
  if (submitBlock(current.choice) !== null) return;
  groupJoin = { ...current, phase: 'submitting', error: null };
  render();
  try {
    const outcome = await runGroupJoin({
      detail: current.detail,
      choice: current.choice,
      rebind: current.target.rebind,
    }, groupJoinEffects);
    if (!groupJoin || groupJoin.id !== current.id) return;
    if (outcome.ok) {
      groupJoin = null;
      groupPickerMount = null;
      toast(t('group.done'), 'success');
      refreshWithTasks();
      // The join is bound, so the panel can hand the user over: this closes
      // the panel, hence it runs after the state updates.
      void host.openSession(outcome.sessionId).catch(() => {});
      return;
    }
    const error = outcome.error;
    if (error.kind === 'bind-failed') {
      groupJoin = {
        ...groupJoin,
        phase: 'shown',
        error: `${t('handoff.failureBind')}${handoffDiagnostic(error.code, error.message)}`,
        retry: { sessionId: error.sessionId, directory: error.directory, rebind: current.target.rebind },
      };
    } else if (error.kind === 'prompt-not-sent') {
      groupJoin = { ...groupJoin, phase: 'failed', error: t('handoff.promptNotSent'), retry: null };
    } else if (error.kind === 'create-failed') {
      groupJoin = {
        ...groupJoin,
        phase: 'failed',
        error: error.failure === 'model-not-applied' ? t('handoff.failureModel') : t('handoff.failureCreate'),
        retry: null,
      };
    } else if (error.kind === 'directory-missing') {
      groupJoin = {
        ...groupJoin,
        phase: 'shown',
        error: null,
        choice: { ...groupJoin.choice, directoryStatus: 'missing' },
        retry: null,
      };
    } else {
      groupJoin = { ...groupJoin, phase: 'failed', error: t('group.invalidInvite'), retry: null };
    }
  } catch {
    if (groupJoin?.id === current.id) {
      groupJoin = { ...groupJoin, phase: 'shown', error: t('handoff.submitFailed'), retry: null };
    }
  } finally {
    render();
  }
};

const retryGroupBindCurrent = async (): Promise<void> => {
  const current = groupJoin;
  if (!current || current.phase !== 'shown' || !current.retry) return;
  const retryInfo = current.retry;
  groupJoin = { ...current, phase: 'submitting', error: null };
  render();
  try {
    const result = await retryGroupBind({
      memberId: current.target.memberId,
      sessionId: retryInfo.sessionId,
      directory: retryInfo.directory,
      workspaceId: current.target.workspaceId,
      rebind: retryInfo.rebind,
      allowRebindOnConflict: true,
    }, groupJoinEffects);
    if (!groupJoin || groupJoin.id !== current.id) return;
    if (result.ok) {
      groupJoin = null;
      groupPickerMount = null;
      toast(t('group.done'), 'success');
      refreshWithTasks();
      // The join is bound, so the panel can hand the user over: this closes
      // the panel, hence it runs after the state updates.
      void host.openSession(retryInfo.sessionId).catch(() => {});
      return;
    }
    groupJoin = {
      ...groupJoin,
      phase: 'shown',
      error: `${t('handoff.failureBind')}${handoffDiagnostic(result.code, result.message)}`,
    };
  } catch {
    if (groupJoin?.id === current.id) {
      groupJoin = { ...groupJoin, phase: 'shown', error: t('handoff.submitFailed') };
    }
  } finally {
    render();
  }
};

const openGroupBindingSession = async (binding: GroupBinding): Promise<void> => {
  try {
    await host.openSession(binding.sessionId);
  } catch (error) {
    const code = error instanceof HostRequestError ? error.code : null;
    if (code !== 'HOST_UNAVAILABLE') {
      console.warn('openSession failed', error);
      toast(t(code === 'NO_SESSION' || code === 'NOT_FOUND' ? 'tasks.openSessionNotFound' : 'tasks.openSessionFailed'), 'error');
    }
  }
};

const groupSectionsView = (): HTMLElement | null => {
  const invitesVisible = !groupLists.invitesDisabled && groupLists.invites.length > 0;
  const bindingsVisible = !groupLists.bindingsDisabled && groupLists.bindings.length > 0;
  if (!invitesVisible && !bindingsVisible) return null;
  const wrap = el('div', 'pgroups');

  if (invitesVisible) {
    const section = el('div', 'rgroup');
    section.dataset.role = 'group-invites';
    const head = el('div', 'sh');
    head.append(el('span', 'sdot'), el('b', '', t('group.invitesTitle')), el('span', 'n', String(groupLists.invites.length)), el('span', 'rule'));
    section.append(head);
    for (const invite of groupLists.invites) {
      const row = el('div', 'it');
      row.dataset.role = 'group-invite';
      const title = el('div', 't');
      title.append(el('b', '', `${invite.memberName} · ${invite.groupName}`));
      const workspaceName = invite.workspaceName.trim();
      if (workspaceName) {
        const tags = el('div', 'tags');
        tags.append(el('span', 'tag', workspaceName));
        title.append(tags);
      }
      row.append(title);
      const meta = [invite.duty, invite.deviceName].filter((part) => Boolean(part));
      if (meta.length > 0) row.append(el('div', 'm', meta.join(' · ')));
      const acts = el('div', 'acts');
      acts.append(button(t('group.join'), 'pri', () => {
        openGroupJoinDialog({
          memberId: invite.memberId,
          workspaceId: invite.workspaceId,
          rebind: false,
          title: `${invite.memberName} · ${invite.groupName}`,
          directory: '',
        });
      }));
      row.append(acts);
      section.append(row);
    }
    wrap.append(section);
  }

  if (bindingsVisible) {
    const cards = groupBindings(groupLists.bindings);
    const section = el('div', 'rgroup');
    section.dataset.role = 'group-bindings';
    const head = el('div', 'sh');
    head.append(el('span', 'sdot'), el('b', '', t('group.bindingsTitle')), el('span', 'n', String(cards.length)), el('span', 'rule'));
    section.append(head);
    for (const card of cards) {
      const cardEl = el('div', 'it');
      cardEl.dataset.role = 'group-binding-card';
      cardEl.dataset.groupId = card.groupId;
      const groupLabel = card.groupName || groupBindingTitle(card.bindings[0]!);
      const title = el('div', 't');
      const titleText = el('b', '', groupLabel);
      titleText.title = groupLabel;
      title.append(titleText);
      cardEl.append(title);
      card.bindings.forEach((binding, index) => {
        if (index > 0) cardEl.append(el('div', 'gsep'));
        const row = el('div', 'grole');
        row.dataset.role = 'group-binding';
        const roleLabel = bindingRoleLabel(binding);
        const name = el('span', 'gnm', roleLabel);
        name.title = roleLabel;
        const acts = el('div', 'acts');
        acts.append(button(t('group.openSession'), '', () => { void openGroupBindingSession(binding); }));
        acts.append(button(t('group.rejoin'), 'link', () => {
          openGroupJoinDialog({
            memberId: binding.memberId,
            workspaceId: binding.workspaceId,
            rebind: true,
            title: groupBindingTitle(binding),
            directory: binding.directory.trim(),
          });
        }));
        row.append(name, acts);
        cardEl.append(row);
      });
      section.append(cardEl);
    }
    wrap.append(section);
  }

  return wrap;
};

const runWorkspaceInviteAction = async (kind: 'accept' | 'decline', invite: PanelWorkspaceInvite): Promise<void> => {
  if (wsInviteBusyId !== null) return;
  wsInviteBusyId = invite.id;
  render();
  let reply: JsonRow;
  try {
    reply = await requestJson(
      'POST',
      kind === 'accept' ? '/workspace/invites/accept' : '/workspace/invites/decline',
      { invitationId: invite.id },
    );
  } catch {
    reply = { ok: false, code: 'service-unavailable' };
  } finally {
    wsInviteBusyId = null;
  }
  const code = jsonText(reply.code) ?? '';
  if (reply.ok === true) {
    removeWorkspaceInvite(invite.id);
    if (kind === 'accept') {
      const name = jsonText(jsonRow(reply.payload)?.workspaceName) || invite.workspaceName;
      toast(t('wsinvite.toast.accepted', { name }), 'success');
      refreshWithTasks();
    } else {
      toast(t('wsinvite.toast.declined'), 'info');
      void loadTasks();
    }
    return;
  }
  if (code === 'already_member') {
    removeWorkspaceInvite(invite.id);
    toast(t('wsinvite.toast.alreadyMember'), 'success');
    refreshWithTasks();
    return;
  }
  if (code === 'expired' || code === 'invitation_not_pending' || code === 'not-found') {
    removeWorkspaceInvite(invite.id);
    toast(t('wsinvite.toast.gone'), 'info');
    return;
  }
  if (code === 'cli-too-old') {
    wsInvitesEpoch += 1;
    workspaceInvitesState = { items: [], disabled: true };
    render();
    return;
  }
  render();
  const message = jsonText(reply.message)?.trim() ?? '';
  if ((code === 'no_seats' || code === 'forbidden') && message) {
    toast(message.slice(0, 200), 'error');
  } else {
    toast(t('toast.withDetail', {
      message: t('wsinvite.toast.failed'),
      detail: (message || code).slice(0, 160),
    }), 'error');
  }
};

const workspaceInvitesView = (): HTMLElement | null => {
  if (workspaceInvitesState.disabled || workspaceInvitesState.items.length === 0) return null;
  const section = el('section', 'rgroup');
  section.dataset.role = 'workspace-invites';
  section.append(sectionHead(t('wsinvite.title'), workspaceInvitesState.items.length, false));
  const now = Date.now();
  for (const invite of workspaceInvitesState.items) {
    const row = el('div', 'it');
    row.dataset.role = 'workspace-invite';
    const title = el('div', 't');
    const spaceName = invite.workspaceName || invite.workspaceId;
    const nameEl = el('b', '', spaceName);
    nameEl.title = spaceName;
    title.append(nameEl);
    const roleLabel = workspaceInviteRoleLabel(invite.role, t);
    if (roleLabel) {
      const tags = el('div', 'tags');
      tags.append(el('span', 'tag wsinv-role', roleLabel));
      title.append(tags);
    }
    row.append(title);
    const inviterName = invite.inviterName.trim();
    const inviterEmail = invite.inviterEmail.trim();
    const inviterLabel = inviterName || inviterEmail;
    const metaParts: string[] = [];
    if (inviterLabel) metaParts.push(t('wsinvite.metaInviter', { inviter: inviterLabel }));
    const expiry = workspaceInviteExpiry(invite.expiresAt, now);
    if (expiry) metaParts.push(t(expiry.key, expiry.params));
    if (metaParts.length > 0) {
      const metaText = metaParts.join(' · ');
      const meta = el('div', 'wsinv-meta', metaText);
      meta.title = inviterName && inviterEmail && inviterName !== inviterEmail
        ? `${inviterName}（${inviterEmail}）`
        : metaText;
      row.append(meta);
    }
    const acts = el('div', 'acts');
    const accept = button(t('wsinvite.accept'), 'pri', () => { void runWorkspaceInviteAction('accept', invite); });
    accept.disabled = wsInviteBusyId !== null;
    accept.dataset.focus = `wsinvite-accept:${invite.id}`;
    const decline = button(t('wsinvite.decline'), '', () => { void runWorkspaceInviteAction('decline', invite); });
    decline.disabled = wsInviteBusyId !== null;
    decline.dataset.focus = `wsinvite-decline:${invite.id}`;
    acts.append(accept, decline);
    row.append(acts);
    section.append(row);
  }
  return section;
};

const groupJoinDialog = (view: GroupJoinState): HTMLElement => {
  const mask = el('div', 'mask');
  mask.setAttribute('data-role', 'group-join');
  const dialog = el('div', 'dlg');
  dialog.append(el('h3', '', t(view.target.rebind ? 'group.rejoinTitle' : 'group.joinTitle')));

  const summary = el('div', 'sum');
  if (view.detail) {
    summary.append(el('div', 'k', `${view.detail.memberName} · ${view.detail.groupName}`));
    const meta = [view.detail.duty, view.detail.deviceName].filter((part) => Boolean(part));
    if (meta.length > 0) summary.append(el('div', 'm', meta.join(' · ')));
  } else {
    summary.append(el('div', 'k', view.target.title));
  }
  dialog.append(summary);
  if (view.error) dialog.append(el('div', 'error', view.error));
  if (view.phase === 'loading') dialog.append(el('div', 'hint', t('group.loading')));

  const busy = view.phase === 'submitting';
  const retrying = view.retry !== null;
  const primary = retrying
    ? button(t('group.retryBind'), 'pri', () => { void retryGroupBindCurrent(); })
    : button(t('group.confirm'), 'pri', () => { void submitGroupJoin(); });
  primary.disabled = busy || (!retrying && submitBlock(view.choice) !== null);

  if (view.detail) {
    const controller: ChoiceController = {
      get: () => (groupJoin?.id === view.id ? groupJoin.choice : view.choice),
      set: (next, rerender) => {
        if (!groupJoin || groupJoin.id !== view.id) return;
        groupJoin = { ...groupJoin, choice: next };
        if (rerender) render();
      },
      disabled: groupFieldsDisabled(view),
    };
    dialog.append(directoryField(
      controller,
      (mount) => { groupPickerMount = mount; },
      () => {
        if (busy || retrying) return;
        primary.disabled = submitBlock(controller.get()) !== null || busy;
      },
    ));
    dialog.append(modelField(controller, view.modelOptions));
  }

  const footer = el('div', 'row end');
  const cancel = button(t('handoff.cancel'), '', closeGroupJoin);
  cancel.disabled = busy;
  footer.append(cancel);
  if (view.detail) footer.append(primary);
  dialog.append(footer);

  mask.append(dialog);
  return mask;
};

const openSessionTask = async (task: TaskItem, sessionId: string): Promise<void> => {
  openingTasks.add(task.taskId);
  render();
  try {
    await host.openSession(sessionId);
  } catch (error) {
    const code = error instanceof HostRequestError ? error.code : null;
    // Opening another directory disposes this frame; the host still opened the session.
    if (code !== 'HOST_UNAVAILABLE') {
      console.warn('openSession failed', error);
      toast(t(code === 'NO_SESSION' || code === 'NOT_FOUND' ? 'tasks.openSessionNotFound' : 'tasks.openSessionFailed'), 'error');
    }
  } finally {
    openingTasks.delete(task.taskId);
    render();
  }
};

const taskHandlers = {
  'open-session': (task: TaskItem, sessionId: string | null) => {
    if (!sessionId || openingTasks.has(task.taskId)) return;
    void openSessionTask(task, sessionId);
  },
  take: (task: TaskItem) => { void openHandoff(task.taskId, null, task.workspaceId); },
  'retry-handoff': (task: TaskItem) => { void openHandoff(task.taskId, null, task.workspaceId); },
  'retry-confirm': (task: TaskItem, sessionId: string | null) => { void retryConfirm(task, sessionId); },
  'return-todo': (task: TaskItem) => { void returnTask(task); },
  'retry-directory': (task: TaskItem) => { openRetry(task); },
} satisfies TaskHandlers;

const render = (): void => {
  installStyles();
  // The wizard owns the screen: only its dialog is repainted.
  if (wizardOpen) {
    renderWizard();
    return;
  }
  // While the region is open nothing repaints: polling is paused, but
  // refresh()'s finally, runAction(), the check and the stop timer all call
  // this directly. Switches update the three pieces of feedback in place.
  if (settingsOpen && root.querySelector('.settings')) return;
  // The whole tree is rebuilt on every poll; keep the reader where they were.
  const focused = document.activeElement instanceof HTMLElement
    ? document.activeElement.dataset.focus ?? null
    : null;
  const scrolled = root.querySelector<HTMLElement>('.panel')?.scrollTop ?? 0;
  root.replaceChildren();
  const panel = el('div', 'panel');

  if (loading || starting) {
    panel.append(coldStartCard());
  } else if (status) {
    panel.append(serviceCard(status));
    const problem = tasksProblem();
    if (problem) panel.append(el('div', 'error', problem));
    const wsInvites = workspaceInvitesView();
    if (wsInvites) panel.append(wsInvites);
    if (taskState.list) panel.append(tasksView(taskState.list, failuresById, preparingTasks, pendingDirectories, taskHandlers, activities));
    const groups = groupSectionsView();
    if (groups) panel.append(groups);
    if (confirmingStop) panel.append(el('div', 'hint', t('card.stopWarning')));
  }

  panel.append(el('p', 'foot', t('footer')));
  root.append(panel);
  panel.scrollTop = scrolled;
  if (handoff) panel.append(handoffDialog(handoff));
  if (retryTarget) panel.append(retryDirectoryDialog(retryTarget));
  if (groupJoin) panel.append(groupJoinDialog(groupJoin));
  if (reloginConfirm) panel.append(reloginConfirmDialog());
  if (focused) root.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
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
  void openHandoff(intent.taskId, intent.directory, intent.workspaceId ?? null);
});
host.onReady((context: HostReadyContext) => {
  canPickDirectory = context.features?.nativeDirectoryPicker === true;
  canPickModels = context.features?.modelPicker === true;
  canOpenTaskDetail = context.features?.taskDetail === true;
  canWatchSessionActivity = context.features?.sessionActivities === true;
  if (!canWatchSessionActivity) stopSessionActivities();
  applyHostReady(context, document.documentElement);
  const languageChanged = setPanelLocale(context.locale);
  document.documentElement.lang = panelLocale();
  document.title = t('title');
  if (readySeen) {
    // A repeated ready with the same language must not rebuild the DOM; the
    // panel polls by itself and a rebuild would only flicker.
    if (taskState.list) syncSessionActivities(taskState.list);
    if (languageChanged) render();
    return;
  }
  readySeen = true;
  subscribeProjects();
  void loadAutoUpdate();
  void refresh();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearTimeout(pollTimer);
    clearTimeout(tasksTimer);
    // A hidden panel must not keep polling the job either.
    clearTimeout(jobTimer);
    jobTimer = 0;
    stopTaskEvents();
    stopSessionActivities();
    return;
  }
  lastTasks = 0;
  if (!screenOwned()) {
    if (taskState.list) syncSessionActivities(taskState.list);
    void refresh();
  }
  startTaskEvents();
  // The job may have finished while hidden, and refresh alone would leave a
  // stale "running" job card; one poll settles it.
  if (job?.state === 'running' && pollingJobId) startJobPolling(pollingJobId);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (wizardOpen) { closeWizard(); return; }
  if (reloginConfirm) { closeRelogin(); return; }
  if (handoff) { closeHandoff(); return; }
  if (retryTarget) closeRetry();
  if (groupJoin) { closeGroupJoin(); return; }
  if (settingsOpen) collapseSettings(true);
});

document.addEventListener('click', (event) => {
  if (!confirmingStop) return;
  // SAFETY: click targets in this panel are elements; null covers detached nodes.
  const target = event.target as HTMLElement | null;
  if (target?.closest('[data-role="stop"]')) return;
  clearTimeout(confirmTimer);
  confirmingStop = false;
  render();
});

window.addEventListener('pagehide', () => {
  clearTimeout(pollTimer);
  clearTimeout(tasksTimer);
  clearTimeout(confirmTimer);
  clearTimeout(jobTimer);
  clearWizardAutoClose();
  stopTaskEvents();
  stopSessionActivities();
  host.dispose();
});

render();
