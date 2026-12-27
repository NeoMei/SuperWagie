import { z } from 'zod';

const input = z.string().min(1).max(32000);
const clicks = new Set(['click', 'double_click', 'right_click']);
const writes = new Set(['type_into', 'set_value', 'select']);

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
    const value = input.safeParse(act.value || act.text);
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
