import { z } from 'zod';
import { freshGoalFrame } from './superpilot-assert.js';
import { nativeCommand } from './superpilot-native.js';

const chromium = /^(?:Google Chrome(?: Canary| Beta)?|Chromium|Microsoft Edge(?: Beta)?|Arc|Brave Browser|Vivaldi|Opera|Chrome|Edge)$/i;
const webActions = new Set(['web_click', 'web_fill', 'web_select', 'web_press']);
const keys = ['Enter', 'Tab', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

// Ask the same scoped CLI used for writes. A snapshot alone is read access.
// Do not acquire control for assertions or for a tab we cannot identify.
export const readActionablePage = async (window, agentTab, run) => {
  if (window?.masked || (!agentTab && !chromium.test(window?.owner_name || ''))) return null;
  // Status and the first read-only tab listing are independent. Keep both
  // URL checks around the snapshot and acquire control only after validation.
  const status = run(['status', '--json']).catch(() => null);
  const page = await readBrowserPage(window, agentTab, run, status);
  if (!page) return null;
  const sync = await run(['cooperate', 'sync', '--scope', 'superpilot', '--tab-id', String(page.tab),
    '--max-tokens', '200', '--json']).catch(() => null);
  if (!sync) return null;
  const states = [sync, sync.state, sync.data, sync.error, sync.error?.data, sync.observation_origin].filter(Boolean);
  if (states.some(s => [s.mode, s.reason, s.code].some(v => /human|held|hold|user_active/i.test(String(v))))) return { held: true };
  if (sync.error || states.some(s => s.ok === false || s.ready === false || (s.mode && s.mode !== 'ready')
    || (s.tab_id != null && s.tab_id !== page.tab) || (s.scope && !['agent', 'superpilot'].includes(s.scope)))) return null;
  const context = states.some(s => [s.context_id, s.ctx, s.context, s.control_context, s.capture_context_id]
    .some(value => z.string().trim().min(1).safeParse(value).success));
  return context ? page : null;
};

export const matchingWebClick = (act, targets, page) => {
  if (act.type !== 'click' || act.text || !page || !Number.isSafeInteger(act.target_id)) return null;
  const matches = targets.filter(t => t.id === act.target_id);
  const [target] = matches;
  if (matches.length !== 1 || !target.label || target.masked || target.enabled === false) return null;
  const rows = [...page.refs].filter(([, row]) => row.label === target.label && /^(button|link)$/.test(row.role));
  return rows.length === 1 ? { type: 'web_click', ref: rows[0][0] } : null;
};

export const readBrowserPage = async (window, agentTab, run, statusProbe) => {
  if (window?.masked || (!agentTab && !chromium.test(window?.owner_name || ''))) return null;
  try {
    // bsk 0.6 snapshots identify the tab but omit the URL. A navigation
    // may reuse both a tab id and every ref, even with an identical title.
    const title = String(window?.window_title || '').replace(/ (?:-|—) (?:Google Chrome(?: Canary| Beta)?|Microsoft Edge(?: Beta)?|Arc|Brave(?: Browser)?|Chromium|Vivaldi|Opera|Chrome|Edge).*$/i, '').trim();
    if (agentTab == null && !title) return null;
    const locate = async () => {
      const result = await run(['tab', 'list', '--scope', 'agent', '--json']);
      if (result?.ok === false || result?.error || !Array.isArray(result?.tabs)) return null;
      const { tabs } = result;
      const matching = tabs.filter((t) => t.scope === 'agent' && (agentTab == null
        ? t.active && t.title === title : t.tab_id === agentTab));
      return matching.length === 1 ? matching[0] : null;
    };
    const [before, status] = await Promise.all([locate(), statusProbe]);
    if (statusProbe && (status?.ok === false || status?.error || !Array.isArray(status?.browsers)
      || !status.browsers.length)) return null;
    const tab = before?.tab_id;
    if (!Number.isSafeInteger(tab) || tab <= 0 || !before.url) return null;
    const address = new URL(before.url);
    if (!['https:', 'http:'].includes(address.protocol) || address.username || address.password) return null;
    const snap = await run(['snapshot', '--scope', 'superpilot', '--tab-id', String(tab), '--max-tokens', '3500', '--json']);
    if (snap?.ok === false || snap?.error || snap.tab_id !== tab || snap.dialogs?.length || !snap.text || (snap.scope && !['superpilot', 'agent'].includes(snap.scope))) return null;
    const after = await locate();
    if (after?.tab_id !== tab || after.url !== before.url || (snap.url != null && snap.url !== before.url)) return null;
    const refs = new Map();
    const seen = new Set();
    const orderedRows = [];
    // Never use the truncated planner prompt for revalidation.
    const contextRows = [];
    let textRowCount = 0;
    for (const line of snap.text.split('\n')) {
      const trimmed = line.trim();
      const row = trimmed.match(/^(@e\d{1,10})\s+([\w-]+)(?:\s+"([^"]*)")?/);
      if (/^(?:@e\d{1,10}\s+|(?:RootWebArea|heading|StaticText)\s+")/.test(trimmed)
          && !/password|密码|•••/i.test(trimmed)) contextRows.push(trimmed);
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
    return refs.size ? { tab, url: before.url, refs, table, contextRows } : null;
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

const LIVE_TICKER_ROW_RE = /^StaticText\s+"(?:(?:(?:实时)?在线(?:人数)?|当前在线|观看(?:人数|中)?|live|online|watching|viewers?)[：:\s]*[\d,]+|[\d,]+\s*(?:人在线|人在看|watching|online|viewers?)|(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+)?\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM|am|pm))?(?:\s*\/\s*\d{1,2}:\d{2}(?::\d{2})?)?|(?:已运行|更新于|updated|elapsed)?[：:\s]*\d+\s*(?:s|sec|secs|seconds?|秒)(?:前|\s*ago)?)"$/i;

// Preserve document headings and the target's interactive neighborhood while
// allowing unrelated live StaticText counters, media durations, or clocks to tick.
const pageContextSignature = (page, id) => {
  const lines = page.contextRows || page.table.split('\n');
  const headings = lines.filter((l) => /^(?:@e\d+\s+)?(?:RootWebArea|heading)\b/.test(l));
  const refs = lines.filter((l) => /^@e\d+\s+/.test(l));
  const idx = refs.findIndex((l) => l.startsWith(id + ' '));
  const neighbors = refs.slice(Math.max(0, idx - 2), idx + 3);
  // Keep the date, total duration and kind of counter as context. Ignore only
  // the ticking part, never the entire row or its position in the document.
  const stable = lines.map((line) => {
    if (!LIVE_TICKER_ROW_RE.test(line)) return line;
    if (line.includes(':') && /\d:\d/.test(line)) {
      return line.replace(/\d{1,2}:\d{2}(?::\d{2})?/, '<time>');
    }
    return line.replace(/[\d,]+/, '<count>');
  });
  const pos = stable.findIndex((l) => l.startsWith(id + ' '));
  return JSON.stringify([headings, neighbors, stable.slice(Math.max(0, pos - 2), pos + 3)]);
};

// The planner may take seconds. A new snapshot can reuse a ref for a different field.
export const checkedBrowserCommand = async (act, page, reread) => {
  const command = browserCommand(act, page);
  if (!command) return null;
  const current = await reread();
  const id = act.ref_id || act.ref;
  if (current?.tab !== page.tab || current.url !== page.url
      || current.refs.get(id)?.text !== page.refs.get(id).text
      || pageContextSignature(current, id) !== pageContextSignature(page, id)) return null;
  return command;
};

// The desktop capture can belong to another app while the agent tab is in the background.
export const requiresBrowserRef = (type) =>
  !webActions.has(type) && !['open_app', 'activate_app', 'focus_app', 'focus_window', 'open_url',
    'wait', 'none', 'clipboard_get', 'clipboard_set', 'point',
    'overlay_clear', 'overlay_circle', 'overlay_arrow', 'overlay_draw',
    'overlay_heart', 'overlay_star', 'overlay_rect', 'overlay_path',
    'overlay_text', 'overlay_subtitle'].includes(type);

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

// A no-effect DOM refusal may still leave the foreground AX button usable.
// Never manufacture a pixel click from the planner's old coordinates.
export const retryBrowserButton = (action, page, before, after, outcome) => {
  const row = page?.refs.get(action.ref_id || action.ref);
  if (action.type !== 'web_click' || row?.role !== 'button' || !row.label
      || [...page.refs.values()].filter(item => item.label === row.label).length !== 1
      || !canRetryBrowserVisually(outcome, before) || !canRetryBrowserVisually(outcome, after)
      || !freshGoalFrame(before, after) || after.foreground_confirmed !== true
      || after.outcome.masked_windows !== 0 || after.surfaces?.length !== 0
      || before.frontmost_window.window_title !== after.frontmost_window.window_title) return null;
  const match = snapshot => snapshot.som_targets?.filter(t => t.label === row.label) || [];
  const old = match(before);
  const fresh = match(after);
  if (old.length !== 1 || fresh.length !== 1) return null;
  const [target] = fresh;
  if (!old[0].element_token || target.element_token === old[0].element_token
      || ![old[0], target].every(t => t.driver_role === 'AXButton' && t.driver_label === row.label
        && t.enabled !== false && !t.masked && t.w > 0 && t.h > 0)
      || !['cx', 'cy', 'w', 'h'].every(k => Number.isFinite(target[k]) && target[k] === old[0][k])) return null;
  return nativeCommand({ type: 'click' }, target, after.frontmost_window, '');
};
