import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { setPanelLocale, t } from './i18n.ts';
import {
  ALL_PILOT_MODES,
  parsePilotStatus,
  type DetectedWindowInfo,
  type PilotExecutionMode,
  type PilotFeedItem,
  type PilotStatusView,
} from './model.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const POLL_MS = 6_000;

const css = `
*{box-sizing:border-box}
html,body,#root{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow:hidden;overflow-wrap:anywhere}
button,select,textarea{font:inherit;color:inherit}
.shell{display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid var(--oc-border);background:var(--oc-elevated);flex:none}
.brand{display:flex;align-items:center;gap:7px;min-width:0}
.title{font-size:13.5px;font-weight:600;white-space:nowrap}
.pill-state{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--oc-muted-surface);color:var(--oc-muted);white-space:nowrap}
.pill-state.live{background:color-mix(in srgb,var(--oc-success) 15%,transparent);color:var(--oc-success);font-weight:600}
.top-acts{display:flex;align-items:center;gap:5px;flex:none}
.icon-pill{height:26px;padding:0 9px;border:1px solid var(--oc-border);border-radius:999px;background:var(--oc-bg);font-size:11.5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.icon-pill:hover:not(:disabled){background:var(--oc-hover)}
.icon-pill.on{border-color:color-mix(in srgb,var(--oc-success) 45%,var(--oc-border));background:color-mix(in srgb,var(--oc-success) 14%,transparent);color:var(--oc-success);font-weight:600}
.icon-pill.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 30%,var(--oc-border))}
.icon-pill:disabled{opacity:.45;cursor:default}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.off{background:var(--oc-muted)}
.dot.err{background:var(--oc-error)}
.banner{padding:6px 14px;font-size:11.5px;background:color-mix(in srgb,var(--oc-warning) 14%,var(--oc-elevated));color:var(--oc-warning-text);border-bottom:1px solid var(--oc-border);flex:none}
.banner:empty{display:none}

/* Live Recognition Monitor */
.monitor{padding:10px 14px;border-bottom:1px solid var(--oc-border);background:color-mix(in srgb,var(--oc-elevated) 65%,var(--oc-bg));flex:none;display:flex;flex-direction:column;gap:8px}
.mon-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.mon-title{font-size:11.5px;font-weight:600;color:var(--oc-muted);letter-spacing:.01em}
.mon-body{display:flex;gap:10px;align-items:stretch}
.thumb-box{width:116px;height:74px;border-radius:8px;border:1px solid var(--oc-border);background:var(--oc-bg);overflow:hidden;flex:none;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center;text-align:center;padding:4px}
.thumb-box img{width:100%;height:100%;object-fit:cover;display:block}
.thumb-badge{position:absolute;bottom:3px;right:3px;font-size:9.5px;padding:1px 5px;border-radius:4px;background:rgb(0 0 0/.68);color:#fff}
.mon-info{display:flex;flex-direction:column;justify-content:space-between;gap:4px;min-width:0;flex:1}
.focus-line{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.voice-line{font-size:11px;color:var(--oc-muted);display:flex;align-items:center;gap:5px}
.voice-line.speaking{color:var(--oc-success);font-weight:600}
.win-chips{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.win-chip{height:21px;padding:0 7px;border:1px solid var(--oc-border);border-radius:6px;background:var(--oc-bg);font-size:10.5px;cursor:pointer;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.win-chip:hover{background:var(--oc-hover);border-color:var(--oc-primary)}

/* Chat & Recognition Timeline */
.stream{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.welcome{margin:auto 0;padding:16px 14px;border:1px dashed var(--oc-border);border-radius:11px;background:var(--oc-elevated);display:flex;flex-direction:column;gap:9px}
.welcome-title{font-size:13.5px;font-weight:600}
.welcome-desc{font-size:12px;color:var(--oc-muted)}
.prompt-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.prompt-chip{padding:5px 10px;border:1px solid var(--oc-border);border-radius:999px;background:var(--oc-bg);font-size:11.5px;cursor:pointer}
.prompt-chip:hover{background:var(--oc-hover);border-color:var(--oc-primary)}

.msg-row{display:flex;flex-direction:column;gap:4px}
.msg-row.user{align-items:flex-end}
.msg-row.assistant{align-items:flex-start}
.bubble-user{max-width:86%;padding:8px 11px;border-radius:12px 12px 3px 12px;background:var(--oc-primary);color:var(--oc-primary-fg);font-size:12.5px;white-space:pre-wrap}
.bubble-sub{font-size:10.5px;color:var(--oc-muted)}
.card-msg{width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--oc-border);background:var(--oc-elevated);display:flex;flex-direction:column;gap:7px}
.card-msg.approval{border-color:color-mix(in srgb,var(--oc-warning) 55%,var(--oc-border))}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.lane-tag{font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:6px;background:var(--oc-muted-surface);color:var(--oc-muted)}
.lane-tag.rec{background:color-mix(in srgb,var(--oc-primary) 15%,transparent);color:var(--oc-fg)}
.card-text{font-size:12.5px;white-space:pre-wrap;line-height:1.5}
.card-thumb{width:100%;max-height:156px;object-fit:cover;border-radius:7px;border:1px solid var(--oc-border);cursor:pointer}

/* Persistent Bottom Composer */
.composer{flex:none;padding:9px 12px 11px;border-top:1px solid var(--oc-border);background:var(--oc-elevated);display:flex;flex-direction:column;gap:7px}
.comp-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.comp-left{display:flex;align-items:center;gap:6px}
.mode-select{height:24px;padding:0 7px;border:1px solid var(--oc-border);border-radius:6px;background:var(--oc-bg);font-size:11px;cursor:pointer}
.chk-pill{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--oc-border);border-radius:6px;background:var(--oc-bg);font-size:11px;cursor:pointer;user-select:none}
.chk-pill.active{border-color:var(--oc-primary);background:color-mix(in srgb,var(--oc-primary) 12%,transparent);font-weight:600}
.link-btn{border:none;background:transparent;font-size:11px;color:var(--oc-muted);cursor:pointer;padding:2px 4px}
.link-btn:hover{color:var(--oc-fg)}
.comp-input-row{display:flex;gap:7px;align-items:flex-end}
.chat-input{flex:1;min-height:36px;max-height:96px;resize:none;padding:7px 10px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-bg);font-size:12.5px;line-height:1.4;outline:none}
.chat-input:focus{border-color:var(--oc-primary)}
.send-btn{height:36px;padding:0 13px;border:none;border-radius:9px;background:var(--oc-primary);color:var(--oc-primary-fg);font-size:12.5px;font-weight:600;cursor:pointer;flex:none}
.send-btn:disabled{opacity:.45;cursor:default}

/* Settings Drawer */
.settings-pane{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.card{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.between{justify-content:space-between}
.sec-title{font-size:12px;font-weight:600}
.meta{font-size:11.5px;color:var(--oc-muted)}
.acts{display:flex;flex-wrap:wrap;gap:6px}
.btn{height:26px;padding:0 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;cursor:pointer;white-space:nowrap}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.mode-list{display:flex;flex-direction:column;gap:5px}
.mode-btn{display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);text-align:left;font-size:11.5px;cursor:pointer}
.mode-btn.active{border-color:var(--oc-primary);background:color-mix(in srgb,var(--oc-primary) 12%,transparent);font-weight:600}
.probe{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg)}
.hidden{display:none!important}
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);

// Build persistent DOM skeleton once so `<textarea>` never loses focus or Chinese IME composition during polls!
root.innerHTML = `
  <div class="shell">
    <header id="sp-topbar" class="topbar"></header>
    <div id="sp-banner" class="banner"></div>
    <section id="sp-monitor" class="monitor"></section>
    <main id="sp-stream" class="stream"></main>
    <section id="sp-settings" class="settings-pane hidden"></section>
    <footer id="sp-composer" class="composer">
      <div class="comp-bar">
        <div class="comp-left">
          <select id="sp-mode-select" class="mode-select"></select>
          <button type="button" id="sp-attach-btn" class="chk-pill active"></button>
        </div>
        <button type="button" id="sp-clear-btn" class="link-btn"></button>
      </div>
      <div class="comp-input-row">
        <textarea id="sp-input" class="chat-input" rows="1"></textarea>
        <button type="button" id="sp-send" class="send-btn"></button>
      </div>
    </footer>
  </div>
