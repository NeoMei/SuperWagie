import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

// The guest panel is a sandbox without allow-same-origin, so it cannot embed
// the real web app in an iframe. It is a launcher: the Start button starts the
// local supervisor (when needed) and opens the workspace; the host then swaps
// this panel slot to the agentsbb webview.
const WEB_URL = 'https://agentsbb.quukk.com';

const host = connectHost();
const root = document.querySelector<HTMLDivElement>('#root');
if (!root) throw new Error('missing root');

const ZH = {
  title: '虾说工作台',
  subtitle: '多智能体圆桌讨论',
  cliName: '虾说 CLI',
  running: '运行中',
  stopped: '已停止',
  notInstalled: '未安装',
  install: '安装 CLI',
  installing: '安装中…',
  downloading: '下载中 {percent}%（{received}/{total} MB）…',
  installPhase: '正在{phase}…',
  phaseDownload: '下载',
  phaseInstall: '安装',
  phaseVerify: '验证',
  toastInstallOk: '安装完成',
  toastInstallFailed: '安装失败，请查看下方详情',
  start: '进入虾说',
  logs: '日志',
  restart: '重启虾说服务',
  restarting: '重启中…',
  check: '检查最新版',
  checking: '检查中…',
  mustUpdate: '需先更新到最新版',
  checkFailedHint: '无法确认 CLI 是否最新，请点「检查最新版」重试后再进入。',
  upToDate: '已是最新',
  updateAvailable: '有更新 v{version}',
  update: '更新到 v{version}',
  updating: '升级中…',
  installHint: '未检测到虾说 CLI，请先安装后再启动。',
  installCommand: '在 PowerShell 中执行：',
  installLink: '打开下载页',
  copy: '复制命令',
  copied: '已复制',
  outdatedHint: '虾说 CLI 版本过低，部分功能不可用，请先升级。',
  stoppedHint: '守护进程未运行，点「进入虾说」后即可打开面板。',
  node: '节点',
  hint: '点「进入虾说」会先拉起守护进程（如未运行），再打开虾说面板',
  offline: '本地服务不可用（安装状态未知）',
  toastOpened: '已启动并打开虾说面板',
  toastFailed: '打开失败，请在系统浏览器中访问',
  toastStartFailed: '守护进程启动失败，请查看日志',
  toastUpdateOk: '升级完成',
  toastUpdateFailed: '升级失败，请查看日志',
  toastCheckFailed: '版本检查失败，请稍后重试',
  toastCheckUpToDate: 'CLI 已是最新版',
  toastCheckAvailable: '发现新版本 v{version}',
  toastRestartOk: '虾说服务已重启',
  toastRestartFailed: '重启失败，请查看日志',
  localWarnAssert: '检测到本机残留旧版登录密钥（assert-secret），可能导致虾说面板无法免登。在终端运行 agentsbb unpair 后重新配对，或删除 ~/.agentsbb/assert-secret。',
  localWarnCredential: '本机设备凭据不完整（credentials.json 缺少 nodeId 或凭据），设备无法绑定智能体。在终端运行 agentsbb unpair 后重新配对。',
} as const;

