import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { createPanelRenderer } from '../../shared/control-panel.ts';
import { setPanelLocale, t } from './i18n.ts';
import {
  extractErrorMessage,
  normalizeCuaDoctor,
  normalizeCuaStatus,
  type CuaDoctorView,
  type CuaGrantState,
  type CuaStatusView,
} from './model.ts';
import { jsonRow, parseJson } from './json.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const panel = createPanelRenderer(root);
const POLL_MS = 12_000;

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
.meta{font-size:11.5px;color:var(--oc-muted)}
.warn{font-size:11.5px;color:var(--oc-warning-text)}
.error{font-size:11.5px;color:var(--oc-error-text)}
.ok-text{font-size:11.5px;color:var(--oc-success)}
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
.probe{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg)}
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);

let statusView: CuaStatusView | null = null;
let doctorView: CuaDoctorView | null = null;
let busyAction: string | null = null;
let lastError: string | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const dotTone = (view: CuaStatusView): string => {
  if (view.readiness === 'ready') return 'ok';
  if (view.readiness === 'permissions_required') return 'warn';
  if (view.readiness === 'enterprise_blocked') return 'off';
  return view.binaryFound ? 'off' : 'err';
};

const stateLabel = (view: CuaStatusView): string => {
  if (view.readiness === 'ready') return t('stateReady');
  if (view.readiness === 'permissions_required') return t('statePermNeeded');
  if (view.readiness === 'daemon_stopped') return t('stateStopped');
  if (view.readiness === 'enterprise_blocked') return t('stateEnterprise');
  return t('stateMissing');
};

const sourceLabel = (source: CuaStatusView['binarySource']): string => {
  if (source === 'bundled') return t('sourceBundled');
  if (source === 'local') return t('sourceLocal');
  if (source === 'path') return t('sourcePath');
  return t('sourceMissing');
};

const grantBadge = (grant: CuaGrantState) => {
  if (grant === 'granted') return { label: t('permGranted'), cls: 'badge ok' };
  if (grant === 'denied') return { label: t('permDenied'), cls: 'badge warn' };
  return { label: t('permUnknown'), cls: 'badge' };
};