`;

const topbarEl = document.getElementById('sp-topbar')!;
const bannerEl = document.getElementById('sp-banner')!;
const monitorEl = document.getElementById('sp-monitor')!;
const streamEl = document.getElementById('sp-stream')!;
const settingsEl = document.getElementById('sp-settings')!;
const composerEl = document.getElementById('sp-composer')!;
const modeSelectEl = document.getElementById('sp-mode-select') as HTMLSelectElement;
const attachBtnEl = document.getElementById('sp-attach-btn') as HTMLButtonElement;
const clearBtnEl = document.getElementById('sp-clear-btn') as HTMLButtonElement;
const inputEl = document.getElementById('sp-input') as HTMLTextAreaElement;
const sendBtnEl = document.getElementById('sp-send') as HTMLButtonElement;

let statusView: PilotStatusView | null = null;
let activeTab: 'main' | 'settings' = 'main';
let attachScreen = true;
let busyAction: string | null = null;
let connectionLost = false;
let lastError: string | null = null;
let autoRecognizedOnce = false;
let lastRenderedFeedKey = '';
let lastFeedCount = 0;
let isImeComposing = false;

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatRichText = (text: string): string =>
  escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

const dotTone = (view: PilotStatusView | null): string => {
  if (!view || connectionLost) return 'warn';
  if (view.readiness === 'ready') return 'ok';
  if (view.readiness === 'permissions_required') return 'warn';
  if (view.readiness === 'binary_missing') return 'err';
  return 'off';
};

const statePillText = (view: PilotStatusView | null): string => {
  if (!view) return '…';
  if (view.micActive) return t('stateListening');
  if (view.watchActive) return t('stateWatching');
  if (view.readiness === 'ready') return t('stateReady');
  if (view.readiness === 'permissions_required') return t('statePermNeeded');
  if (view.readiness === 'binary_missing') return t('stateMissing');
  if (view.readiness === 'enterprise_blocked') return t('stateEnterprise');
  return t('stateStopped');
};

const isNetworkDisconnectError = (msg: string): boolean =>
  /request failed|failed to fetch|load failed|networkerror/i.test(msg);

const loadStatus = async (): Promise<void> => {
  try {
    const res = await host.request({ method: 'GET', path: '/api/superpilot/status' });
    if (res.status < 400) {
      const parsed = parsePilotStatus(res.body);
      if (parsed) {
        statusView = parsed;
        connectionLost = false;
        lastError = null;
        render();
        if (!autoRecognizedOnce && parsed.readiness === 'ready' && !parsed.perception) {
          autoRecognizedOnce = true;
          void runAction('auto-recognize', '/api/superpilot/recognize', { recordInFeed: true });
        }
        return;
      }
    }
    lastError = `HTTP ${res.status}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isNetworkDisconnectError(msg)) {
      connectionLost = true;
      lastError = null;
    } else {
      lastError = msg;
    }
  }
  render();
};

