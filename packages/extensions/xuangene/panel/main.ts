import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady, mountSpinner } from '@openchamber/sdk/ui';

import { jsonRow, jsonText, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import {
  archMismatch, kindOf, normalizeCheck, normalizeJob, normalizeStatus, versionMismatch,
  type JobView, type PanelKind, type StatusView, type UpdateView,
} from './model.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('缺少根节点');

const POLL_MS = 30_000;
const FAST_MS = 2_000;
const JOB_POLL_MS = 1_500;
const STOP_CONFIRM_MS = 4_000;
const CHECK_TTL_MS = 30 * 60_000;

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

type KindMeta = { label: string; tone: string };

const KINDS = {
  running: { label: '运行中', tone: 'ok' },
  stopped: { label: '已停止', tone: 'off' },
  'not-installed': { label: '未安装', tone: 'off' },
  unresponsive: { label: '无响应', tone: 'err' },
  error: { label: '出错', tone: 'err' },
} satisfies Record<PanelKind, KindMeta>;

const PHASES = new Map<string, string>([
  ['download', '正在下载'],
  ['verify', '正在校验'],
  ['extract', '正在解压'],
  ['place', '正在替换'],
  ['start', '正在启动'],
]);

/** Copy for the codes we explain; null means "the service message is all we have". */
const knownCopy = (code: string | null, phase: 'install' | 'update' = 'update'): string | null => {
  if (code === 'cli-not-installed') return '未检测到璇玑 CLI。';
  if (code === 'release-unavailable') return '发布渠道尚未配置，无法自动升级，请手动安装。';
  if (code === 'binary-not-runnable') return '检测到璇玑 CLI，但它无法运行（可能被系统策略拦截）。';
  if (code === 'daemon-timeout') return '璇玑 daemon 无响应：3 秒内没有返回状态。';
  if (code === 'daemon-error') return '璇玑 daemon 命令执行失败。';
  if (code === 'daemon-probe-failed') return '璇玑 daemon 状态探测失败：CLI 能运行，但读不到 daemon 状态。';
  if (code === 'daemon-restart-failed') return '已安装，但没能启动 daemon。可手动执行 xuangene daemon start。';
  if (code === 'version-mismatch') return '发布清单与实际产物版本不一致，已回滚到原版本。';
  if (code === 'log-unavailable') return '没有找到 daemon 日志。';
  if (code === 'package-managed') return '这个 xuangene 由系统包管理器维护，扩展不能覆盖它。';
  if (code === 'checksums-incomplete') return '发布元数据缺少校验和，扩展拒绝安装。';
  if (code === 'checksum-mismatch') return '下载内容与校验和不一致，已放弃，原版本未改动。';
  if (code === 'binary-locked') return '文件被占用，替换失败。请先停止 daemon。';
  if (code === 'busy') return '另一个安装作业还在运行，请等它结束。';
  if (code === 'unsupported-platform') return '发布渠道里没有本平台的产物。';
  if (code === 'download-failed') return '下载失败：网络或代理不可用。';
  if (code === 'insecure-source') return '发布源不是 https（回环地址除外），扩展拒绝下载。';
  if (code === 'unknown-source') return '检测到 xuangene，但无法判断安装来源，扩展不会覆盖它。';
  if (code === 'release-check-failed') {
    return phase === 'install'
      ? '发布渠道暂不可用，请稍后重试或手动安装。'
      : '检查更新失败：发布渠道不可达，或 CLI 不支持该命令。';
  }
  if (code === 'cli-too-old') return '当前 CLI 版本过旧，请手动升级。';
  if (code === 'non-release-build') return '当前 CLI 是非发布构建（dev），扩展不会自动覆盖，请手动安装发布版。';
  if (code === 'job-interrupted') return '安装被中断，请重试。';
  return null;
};

const errorCopy = (code: string | null, phase: 'install' | 'update' = 'update'): string => (
  knownCopy(code, phase) ?? (code ? `璇玑返回错误：${code}` : '璇玑状态未知。')
);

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
let logsText: string | null = null;
let logsChecked = false;
let showLogs = false;

const toast = (message: string, kind: 'info' | 'success' | 'error' = 'info'): void => {
  void host.toast({ kind, message }).catch(() => {});
};

const requestJson = async (method: 'GET' | 'POST', path: string): Promise<JsonRow> => {
  const result = await host.serviceRequest({ method, path });
  const parsed: JsonValue | null = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

const schedule = (): void => {
  clearTimeout(pollTimer);
  if (document.visibilityState === 'hidden') return;
  const fast = acting || job !== null || status?.running.state === 'starting';
  pollTimer = window.setTimeout(() => { void refresh(); }, fast ? FAST_MS : POLL_MS);
};

const refresh = async (): Promise<void> => {
  if (inflight) return;
  inflight = true;
  try {
    let result;
    try {
      // Layer 1: transport. The service is spawned on demand and may not be up yet.
      result = await host.serviceRequest({ method: 'GET', path: '/status' });
    } catch {
      // One retry only, and only for the cold start window.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      result = await host.serviceRequest({ method: 'GET', path: '/status' });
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
      if (show) toast('没有找到 daemon 日志', 'error');
    } else {
      logsText = result.body ?? '';
      showLogs = show;
    }
  } catch {
    logsChecked = true;
    logsText = null;
    showLogs = false;
    if (show) toast('没有找到 daemon 日志', 'error');
  }
  render();
};

const startJobPolling = (jobId: string): void => {
  if (job && job.state === 'running' && jobTimer) return;
  clearTimeout(jobTimer);
  const poll = async (): Promise<void> => {
    try {
      job = normalizeJob(await requestJson('GET', `/job/${jobId}`));
    } catch {
      job = { state: 'failed', phase: 'download', bytes: 0, total: null, errorCode: 'job-interrupted', errorMessage: '安装被中断，请重试' };
    }
    render();
    if (job.state === 'running') {
      jobTimer = window.setTimeout(() => { void poll(); }, JOB_POLL_MS);
      return;
    }
    const done = job.state === 'done';
    const phase: 'install' | 'update' = status?.binary ? 'update' : 'install';
    // Known codes get our Chinese copy; anything else falls back to the service's
    // own message, which is more useful than a bare code.
    const reason = knownCopy(job.errorCode, phase) ?? job.errorMessage ?? errorCopy(job.errorCode, phase);
    toast(done ? '安装完成' : `安装失败：${reason}`, done ? 'success' : 'error');
    if (done) void checkUpdate();
    await refresh();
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
    } else {
      const code = jsonText(payload.code);
      const detail = jsonText(payload.detail);
      if (code === 'daemon-timeout') toast(errorCopy('daemon-timeout'), 'error');
      else if (detail) toast(`${failText}：${detail}`, 'error');
      else if (code) toast(`${failText}，请查看 xuangene 日志`, 'error');
      else toast(failText, 'error');
    }
  } catch {
    toast('本地服务不可用，请稍后重试', 'error');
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
      job = { state: 'running', phase: 'download', bytes: 0, total: null, errorCode: null, errorMessage: null };
      startJobPolling(jobId);
    } else {
      toast(errorCopy(jsonText(payload.code)), 'error');
    }
  } catch {
    toast('本地服务不可用，请稍后重试', 'error');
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
  const stop = button(confirmingStop ? '确认停止？' : '停止', confirmingStop ? 'confirm' : 'danger', () => {
    if (!confirmingStop) {
      confirmingStop = true;
      clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => { confirmingStop = false; render(); }, STOP_CONFIRM_MS);
      render();
      return;
    }
    confirmingStop = false;
    void runAction('/daemon/stop', '已停止', '停止失败');
  });
  stop.dataset.role = 'stop';
  stop.disabled = busy;
  return stop;
};

