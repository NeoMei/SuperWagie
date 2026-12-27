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
  return clip(JSON.stringify({ thought: plan.thought, actions: safe, expected_change: plan.expected_change,
    memory_note: plan.memory_note, done: plan.done }), 4000);
};

export const createTrajectory = () => {
  const pairs = [];
  const recent = new Map();
  return {
    history: () => pairs,
    messages(window) {
      const keep = Math.min(4, Math.max(1, window?.keep_recent_images ?? 4));
      const first = Math.max(0, window?.first_pair ?? 0);
      const messages = [];
      if (first && window?.summary) {
        messages.push({ role: 'user', content: '[Archived observations] ' + window.summary },
          { role: 'assistant', content: '[History compacted]' });
      }
      // Reserve the live prompt. Cheap text replaces older image/table pairs first.
      let budget = (window?.budget_tokens ?? 126976) - 16000;
      for (let i = pairs.length - 1; i >= first; --i) {
        const pair = pairs[i];
        const full = recent.get(i);
        const cost = full ? (window?.image_token_estimate ?? 900) + full[0].text.length : 0;
        if (i <= pairs.length - keep || cost > budget) recent.delete(i);
        if (recent.has(i)) budget -= cost;
        budget -= pair.decision.length + pair.ax_diff.length;
      }
      for (let i = first; i < pairs.length; i++) {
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