const EN = {
  title: 'ClawMessenger',
  subtitle: 'Multi-agent roundtable',
  cliName: 'ClawMessenger CLI',
  running: 'Running',
  stopped: 'Stopped',
  notInstalled: 'Not installed',
  install: 'Install CLI',
  installing: 'Installing…',
  downloading: 'Downloading {percent}% ({received}/{total} MB)…',
  installPhase: '{phase} in progress…',
  phaseDownload: 'download',
  phaseInstall: 'installing',
  phaseVerify: 'verifying',
  toastInstallOk: 'Install finished',
  toastInstallFailed: 'Install failed; see details below',
  start: 'Enter ClawMessenger',
  logs: 'Log',
  restart: 'Restart service',
  restarting: 'Restarting…',
  check: 'Check latest',
  checking: 'Checking…',
  mustUpdate: 'Update CLI to enter',
  checkFailedHint: 'Could not confirm the CLI is up to date. Use Check latest to retry before entering.',
  upToDate: 'Up to date',
  updateAvailable: 'Update to v{version}',
  update: 'Update to v{version}',
  updating: 'Updating…',
  installHint: 'No ClawMessenger CLI detected. Install it before starting.',
  installCommand: 'Run in PowerShell:',
  installLink: 'Open downloads',
  copy: 'Copy command',
  copied: 'Copied',
  outdatedHint: 'The CLI is too old for some features; update it first.',
  stoppedHint: 'The daemon is not running. Press Enter ClawMessenger to open the workspace.',
  node: 'Node',
  hint: 'Enter ClawMessenger starts the supervisor (if needed), then opens the workspace',
  offline: 'Local service unavailable (install state unknown)',
  toastOpened: 'Started and opened the workspace',
  toastFailed: 'Failed to open; visit the URL in your browser',
  toastStartFailed: 'Could not start the daemon; check the log',
  toastUpdateOk: 'Update finished',
  toastUpdateFailed: 'Update failed; check the log',
  toastCheckFailed: 'Version check failed; try again later',
  toastCheckUpToDate: 'CLI is up to date',
  toastCheckAvailable: 'New version v{version} available',
  toastRestartOk: 'ClawMessenger service restarted',
  toastRestartFailed: 'Restart failed; check the log',
  localWarnAssert: 'A legacy login key (assert-secret) is still on this machine and may block the embedded sign-in. Run agentsbb unpair in a terminal and re-pair, or delete ~/.agentsbb/assert-secret.',
  localWarnCredential: 'The local device credential is incomplete (credentials.json lacks a nodeId or secret), so agents cannot bind. Run agentsbb unpair in a terminal and re-pair.',
} as const;

