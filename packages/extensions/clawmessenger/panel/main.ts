import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

// The guest panel is a sandbox without allow-same-origin, so it cannot embed
// the real web app in an iframe (the desktop shell blocks such navigation).
// Instead this is a launcher: one button asks the host to open the web app in
// the built-in browser panel, where it renders as a normal top-level page.
const WEB_URL = 'https://agentsbb.quukk.com';

const host = connectHost();
const root = document.querySelector<HTMLDivElement>('#root');
if (!root) throw new Error('missing root');

const ZH = {
  title: '虾说工作台',
  subtitle: '多智能体圆桌讨论',
  launch: '打开工作台',
  hint: '将在内置浏览器中打开 agentsbb.quukk.com',
  daemon: '守护进程',
  running: '运行中',
  stopped: '已停止',
  node: '节点',
  version: '版本',
  offline: '本地服务不可用（不影响打开网页）',
  toastOpened: '已在内置浏览器中打开',
  toastFailed: '打开失败，请在系统浏览器中访问',
} as const;

const EN = {
  title: 'ClawMessenger',
  subtitle: 'Multi-agent roundtable',
  launch: 'Open workspace',
  hint: 'Opens agentsbb.quukk.com in the built-in browser',
  daemon: 'Daemon',
  running: 'Running',
  stopped: 'Stopped',
  node: 'Node',
  version: 'Version',
  offline: 'Local service unavailable (web still opens)',
  toastOpened: 'Opened in the built-in browser',
  toastFailed: 'Failed to open; visit the URL in your browser',
} as const;

type Lang = 'zh' | 'en';
type Key = keyof typeof ZH;
const copy: Record<Lang, Record<Key, string>> = { zh: ZH, en: EN };
let lang: Lang = 'zh';
const t = (key: Key): string => copy[lang][key] ?? key;

const css = `
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:12px;line-height:1.5}
#root{display:flex;flex-direction:column;gap:14px;padding:18px;overflow:auto;height:100%}
.hero{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.brand{display:flex;align-items:center;gap:10px}
.brand h1{margin:0;font-size:18px;font-weight:600;letter-spacing:.3px}
.brand .logo{width:30px;height:30px;border-radius:9px;background:var(--oc-primary);color:var(--oc-primary-fg);display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;flex:none}
.sub{margin:0;color:var(--oc-muted);font-size:12px}
.launch{height:34px;padding:0 16px;border:1px solid transparent;border-radius:9px;background:var(--oc-primary);color:var(--oc-primary-fg);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.launch:hover{filter:brightness(1.06)}
.launch:disabled{opacity:.6;cursor:default}
.hint{margin:0;color:var(--oc-muted);font-size:11px;word-break:break-all}
.card{border:1px solid var(--oc-border);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}
.card h2{margin:0;font-size:13px;font-weight:600}
.row{display:flex;align-items:center;gap:8px;font-size:12px}
.row .k{color:var(--oc-muted);min-width:52px}
.dot{width:7px;height:7px;border-radius:50%;flex:none}.dot.ok{background:var(--oc-success)}.dot.off{background:var(--oc-muted)}
.v{color:var(--oc-fg);word-break:break-all}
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

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const asRow = (value: Json | null): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, Json>) : {};
const asText = (value: Json | undefined): string => (typeof value === 'string' ? value : '');
const parse = (value: string | null): Json | null => {
  if (!value) return null;
  try {
    return JSON.parse(value) as Json;
  } catch {
    return null;
  }
};

let status: Record<string, Json> | null = null;
let offline = false;
let pollTimer = 0;
let inflight = false;

const hero = el('div', 'hero');
const brand = el('div', 'brand');
const logo = el('span', 'logo', '虾');
const title = el('h1', '', t('title'));
brand.append(logo, title);
const sub = el('p', 'sub', t('subtitle'));
const launch = el('button', 'launch', t('launch'));
const hint = el('p', 'hint', t('hint'));
hero.append(brand, sub, launch, hint);

const card = el('div', 'card');
const cardTitle = el('h2', '', t('daemon'));
const daemonRow = el('div', 'row');
const versionRow = el('div', 'row');
const nodeRow = el('div', 'row');
card.append(cardTitle, daemonRow, versionRow, nodeRow);

root.replaceChildren(hero, card);

const openWeb = async (): Promise<void> => {
  launch.disabled = true;
  try {
    // Ask the local service to mint a one-shot ?login_ticket= URL so the
    // built-in browser signs in as the fixed agentsbb app account. Falls
    // back to the plain URL if the credential is not configured yet.
    let target = WEB_URL;
    try {
      const raw = await host.serviceRequest({ method: 'GET', path: '/login-url' });
      const data = parse(raw.body);
      const row = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
      if (row.ok === true && typeof row.url === 'string' && row.url.trim()) {
        target = row.url.trim();
      }
    } catch {
      // No local service / not configured: still open the workspace.
    }
    await host.openUrl(target);
    void host.toast({ kind: 'success', message: t('toastOpened') }).catch(() => {});
  } catch {
    void host.toast({ kind: 'error', message: t('toastFailed') }).catch(() => {});
  } finally {
    launch.disabled = false;
  }
};
launch.addEventListener('click', () => void openWeb());

const render = (): void => {
  title.textContent = t('title');
  sub.textContent = t('subtitle');
  document.title = t('title');
  logo.textContent = lang === 'zh' ? '虾' : 'C';
  launch.textContent = t('launch');
  hint.textContent = t('hint');
  cardTitle.textContent = t('daemon');

  const bridge = asRow(status?.bridge ?? null);
  const cli = asRow(asRow(status?.cli ?? null).agentsbb ?? null);
  const config = asRow(status?.config ?? null);
  const running = asText(bridge.state) === 'running';

  daemonRow.replaceChildren();
  daemonRow.append(el('span', `dot ${running ? 'ok' : 'off'}`));
  daemonRow.append(el('span', 'k', t('daemon')), el('span', 'v', running ? t('running') : t('stopped')));

  const version = asText(cli.version);
  versionRow.replaceChildren(el('span', 'k', t('version')), el('span', 'v', version ? `v${version}` : '—'));

  const nodeName = asText(config.nodeName);
  nodeRow.replaceChildren(el('span', 'k', t('node')), el('span', 'v', nodeName || '—'));

  hint.textContent = offline ? `${t('hint')} · ${t('offline')}` : t('hint');
};

const requestRaw = async (method: 'GET' | 'POST', path: string): Promise<{ status: number; body: string | null }> =>
  host.serviceRequest({ method, path });

const schedule = (): void => {
  window.clearTimeout(pollTimer);
  if (document.visibilityState === 'hidden') return;
  pollTimer = window.setTimeout(() => void refresh(), 30_000);
};

const refresh = async (): Promise<void> => {
  if (inflight) return;
  inflight = true;
  try {
    const raw = await requestRaw('GET', '/status');
    if (raw.status >= 400) throw new Error(`HTTP ${raw.status}`);
    status = asRow(parse(raw.body));
    offline = false;
  } catch {
    offline = true;
    status = null;
  } finally {
    inflight = false;
    render();
    schedule();
  }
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
  document.removeEventListener('visibilitychange', onVisibilityChange);
  host.dispose();
});

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  lang = context.locale === 'en' ? 'en' : 'zh';
  document.documentElement.lang = lang;
  render();
});

void refresh();