const statusCard = (view: StatusView): HTMLElement => {
  const kind = kindOf(view);
  const card = el('div', 'card');
  const row = el('div', 'row');
  row.append(el('span', `dot ${KINDS[kind].tone}`), el('strong', 'st', KINDS[kind].label));

  if (kind === 'running') {
    const started = clockText(view.running.startedAt);
    if (started) {
      const aside = el('span', 'aside', started);
      aside.append(el('span', 'extra', ' 启动 · 已连接'));
      row.append(aside);
    }
  } else if (view.binary?.installedVersion) {
    row.append(el('span', 'aside', versionLabel(view.binary.installedVersion)));
  }
  card.append(row);

  if (kind === 'not-installed') {
    card.append(el('div', 'meta', '这台电脑上没有璇玑 CLI'));
    if (!view.installAvailable) {
      card.append(el('div', 'hint', view.probing
        ? '正在检查发布渠道…'
        : '自动安装暂不可用（发布渠道未响应）。请按璇玑官方文档手动安装 CLI，装好后回到本面板；渠道恢复后这里会自动出现安装按钮。'));
    }
    if (view.lastError) card.append(el('div', 'error', errorCopy(view.lastError.code, 'install')));
    const acts = el('div', 'acts');
    const install = button('一键安装', 'pri', () => { void startInstall(); });
    install.disabled = !view.installAvailable || acting || Boolean(job);
    acts.append(install);
    card.append(acts);
    return card;
  }

  const parts: string[] = [];
  if (view.binary?.installedVersion) parts.push(`已安装 ${versionLabel(view.binary.installedVersion)}`);
  if (view.running.version) parts.push(`运行 ${versionLabel(view.running.version)}`);
  if (parts.length) card.append(el('div', 'meta', parts.join(' · ')));
  if (view.binary) card.append(el('div', 'path', `当前使用：${view.binary.path}（${view.binary.managedBy ?? 'unknown'}）`));

  const versions = versionMismatch(view);
  if (versions) card.append(el('div', 'warn', `运行的 ${versionLabel(versions.running)}，磁盘上是 ${versionLabel(versions.disk)}，重启后生效`));

  const arch = archMismatch(view);
  if (arch) card.append(el('div', 'warn', `当前 CLI 是 ${arch.binary}，犇马运行在 ${arch.host} 下`));

  if (kind === 'stopped') card.append(el('div', 'meta', '任务不会被接收，工作流会卡在这一步'));
  if (!view.ok) card.append(el('div', 'error', view.detail ? `${errorCopy(view.code)} ${view.detail}` : errorCopy(view.code)));

  const busy = acting || job?.state === 'running';
  const acts = el('div', 'acts');
  if (kind === 'running') {
    const restart = button('重启', '', () => { void runAction('/daemon/restart', '已重启', '重启失败'); });
    restart.disabled = busy;
    acts.append(restart, stopButton(busy));
  } else if (kind === 'stopped') {
    const start = button('启动', 'pri', () => { void runAction('/daemon/start', '已发起启动', '启动失败'); });
    start.disabled = busy;
    acts.append(start);
  } else {
    const restart = button('重启', 'pri', () => { void runAction('/daemon/restart', '已重启', '重启失败'); });
    restart.disabled = busy;
    acts.append(restart);
  }
  const logs = button(showLogs ? '收起日志' : '日志', '', toggleLogs);
  logs.disabled = !logsChecked || logsText === null;
  acts.append(logs);
  card.append(acts);
  return card;
};

