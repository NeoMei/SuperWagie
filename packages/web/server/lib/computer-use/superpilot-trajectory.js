// Only the host holds JPEGs. The daemon projects compact pairs through RollingComputerMemory.
const clip = (text, size) => Array.from(String(text ?? '')).slice(0, size).join('');
const decision = (plan, actions) => {
  if (actions.some((act) => String(act?.type).startsWith('clipboard_'))) {
    return JSON.stringify({ actions: [{ type: 'clipboard' }] });
  }
  const safe = actions.map((act) => {
    const { type, target_id, ref_id, keys, menu, point, text, value, name, direction, window_id, press_enter,
      to_point, to_target_id, modifiers, mode, count, amount, replace, target_desc } = act || {};
    const url = act?.url ? String(act.url).split(/[?#]/)[0].replace(/\/\/[^/]*@/, '//') : undefined;
    return { url, type, target_id, ref_id, keys, menu, point, text, value, name, direction, window_id, press_enter,
      to_point, to_target_id, modifiers, mode, count, amount, replace, target_desc };
  });
  const full = JSON.stringify({ thought: plan.thought, actions: safe, expected_change: plan.expected_change,
    memory_note: plan.memory_note, done: plan.done });
  if (Array.from(full).length <= 4000) return full;
  // Never cut a serialized string in half or send a partial text mutation as history.
  return JSON.stringify({ compacted: true, done: plan.done === true,
    actions: safe.slice(0, 4).map(({ type }) => ({ type: clip(type, 48) })) });
};

export const createTrajectory = () => {
  const pairs = [];
  const recent = new Map();
  return {
    history: () => pairs,
    messages(window) {
      const keep = Math.min(4, Math.max(1, window?.keep_recent_images ?? 4));
      const offset = window?.first_pair;
      const first = Number.isSafeInteger(offset) ? Math.max(0, Math.min(offset, pairs.length)) : 0;
      const messages = [];
      // Reserve the live prompt. Keep whole pairs, newest first, even if the
      // daemon's context estimate was larger than the host budget.
      let budget = Math.max(0, (window?.budget_tokens ?? 126976) - 16000);
      const summary = first && window?.summary ? '[Archived observations] ' + window.summary : '';
      let start = pairs.length;
      for (let i = pairs.length - 1; i >= first; --i) {
        const pair = pairs[i];
        const compact = '[Frame #' + pair.frame_id + '] ' + pair.ax_diff;
        const full = recent.get(i);
        const cost = full ? (window?.image_token_estimate ?? 900) + full[0].text.length : 0;
        budget -= pair.decision.length;
        if (i <= pairs.length - keep || cost > budget) recent.delete(i);
        budget -= recent.has(i) ? cost : compact.length;
        if (budget < 0) break;
        start = i;
      }
      if (summary && summary.length + 19 <= budget) {
        messages.push({ role: 'user', content: summary },
          { role: 'assistant', content: '[History compacted]' });
      }
      for (let i = start; i < pairs.length; i++) {
        const { frame_id, ax_diff, decision } = pairs[i];
        messages.push({ role: 'user', content: recent.get(i) || '[Frame #' + frame_id + '] ' + ax_diff },
          { role: 'assistant', content: decision });
      }
      return messages;
    },
    append({ frameId, diff, parts, plan, actions }) {
      const index = pairs.length;
      pairs.push({ frame_id: frameId, ax_diff: clip(diff || 'AX unchanged', 900), decision: decision(plan, actions) });
      recent.set(index, parts);
      recent.delete(index - 3);
    },
  };
};
