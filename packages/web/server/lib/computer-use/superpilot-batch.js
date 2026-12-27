// A speculative tail is valid only across an observed edit or focus change.
// Rebind each target on the fresh frame. Neither ids nor tokens survive a step.
const signature = (t) => JSON.stringify([
  t.role, t.driver_role, t.driver_label, t.label, t.placeholder, t.region,
  t.cx, t.cy, t.w, t.h, t.editable, t.single_line,
]);
const scope = (win) => JSON.stringify([win.pid, win.window_id, win.owner_name, win.window_title]);
const stableRows = (targets, changed) => JSON.stringify(targets
  .filter((t) => t.source !== 'ocr' && t !== changed)
  .map((t) => JSON.stringify([signature(t), t.value, t.checked, t.selected])).sort());
const usable = (t) => t?.element_token && t.enabled !== false && t.region !== 'modal'
  && !t.masked && Number.isFinite(t.cx) && Number.isFinite(t.cy);

export const speculate = (actions, targets, win) => {
  if (actions.length < 2 || !win?.pid || !win.window_id || win.masked || targets.some((t) => t.region === 'modal')) return null;
  const controls = [];
  for (const act of actions) {
    if (!['set_value', 'type_into', 'click', 'select'].includes(act?.type)
        || act.press_enter || act.replace || (act.type === 'click' && act.text)) return null;
    const matches = targets.filter((t) => t.id === act.target_id);
    const target = matches[0];
    if (matches.length !== 1 || !usable(target) || targets.filter((t) => signature(t) === signature(target)).length !== 1) return null;
    if (['set_value', 'type_into'].includes(act.type) && (!target.editable || target.value)) return null;
    controls.push(target);
  }
  const first = actions[0];
  const expected = first.type === 'type_into' ? first.text : first.value || first.text;
  const before = stableRows(targets, controls[0]);
  return (current, window, changedRatio) => {
    if (!window || window.masked || scope(window) !== scope(win) || changedRatio > 0.15
        || current.some((t) => t.region === 'modal')) return null;
    const bound = [];
    for (const prior of controls) {
      const matches = current.filter((t) => signature(t) === signature(prior));
      if (matches.length !== 1 || !usable(matches[0]) || matches[0].element_token === prior.element_token) return null;
      bound.push(matches[0]);
    }
    const [changed] = bound;
    if (stableRows(current, changed) !== before) return null;
    if (first.type === 'click') {
      if (controls[0].focused || !changed.focused || !changed.editable) return null;
    } else if (!expected || controls[0].value === expected || changed.value !== expected) return null;
    return { done: false, step_label: actions[1].step_label || actions[1].type,
      actions: actions.slice(1).map((act, i) => ({ ...act, target_id: bound[i + 1].id })) };
  };
};
