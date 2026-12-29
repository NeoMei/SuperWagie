import { z } from 'zod';
import { resolveTargetRef } from './superpilot-native.js';

const coordinate = z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative()]);
const modifiers = z.array(z.enum(['cmd', 'shift'])).min(1).max(2);
const text = z.string().min(1).max(32000);
const windowRef = (win) => win?.masked === false && win.pid > 0 && win.window_id > 0
  ? { pid: win.pid, window_id: win.window_id } : null;

export const desktopActions = new Set(['drag', 'hover', 'modifier_click', 'focus_window', 'clipboard_get', 'clipboard_set']);

// Never use a fallback center for either endpoint. Ignore any model-provided pid.
export const desktopCommand = (act, { win, wins, targets, bounds, imageSize, goal, protectedOwner }) => {
  if (!desktopActions.has(act.type)) return null;
  if (act.type.startsWith('clipboard_')) {
    if (!/剪[贴切]板|clipboard/i.test(goal)) return null;
    if (act.type === 'clipboard_get') return 'clipboard_get';
    const value = text.safeParse(act.text);
    return value.success ? 'clipboard_set ' + JSON.stringify(value.data) : null;
  }
  if (act.type === 'focus_window') {
    const match = wins.find((w) => w.window_id === act.window_id);
    const ref = windowRef(match);
    return ref && !protectedOwner(match.owner_name, goal) ? 'focus_window ' + JSON.stringify(ref) : null;
  }

  const ref = windowRef(win);
  if (!ref || !(win.width > 0 && win.height > 0)) return null;
  const endpoint = (id, point, pixels) => {
    let x;
    let y;
    if (id) {
      const target = resolveTargetRef({ target_id: id }, targets)?.target;
      if (!target) return null;
      ({ cx: x, cy: y } = target);
    } else {
      const pair = coordinate.safeParse(pixels ?? point);
      if (!pair.success) return null;
      const [u, v] = pair.data;
      const w = pixels ? imageSize?.width : 1000;
      const h = pixels ? imageSize?.height : 1000;
      if (!(u < w && v < h)) return null;
      x = bounds.x + bounds.width * u / w;
      y = bounds.y + bounds.height * v / h;
    }
    const nx = (x - win.x) / win.width;
    const ny = (y - win.y) / win.height;
    return nx >= 0 && nx < 1 && ny >= 0 && ny < 1 ? [nx, ny] : null;
  };
  const start = endpoint(act.target_id, act.point ?? act.from_point, act.coordinate);
  if (!start) return null;
  const gesture = { ...ref, width: win.width, height: win.height, kind: act.type, start };
  if (act.type === 'drag') {
    const end = endpoint(act.to_target_id, act.to_point, act.to_coordinate);
    if (!end || (start[0] === end[0] && start[1] === end[1])) return null;
    gesture.end = end;
  } else if (act.type === 'modifier_click') {
    const parsed = modifiers.safeParse(act.modifiers);
    if (!parsed.success || new Set(parsed.data).size !== parsed.data.length) return null;
    gesture.modifiers = parsed.data;
  }
  return 'window_gesture ' + JSON.stringify(gesture);
};

export const scrollCommand = (act, x, y) => {
  const amt = Math.max(1, Math.min(20, Math.round(Number(act.amount) || 5)));
  const direction = String(act.direction || 'down').toLowerCase();
  const delta = new Map([['up', [0, amt]], ['down', [0, -amt]], ['left', [-amt, 0]], ['right', [amt, 0]]]).get(direction);
  return delta ? ['scroll', x, y, ...delta].join(' ') : null;
};

export const waitForUiIdle = async (rpc, timeoutMs = 850) => {
  const result = await rpc('pilot.wait_for_ui_idle', { timeout_ms: timeoutMs }, timeoutMs + 350).catch(() => null);
  return result?.idle === true;
};

