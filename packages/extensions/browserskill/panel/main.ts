import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { createPanelRenderer } from '../../shared/control-panel.ts';
import { setPanelLocale, t } from './i18n.ts';
import { jsonRow, parseJson } from './json.ts';
import {
  extractErrorMessage,
  normalizeBskDoctor,
  normalizeBskStatus,
  normalizePairingLink,
  type BskDoctorView,
  type BskStatusView,
} from './model.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const panel = createPanelRenderer(root);
const POLL_MS = 8_000;

const css = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow-wrap:anywhere}
button{font:inherit;color:inherit}
.panel{display:flex;flex-direction:column;gap:10px;padding:16px;height:100%;overflow:auto}
.card{display:flex;flex-direction:column;gap:7px;padding:12px 13px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.between{justify-content:space-between}
.row.wrap{flex-wrap:wrap}
.divider{height:1px;background:var(--oc-border);margin:2px 0}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.off{background:var(--oc-muted);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-muted) 14%,transparent)}
.dot.err{background:var(--oc-error);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-error) 15%,transparent)}
.st{font-size:14px;font-weight:600;letter-spacing:-.01em}
.sec-title{font-size:12px;font-weight:600}
.step-title{font-size:12px;font-weight:600}
summary{cursor:pointer;font-size:12px}
details[open] summary{margin-block-end:6px}
.meta{font-size:11.5px;color:var(--oc-muted)}
.warn{font-size:11.5px;color:var(--oc-warning-text)}
.error{font-size:11.5px;color:var(--oc-error-text)}
.acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:3px}
.btn{height:27px;padding:0 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;white-space:nowrap;cursor:pointer}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn:disabled{opacity:.45;cursor:default}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);box-shadow:0 1px 2px rgb(0 0 0/.2);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.sw:disabled{opacity:.45;cursor:default}
.badge{font-size:10.5px;padding:1px 6px;border-radius:6px;background:var(--oc-muted-surface);color:var(--oc-muted);white-space:nowrap}
.badge.ok{color:var(--oc-success);background:color-mix(in srgb,var(--oc-success) 14%,transparent)}
.badge.warn{color:var(--oc-warning-text);background:color-mix(in srgb,var(--oc-warning) 14%,transparent)}
.code{font-family:var(--oc-mono);font-size:10.5px;color:var(--oc-muted);word-break:break-all}
.code-box{font-family:var(--oc-mono);font-size:11px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);word-break:break-all;user-select:all}
.item-box{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg)}
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);

let statusView: BskStatusView | null = null;
let doctorView: BskDoctorView | null = null;
let activePairingLink: string | null = null;
let busyAction: string | null = null;
let lastError: string | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const needsAttention = (view: BskStatusView): boolean =>
  view.readiness === 'ready' && view.browsers.some((browser) => browser.state !== 'connected');

const dotTone = (view: BskStatusView): string => {
  if (needsAttention(view)) return 'warn';
  if (view.readiness === 'ready') return 'ok';
  if (view.readiness === 'extension_needed') return 'warn';
  if (view.readiness === 'enterprise_blocked') return 'off';
  return view.binaryFound ? 'off' : 'err';
};

const stateLabel = (view: BskStatusView): string => {
  if (needsAttention(view)) return t('browserAttention');
  if (view.readiness === 'ready') return t('stateReady');
  if (view.readiness === 'extension_needed') return t('stateExtensionNeeded');
  if (view.readiness === 'daemon_stopped') return t('stateStopped');
  if (view.readiness === 'enterprise_blocked') return t('stateEnterprise');
  return t('stateMissing');
};

const sourceLabel = (source: BskStatusView['binarySource']): string => {
  if (source === 'bundled') return t('sourceBundled');
  if (source === 'local') return t('sourceLocal');
  if (source === 'path') return t('sourcePath');
  return t('sourceMissing');
};

const applyStatus = (view: BskStatusView): void => {
  if (doctorView && (statusView?.readiness !== view.readiness
    || statusView.daemonPid !== view.daemonPid
    || JSON.stringify(statusView.browsers) !== JSON.stringify(view.browsers))) {
    doctorView = null;
  }
  statusView = view;
};

let pendingRead: symbol | null = null;
const loadStatus = async (): Promise<void> => {
  if (pendingRead) return;
  const read = Symbol();
  pendingRead = read;
  try {
    const res = await host.request({ method: 'GET', path: '/api/browserskill/status' });
    if (pendingRead !== read) return;
    if (res.status >= 400) {
      lastError = extractErrorMessage(res.body) ?? `HTTP ${res.status}`;
    } else {
      const parsed = normalizeBskStatus(res.body);
      if (parsed) {
        applyStatus(parsed);
        lastError = null;
      } else {
        lastError = t('invalidStatus');
      }
    }
  } catch (err) {
    if (pendingRead !== read) return;
    lastError = (err instanceof Error ? err.message : String(err)) || t('invalidStatus');
  }
  pendingRead = null;
  render();
};