let pendingRead: symbol | null = null;
const loadStatus = async (): Promise<void> => {
  if (pendingRead) return;
  const read = Symbol();
  pendingRead = read;
  try {
    const res = await host.request({ method: 'GET', path: '/api/cua/status' });
    if (pendingRead !== read) return;
    if (res.status >= 400) {
      lastError = extractErrorMessage(res.body) ?? `HTTP ${res.status}`;
    } else {
      const parsed = normalizeCuaStatus(res.body);
      if (parsed) {
        statusView = parsed;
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

type CuaActionPayload = { kind: string } | { enabled: boolean };

const postCuaStatusUpdate = async (path: string, payload?: CuaActionPayload): Promise<void> => {
  const res = await host.request({
    method: 'POST',
    path,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (res.status >= 400) {
    throw new Error(extractErrorMessage(res.body) ?? `HTTP ${res.status}`);
  }
  const direct = normalizeCuaStatus(res.body);
  if (direct) {
    statusView = direct;
    return;
  }
  const wrapper = jsonRow(parseJson(res.body) ?? undefined);
  if (wrapper?.runtime) {
    const nested = normalizeCuaStatus(JSON.stringify(wrapper.runtime));
    if (nested) {
      statusView = nested;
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
  const disabled = Boolean(busyAction) || view.enterpriseBlocked;
  const facts: string[] = [];
  if (view.binaryVersion) facts.push(`v${view.binaryVersion}`);
  facts.push(sourceLabel(view.binarySource));
  facts.push(view.mode === 'embedded' ? t('modeEmbedded') : t('modeStandalone'));
  if (view.daemonPid) facts.push(`${t('metaPid')} ${view.daemonPid}`);

  const accBadge = grantBadge(view.accessibility);
  const scrBadge = grantBadge(view.screenRecording);

  const permsSection = view.platform === 'darwin'
    ? `
      <div class="divider"></div>
      <div class="step-title">${escapeHtml(t('stepPerms'))}</div>
      <div class="row between wrap">
        <span class="meta">${escapeHtml(t('permAccessibility'))}</span>
        <div class="row">
          <span class="${accBadge.cls}">${escapeHtml(accBadge.label)}</span>
          <button class="btn" data-act="perm-acc" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnGrantAccessibility'))}</button>
        </div>
      </div>
      <div class="row between wrap">
        <span class="meta">${escapeHtml(t('permScreen'))}</span>
        <div class="row">
          <span class="${scrBadge.cls}">${escapeHtml(scrBadge.label)}</span>
          <button class="btn" data-act="perm-scr" ${disabled ? 'disabled' : ''}>${escapeHtml(t('btnGrantScreen'))}</button>
        </div>
      </div>
      <div class="meta">${escapeHtml(t('permHint'))}</div>
      <div class="acts">
        <button class="btn" data-act="restart" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnRefreshPerms'))}</button>
      </div>
    `
    : '';

  const mcpStatusText = view.mcpConflict
    ? t('mcpConflict')
    : view.mcpRegistered
      ? (view.mcpEnabled ? t('mcpEnabled') : t('mcpDisabled'))
      : t('mcpUnregistered');

  const probesHtml = doctorView
    ? (doctorView.probes.length > 0
      ? doctorView.probes.map((probe) => `
        <div class="probe">
          <div class="row between">
            <b>${escapeHtml(probe.label)}</b>
            <span class="badge ${probe.status === 'ok' ? 'ok' : 'warn'}">${escapeHtml(probe.status)}</span>
          </div>
          <div class="meta">${escapeHtml(probe.message)}</div>
        </div>
      `).join('')
      : `<div class="code">${escapeHtml(doctorView.rawOutput ?? '')}</div>`)
    : `<div class="meta">${escapeHtml(t('doctorEmpty'))}</div>`;

  panel.update(`
    <div class="panel">
      <div class="card">
        <div class="row between">
          <div class="row">
            <span class="dot ${dotTone(view)}"></span>
            <span class="st">${escapeHtml(t('title'))}</span>
          </div>
          <span class="badge ${view.readiness === 'ready' ? 'ok' : view.readiness === 'permissions_required' ? 'warn' : ''}">${escapeHtml(stateLabel(view))}</span>
        </div>
        <div class="meta">${escapeHtml(t('subtitle'))}</div>
        <div class="meta">${escapeHtml(facts.join(' · '))}</div>
        ${view.socketPath ? `<div class="code">${escapeHtml(t('metaSocket'))}: ${escapeHtml(view.socketPath)}</div>` : ''}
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
          <span class="step-title">${escapeHtml(t('stepBinary'))}</span>
          <span class="badge ${view.binaryFound ? 'ok' : 'warn'}">${escapeHtml(view.binaryFound ? `${t('stepBinaryReady')}${view.binaryVersion ? ` (${view.binaryVersion})` : ''}` : t('sourceMissing'))}</span>
        </div>
        ${view.binaryPath ? `<div class="code">${escapeHtml(view.binaryPath)}</div>` : `<div class="meta">${escapeHtml(t('stepBinaryMissingHint'))}</div>`}
        ${permsSection}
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

      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('doctorHeading'))}</span>
          <div class="row">
            ${doctorView ? `<span class="badge ${doctorView.ok ? 'ok' : 'warn'}">${escapeHtml(doctorView.ok ? t('doctorPass') : t('doctorAttention'))}</span>` : ''}
            <button class="btn" data-act="doctor" ${disabled || !view.binaryFound ? 'disabled' : ''}>${escapeHtml(t('btnDoctor'))}</button>
          </div>
        </div>
        ${probesHtml}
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
    void runAction('start', () => postCuaStatusUpdate('/api/cua/daemon/start'));
  } else if (act === 'stop') {
    void runAction('stop', () => postCuaStatusUpdate('/api/cua/daemon/stop'));
  } else if (act === 'restart') {
    void runAction('restart', () => postCuaStatusUpdate('/api/cua/daemon/restart'));
  } else if (act === 'install') {
    void runAction('install', () => postCuaStatusUpdate('/api/cua/install'));
  } else if (act === 'perm-acc') {
    void runAction('perm-acc', () => postCuaStatusUpdate('/api/cua/permissions/request', { kind: 'accessibility' }));
  } else if (act === 'perm-scr') {
    void runAction('perm-scr', () => postCuaStatusUpdate('/api/cua/permissions/request', { kind: 'screenRecording' }));
  } else if (act === 'sync-mcp') {
    void runAction('sync-mcp', () => postCuaStatusUpdate('/api/cua/mcp-sync', { enabled: true }));
  } else if (act === 'doctor') {
    void runAction('doctor', async () => {
      const res = await host.request({ method: 'POST', path: '/api/cua/doctor' });
      if (res.status >= 400) {
        throw new Error(extractErrorMessage(res.body) ?? `HTTP ${res.status}`);
      }
      doctorView = normalizeCuaDoctor(res.body);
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
  void runAction('toggle-mcp', () => postCuaStatusUpdate('/api/cua/mcp-sync', { enabled }));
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