const runAction = async (
  name: string,
  apiPath: string,
  payload?: Record<string, unknown>,
  scrollStreamToBottom = false,
): Promise<void> => {
  if (busyAction) return;
  busyAction = name;
  lastError = null;
  render();
  try {
    const res = await host.request({
      method: 'POST',
      path: apiPath,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status}`);
    }
    connectionLost = false;
    const updated = parsePilotStatus(res.body);
    if (updated) {
      statusView = updated;
    } else {
      await loadStatus();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isNetworkDisconnectError(msg)) {
      connectionLost = true;
    } else {
      lastError = msg;
      void host.toast({ kind: 'error', message: t('actionFailed') }).catch(() => {});
    }
  } finally {
    busyAction = null;
    render(scrollStreamToBottom);
  }
};

const SVG = {
  eye: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  mic: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`,
  stop: `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`,
  gear: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`,
  target: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/></svg>`,
  refresh: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><polyline points="21 3 21 8 16 8"/></svg>`,
  shield: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>`,
  bolt: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  frame: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>`,
};

const renderWindowChips = (windows: DetectedWindowInfo[]): string => {
  if (!windows.length) return '';
  return `<div class="win-chips">
    ${windows
      .slice(0, 4)
      .map((w) => {
        const label = `${w.owner_name}${w.window_title && !w.masked ? ` · ${w.window_title.slice(0, 10)}` : ''}`;
        return `<button type="button" class="win-chip" data-highlight-win="${escapeHtml(w.owner_name)}" title="${escapeHtml(t('clickToHighlight'))} ${escapeHtml(label)}">${SVG.target} ${escapeHtml(label)}</button>`;
      })
      .join('')}
  </div>`;
};

const renderFeedItem = (item: PilotFeedItem, disabled: boolean): string => {
  if (item.kind === 'user') {
    return `<div class="msg-row user">
      <div class="bubble-user">${escapeHtml(item.text)}</div>
      ${item.attachedScreen ? `<span class="bubble-sub">${SVG.frame} ${escapeHtml(t('attachScreen'))}</span>` : ''}
    </div>`;
  }

  if (item.kind === 'recognition') {
    return `<div class="msg-row assistant">
      <div class="card-msg">
        <div class="card-head">
          <span class="lane-tag rec">${SVG.eye} ${escapeHtml(item.title || t('monitorTitle'))}</span>
          ${item.resolution ? `<span class="bubble-sub">${escapeHtml(item.resolution)}</span>` : ''}
        </div>
        ${item.thumbnailDataUrl ? `<img class="card-thumb" data-act="recognize" src="${item.thumbnailDataUrl}" alt="screen" />` : ''}
        <div class="card-text">${formatRichText(item.text)}</div>
        ${item.windows?.length ? renderWindowChips(item.windows) : ''}
      </div>
    </div>`;
  }

  if (item.kind === 'approval') {
    const state = item.approvalState || 'pending';
    return `<div class="msg-row assistant">
      <div class="card-msg approval">
        <div class="card-head">
          <span class="lane-tag">${SVG.shield} ${escapeHtml(item.lane || 'SafetyGate')}</span>
          ${state !== 'pending' ? `<span class="bubble-sub">${escapeHtml(t(`${state}Badge`))}</span>` : ''}
        </div>
        <div class="card-text">${formatRichText(item.text)}</div>
        ${
          state === 'pending' && item.ticketId
            ? `<div class="acts">
                <button type="button" class="btn pri" data-approve-ticket="${escapeHtml(item.ticketId)}" ${disabled ? 'disabled' : ''}>${escapeHtml(t('approveBtn'))}</button>
                <button type="button" class="btn" data-reject-ticket="${escapeHtml(item.ticketId)}" ${disabled ? 'disabled' : ''}>${escapeHtml(t('rejectBtn'))}</button>
              </div>`
            : ''
        }
      </div>
    </div>`;
  }

  if (item.kind === 'workspace') {
    return `<div class="msg-row assistant">
      <div class="card-msg">
        <div class="card-head">
          <span class="lane-tag">${SVG.bolt} ${escapeHtml(item.lane || 'Workspace')}</span>
        </div>
        <div class="card-text">${formatRichText(item.text)}</div>
        ${
          item.composeText
            ? `<div class="acts">
                <button type="button" class="btn pri" data-compose="${escapeHtml(item.composeText)}">↗ ${escapeHtml(t('composeToMain'))}</button>
              </div>`
            : ''
        }
      </div>
    </div>`;
  }

  return `<div class="msg-row assistant">
    <div class="card-msg">
      <div class="card-head">
        <span class="lane-tag">${SVG.bolt} ${escapeHtml(item.lane || 'SuperPilot')}</span>
      </div>
      <div class="card-text">${formatRichText(item.text)}</div>
    </div>
  </div>`;
};

function render(forceScrollBottom = false): void {
  const view = statusView;
  const disabled = Boolean(busyAction);
  const live = Boolean(view?.running && (view.watchActive || view.micActive || view.readiness === 'ready'));

  // 1. Topbar
  if (activeTab === 'settings') {
    topbarEl.innerHTML = `
      <div class="brand">
        <span class="dot ${dotTone(view)}"></span>
        <span class="title">${escapeHtml(t('settingsTitle'))}</span>
      </div>
      <div class="top-acts">
        <button type="button" class="icon-pill" data-tab="main">← ${escapeHtml(t('backToMain'))}</button>
      </div>
    `;
  } else {
    topbarEl.innerHTML = `
      <div class="brand">
        <span class="dot ${dotTone(view)}"></span>
        <span class="title">${escapeHtml(t('title'))}</span>
        <span class="pill-state ${live ? 'live' : ''}">${escapeHtml(statePillText(view))}</span>
      </div>
      <div class="top-acts">
        <button type="button" class="icon-pill ${view?.watchActive ? 'on' : ''}" data-act="toggle-watch-pill" ${disabled ? 'disabled' : ''}>${SVG.eye}<span>${escapeHtml(t('btnWatchShort'))}</span></button>
        <button type="button" class="icon-pill ${view?.micActive ? 'on' : ''}" data-act="toggle-mic-pill" ${disabled ? 'disabled' : ''}>${SVG.mic}<span>${escapeHtml(t('btnMicShort'))}</span></button>
        <button type="button" class="icon-pill danger" data-act="estop" title="${escapeHtml(t('emergencyStop'))}" ${disabled ? 'disabled' : ''}>${SVG.stop}</button>
        <button type="button" class="icon-pill" data-tab="settings" title="${escapeHtml(t('settingsTitle'))}">${SVG.gear}<span>${escapeHtml(t('btnSettingsShort'))}</span></button>
      </div>
    `;
  }

  // 2. Connection / Error Banner
  if (connectionLost) {
    bannerEl.textContent = t('reconnecting');
  } else if (lastError) {
    bannerEl.textContent = lastError;
  } else {
    bannerEl.textContent = '';
  }

  // Toggle Main vs Settings visibility
  const showMain = activeTab === 'main';
  monitorEl.classList.toggle('hidden', !showMain);
  streamEl.classList.toggle('hidden', !showMain);
  composerEl.classList.toggle('hidden', !showMain);
  settingsEl.classList.toggle('hidden', showMain);

  if (!view) {
    monitorEl.innerHTML = `<div class="meta">Loading SuperPilot…</div>`;
    return;
  }

  // 3. Live Recognition Monitor (Main View)
  const p = view.perception;
  const front = p?.frontmostWindow;
  const focusText = front
    ? `${front.owner_name}${front.window_title ? ` · ${front.window_title}` : ''}`
    : t('noFrameYet');
  const vt = view.voiceTelemetry;
  const voiceStatus = view.micActive
    ? `${vt.speechActive ? `${t('speechDetected')}` : `${t('micStatusOn')}`} · ${vt.speechSegments} ${t('segmentsCount')}`
    : `${t('micStatusOff')}`;

  monitorEl.innerHTML = `
    <div class="mon-head">
      <span class="mon-title">${escapeHtml(t('monitorTitle'))}</span>
      <button type="button" class="btn" style="height:22px;font-size:11px;padding:0 8px" data-act="recognize" ${disabled ? 'disabled' : ''}>${SVG.refresh} ${escapeHtml(t('refreshRecognize'))}</button>
    </div>
    <div class="mon-body">
      <div class="thumb-box" data-act="recognize" title="${escapeHtml(t('refreshRecognize'))}">
        ${
          p?.thumbnailDataUrl
            ? `<img src="${p.thumbnailDataUrl}" alt="live screen" /><span class="thumb-badge">${p.width}×${p.height}</span>`
            : `<span class="meta" style="font-size:10.5px">${escapeHtml(t('noFrameYet'))}</span>`
        }
      </div>
      <div class="mon-info">
        <div class="focus-line" title="${escapeHtml(focusText)}">${escapeHtml(t('focusWindow'))}: ${escapeHtml(focusText)}</div>
        <div class="voice-line ${vt.speechActive ? 'speaking' : ''}">${escapeHtml(voiceStatus)}</div>
        ${
          p?.activeWindows?.length
            ? renderWindowChips(p.activeWindows)
            : `<div class="meta" style="font-size:11px">${
                (p?.maskedWindows ?? view.maskedWindows) > 0
                  ? `${escapeHtml(t('privacyMasked'))}: ${p?.maskedWindows ?? view.maskedWindows}`
                  : escapeHtml(t('privacyClean'))
              }</div>`
        }
      </div>
    </div>
  `;

  // 4. Chat & Recognition Timeline (preserve scroll position unless new items arrived!)
  const feedKey = JSON.stringify(
    view.feed.map((f) => [f.id, f.approvalState, f.text.length]),
  ) + `|${disabled}`;

  if (feedKey !== lastRenderedFeedKey) {
    const wasNearBottom =
      streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 60;
    const prevTop = streamEl.scrollTop;
    const addedNew = view.feed.length > lastFeedCount;
    lastFeedCount = view.feed.length;
    lastRenderedFeedKey = feedKey;

    if (view.feed.length === 0) {
      streamEl.innerHTML = `
        <div class="welcome">
          <div class="welcome-title">${escapeHtml(t('emptyWelcomeTitle'))}</div>
          <div class="welcome-desc">${escapeHtml(t('emptyWelcomeDesc'))}</div>
          <div class="prompt-chips">
            <button type="button" class="prompt-chip" data-prompt="${escapeHtml(t('chipRecognize'))}">${SVG.eye} ${escapeHtml(t('chipRecognize'))}</button>
            <button type="button" class="prompt-chip" data-prompt="${escapeHtml(t('chipHighlight'))}">${SVG.target} ${escapeHtml(t('chipHighlight'))}</button>
            <button type="button" class="prompt-chip" data-prompt="${escapeHtml(t('chipScroll'))}">${SVG.bolt} ${escapeHtml(t('chipScroll'))}</button>
            <button type="button" class="prompt-chip" data-prompt="press cmd+q">${SVG.shield} ${escapeHtml(t('chipGuard'))}</button>
          </div>
        </div>
      `;
    } else {
      streamEl.innerHTML = view.feed.map((item) => renderFeedItem(item, disabled)).join('');
    }

    if (forceScrollBottom || addedNew || wasNearBottom) {
      streamEl.scrollTop = streamEl.scrollHeight;
    } else {
      streamEl.scrollTop = prevTop;
    }
  }

  // 5. Update Composer labels/controls IN-PLACE without touching `<textarea>` value or selection!
  const desiredOptions = ALL_PILOT_MODES.map(
    (m) => `<option value="${m}">${escapeHtml(t(`modeShort_${m}`))}</option>`,
  ).join('');
  if (modeSelectEl.innerHTML !== desiredOptions) {
    modeSelectEl.innerHTML = desiredOptions;
  }
  if (modeSelectEl.value !== view.mode) {
    modeSelectEl.value = view.mode;
  }
  modeSelectEl.disabled = disabled;

  attachBtnEl.innerHTML = `${SVG.frame}<span>${escapeHtml(t('attachScreen'))}</span>`;
  attachBtnEl.classList.toggle('active', attachScreen);
  clearBtnEl.textContent = view.feed.length > 0 ? t('clearChat') : '';
  clearBtnEl.style.display = view.feed.length > 0 ? 'inline-block' : 'none';
  if (inputEl.placeholder !== t('inputPlaceholder')) {
    inputEl.placeholder = t('inputPlaceholder');
  }
  sendBtnEl.textContent = t('sendBtn');
  sendBtnEl.disabled = disabled;

  // 6. Settings Drawer
  const modesHtml = ALL_PILOT_MODES.map((m) => {
    const active = view.mode === m ? 'active' : '';
    return `<button type="button" class="mode-btn ${active}" data-mode="${m}" ${disabled ? 'disabled' : ''}>
      <span>${escapeHtml(t(`mode_${m}`))}</span>
      <span>${view.mode === m ? '●' : ''}</span>
    </button>`;
  }).join('');

  const probesHtml = view.probes
    .map(
      (pr) => `<div class="probe">
      <div class="row between">
        <span class="sec-title">${escapeHtml(pr.label)}</span>
        <span class="dot ${pr.status === 'ok' ? 'ok' : pr.status === 'err' ? 'err' : 'warn'}"></span>
      </div>
      <div class="meta">${escapeHtml(pr.message)}</div>
    </div>`,
    )
    .join('');

  settingsEl.innerHTML = `
    <div class="card">
      <div class="row between">
        <span class="sec-title">${escapeHtml(t('title'))}${view.version ? ` · v${escapeHtml(view.version)}` : ''}</span>
        <span class="meta">${escapeHtml(view.fastModel)}</span>
      </div>
      <div class="meta">${escapeHtml(t('subtitle'))}</div>
      <div class="meta">${escapeHtml(t('unihubManaged'))}</div>
      <div class="acts">
        <button type="button" class="btn pri" data-act="start" ${disabled ? 'disabled' : ''}>${escapeHtml(view.running ? t('restartDaemon') : t('startDaemon'))}</button>
        ${view.running ? `<button type="button" class="btn" data-act="stop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('stopDaemon'))}</button>` : ''}
        <button type="button" class="btn" data-act="hud" ${disabled ? 'disabled' : ''}>${escapeHtml(t('testHud'))}</button>
        <button type="button" class="btn danger" data-act="estop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('emergencyStop'))}</button>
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
  `;
}

const submitChatMessage = async (rawText?: string): Promise<void> => {
  const text = (rawText ?? inputEl.value).trim();
  if (!text || busyAction) return;
  if (rawText === undefined) {
    inputEl.value = '';
    inputEl.style.height = 'auto';
  }
  await runAction('chat', '/api/superpilot/chat', { text, attachScreen }, true);
};

// Persistent composer listeners
inputEl.addEventListener('compositionstart', () => {
  isImeComposing = true;
});
inputEl.addEventListener('compositionend', () => {
  isImeComposing = false;
});
inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto';
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 96)}px`;
});
inputEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey && !isImeComposing && !ev.isComposing) {
    ev.preventDefault();
    void submitChatMessage();
  }
});
sendBtnEl.addEventListener('click', () => {
  void submitChatMessage();
});
attachBtnEl.addEventListener('click', () => {
  attachScreen = !attachScreen;
  render();
});
clearBtnEl.addEventListener('click', () => {
  void runAction('clear-feed', '/api/superpilot/feed/clear');
});
modeSelectEl.addEventListener('change', () => {
  const mode = modeSelectEl.value as PilotExecutionMode;
  void runAction(`mode:${mode}`, '/api/superpilot/mode', { mode });
});