type Lang = 'zh' | 'en';
type Key = keyof typeof ZH;
const copyText: Record<Lang, Record<Key, string>> = { zh: ZH, en: EN };
let lang: Lang = 'zh';
const t = (key: Key, vars: Record<string, string> = {}): string => {
  const template = copyText[lang][key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Row = Record<string, Json>;
type UpdateInfo = {
  available: boolean;
  current: string | null;
  latest: string | null;
  detail: string;
  checkedAt: string | null;
  error: string | null;
};

const asRow = (value: Json | null): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
const asText = (value: Json | undefined): string => (typeof value === 'string' ? value : '');
const parse = (value: string | null): Json | null => {
  if (!value) return null;
  try {
    return JSON.parse(value) as Json;
  } catch {
    return null;
  }
};
const normalizeUpdate = (value: Json | null): UpdateInfo => {
  const row = asRow(value);
  return {
    available: row.available === true,
    current: asText(row.current) || null,
    latest: asText(row.latest) || null,
    detail: asText(row.detail),
    checkedAt: asText(row.checkedAt) || null,
    error: asText(row.error) || null,
  };
};

const css = `
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:12px;line-height:1.5}
#root{display:flex;flex-direction:column;gap:12px;padding:18px;overflow:auto;height:100%}
.hint{margin:0;color:var(--oc-muted);font-size:11px;word-break:break-all}
.card{border:1px solid var(--oc-border);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.divider{height:1px;background:var(--oc-border);width:100%}
.dot{width:8px;height:8px;border-radius:50%;flex:none}.dot.ok{background:var(--oc-success)}.dot.off{background:var(--oc-muted)}.dot.warn{background:var(--oc-warning,var(--oc-primary))}
.st{font-size:13px;font-weight:600}
.state{color:var(--oc-muted)}
.acts{margin-left:auto;display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}
button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid var(--oc-border);background:transparent;color:var(--oc-fg);padding:4px 10px;font-size:12px}
button:hover:not(:disabled){filter:brightness(1.12)}
button:disabled{opacity:.5;cursor:default}
button.pri{background:var(--oc-primary);border-color:var(--oc-primary);color:var(--oc-primary-fg);font-weight:600}
button.link{border:0;padding:2px 4px;color:var(--oc-primary);text-decoration:underline}
button.warn{color:var(--oc-warning,var(--oc-primary))}
.k{color:var(--oc-muted);min-width:36px}
.v{color:var(--oc-fg);word-break:break-all}
.facts{font-size:12px;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.facts.warn{color:var(--oc-warning,var(--oc-primary))}
.note{border-radius:8px;padding:6px 8px;font-size:11px;line-height:1.6}
.note.warn{background:rgba(180,120,20,.10);color:var(--oc-warning,var(--oc-primary))}
.note.error{background:rgba(190,50,50,.10);color:#c0392b}
.note.hint{color:var(--oc-muted)}
.cmd{font-family:ui-monospace,Consolas,monospace;font-size:11px;background:var(--oc-bg);border:1px solid var(--oc-border);border-radius:6px;padding:6px 8px;word-break:break-all;user-select:all}
`;
const style = document.createElement('style');
style.id = 'cm-style';
style.textContent = css;
document.head.append(style);

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

let status: Row | null = null;
let update: UpdateInfo | null = null;
let checking = false;
let updating = false;
let restarting = false;
let launching = false;
let offline = false;
let pollTimer = 0;
let copied = false;
type InstallProgress = { phase: string; received: number; total: number };
let installing = false;
let installProgress: InstallProgress | null = null;
let installDetail = '';
let updatePollTimer = 0;
let refreshPromise: Promise<void> | null = null;
let checkPromise: Promise<void> | null = null;
let updatePromise: Promise<boolean> | null = null;

// --- layout ---------------------------------------------------------------
// The host panel frame already carries the title, logo and subtitle; the panel
// body starts straight at the status card so nothing is duplicated.
const hint = el('p', 'hint', t('hint'));
const card = el('div', 'card svc');
const top = el('div', 'row wrap');
const divider = el('div', 'divider');
const facts = el('div', 'row wrap');
const note = el('div');
card.append(hint, top, divider, facts, note);
root.replaceChildren(card);

// --- actions --------------------------------------------------------------
const openWorkspace = async (): Promise<void> => {
  let target = WEB_URL;
  try {
    const raw = await host.serviceRequest({ method: 'GET', path: '/login-url' });
    const data = asRow(parse(raw.body));
    if (data.ok === true && typeof data.url === 'string' && data.url.trim()) {
      target = data.url.trim();
    }
  } catch {
    // No local service / not configured: still open the workspace.
  }
  // The host routes this launcher guest's openUrl into the chat-side browser
  // tab, replacing this panel in place; the persistent partition keeps the
  // login ticket session.
  await host.openUrl(target);
};

const startAndOpen = async (): Promise<void> => {
  if (launching) return;
  launching = true;
  render();
  let failureToast: keyof typeof ZH = 'toastStartFailed';
  try {
    // Rule: the CLI must be the latest release before it is launched. Wait for
    // any in-flight or fresh status check first; if an update is available (or
    // already running), finish updating before starting the daemon.
    await refresh();
    if (status) {
      const cli = asRow(asRow(status.cli ?? null).agentsbb ?? null);
      if (cli.installed === true) {
        // Hard gate: never enter with an outdated or unverified CLI. Wait for
        // any in-flight check, otherwise force a fresh check that bypasses the
        // service cache; update if needed and re-verify before continuing.
        if (checkPromise) await checkPromise;
        if (!update || update.error || update.available !== false) {
          await checkUpdate(true);
        }
        if (!update || update.error) {
          failureToast = 'toastCheckFailed';
          throw new Error('cli version check failed');
        }
        if (update.available === true || updating) {
          failureToast = 'toastUpdateFailed';
          const updated = await doUpdate();
          if (!updated) throw new Error('cli update failed');
          await checkUpdate(true);
          if (!update || update.error || update.available !== false) throw new Error('cli update not confirmed');
        }
        const bridge = asRow(status.bridge ?? null);
        if (asText(bridge.state) !== 'running') {
          const raw = await host.serviceRequest({ method: 'POST', path: '/daemon/start' });
          const result = asRow(parse(raw.body));
          if (result.ok === false) throw new Error('daemon start failed');
        }
      }
    }
    await openWorkspace();
    void host.toast({ kind: 'success', message: t('toastOpened') }).catch(() => {});
  } catch {
    void host.toast({ kind: 'error', message: t(failureToast) }).catch(() => {});
  } finally {
    launching = false;
    await refresh();
  }
};

const checkUpdate = (force = false, announce = false): Promise<void> => {
  if (checkPromise) return checkPromise;
  checking = true;
  render();
  checkPromise = (async () => {
    try {
      // An explicit check must bypass the service's 30-minute cache; the
      // automatic one on panel load keeps using it.
      const raw = await host.serviceRequest({ method: 'GET', path: force ? '/update-check?force=1' : '/update-check' });
      update = normalizeUpdate(parse(raw.body));
      if (update.error) {
        void host.toast({ kind: 'error', message: t('toastCheckFailed') }).catch(() => {});
      } else if (announce) {
        if (update.available && update.latest) {
          void host.toast({ kind: 'info', message: t('toastCheckAvailable', { version: update.latest }) }).catch(() => {});
        } else {
          void host.toast({ kind: 'success', message: t('toastCheckUpToDate') }).catch(() => {});
        }
      }
    } catch {
      update = { available: false, current: null, latest: null, detail: '', checkedAt: null, error: 'check-failed' };
      if (announce) void host.toast({ kind: 'error', message: t('toastCheckFailed') }).catch(() => {});
    } finally {
      checking = false;
      checkPromise = null;
      render();
    }
  })();
  return checkPromise;
};

/**
 * Run `agentsbb update` in the background and resolve with whether the CLI is
 * now up to date. The host kills a service request after 20s while an upgrade
 * can take minutes, so the job is started first and /update-status polled.
 */
const doUpdate = (): Promise<boolean> => {
  if (updatePromise) return updatePromise;
  updating = true;
  render();
  updatePromise = (async () => {
    try {
      const raw = await host.serviceRequest({ method: 'POST', path: '/update' });
      const result = asRow(parse(raw.body));
      if (result.ok === false) throw new Error('update failed');
      // Upgrade runs in the background on the service side; poll for completion
      // instead of holding one request open past the host's 20s deadline.
      return await new Promise<boolean>((resolve) => {
        const poll = async (): Promise<void> => {
          try {
            const stateRaw = await host.serviceRequest({ method: 'GET', path: '/update-status' });
            const job = asRow(parse(stateRaw.body));
            if (job.running === true) {
              updatePollTimer = window.setTimeout(() => void poll(), 2000);
              return;
            }
            const ok = job.ok === true;
            updating = false;
            if (ok) {
              update = null;
              void host.toast({ kind: 'success', message: t('toastUpdateOk') }).catch(() => {});
            } else {
              void host.toast({ kind: 'error', message: t('toastUpdateFailed') }).catch(() => {});
            }
            render();
            await refresh();
            if (ok) void checkUpdate(true);
            resolve(ok);
          } catch {
            // Transient proxy error: keep polling until the service answers.
            updatePollTimer = window.setTimeout(() => void poll(), 2000);
          }
        };
        updatePollTimer = window.setTimeout(() => void poll(), 1500);
      });
    } catch {
      updating = false;
      void host.toast({ kind: 'error', message: t('toastUpdateFailed') }).catch(() => {});
      render();
      return false;
    } finally {
      updating = false;
      updatePromise = null;
      render();
    }
  })();
  return updatePromise;
};

const restartService = async (): Promise<void> => {
  if (restarting || launching || updating) return;
  restarting = true;
  render();
  try {
    const raw = await host.serviceRequest({ method: 'POST', path: '/daemon/restart' });
    const result = asRow(parse(raw.body));
    if (raw.status >= 400 || result.ok === false) throw new Error(asText(result.detail) || 'daemon restart failed');
    void host.toast({ kind: 'success', message: t('toastRestartOk') }).catch(() => {});
  } catch {
    void host.toast({ kind: 'error', message: t('toastRestartFailed') }).catch(() => {});
  } finally {
    restarting = false;
    await refresh();
  }
};
const openLogs = (): void => {
  void host.openLogs().catch(() => {});
};

const doInstall = async (): Promise<void> => {
  if (installing) return;
  installing = true;
  installDetail = '';
  installProgress = { phase: 'download', received: 0, total: 0 };
  render();
  try {
    // The host times a service request out after 20s while the download takes
    // minutes: start the job, then poll /install-state every 2s until the
    // service reports the job is no longer running.
    const start = await host.serviceRequest({ method: 'POST', path: '/install' });
    const startResult = asRow(parse(start.body));
    if (startResult.ok === true && asText(startResult.code) === 'already-installed') {
      void host.toast({ kind: 'success', message: t('toastInstallOk') }).catch(() => {});
      return;
    }
    if (startResult.ok === false) throw new Error(asText(startResult.detail) || 'install start failed');
    for (;;) {
      await new Promise((resolve) => window.setTimeout(resolve, 2000));
      const poll = await host.serviceRequest({ method: 'GET', path: '/install-state' });
      const state = asRow(parse(poll.body));
      installProgress = {
        phase: asText(state.phase) || 'download',
        received: typeof state.received === 'number' ? state.received : 0,
        total: typeof state.total === 'number' ? state.total : 0,
      };
      render();
      if (state.running === true) continue;
      const result = asRow(state.result);
      if (result.ok === true) {
        void host.toast({ kind: 'success', message: t('toastInstallOk') }).catch(() => {});
      } else {
        installDetail = [asText(result.detail), asText(result.code)].filter(Boolean).join('\n');
        void host.toast({ kind: 'error', message: t('toastInstallFailed') }).catch(() => {});
      }
      break;
    }
  } catch (error) {
    installDetail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('toastInstallFailed') }).catch(() => {});
  } finally {
    installing = false;
    installProgress = null;
    await refresh();
    // After a successful install, verify the new CLI immediately so the
    // "enter" gate can unlock (or force an update if the asset is stale).
    const cli = asRow(asRow(status?.cli ?? null).agentsbb ?? null);
    if (cli.installed === true && !update && !checking) void checkUpdate(true);
  }
};

