import { createHash } from 'node:crypto';

export const stepBudget = (compound, create) => compound ? 24 : create ? 20 : 8;

// A cycle repeats both the intended operation and the observed state.
// Snapshot ids and AX tokens rotate even when nothing on screen changes.
export const createCycleGuard = () => {
  const last = [];
  return ({ window, targets, page, action, changedRatio }) => {
    const {
      type, keys, text, value, menu, direction, name, point, coordinate,
      ref_id, ref, target_id, som_id, ax_id, url,
      to_point, to_target_id, to_coordinate, window_id, target_desc, mode, count,
    } = action || {};
    if (type === 'scroll' && changedRatio > 0.01) {
      last.length = 0;
      return false;
    }
    const state = [
      window?.pid, window?.window_id, window?.window_title, page?.tab, page?.url, page?.table,
      (targets || []).map((t) => [t.role, t.label, t.value, t.focused, t.selected, t.checked]),
      type, keys, text, value, menu, direction, name, point, coordinate,
      ref_id ?? ref, target_id ?? som_id ?? ax_id, url,
      to_point, to_target_id, to_coordinate, window_id, target_desc, mode, count,
    ];
    last.push(createHash('sha256').update(JSON.stringify(state)).digest('base64'));
    if (last.length > 9) last.shift();
    return [1, 2, 3].some((n) => last.length >= 3 * n &&
      last.slice(-2 * n).every((key, i) => key === last.at(i - 3 * n)));
  };
};