const matchesDeleteSelection = (focusedEl, selection) => {
  if (!selection || !focusedEl) return true;
  const hasLen = Number.isFinite(focusedEl.selected_len);
  const parsedText = z.string().safeParse(focusedEl.selected_text);
  const hasText = parsedText.success;
  if (!hasLen && !hasText) return true;
  if (hasLen && focusedEl.selected_len <= 0) return false;
  if (!hasLen && hasText && parsedText.data.length === 0) return false;
  const exp = String(selection.expectedText || '').replace(/↵/g, '\n').trim().toLowerCase();
  if (!exp || !hasText) return true;
  const actual = parsedText.data.replace(/↵/g, '\n').trim().toLowerCase();
  if (!actual) return false;
  if (selection.mode === 'word') {
    const stripPunct = (s) => s.replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '');
    const cleanExp = stripPunct(exp);
    return actual === exp || (Boolean(cleanExp) && stripPunct(actual) === cleanExp);
  }
  return actual.includes(exp);
};

// A settled window can differ from the one that received the focus click.
export const confirmInputTarget = async (rpc, win, background, field, selection = null) => {
  const expected = windowRef(win);
  if (!expected) return false;
  const checkField = field?.editable === true;
  const hasVisualPoint = !checkField && Boolean(
    field && (
      (Number.isFinite(field.cx) && Number.isFinite(field.cy))
      || ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(field[k]))
    ),
  );
  const needAx = checkField || hasVisualPoint || Boolean(selection);
  const state = await rpc('pilot.inspect_screen', {
    include_jpeg_b64: false, include_ax: needAx, prefer_target_window: background,
  }, needAx ? 2200 : 1200).catch(() => null);
  // Physical focus clicks on a background target window often promote that exact window to frontmost.
  const promotedToFront = Boolean(background && state?.using_background_target === false);
  const actual = windowRef((background && !promotedToFront) ? state?.target_window : state?.frontmost_window);
  if (!actual || actual.pid !== expected.pid || actual.window_id !== expected.window_id
      || state.target_pid !== expected.pid
      || (!background && state.using_background_target !== false)) return false;
  if (!checkField) {
    if (!Array.isArray(state.ax_elements)) return true;
    const focused = state.ax_elements.filter((el) => el?.focused && el.editable);
    if (focused.length === 0) return true;
    if (focused.length > 1) return false;
    const f = focused[0];
    if (!matchesDeleteSelection(f, selection)) return false;
    if (!hasVisualPoint || !['x', 'y', 'w', 'h'].every((k) => Number.isFinite(f[k]))) return true;
    const px = Number.isFinite(field.cx) ? field.cx : (field.x + field.w / 2);
    const py = Number.isFinite(field.cy) ? field.cy : (field.y + field.h / 2);
    const pad = 18;
    const pointInsideFocused = px >= f.x - pad && px <= f.x + f.w + pad
      && py >= f.y - pad && py <= f.y + f.h + pad;
    const boxesOverlap = ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(field[k]))
      && field.x <= f.x + f.w + pad && (field.x + field.w + pad) >= f.x
      && field.y <= f.y + f.h + pad && (field.y + field.h + pad) >= f.y;
    return pointInsideFocused || boxesOverlap;
  }
  if (!Array.isArray(state.ax_elements)) return false;
  const focused = state.ax_elements.filter((el) => el?.focused && el.editable);
  if (focused.length !== 1) return false;
  const f = focused[0];
  if (!matchesDeleteSelection(f, selection)) return false;
  if (!['x', 'y', 'w', 'h'].every((k) => Number.isFinite(field[k]) && Number.isFinite(f[k]))) return false;
  const sameOriginAndWidth = Math.abs(field.x - f.x) <= 6 && Math.abs(field.y - f.y) <= 6 && Math.abs(field.w - f.w) <= 8;
  const exactOrAutoGrownBox = sameOriginAndWidth && f.h >= field.h - 6 && f.h <= field.h + 240;
  const childInsideContainer = field.w >= 120 && field.h >= 60
    && f.x >= field.x - 6 && f.y >= field.y - 6
    && (f.x + f.w) <= (field.x + field.w + 6)
    && (f.y + f.h) <= (field.y + field.h + 6);
  return exactOrAutoGrownBox || childInsideContainer;
};