// --- render ---------------------------------------------------------------
const render = (): void => {
  document.title = t('title');
  hint.textContent = offline ? `${t('hint')} · ${t('offline')}` : t('hint');

  const cli = asRow(asRow(status?.cli ?? null).agentsbb ?? null);
  const install = asRow(status?.install ?? null);
  const installed = cli.installed === true;
  const version = asText(cli.version);
  const bridge = asRow(status?.bridge ?? null);
  const running = asText(bridge.state) === 'running';
  const nodeName = asText(asRow(status?.config ?? null).nodeName);
  const upToDate = update?.available === false && Boolean(update.latest);
  const needsUpdate = update?.available === true && Boolean(update.latest);

  // Row 1: state + primary actions. A failed /status leaves the install state
  // unknown: keep the launch available (web-only) instead of claiming the CLI
  // is not installed.
  top.replaceChildren(
    el('span', `dot ${running ? 'ok' : offline ? 'warn' : installed ? 'off' : 'warn'}`),
    el('strong', 'st', t('cliName')),
    el('span', 'state', t(offline ? 'offline' : !installed ? 'notInstalled' : running ? 'running' : 'stopped')),
  );
  const acts = el('div', 'acts');
  if (installed || offline) {
    const cliCheckFailed = installed && Boolean(update?.error);
    const checkingCli = installed && checking;
    const enterBlocked = installed && (
      checkingCli || updating || needsUpdate || cliCheckFailed || (update !== null && !upToDate)
    );
    const startLabel = launching
      ? '…'
      : checkingCli
        ? t('checking')
        : updating
          ? t('updating')
          : enterBlocked && installed
            ? t('mustUpdate')
            : t('start');
    const start = el('button', 'pri', startLabel);
    start.disabled = launching || updating || restarting || enterBlocked;
    start.addEventListener('click', () => void startAndOpen());
    acts.append(start);
    if (installed) {
      const checkButton = el('button', '', checking ? t('checking') : t('check'));
      checkButton.disabled = checking || updating || launching || restarting;
      checkButton.addEventListener('click', () => void checkUpdate(true, true));
      acts.append(checkButton);
      const restartButton = el('button', '', restarting ? t('restarting') : t('restart'));
      restartButton.disabled = restarting || updating || launching || checking;
      restartButton.addEventListener('click', () => void restartService());
      acts.append(restartButton);
    }
    const logs = el('button', '', t('logs'));
    logs.addEventListener('click', openLogs);
    acts.append(logs);
  } else {
    const installButton = el('button', 'pri', installing ? t('installing') : t('install'));
    installButton.disabled = installing;
    installButton.addEventListener('click', () => void doInstall());
    acts.append(installButton);
  }
  top.append(acts);

  // Row 2: version, update action, node.
  facts.replaceChildren();
  const versionBits: string[] = [];
  if (version) versionBits.push(`v${version}`);
  if (installed) {
    if (needsUpdate) versionBits.push(t('updateAvailable', { version: update?.latest ?? '' }));
    else if (upToDate) versionBits.push(t('upToDate'));
  }
  if (versionBits.length > 0) facts.append(el('span', needsUpdate ? 'facts warn' : 'facts', versionBits.join(' · ')));
  if (installed) {
    if (needsUpdate) {
      const action = el('button', 'link warn', updating ? t('updating') : t('update', { version: update?.latest ?? '' }));
      action.disabled = updating || launching || restarting;
      action.addEventListener('click', () => void doUpdate());
      facts.append(action);
    }
    if (nodeName) facts.append(el('span', 'k', t('node')), el('span', 'v', nodeName));
  }

  // Row 3: the one-line explanation, plus install guidance when missing.
  note.replaceChildren();
  note.className = 'note';
  if (offline) {
    note.classList.add('warn');
    note.textContent = t('offline');
  } else if (!installed) {
    if (installing) {
      note.classList.add('hint');
      if (installProgress && installProgress.phase === 'download' && installProgress.total > 0) {
        const percent = Math.min(100, Math.round((installProgress.received / installProgress.total) * 100));
        const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);
        note.textContent = t('downloading', {
          percent: String(percent),
          received: mb(installProgress.received),
          total: mb(installProgress.total),
        });
      } else if (installProgress && installProgress.phase !== 'download') {
        const phaseKey = installProgress.phase === 'install' ? 'phaseInstall' : 'phaseVerify';
        note.textContent = t('installPhase', { phase: t(phaseKey) });
      } else {
        note.textContent = t('installing');
      }
    } else if (installDetail) {
      note.classList.add('error');
      note.append(el('div', '', t('toastInstallFailed')));
      note.append(el('div', 'cmd', installDetail));
    } else {
      note.classList.add('error');
      note.append(el('div', '', t('installHint')));
      const command = asText(install.command);
      if (command) {
        note.append(el('div', '', t('installCommand')));
        note.append(el('div', 'cmd', command));
        const copy = el('button', 'link', copied ? t('copied') : t('copy'));
        copy.addEventListener('click', () => {
          void navigator.clipboard?.writeText(command).then(() => {
            copied = true;
            render();
            window.setTimeout(() => { copied = false; render(); }, 2000);
          });
        });
        note.append(copy);
      }
      const url = asText(install.url);
      if (url) {
        const link = el('button', 'link', t('installLink'));
        link.addEventListener('click', () => void host.openUrl(url).catch(() => {}));
        note.append(link);
      }
    }
  } else if (updating) {
    note.classList.add('hint');
    note.textContent = t('updating');
  } else if (needsUpdate) {
    note.classList.add('warn');
    note.textContent = t('outdatedHint');
  } else if (update?.error) {
    note.classList.add('warn');
    note.textContent = t('checkFailedHint');
  } else if (!running) {
    note.classList.add('warn');
    note.textContent = t('stoppedHint');
  } else {
    // The daemon is healthy; surface the local identity files that break
    // pairing or the embedded sign-in after a machine change or account
    // switch, so the panel explains the failure instead of looking fine while
    // every request fails silently.
    const local = asRow(status?.local ?? null);
    const localWarnings: string[] = [];
    const credentials = asRow(local.credentials);
    if (credentials.nodeId !== null && asText(credentials.nodeId) === '') {
      localWarnings.push(t('localWarnCredential'));
    }
    if (local.assertSecret === true) {
      localWarnings.push(t('localWarnAssert'));
    }
    if (localWarnings.length > 0) {
      note.classList.add('warn');
      for (const warning of localWarnings) note.append(el('div', '', warning));
    } else {
      note.style.display = 'none';
    }
  }
};

