import { z } from 'zod';

const chromium = /^(?:Google Chrome(?: Canary| Beta)?|Chromium|Microsoft Edge(?: Beta)?|Arc|Brave Browser|Vivaldi|Opera|Chrome|Edge)$/i;
const webActions = new Set(['web_click', 'web_fill', 'web_select', 'web_press']);
const keys = ['Enter', 'Tab', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

export const readBrowserPage = async (window, agentTab, run) => {
  if (window?.masked || (!agentTab && !chromium.test(window?.owner_name || ''))) return null;
  try {
    let tab = agentTab;
    if (!tab) {
      const title = String(window.window_title || '').replace(/ (?:-|—) (?:Google Chrome|Microsoft Edge|Arc|Brave|Chromium).*$/i, '').trim();
      if (!title) return null;
      const { tabs } = await run(['tab', 'list', '--scope', 'agent', '--json']);
      const matching = tabs.filter((t) => t.scope === 'agent' && t.active && t.title === title);
      if (matching.length !== 1) return null;
      tab = matching[0].tab_id;
    }
    if (!Number.isSafeInteger(tab) || tab <= 0) return null;
    const snap = await run(['snapshot', '--scope', 'superpilot', '--tab-id', String(tab), '--max-tokens', '3500', '--json']);
    if (snap.tab_id !== tab || snap.dialogs?.length || !snap.text || (snap.scope && !['superpilot', 'agent'].includes(snap.scope))) return null;
    const refs = new Map();
    for (const line of snap.text.split('\n')) {
      const row = line.trim().match(/^(@e\d{1,10})\s+([\w-]+)(?:\s+"([^"]*)")?/);
      if (!row || /\[(?:disabled|hidden)\]|password|密码|•••/i.test(line)) continue;
      if (refs.has(row[1])) return null;
      if (refs.size < 100) refs.set(row[1], { role: row[2], label: row[3], text: line.trim() });
    }
    return refs.size ? { tab, url: snap.url, refs, table: Array.from(refs.values(), (r) => r.text.slice(0, 180)).join('\n') } : null;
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

// The planner may take seconds. A new snapshot can reuse a ref for a different field.
export const checkedBrowserCommand = async (act, page, reread) => {
  const command = browserCommand(act, page);
  if (!command) return null;
  const current = await reread();
  const id = act.ref_id || act.ref;
  if (current?.tab !== page.tab || current.url !== page.url
      || current.refs.get(id)?.text !== page.refs.get(id).text) return null;
  return command;
};

// The desktop capture can belong to another app while the agent tab is in the background.
export const requiresBrowserRef = (type) =>
  !webActions.has(type) && !['open_app', 'activate_app', 'focus_app', 'focus_window', 'open_url',
    'wait', 'none', 'clipboard_get', 'clipboard_set', 'overlay_clear'].includes(type);