// Delegated click handler across topbar, monitor, chat stream, and settings drawer
root.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const tabBtn = target.closest<HTMLButtonElement>('button[data-tab]');
  if (tabBtn) {
    activeTab = tabBtn.dataset.tab === 'settings' ? 'settings' : 'main';
    render();
    return;
  }

  const promptBtn = target.closest<HTMLButtonElement>('button[data-prompt]');
  if (promptBtn && promptBtn.dataset.prompt) {
    void submitChatMessage(promptBtn.dataset.prompt);
    return;
  }

  const winChip = target.closest<HTMLButtonElement>('button[data-highlight-win]');
  if (winChip && winChip.dataset.highlightWin) {
    void runAction('highlight', '/api/superpilot/highlight', {
      queryText: winChip.dataset.highlightWin,
    });
    return;
  }

  const approveBtn = target.closest<HTMLButtonElement>('button[data-approve-ticket]');
  if (approveBtn && approveBtn.dataset.approveTicket) {
    void runAction(
      'approve',
      '/api/superpilot/approve',
      { ticketId: approveBtn.dataset.approveTicket, approve: true },
      true,
    );
    return;
  }

  const rejectBtn = target.closest<HTMLButtonElement>('button[data-reject-ticket]');
  if (rejectBtn && rejectBtn.dataset.rejectTicket) {
    void runAction(
      'reject',
      '/api/superpilot/approve',
      { ticketId: rejectBtn.dataset.rejectTicket, approve: false },
      true,
    );
    return;
  }

  const composeBtn = target.closest<HTMLButtonElement>('button[data-compose]');
  if (composeBtn && composeBtn.dataset.compose) {
    void host
      .compose({ text: composeBtn.dataset.compose })
      .then(() => host.toast({ kind: 'success', message: t('toastComposed') }))
      .catch(() => {});
    return;
  }

  const modeBtn = target.closest<HTMLButtonElement>('button[data-mode]');
  if (modeBtn && !modeBtn.disabled) {
    const mode = modeBtn.dataset.mode as PilotExecutionMode;
    void runAction(`mode:${mode}`, '/api/superpilot/mode', { mode });
    return;
  }

  const actEl = target.closest<HTMLElement>('[data-act]');
  if (!actEl || (actEl instanceof HTMLButtonElement && actEl.disabled)) return;
  const act = actEl.dataset.act;
  if (act === 'recognize') {
    void runAction('recognize', '/api/superpilot/recognize', { recordInFeed: true }, true);
  } else if (act === 'toggle-watch-pill') {
    void runAction('watch', '/api/superpilot/watch', { enable: !statusView?.watchActive });
  } else if (act === 'toggle-mic-pill') {
    void runAction('mic', '/api/superpilot/mic', { enable: !statusView?.micActive });
  } else if (act === 'refresh') {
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