// --- polling --------------------------------------------------------------
const schedule = (): void => {
  window.clearTimeout(pollTimer);
  if (document.visibilityState === 'hidden') return;
  pollTimer = window.setTimeout(() => void refresh(), 30_000);
};

const refresh = (): Promise<void> => {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const raw = await host.serviceRequest({ method: 'GET', path: '/status' });
      if (raw.status >= 400) throw new Error(`HTTP ${raw.status}`);
      status = asRow(parse(raw.body));
      offline = false;
    } catch {
      offline = true;
      status = null;
    } finally {
      refreshPromise = null;
      render();
      schedule();
    }
  })();
  return refreshPromise;
};

const onVisibilityChange = (): void => {
  if (document.visibilityState === 'hidden') {
    window.clearTimeout(pollTimer);
    return;
  }
  void refresh();
};
document.addEventListener('visibilitychange', onVisibilityChange);
window.addEventListener('pagehide', () => {
  window.clearTimeout(pollTimer);
  window.clearTimeout(updatePollTimer);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  host.dispose();
});

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  lang = context.locale === 'en' ? 'en' : 'zh';
  document.documentElement.lang = lang;
  render();
});

void refresh().then(() => {
  // Auto-check once per panel load; the service caches the answer for 30 min.
  // When a newer CLI exists, update it immediately so the app never launches
  // an outdated CLI.
  const cli = asRow(asRow(status?.cli ?? null).agentsbb ?? null);
  if (cli.installed === true) {
    void checkUpdate().then(() => {
      if (update?.available === true) void doUpdate();
    });
  }
});
