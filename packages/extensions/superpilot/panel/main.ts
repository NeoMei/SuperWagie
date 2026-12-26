import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { createPanelRenderer } from '../../shared/control-panel.ts';
import { setPanelLocale, t } from './i18n.ts';
import {
  ALL_PILOT_MODES,
  parsePilotStatus,
  type PilotExecutionMode,
  type PilotStatusView,
} from './model.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const panel = createPanelRenderer(root);
const POLL_MS = 10_000;

const css = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow-wrap:anywhere}
button{font:inherit;color:inherit}
.panel{display:flex;flex-direction:column;gap:10px;padding:16px;height:100%;overflow:auto}
.card{display:flex;flex-direction:column;gap:8px;padding:12px 13px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.between{justify-content:space-between}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.off{background:var(--oc-muted);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-muted) 14%,transparent)}
.dot.err{background:var(--oc-error);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-error) 15%,transparent)}
.st{font-size:14px;font-weight:600;letter-spacing:-.01em}
.sec-title{font-size:12px;font-weight:600}
.meta{font-size:11.5px;color:var(--oc-muted)}
.error{font-size:11.5px;color:var(--oc-error-text)}
.acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.btn{height:27px;padding:0 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;white-space:nowrap;cursor:pointer}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn:disabled{opacity:.45;cursor:default}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);box-shadow:0 1px 2px rgb(0 0 0/.2);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.mode-list{display:flex;flex-direction:column;gap:5px}
.mode-btn{display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);text-align:left;font-size:12px;cursor:pointer}
.mode-btn.active{border-color:var(--oc-primary);background:color-mix(in srgb,var(--oc-primary) 12%,transparent);font-weight:600}
.probe{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg)}
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);

let statusView: PilotStatusView | null = null;
let busyAction: string | null = null;
let lastError: string | null = null;

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const dotTone = (view: PilotStatusView): string => {
  if (view.readiness === 'ready') return 'ok';
  if (view.readiness === 'permissions_required') return 'warn';
  if (view.readiness === 'binary_missing') return 'err';
  return 'off';
};

const stateLabel = (view: PilotStatusView): string => {
  if (view.readiness === 'ready') return t('stateReady');
  if (view.readiness === 'permissions_required') return t('statePermNeeded');
  if (view.readiness === 'binary_missing') return t('stateMissing');
  if (view.readiness === 'enterprise_blocked') return t('stateEnterprise');
  return t('stateStopped');
};

