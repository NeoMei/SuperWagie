import { z } from 'zod';

const input = z.string().min(1).max(32000);
const clicks = new Set(['click', 'double_click', 'right_click']);
const writes = new Set(['type_into', 'set_value', 'select']);

// Only zero or an omitted id requests visual grounding. An unresolved ref
// must never become a click on a supplied point or the center of the screen.
export const resolveTargetRef = (act, targets) => {
  const id = act.target_id ?? act.som_id ?? act.ax_id ?? 0;
  if (id === 0 || id === '0') return { visual: true };
  const parsed = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).safeParse(id);
  if (!parsed.success) return null;
  const matches = targets.filter((t) => t.id === Number(parsed.data));
  const [target] = matches;
  if (matches.length !== 1 || target.enabled === false || target.masked
      || !Number.isFinite(target.cx) || !Number.isFinite(target.cy)) return null;
  return { visual: false, target };
};

const NEGATION_SPLIT_RE = /不要(?!(?:忘了|忘记|漏掉|漏了))|不许|不能|别(?!(?:字|忘了|忘记|漏掉|漏了))|禁止|不准|切勿|请勿|不得|无需|不用|不想|不可以|不需要|不应|不必|不再|勿|避免|不(?=删|清空|覆盖|替换|移除|退格|剪切|改成|清除|全选|抹)|\b(?:do\s+not|don['’]t|never|without|avoid)\b/i;

// Protect quoted payloads before splitting clauses. A comma or "but" inside a
// quoted document title is data. Only explicit menu actions can grant permission.
const quoted = /“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"(?:\\.|[^"\\])*(?:"|$)|‘[^’]*(?:’|$)|(?<!\w)'[^']*(?:'|$)|\x60[^\x60]*(?:\x60|$)/gu;
const clauses = (goal, keepQuotes, allowMenu = false) => {
  const literals = [];
  const masked = String(goal || '').replace(/\u0000/g, '').replace(quoted, (value) => {
    literals.push(value);
    return '\u0000' + (literals.length - 1) + '\u0000';
  });
  return masked.split(/[，。！？；,!?;\n]|但是|不过|而是|但|\bbut\b/i)
    .map((part) => part.split(NEGATION_SPLIT_RE)[0].replace(/\u0000(\d+)\u0000/g, (_, index, offset, clause) => {
      const literal = literals[Number(index)];
      if (keepQuotes) return literal;
      const prefix = clause.slice(0, offset);
      const label = literal.slice(1, -1);
      if (allowMenu && /(?:点击|点一下|点开|选择|执行|触发)\s*(?:菜单(?:项|里的)?|按钮|选项)?\s*$/.test(prefix)
          && !/(?:输入|写入|键入|粘贴|抄写|记录下|搜索|查找|朗读)/.test(prefix)
          && /[”」』"’']$/.test(literal)
          && /^(?:移到废纸篓|移入回收站|删除|删除全部|全选|剪切|清空|清除|移除|delete|move to trash|remove|clear|cut)$/i.test(label)) return label;
      return ' ';
    })).join(' ');
};
export const affirmativeClausesKeepQuotes = (goal) => clauses(goal, true);
export const affirmativeGoal = (goal, allowMenu = true) => clauses(goal, false, allowMenu);

export const forbidsOverwrite = (goal) =>
  /(?:不要|不许|不能|别|禁止|切勿|请勿|勿|不)(?!忘了|忘记|漏掉)[^，。！？；,!?;\n]{0,40}(?:覆盖|替换|清空|重写|删)|\b(?:do\s+not|don['’]t|never|without)\s+(?:replace|replacing|overwrite|overwriting|clear|clearing)\b/i.test(String(goal || ''));

export const isAppendOnlyGoal = (goal) =>
  /(?:追加|补充|附加|\bappend\b|(?:后面|末尾|最后|结尾)[^，。！？；,!?;]{0,6}(?:加上?|添上?|写上?|输入|填上?)|(?:加上|添上)(?:后缀|尾缀))/i.test(
    affirmativeGoal(goal),
  );

export const nativeCommand = (act, target, win, goal) => {
  if (!clicks.has(act.type) && !writes.has(act.type)) return null;
  if (!target?.element_token || target.enabled === false || target.masked) return null;
  if (!win?.pid || !win.window_id || win.masked) return null;
  const identity = { element_token: target.element_token, role: target.driver_role, label: target.driver_label };
  const steps = [];
  if (clicks.has(act.type)) {
    steps.push({ ...identity, op: act.type });
  } else {
    const select = act.type === 'select';
    const value = input.safeParse(act.type === 'type_into' ? act.text : act.value || act.text);
    if (!value.success) return null;
    if (select && !/^(AXPopUpButton|AXComboBox|AXMenuButton)$/.test(identity.role)) return null;
    if (!select && !target.editable) return null;
    const existing = String(target.value || '').trim();
    const request = affirmativeGoal(goal);
    const appendOnly = isAppendOnlyGoal(goal);
    const forbidReplace = forbidsOverwrite(goal);
    const mayReplace = !existing || (!appendOnly && !forbidReplace && (target.role === 'SearchInput'
      || /(?:改成|替换|覆盖|重写|replace|overwrite)/i.test(request)));
    if (!select && act.type === 'set_value' && !mayReplace) return null;
    const replace = mayReplace && (act.type === 'set_value' || act.replace || target.single_line);
    steps.push({ ...identity, op: select ? 'select' : (replace ? 'set_value' : 'insert'), value: value.data });
    if (act.press_enter) steps.push({ ...identity, op: 'enter' });
  }
  return 'cua_steps ' + JSON.stringify({ pid: win.pid, window_id: win.window_id, steps });
};

const sameWindow = (a, b) => Boolean(a?.pid > 0 && a.window_id > 0 && b &&
  !a.masked && !b.masked && a.pid === b.pid && a.window_id === b.window_id);

const SEMANTIC_TOKEN_OPS = new Set(['click', 'check', 'uncheck', 'scroll_into_view', 'set_value', 'focus']);

/**
 * Builds a direct in-process `pilot.semantic_action` RPC payload when the target carries a
 * durable macOS AX remote token (`WP-06`/`WP-07`). Enforces overwrite protection on `set_value`.
 */
export const semanticTokenAction = (act, target, win, goal) => {
  const op = String(act?.type || '').trim().toLowerCase();
  if (!SEMANTIC_TOKEN_OPS.has(op)) return null;
  const remoteToken = String(target?.remote_token || '').trim();
  if (!remoteToken || target?.enabled === false || target?.masked) return null;
  if (!win?.pid || win.masked) return null;
  if (op === 'set_value') {
    const val = input.safeParse(act.value ?? act.text);
    if (!val.success || !target.editable) return null;
    const existing = String(target.value || '').trim();
    const request = affirmativeGoal(goal);
    const mayReplace = !existing || (!isAppendOnlyGoal(goal) && !forbidsOverwrite(goal)
      && (target.role === 'SearchInput' || /(?:改成|替换|覆盖|重写|replace|overwrite)/i.test(request)));
    if (!mayReplace) return null;
    return { target_pid: win.pid, remote_token: remoteToken, op, value: val.data };
  }
  return { target_pid: win.pid, remote_token: remoteToken, op };
};

/** Honest retry contract (`WP-07`): only pre-dispatch `retry: "safe"` receipts may retry. */
export const isRetrySafe = (receipt) => Boolean(receipt && receipt.retry === 'safe');

// A verdict belongs to one window and expires after the next planning turn.
export const createHybridRecovery = (mode, rpc, runId, active = () => true) => {
  let frame = 0;
  let target = null;
  let pending = null;
  let lastBackgroundClick = null;
  const report = async (expires) => {
    if (mode !== 'smart_hybrid' || pending || !active()) return;
    const response = await rpc('pilot.system2_verdict', { suspected_noop: true, recovery_id: runId }).catch(() => null);
    if (response?.ok === true) pending = { target, expires };
  };
  return {
    async observe(stalled, win) {
      frame += 1;
      target = win;
      if (pending && (pending.expires < frame || !sameWindow(pending.target, win))) pending = null;
      if (stalled && sameWindow(lastBackgroundClick, win)) await report(frame);
      lastBackgroundClick = null;
    },
    async execute(send, params, { click = false, visible = true } = {}) {
      const scoped = visible && pending && sameWindow(pending.target, target);
      pending = null;
      if (scoped) {
        const fresh = await rpc('pilot.inspect_screen', { include_jpeg_b64: false, include_ax: false,
          prefer_target_window: false }).catch(() => null);
        const front = fresh?.frontmost_window;
        if (!active() || !sameWindow(target, front) || fresh.target_pid !== target.pid
            || ['x', 'y', 'width', 'height'].some((key) => front[key] !== target[key])) {
          return { needsRecovery: true, outcomes: [{ ok: false, detail: 'stale_ref' }] };
        }
      }
      const rep = await send(scoped ? { ...params, recovery_id: runId } : params);
      const out = rep?.outcomes?.[0];
      const background = out?.lane === 'cua_background_ax';
      lastBackgroundClick = background && click && out.ok ? target : null;
      if (background && /^(background_unavailable|suspected_noop)$/i.test(out?.detail || '')) {
        await report(frame + 1);
        return { ...rep, needsRecovery: true };
      }
      return rep;
    },
  };
};