const updateCard = (view: StatusView): HTMLElement => {
  const card = el('div', 'upd');
  const latest = versionLabel(update?.latest ?? '');
  card.append(el('div', 't', `可更新到 ${latest}`));
  const current = view.binary?.installedVersion;
  card.append(el('div', 'd', current ? `当前 ${versionLabel(current)}` : '当前版本未知'));
  const managed = view.binary?.managedBy ?? 'unknown';
  const canWrite = managed === 'download';
  const row = el('div', 'r');
  const upgrade = button(`更新到 ${latest}`, 'pri', () => { void startInstall(); });
  upgrade.disabled = !canWrite || acting || job?.state === 'running';
  row.append(upgrade);
  card.append(row);
  if (managed === 'package') {
    card.append(el('div', 'hint', '由系统包管理器维护，请执行 sudo apt install --only-upgrade xuangene（RPM 系：sudo dnf upgrade xuangene）。'));
  } else if (managed === 'unknown') {
    card.append(el('div', 'hint', '无法判断安装来源，扩展不会覆盖它。'));
  }
  return card;
};

const versionCard = (view: StatusView): HTMLElement => {
  if (update?.available && update.latest) return updateCard(view);
  const line = el('div', 'line');
  const left = el('div', 'l');
  left.append(el('div', 't', '版本更新'));
  const current = view.binary?.installedVersion;
  let desc = '检查是否有新版本';
  if (checking) desc = '正在检查…';
  else if (update?.errorCode) desc = '上次检查没有通过';
  else if (current) desc = `已是最新 ${versionLabel(current)}`;
  left.append(el('div', 'd', desc));
  if (update?.errorCode) left.append(el('div', 'error', errorCopy(update.errorCode)));
  line.append(left);
  const right = el('div', 'r');
  const check = button(checking ? '检查中' : '检查', '', () => { void checkUpdate(); });
  check.disabled = acting || checking || job?.state === 'running';
  right.append(check);
  line.append(right);
  return line;
};