const runAction = async (actionName: string, fn: () => Promise<void>): Promise<void> => {
  if (busyAction) return;
  pendingRead = null; // An older poll cannot overwrite an action.
  busyAction = actionName;
  lastError = null;
  render();
  try {
    await fn();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    void host.toast({ kind: 'error', message: t('toastActionFailed') }).catch(() => {});
  } finally {
    busyAction = null;
    render();
  }
};

type BskActionPayload = { sessionId: string } | { enabled: boolean };

const postBskStatusUpdate = async (path: string, payload?: BskActionPayload): Promise<void> => {
  const res = await host.request({
    method: 'POST',
    path,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (res.status >= 400) {
    throw new Error(extractErrorMessage(res.body) ?? `HTTP ${res.status}`);
  }
  const direct = normalizeBskStatus(res.body);
  if (direct) {
    applyStatus(direct);
    return;
  }
  const wrapper = jsonRow(parseJson(res.body) ?? undefined);
  if (wrapper?.runtime) {
    const nested = normalizeBskStatus(JSON.stringify(wrapper.runtime));
    if (nested) {
      applyStatus(nested);
      return;
    }
  }
  await loadStatus();
};

function render(): void {
  if (!statusView) {
    panel.pending(lastError, t('btnRefresh'));
    return;
  }

  const view = statusView;
  const tone = dotTone(view);
  const disabled = Boolean(busyAction) || view.enterpriseBlocked;
  const facts: string[] = [];
  if (view.binaryVersion) facts.push(`bsk v${view.binaryVersion}`);
  facts.push(sourceLabel(view.binarySource));
  if (view.daemonRunning && view.daemonWsPort) facts.push(`ws://127.0.0.1:${view.daemonWsPort}`);
  if (view.daemonPid) facts.push(`PID ${view.daemonPid}`);

  const mcpStatusText = view.mcpConflict
    ? t('mcpConflict')
    : view.mcpRegistered
      ? (view.mcpEnabled ? t('mcpEnabled') : t('mcpDisabled'))
      : t('mcpUnregistered');

  const showInstallLinks = root?.querySelector('details[open]');
  const browsersHtml = view.browsers.map((browser) => {
    const { extensionVersion } = browser;
    const details = [
      browser.browserVersion,
      extensionVersion && t('extensionVersion').replace('{version}', () => extensionVersion),
      browser.verified && t('verified'),
    ].filter(Boolean).join(' · ');
    return `
      <div class="row between wrap">
        <div><b dir="auto">${escapeHtml(browser.label)}</b> <span class="meta">${escapeHtml(details)}</span></div>
        <span class="badge ${browser.state === 'connected' ? 'ok' : 'warn'}">${escapeHtml(t(browser.state))}</span>
      </div>
    `;
  }).join('');
  const installLinks = `
    <div class="meta">${escapeHtml(t('extensionHint'))}</div>
    <div class="acts">
      <button class="btn ${view.browsers.length ? '' : 'pri'}" data-act="open-chrome">${escapeHtml(t('btnChromeStore'))}</button>
      <button class="btn" data-act="open-edge">${escapeHtml(t('btnEdgeStore'))}</button>
      <button class="btn" data-act="open-firefox">${escapeHtml(t('btnFirefoxDocs'))}</button>
    </div>
  `;

  const sessionsCard = view.sessions.length > 0
    ? `
      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('sessionsHeading'))} (${view.sessions.length})</span>
          <button class="btn danger" data-act="stop-session" data-session-id="all" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnStopAllSessions'))}</button>
        </div>
        ${view.sessions.map((s) => `
          <div class="item-box">
            <div class="row between">
              <div>
                <b>${escapeHtml(s.label)}</b>
                <div class="code">${escapeHtml(s.id)}</div>
              </div>
              <button class="btn" data-act="stop-session" data-session-id="${escapeHtml(s.id)}" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnStopSession'))}</button>
            </div>
          </div>
        `).join('')}
      </div>
    `
    : '';

  const skipped = doctorView?.checks.filter((check) => check.status === 'na').length ?? 0;
  const doctorSummary = doctorView?.ok
    ? skipped
      ? t('doctorSummary').replace('{passed}', String(doctorView.checks.length - skipped)).replace('{skipped}', String(skipped))
      : t('doctorPass')
    : t('doctorAttention');
  const doctorHtml = doctorView
    ? (doctorView.checks.length > 0
      ? doctorView.checks.map((check) => {
        const skill = check.name === 'agent skill matches bundled CLI';
        const detail = skill && check.status === 'na' && check.detail === 'no agent skill installed'
          ? t('skillSkipped') : check.detail;
        const badge = check.status === 'na' ? t('doctorSkipped') : check.status === 'ok' ? t('doctorPassed') : t('doctorAttention');
        return `
          <div class="item-box">
            <div class="row between">
              <b>${escapeHtml(skill ? t('skillCheck') : check.name)}</b>
              <span class="badge ${check.status === 'na' ? '' : check.status}">${escapeHtml(badge)}</span>
            </div>
            ${detail ? `<div class="meta">${escapeHtml(detail)}</div>` : ''}
            ${check.status === 'warn' && check.hint ? `<div class="warn">${escapeHtml(check.hint)}</div>` : ''}
          </div>
        `;
      }).join('')
      : `<div class="code">${escapeHtml(doctorView.rawOutput || t('invalidStatus'))}</div>`)
    : `<div class="meta">${escapeHtml(t('doctorEmpty'))}</div>`;

  panel.update(`
    <div class="panel">
      <div class="card">
        <div class="row between">
          <div class="row">
            <span class="dot ${tone}"></span>
            <span class="st">${escapeHtml(t('title'))}</span>
          </div>
          <span class="badge ${tone === 'ok' || tone === 'warn' ? tone : ''}">${escapeHtml(stateLabel(view))}</span>
        </div>
        <div class="meta">${escapeHtml(t('subtitle'))}</div>
        <div class="meta">${escapeHtml(facts.join(' · '))}</div>
        ${view.bskHome ? `<div class="code">BSK_HOME: ${escapeHtml(view.bskHome)}</div>` : ''}
        ${view.enterpriseBlocked ? `<div class="warn">${escapeHtml(t('enterpriseNotice'))}</div>` : ''}
        ${lastError || view.daemonError ? `<div class="error">${escapeHtml(lastError ?? view.daemonError ?? '')}</div>` : ''}
        <div class="acts">
          ${!view.binaryFound && !view.enterpriseBlocked
            ? `<button class="btn pri" data-act="install" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnInstall'))}</button>`
            : view.daemonRunning
              ? `
                <button class="btn" data-act="restart" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnRestart'))}</button>
                <button class="btn danger" data-act="stop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnStop'))}</button>
              `
              : `<button class="btn pri" data-act="start" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnStart'))}</button>`
          }
          <button class="btn" data-act="refresh" ${busyAction ? 'disabled' : ''}>${escapeHtml(t('btnRefresh'))}</button>
          <button class="btn" data-act="try-prompt" ${view.enterpriseBlocked ? 'disabled' : ''}>${escapeHtml(t('btnTryPrompt'))}</button>
        </div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('setupHeading'))}</div>

        <div class="row between wrap">
          <span class="step-title">${escapeHtml(t('stepDaemon'))}</span>
          <span class="badge ${view.daemonRunning ? 'ok' : 'warn'}">${escapeHtml(view.daemonRunning ? `${t('daemonReady')}${view.daemonWsPort ? ` (:${view.daemonWsPort})` : ''}` : view.binaryFound ? t('stateStopped') : t('sourceMissing'))}</span>
        </div>
        ${view.binaryPath ? `<div class="code">${escapeHtml(view.binaryPath)}</div>` : `<div class="meta">${escapeHtml(t('stepBinaryMissingHint'))}</div>`}

        <div class="divider"></div>
        <div class="row between wrap">
          <span class="step-title">${escapeHtml(t('stepExtension'))}</span>
          <span class="badge ${view.browsers.length && !needsAttention(view) ? 'ok' : 'warn'}">${escapeHtml(`${t(needsAttention(view) ? 'browsersDetected' : 'browsersConnected')}: ${view.browsers.length}`)}</span>
        </div>
        ${view.browsers.length
          ? `${browsersHtml}
            <details ${showInstallLinks ? 'open' : ''}>
              <summary data-act="install-links">${escapeHtml(t('otherBrowsers'))}</summary>
              ${installLinks}
            </details>`
          : `<div class="warn">${escapeHtml(t('browsersNone'))}</div>${installLinks}`}

        <div class="divider"></div>
        <div class="row between wrap">
          <span class="step-title">${escapeHtml(t('stepPairing'))}</span>
          <span class="badge ${view.pairedDevices > 0 ? 'ok' : ''}">${escapeHtml(`${t('pairedCountLabel')}: ${view.pairedDevices}`)}</span>
        </div>
        <div class="meta">${escapeHtml(t('pairingHint'))}</div>
        <div class="acts">
          <button class="btn" data-act="pair" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnGeneratePair'))}</button>
          ${activePairingLink
            ? `
              <button class="btn pri" data-act="copy-pair">${escapeHtml(t('btnCopyPair'))}</button>
              <button class="btn" data-act="hide-pair">${escapeHtml(t('btnHidePair'))}</button>
            `
            : ''
          }
        </div>
        ${activePairingLink ? `<div class="code-box">${escapeHtml(activePairingLink)}</div>` : ''}

        <div class="divider"></div>
        <div class="row between wrap">
          <div>
            <div class="step-title">${escapeHtml(t('stepMcp'))}</div>
            <div class="${view.mcpConflict ? 'warn' : 'meta'}">${escapeHtml(mcpStatusText)}</div>
          </div>
          ${view.mcpConflict
            ? ''
            : view.mcpRegistered
              ? `<input type="checkbox" class="sw" data-act="toggle-mcp" ${view.mcpEnabled ? 'checked' : ''} ${disabled || !view.binaryFound ? 'disabled' : ''} />`
              : `<button class="btn" data-act="sync-mcp" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnSyncMcp'))}</button>`
          }
        </div>
      </div>

      ${sessionsCard}

      <div class="card">
        <div class="row between wrap">
          <span class="sec-title">${escapeHtml(t('doctorHeading'))}</span>
          <div class="row wrap">
            ${doctorView ? `<span class="badge ${doctorView.ok ? (skipped ? '' : 'ok') : 'warn'}">${escapeHtml(doctorSummary)}</span>` : ''}
            <button class="btn" data-act="doctor" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnDoctor'))}</button>
          </div>
        </div>
        ${doctorHtml}
      </div>
    </div>
  `);
}

root.addEventListener('click', (event) => {
  const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-act]') : null;
  if (!target) return;
  const act = target.dataset.act;
  if (!act || act === 'toggle-mcp') return;

  if (act === 'refresh') {
    void runAction('refresh', loadStatus);
  } else if (act === 'start') {
    void runAction('start', () => postBskStatusUpdate('/api/browserskill/daemon/start'));
  } else if (act === 'stop') {
    void runAction('stop', () => postBskStatusUpdate('/api/browserskill/daemon/stop'));
  } else if (act === 'restart') {
    void runAction('restart', () => postBskStatusUpdate('/api/browserskill/daemon/restart'));
  } else if (act === 'install') {
    void runAction('install', () => postBskStatusUpdate('/api/browserskill/install'));
  } else if (act === 'pair') {
    void runAction('pair', async () => {
      const res = await host.request({ method: 'POST', path: '/api/browserskill/pair' });
      if (res.status >= 400) {
        throw new Error(extractErrorMessage(res.body) ?? `HTTP ${res.status}`);
      }
      const link = normalizePairingLink(res.body);
      if (!link) throw new Error('Empty pairing link');
      activePairingLink = link;
      await loadStatus();
    });
  } else if (act === 'copy-pair' && activePairingLink) {
    void host.writeClipboard(activePairingLink)
      .then(() => host.toast({ kind: 'success', message: t('toastPairCopied') }))
      .catch(() => {});
  } else if (act === 'hide-pair') {
    activePairingLink = null;
    render();
  } else if (act === 'open-chrome' && statusView) {
    void host.openUrl(statusView.chromeUrl).catch(() => {});
  } else if (act === 'open-edge' && statusView) {
    void host.openUrl(statusView.edgeUrl).catch(() => {});
  } else if (act === 'open-firefox' && statusView) {
    void host.openUrl(statusView.firefoxDocsUrl).catch(() => {});
  } else if (act === 'stop-session') {
    const sessionId = target.dataset.sessionId;
    if (sessionId) {
      void runAction('stop-session', () => postBskStatusUpdate('/api/browserskill/sessions/stop', { sessionId }));
    }
  } else if (act === 'sync-mcp') {
    void runAction('sync-mcp', () => postBskStatusUpdate('/api/browserskill/mcp-sync', { enabled: true }));
  } else if (act === 'doctor') {
    doctorView = null;
    void runAction('doctor', async () => {
      const res = await host.request({ method: 'POST', path: '/api/browserskill/doctor' });
      if (res.status >= 400) {
        throw new Error(extractErrorMessage(res.body) ?? `HTTP ${res.status}`);
      }
      const report = normalizeBskDoctor(res.body);
      if (!report) throw new Error(t('invalidStatus'));
      await loadStatus();
      doctorView = report;
    });
  } else if (act === 'try-prompt') {
    void host.compose({ text: t('tryPromptText') })
      .then(() => host.toast({ kind: 'success', message: t('toastPromptFilled') }))
      .catch(() => {});
  }
});

root.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.dataset.act !== 'toggle-mcp') return;
  const enabled = target.checked;
  void runAction('toggle-mcp', () => postBskStatusUpdate('/api/browserskill/mcp-sync', { enabled }));
});

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  setPanelLocale(context.locale);
  render();
  if (pollTimer) return;
  void loadStatus();
  pollTimer = setInterval(() => {
    if (!busyAction && !document.hidden) void loadStatus();
  }, POLL_MS);
});
