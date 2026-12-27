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
  if (matches.length !== 1 || !Number.isFinite(target.cx) || !Number.isFinite(target.cy)) return null;
  return { visual: false, target };
};

export const nativeCommand = (act, target, win, goal) => {
  if (!clicks.has(act.type) && !writes.has(act.type)) return null;
  if (!target?.element_token) return null;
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
    const mayReplace = !existing || target.role === 'SearchInput'
      || /(?:改成|替换|覆盖|重写|replace|overwrite)/i.test(goal);
    if (!select && act.type === 'set_value' && !mayReplace) return null;
    const replace = mayReplace && (act.type === 'set_value' || act.replace || target.single_line);
    steps.push({ ...identity, op: select ? 'select' : (replace ? 'set_value' : 'insert'), value: value.data });
    if (act.press_enter) steps.push({ ...identity, op: 'enter' });
  }
  return 'cua_steps ' + JSON.stringify({ pid: win.pid, window_id: win.window_id, steps });
};

// A foreground recovery belongs to one failed background action in one loop.
export const createHybridRecovery = (mode, rpc, runId) => {
  let pending = false;
  let lastBackgroundClick = false;
  const report = async () => {
    if (mode !== 'smart_hybrid' || pending) return;
    const response = await rpc('pilot.system2_verdict', { suspected_noop: true, recovery_id: runId });
    pending = response?.ok === true;
  };
  return {
    async observe(stalled) {
      if (lastBackgroundClick && stalled) await report();
      lastBackgroundClick = false;
    },
    async execute(send, params, { click = false, visible = true } = {}) {
      const scoped = pending && visible;
      pending = false;
      const rep = await send(scoped ? { ...params, recovery_id: runId } : params);
      const out = rep?.outcomes?.[0];
      const background = out?.lane === 'cua_background_ax';
      lastBackgroundClick = background && click && out.ok;
      if (background && /\b(background_unavailable|suspected_noop)\b/i.test(out?.detail || '')) {
        await report();
        return { ...rep, needsRecovery: true };
      }
      return rep;
    },
  };
};