const loadStatus = async (): Promise<void> => {
  try {
    const res = await host.request({ method: 'GET', path: '/api/superpilot/status' });
    if (res.status < 400) {
      const parsed = parsePilotStatus(res.body);
      if (parsed) {
        statusView = parsed;
        lastError = null;
      }
    } else {
      lastError = `HTTP ${res.status}`;
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }
  render();
};

const runAction = async (name: string, path: string, payload?: Record<string, unknown>): Promise<void> => {
  if (busyAction) return;
  busyAction = name;
  lastError = null;
  render();
  try {
    const res = await host.request({
      method: 'POST',
      path,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status}`);
    }
    const updated = parsePilotStatus(res.body);
    if (updated) {
      statusView = updated;
    } else {
      await loadStatus();
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    void host.toast({ kind: 'error', message: t('actionFailed') }).catch(() => {});
  } finally {
    busyAction = null;
    render();
  }
};

function render(): void {
  const view = statusView;
  const disabled = Boolean(busyAction);

  if (!view) {
    panel.pending(lastError, 'Retry');
    return;
  }

  const modesHtml = ALL_PILOT_MODES.map((m) => {
    const active = view.mode === m ? 'active' : '';
    return `<button class="mode-btn ${active}" data-mode="${m}" ${disabled ? 'disabled' : ''}>
      <span>${escapeHtml(t(`mode_${m}`))}</span>
      <span>${view.mode === m ? '●' : ''}</span>
    </button>`;
  }).join('');

  const probesHtml = view.probes
    .map(
      (p) => `<div class="probe">
      <div class="row between">
        <span class="sec-title">${escapeHtml(p.label)}</span>
        <span class="dot ${p.status === 'ok' ? 'ok' : p.status === 'err' ? 'err' : 'warn'}"></span>
      </div>
      <div class="meta">${escapeHtml(p.message)}</div>
    </div>`,
    )
    .join('');

  panel.update(`
    <div class="panel">
      <div class="card">
        <div class="row between">
          <div class="row">
            <span class="dot ${dotTone(view)}"></span>
            <span class="st">${escapeHtml(t('title'))}</span>
          </div>
          <span class="meta">${escapeHtml(stateLabel(view))}${view.version ? ` · v${escapeHtml(view.version)}` : ''}</span>
        </div>
        <div class="meta">${escapeHtml(t('subtitle'))}</div>
        <div class="meta">${escapeHtml(t('unihubManaged'))} · ${escapeHtml(view.fastModel)}</div>
        ${lastError ? `<div class="error">${escapeHtml(lastError)}</div>` : ''}
        <div class="acts">
          <button class="btn pri" data-act="start" ${disabled ? 'disabled' : ''}>${escapeHtml(view.running ? t('restartDaemon') : t('startDaemon'))}</button>
          ${view.running ? `<button class="btn" data-act="stop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('stopDaemon'))}</button>` : ''}
          <button class="btn" data-act="hud" ${disabled ? 'disabled' : ''}>${escapeHtml(t('testHud'))}</button>
          <button class="btn danger" data-act="estop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('emergencyStop'))}</button>
        </div>
      </div>

      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('mcpMount'))}</span>
          <input type="checkbox" class="sw" data-toggle="mcp" ${view.mcpEnabled ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('watchScreen'))}</span>
          <input type="checkbox" class="sw" data-toggle="watch" ${view.watchActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('liveMic'))}</span>
          <input type="checkbox" class="sw" data-toggle="mic" ${view.micActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('modeTitle'))}</div>
        <div class="mode-list">${modesHtml}</div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('memoryTitle'))}</div>
        <div class="meta">
          Turns: ${view.memoryTurns} · Tokens: ${view.memoryTokens} / ${view.memoryBudget}
          · Ring Frames: ${view.storedFrames} · Masked Windows: ${view.maskedWindows}
        </div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('driversTitle'))}</div>
        ${probesHtml}
      </div>
    </div>
  `);
}

root.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const modeBtn = target.closest<HTMLButtonElement>('button[data-mode]');
  if (modeBtn && !modeBtn.disabled) {
    const mode = modeBtn.dataset.mode as PilotExecutionMode;
    void runAction(`mode:${mode}`, '/api/superpilot/mode', { mode });
    return;
  }

  const actBtn = target.closest<HTMLButtonElement>('button[data-act]');
  if (!actBtn || actBtn.disabled) return;
  const act = actBtn.dataset.act;
  if (act === 'refresh') {
    void loadStatus();
  } else if (act === 'start') {
    void runAction('start', statusView?.running ? '/api/superpilot/daemon/restart' : '/api/superpilot/daemon/start');
  } else if (act === 'stop') {
    void runAction('stop', '/api/superpilot/daemon/stop');
  } else if (act === 'estop') {
    void runAction('estop', '/api/superpilot/emergency-stop');
  } else if (act === 'hud') {
    void runAction('hud', '/api/superpilot/hud', {
      op: 'circle',
      x: 540,
      y: 360,
      radius: 48,
      label: 'SuperPilot Ready',
      ttl_ms: 2500,
    });
  }
});

root.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const toggle = target.dataset.toggle;
  if (toggle === 'mcp') {
    void runAction('mcp', '/api/superpilot/mcp-sync', { enabled: target.checked });
  } else if (toggle === 'watch') {
    void runAction('watch', '/api/superpilot/watch', { enable: target.checked });
  } else if (toggle === 'mic') {
    void runAction('mic', '/api/superpilot/mic', { enable: target.checked });
  }
});

let pollTimer: ReturnType<typeof setInterval> | null = null;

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
