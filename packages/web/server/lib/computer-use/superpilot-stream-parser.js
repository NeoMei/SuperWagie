/**
 * WP-12: Incremental SSE Streaming Action Parser (inspired by FlashCUA RIL & DanielOu1208/stardive).
 * Parses compact line-oriented `@act ...` commands as SSE chunks arrive while keeping full
 * compatibility with standard JSON responses and strictly preventing high-risk actions from
 * dispatching before full response completion + SafetyGate verification.
 */

const RISKY_STREAM_RE = /(?:delete|remove|erase|trash|clear|empty|send|submit|pay|purchase|checkout|rm\s+-rf|删除|删掉|清空|废纸篓|回收站|发送|提交|支付|付款|购买)/i;

/**
 * Only safe, low-risk actions may execute incrementally while the SSE stream is still open.
 * Any delete, hotkey combo, clipboard mutation, click_menu, or risky text MUST wait for full completion.
 */
export const isSafeForStreamingDispatch = (action) => {
  if (!action || typeof action !== 'object') return false;
  const type = String(action.type || '').toLowerCase();
  if (['open_app', 'activate_app', 'scroll', 'wait', 'point', 'overlay_circle'].includes(type)) {
    return true;
  }
  if (type === 'type') {
    const text = String(action.text || '');
    return text.length > 0 && text.length <= 400 && !RISKY_STREAM_RE.test(text);
  }
  if (type === 'press') {
    const key = String(action.keys || '').trim().toLowerCase();
    return ['return', 'enter', 'tab', 'down', 'up', 'left', 'right', 'pagedown', 'pageup'].includes(key);
  }
  return false;
};

const unescapeQuoted = (raw) =>
  raw.replace(/\\(["\\ntr])/g, (_, ch) => {
    if (ch === 'n') return '\n';
    if (ch === 't') return '\t';
    if (ch === 'r') return '\r';
    return ch;
  });

/**
 * Parses a single compact `@act ...` line (e.g. `@act click 511 413`, `@act type "Hello"`,
 * `@act scroll down 5`, `@act press return`, `@act open_app Safari`).
 */
export const parseCompactActionLine = (rawLine) => {
  const line = String(rawLine || '').trim();
  if (!line.startsWith('@act ')) return null;
  const body = line.slice(5).trim();
  const spaceIdx = body.indexOf(' ');
  const op = (spaceIdx < 0 ? body : body.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1).trim();

  if (op === 'click' || op === 'double_click' || op === 'right_click') {
    const nums = rest.split(/[\s,]+/).map(Number);
    if (nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
      return { type: op, point: [nums[0], nums[1]] };
    }
    return null;
  }
  if (op === 'type') {
    const m = rest.match(/^"((?:\\.|[^"\\])*)"$/);
    if (m) return { type: 'type', text: unescapeQuoted(m[1]) };
    return rest ? { type: 'type', text: rest } : null;
  }
  if (op === 'press' || op === 'hotkey') {
    return rest ? { type: 'press', keys: rest } : null;
  }
  if (op === 'scroll') {
    const parts = rest.split(/\s+/);
    const direction = parts[0] || 'down';
    const amount = Number(parts[1] || 5);
    return { type: 'scroll', direction, amount: Number.isFinite(amount) ? amount : 5 };
  }
  if (op === 'open_app' || op === 'activate_app') {
    return rest ? { type: op, name: rest.replace(/^["']|["']$/g, '') } : null;
  }
  if (op === 'delete_line' || op === 'delete_text' || op === 'click_menu') {
    return { type: op, raw: rest };
  }
  return null;
};

/**
 * Stateful incremental SSE parser: feed delta strings via `push(chunk)`, receive newly completed
 * compact actions annotated with `{ action, streamable }`, and call `flush()` at `[DONE]`.
 */
export const createStreamingActionParser = () => {
  let pendingLine = '';
  let fullText = '';
  const allActions = [];

  const processLine = (line, emitted) => {
    const action = parseCompactActionLine(line);
    if (!action) return;
    const item = { action, streamable: isSafeForStreamingDispatch(action) };
    allActions.push(item);
    emitted.push(item);
  };

  return {
    push(delta) {
      if (!delta) return [];
      fullText += delta;
      pendingLine += delta;
      const emitted = [];
      let nl = pendingLine.indexOf('\n');
      while (nl >= 0) {
        const line = pendingLine.slice(0, nl);
        pendingLine = pendingLine.slice(nl + 1);
        processLine(line, emitted);
        nl = pendingLine.indexOf('\n');
      }
      return emitted;
    },
    flush() {
      const emitted = [];
      if (pendingLine.trim()) {
        processLine(pendingLine, emitted);
        pendingLine = '';
      }
      return { emitted, allActions, fullText };
    },
  };
};