const progressCard = (): HTMLElement => {
  const card = el('div', 'upd');
  const row = el('div', 'row');
  row.append(el('span', 'dot warn'));
  const verb = PHASES.get(job?.phase ?? 'download') ?? '正在处理';
  const latest = update?.latest ? ` ${versionLabel(update.latest)}` : '';
  row.append(el('strong', 'st', `${verb}${latest}`));
  card.append(row);
  const progress = el('div', 'progress');
  if (job?.total && job.bytes > 0) {
    progress.append(el('div', '', `已下载 ${formatBytes(job.bytes)} / ${formatBytes(job.total)}`));
    const bar = el('div', 'bar');
    const fill = el('span');
    fill.style.width = `${Math.min(100, Math.round((job.bytes / job.total) * 100))}%`;
    bar.append(fill);
    progress.append(bar);
  } else {
    mountSpinner(progress, { size: 'sm', label: verb });
    if (job?.bytes) progress.append(el('div', '', `已下载 ${formatBytes(job.bytes)}`));
  }
  card.append(progress);
  return card;
};

const autostartRow = (view: StatusView): HTMLElement => {
  const line = el('div', 'line');
  const left = el('div', 'l');
  left.append(el('div', 't', '开机自启'));
  const state = view.autostart.state;
  const cliOld = state === 'unsupported' && view.autostart.detail === 'cli-too-old';
  const desc = cliOld
    ? '当前 CLI 不支持开机自启'
    : state === 'enabled'
      ? '登录系统后自动启动璇玑 daemon'
      : state === 'disabled'
        ? '登录系统后不会自动启动'
        : state === 'unsupported'
          ? '本机没有可用的开机自启机制'
          : '无法读取当前设置';
  left.append(el('div', 'd', desc));
  line.append(left);

  const right = el('div', 'r');
  if (state === 'enabled' || state === 'disabled') {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'sw';
    box.checked = state === 'enabled';
    box.disabled = acting || job?.state === 'running' || !view.binary;
    box.setAttribute('aria-label', '开机自启');
    box.addEventListener('change', () => {
      const path = box.checked ? '/autostart/enable' : '/autostart/disable';
      void runAction(path, box.checked ? '已开启开机自启' : '已关闭开机自启', '设置开机自启失败');
    });
    right.append(box);
  } else {
    right.append(el('span', '', cliOld ? '当前 CLI 不支持' : state === 'unsupported' ? '本机不支持' : '无法读取'));
  }
  line.append(right);
  return line;
};

const coldStartCard = (): HTMLElement => {
  const card = el('div', 'card');
  const row = el('div', 'row');
  row.append(el('span', 'dot off'), el('strong', 'st', '正在启动本地服务…'));
  card.append(row);
  card.append(el('div', 'meta', '首次打开面板要拉起一个本地进程，通常几秒内完成。'));
  if (starting) {
    const acts = el('div', 'acts');
    const retry = button('重试', '', () => { void refresh(); });
    acts.append(retry);
    card.append(acts);
  }
  return card;
};

const render = (): void => {
  installStyles();
  root.replaceChildren();
  const panel = el('div', 'panel');

  const head = el('div', 'head');
  head.append(icon(), el('h2', '', '璇玑工作台'));
  const version = status?.binary?.installedVersion;
  if (version) head.append(el('span', 'ver', versionLabel(version)));
  panel.append(head);

  if (loading || starting) {
    panel.append(coldStartCard());
  } else if (status) {
    panel.append(statusCard(status));
    if (status.binary) {
      panel.append(job?.state === 'running' ? progressCard() : versionCard(status));
      panel.append(autostartRow(status));
    }
    if (confirmingStop) panel.append(el('div', 'hint', '停止会中断这台机器上正在运行的任务。'));
    if (showLogs && logsText !== null) {
      const pre = el('pre', 'pre');
      pre.textContent = logsText;
      panel.append(pre);
    }
  }

  panel.append(el('p', 'foot', '本扩展会在本机执行 xuangene 命令。'));
  root.append(panel);
};

let readySeen = false;
host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  document.title = '璇玑工作台';
  if (readySeen) return;
  readySeen = true;
  void refresh();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearTimeout(pollTimer);
    return;
  }
  void refresh();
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
