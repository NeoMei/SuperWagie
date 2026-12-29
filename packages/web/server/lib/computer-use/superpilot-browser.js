import { z } from 'zod';

const chromium = /^(?:Google Chrome(?: Canary| Beta)?|Chromium|Microsoft Edge(?: Beta)?|Arc|Brave Browser|Vivaldi|Opera|Chrome|Edge)$/i;
const webActions = new Set(['web_click', 'web_fill', 'web_select', 'web_press']);
const keys = ['Enter', 'Tab', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

export const readBrowserPage = async (window, agentTab, run) => {
  if (window?.masked || (!agentTab && !chromium.test(window?.owner_name || ''))) return null;
  try {
    // bsk 0.6 snapshots identify the tab but omit the URL. A navigation
    // may reuse both a tab id and every ref, even with an identical title.
    const title = String(window?.window_title || '').replace(/ (?:-|—) (?:Google Chrome|Microsoft Edge|Arc|Brave|Chromium).*$/i, '').trim();
    if (agentTab == null && !title) return null;
    const locate = async () => {
      const { tabs } = await run(['tab', 'list', '--scope', 'agent', '--json']);
      const matching = tabs.filter((t) => t.scope === 'agent' && (agentTab == null
        ? t.active && t.title === title : t.tab_id === agentTab));
      return matching.length === 1 ? matching[0] : null;
    };
    const before = await locate();
    const tab = before?.tab_id;
    if (!Number.isSafeInteger(tab) || tab <= 0 || !before.url) return null;
    const address = new URL(before.url);
    if (!['https:', 'http:'].includes(address.protocol) || address.username || address.password) return null;
    const snap = await run(['snapshot', '--scope', 'superpilot', '--tab-id', String(tab), '--max-tokens', '3500', '--json']);
    if (snap.tab_id !== tab || snap.dialogs?.length || !snap.text || (snap.scope && !['superpilot', 'agent'].includes(snap.scope))) return null;
    const after = await locate();
    if (after?.tab_id !== tab || after.url !== before.url || (snap.url != null && snap.url !== before.url)) return null;
    const refs = new Map();
    const seen = new Set();
    const orderedRows = [];
    let textRowCount = 0;
    for (const line of snap.text.split('\n')) {
      const trimmed = line.trim();
      const row = trimmed.match(/^(@e\d{1,10})\s+([\w-]+)(?:\s+"([^"]*)")?/);
      if (row) {
        if (seen.has(row[1])) return null;
        seen.add(row[1]);
        if (/\[(?:disabled|hidden)\]|password|密码|•••/i.test(line)) continue;
        if (refs.size < 180) {
          refs.set(row[1], { role: row[2], label: row[3], text: trimmed });
          orderedRows.push(trimmed.slice(0, 180));
        }
        continue;
      }
      if (
        textRowCount < 60
        && /^(?:RootWebArea|heading|StaticText)\s+"[^"]+"/.test(trimmed)
        && !/password|密码|•••/i.test(trimmed)
      ) {
        textRowCount += 1;
        orderedRows.push(trimmed.slice(0, 180));
      }
    }
    const table = [address.origin + address.pathname, ...orderedRows].join('\n');
    return refs.size ? { tab, url: before.url, refs, table } : null;
  } catch {
    return null;
  }
};

export const browserCommand = (act, page) => {
  const id = act.ref_id || act.ref;
  const row = page?.refs.get(id);
  if (!row || !webActions.has(act.type)) return null;
  const action = act.type.slice(4);
  const data = { action, ref_id: id, tab_id: page.tab };
  if (action === 'press') {
    const key = String(act.keys || act.key || '').toLowerCase();
    data.value = keys.find((k) => k.toLowerCase() === key);
    if (!data.value) return null;
  } else if (action === 'fill' || action === 'select') {
    data.value = action === 'fill' ? act.text : act.value || act.text;
    if (!z.string().min(1).max(32000).safeParse(data.value).success) return null;
    if (action === 'fill' && !/^(textbox|searchbox|combobox|spinbutton)$/i.test(row.role)) return null;
    if (action === 'select' && !/^(combobox|listbox|select)$/i.test(row.role)) return null;
  } else if (row.label && /^(link|button)$/i.test(row.role)) {
    data.expected_text = row.label;
  }
  return 'web_action ' + JSON.stringify(data);
};

// Preserve document headings and the target's interactive neighborhood while
// allowing unrelated live StaticText counters or clocks elsewhere to tick.
const pageContextSignature = (table, id) => {
  const lines = String(table || '').split('\n');
  const [originPath = ''] = lines;
  const headings = lines.filter((l) => /^(?:RootWebArea|heading)\s+"/.test(l) || l.startsWith(`${id} `));
  const refRows = lines.filter((l) => /^@e\d{1,10}\s+/.test(l));
  const idx = refRows.findIndex((l) => l.startsWith(`${id} `));
  const neighbors = idx < 0 ? [] : refRows.slice(Math.max(0, idx - 2), idx + 3);
  return JSON.stringify([originPath, headings, neighbors]);
};

// The planner may take seconds. A new snapshot can reuse a ref for a different field.
export const checkedBrowserCommand = async (act, page, reread) => {
  const command = browserCommand(act, page);
  if (!command) return null;
  const current = await reread();
  const id = act.ref_id || act.ref;
  if (current?.tab !== page.tab || current.url !== page.url
      || current.refs.get(id)?.text !== page.refs.get(id).text
      || pageContextSignature(current.table, id) !== pageContextSignature(page.table, id)) return null;
  return command;
};

// The desktop capture can belong to another app while the agent tab is in the background.
export const requiresBrowserRef = (type) =>
  !webActions.has(type) && !['open_app', 'activate_app', 'focus_app', 'focus_window', 'open_url',
    'wait', 'none', 'clipboard_get', 'clipboard_set', 'overlay_clear'].includes(type);

// Only an explicit no-effect refusal can be retried against visible pixels.
export const canRetryBrowserVisually = (outcome, snapshot) => {
  const target = snapshot?.target_window || snapshot?.frontmost_window;
  const front = snapshot?.frontmost_window;
  return outcome?.ok === false && outcome.detail === 'browser_unavailable'
    && snapshot?.using_background_target === false
    && target?.masked === false && front?.masked === false
    && target.pid > 0 && target.window_id > 0
    && target.pid === front.pid && target.window_id === front.window_id;
};
