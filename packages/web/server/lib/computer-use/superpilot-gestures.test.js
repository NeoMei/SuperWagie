import { expect, it } from 'vitest';
import { confirmInputTarget, desktopCommand, scrollCommand, waitForUiIdle } from './superpilot-gestures.js';
import { readNormalizedPoint, translateGuiPlusToolCall } from './superpilot-runtime.js';
import { nativeCommand } from './superpilot-native.js';

const win = { pid: 12, window_id: 39, x: 100, y: 50, width: 800, height: 500, masked: false };
const ctx = { win, wins: [win], targets: [{ id: 9, cx: 300, cy: 300 }], bounds: win,
  imageSize: { width: 1600, height: 1000 }, protectedOwner: () => false, goal: '读取剪贴板' };
const gesture = (act) => JSON.parse(desktopCommand(act, ctx).slice('window_gesture '.length));
const gui = (args) => translateGuiPlusToolCall({ name: 'computer', arguments: args }).actions[0];

it('scales pixel coordinates on narrow windows and portrait captures independently of the long edge', () => {
  for (const [width, height] of [[800, 600], [900, 1600], [1600, 900], [1000, 400]]) {
    const size = { width, height };
    const click = gui({ action: 'click', coordinate: [width / 2, height / 2] });
    expect(readNormalizedPoint(click, size)).toEqual({ nx: 500, ny: 500 });
    expect(readNormalizedPoint({ point: [500, 500] }, size)).toEqual({ nx: 500, ny: 500 });
    expect(readNormalizedPoint({ coordinate: [width, 10] }, size)).toBeNull();
    expect(readNormalizedPoint({ coordinate: [-1, 10] }, size)).toBeNull();
  }
  expect(readNormalizedPoint({ coordinate: [100, 100] })).toBeNull();
});

it('scopes drags and menu hover to the captured window in both coordinate spaces', () => {
  expect(gesture({ type: 'drag', target_id: 9, to_point: [800, 700] })).toMatchObject({
    pid: 12, window_id: 39, start: [0.25, 0.5], end: [0.8, 0.7] });
  expect(gesture(gui({ action: 'drag', start_coordinate: [400, 500], coordinate: [1280, 700] })).end).toEqual([0.8, 0.7]);
  expect(gesture(gui({ action: 'hover', coordinate: [800, 50] })).start).toEqual([0.5, 0.05]);
  expect(gesture({ type: 'modifier_click', target_id: 9, modifiers: ['cmd', 'shift'] }).modifiers).toEqual(['cmd', 'shift']);
  for (const act of [{ type: 'hover', target_id: 3, point: [0, 0] }, { type: 'drag', target_id: 9 },
    { type: 'drag', target_id: 9, to_point: [1001, 100] }, { type: 'modifier_click', target_id: 9, modifiers: ['ctrl'] }]) {
    expect(desktopCommand(act, ctx)).toBeNull();
  }
});

it('requires current windows, valid tokens and an explicit clipboard request', () => {
  const focus = { type: 'focus_window', window_id: 39, pid: 23 };
  expect(desktopCommand(focus, ctx)).toBe('focus_window {"pid":12,"window_id":39}');
  expect(desktopCommand(focus, { ...ctx, wins: [{ ...win, masked: true }] })).toBeNull();
  expect(desktopCommand({ ...focus, window_id: 38 }, ctx)).toBeNull();
  expect(desktopCommand({ type: 'clipboard_get' }, ctx)).toBe('clipboard_get');
  expect(desktopCommand({ type: 'clipboard_set', text: 'a\nb' }, ctx)).toBe('clipboard_set "a\\nb"');
  expect(desktopCommand({ type: 'clipboard_get' }, { ...ctx, goal: 'read' })).toBeNull();
  const field = { element_token: 's00000001:5', driver_role: 'AXTextField', driver_label: 'Name', editable: true };
  expect(nativeCommand({ type: 'set_value', value: 'Pilot' }, field, win, '')).toContain('"op":"set_value"');
});

it('keeps horizontal scroll signed and waits for a bounded idle response', async () => {
  expect(scrollCommand(gui({ action: 'hscroll', pixels: -120 }), 13, 17)).toBe('scroll 13 17 -2 0');
  expect(scrollCommand({ direction: 'right', amount: 4 }, 0, 0)).toBe('scroll 0 0 4 0');
  expect(scrollCommand({ direction: 'down', amount: 4 }, 0, 0)).toBe('scroll 0 0 0 -4');
  expect(await waitForUiIdle(async (method, params, timeout) => {
    expect([method, params.timeout_ms, timeout]).toEqual(['pilot.wait_for_ui_idle', 850, 1200]);
    return { idle: true };
  })).toBe(true);
  expect(await waitForUiIdle(async () => ({ idle: false }))).toBe(false);
  expect(await waitForUiIdle(async () => { throw new Error('timeout'); })).toBe(false);
});

it('checks the requested window and focused field after settling without taking another screenshot', async () => {
  const field = { editable: true, x: 160, y: 190, w: 300, h: 32 };
  const focused = { ...field, focused: true, x: 161 };
  const state = { target_pid: win.pid, frontmost_window: win, using_background_target: false, ax_elements: [focused] };
  const rpc = (changes) => async (method, params) => {
    expect(method).toBe('pilot.inspect_screen');
    expect(params.include_jpeg_b64).toBe(false);
    return { ...state, ...changes };
  };
  expect(await confirmInputTarget(rpc({}), win, false, field)).toBe(true);
  expect(await confirmInputTarget(rpc({ ax_elements: [] }), win, false)).toBe(true);
  const background = { using_background_target: true, target_window: win, frontmost_window: { pid: 1 } };
  expect(await confirmInputTarget(rpc(background), win, true, field)).toBe(true);
  // Focusing a background window via physical click promotes that same (pid, window_id) to frontmost.
  expect(await confirmInputTarget(rpc({ using_background_target: false, frontmost_window: win }), win, true, field)).toBe(true);
  // Focusing an inner paragraph inside a multiline document container or auto-growing height on newline remains valid.
  const docContainer = { editable: true, x: 140, y: 120, w: 640, h: 480 };
  const innerLine = { editable: true, focused: true, x: 160, y: 210, w: 580, h: 26 };
  expect(await confirmInputTarget(rpc({ ax_elements: [innerLine] }), win, false, docContainer)).toBe(true);
  expect(await confirmInputTarget(rpc({ ax_elements: [{ ...focused, h: field.h + 24 }] }), win, false, field)).toBe(true);
  // Visual / non-editable target rejects typing when a distant native AX input in the same window holds focus.
  const visualTarget = { editable: false, cx: 520, cy: 138 };
  const distantFocused = { editable: true, focused: true, x: 40, y: 480, w: 180, h: 30 };
  const matchingInnerFocused = { editable: true, focused: true, x: 410, y: 120, w: 220, h: 36 };
  expect(await confirmInputTarget(rpc({ ax_elements: [] }), win, false, visualTarget)).toBe(true);
  expect(await confirmInputTarget(rpc({ ax_elements: [matchingInnerFocused] }), win, false, visualTarget)).toBe(true);
  // Nested Electron rich-text container + inner focused paragraph is valid, while duplicate/distant inputs remain rejected.
  const outerEditor = { editable: true, focused: true, x: 380, y: 100, w: 420, h: 320 };
  expect(await confirmInputTarget(rpc({ ax_elements: [outerEditor, matchingInnerFocused] }), win, false, visualTarget)).toBe(true);
  expect(await confirmInputTarget(rpc({ ax_elements: [distantFocused] }), win, false, visualTarget)).toBe(false);
  // Pre-backspace selection check rejects empty or wrong-word AX selections before pressing Backspace.
  expect(await confirmInputTarget(rpc({ ax_elements: [{ ...focused, selected_len: 0, selected_text: '' }] }), win, false, field, { mode: 'word', expectedText: 'BRAVO' })).toBe(false);
  expect(await confirmInputTarget(rpc({ ax_elements: [{ ...focused, selected_len: 5, selected_text: 'ALPHA' }] }), win, false, field, { mode: 'word', expectedText: 'BRAVO' })).toBe(false);
  expect(await confirmInputTarget(rpc({ ax_elements: [{ ...focused, selected_len: 5, selected_text: 'BRAVO' }] }), win, false, field, { mode: 'word', expectedText: 'BRAVO' })).toBe(true);
  expect(await confirmInputTarget(rpc({ ax_elements: [{ ...focused, selected_len: 6, selected_text: 'BRAVO↵' }] }), win, false, field, { mode: 'line', expectedText: 'BRAVO' })).toBe(true);
  for (const change of [background, { target_pid: 1 }, { frontmost_window: { ...win, window_id: 7 } },
    { frontmost_window: { ...win, masked: true } }, { ax_elements: [] }, { ax_elements: [focused, focused] },
    { ax_elements: [{ ...focused, y: 250 }] }, { ax_elements: [{ ...focused, focused: false }] }]) {
    expect(await confirmInputTarget(rpc(change), win, false, field)).toBe(false);
  }
  expect(await confirmInputTarget(async () => { throw new Error('timeout'); }, win, false)).toBe(false);
});

it('refuses a blocked or ambiguous drag destination instead of using suggested pixels', () => {
  const action = { type: 'drag', point: [550, 300], to_target_id: 9, to_point: [50, 50] };
  const target = ctx.targets[0];
  for (const targets of [[target, target], [{ ...target, enabled: false }], [{ ...target, masked: true }]]) {
    expect(desktopCommand(action, { ...ctx, targets })).toBeNull();
  }
});

it('keeps raw selection boundaries, Unicode and explicit visual point when checking focus', async () => {
  const field = { editable: true, x: 10, y: 10, w: 120, h: 24 };
  const confirm = (attrs, expectedText, mode = 'line', target = field) => confirmInputTarget(async () => ({
    target_pid: win.pid, frontmost_window: win, using_background_target: false,
    ax_elements: [{ ...field, focused: true, ...attrs }],
  }), win, false, target, { expectedText, mode });
  expect(await confirm({}, '词')).toBe(true);
  expect(await confirm({ selected_len: 3 }, '词')).toBe(true);
  expect(await confirm({ selected_text: 'e\u0301🚀\r\n', selected_len: 6 }, 'é🚀')).toBe(true);
  expect(await confirm({ selected_text: 'C++' }, 'C', 'word')).toBe(false);
  expect(await confirm({ selected_text: 'C++' }, 'C++', 'word')).toBe(true);
  // Spoken ASR words often arrive lowercase while document tokens are uppercase/titlecase.
  expect(await confirm({ selected_text: 'DRAFT', selected_len: 5 }, 'draft', 'word')).toBe(true);
  expect(await confirm({ selected_text: 'DRAFT_V2', selected_len: 8 }, 'draft', 'word')).toBe(false);
  // `delete_line` accepts a distinctive token-bounded line anchor while rejecting partial identifier prefixes.
  expect(await confirm({ selected_text: '2. BRAVO — 待删草稿\n', selected_len: 16 }, 'BRAVO', 'line')).toBe(true);
  expect(await confirm({ selected_text: '2. 待删草稿 — 备注\n', selected_len: 13 }, '待删草稿', 'line')).toBe(true);
  expect(await confirm({ selected_text: 'ROW10 = active\n', selected_len: 15 }, 'ROW1', 'line')).toBe(false);
  // Raw `press backspace` (`single_span`) permits a 0-length caret or single-line selection, but blocks multi-line spans.
  expect(await confirm({ selected_text: '', selected_len: 0 }, '', 'single_span')).toBe(true);
  expect(await confirm({ selected_text: 'ABC', selected_len: 3 }, '', 'single_span')).toBe(true);
  expect(await confirm({ selected_text: 'LINE1\nLINE2', selected_len: 11 }, '', 'single_span')).toBe(false);
  for (const attrs of [
    { selected_len: 1.5 }, { selected_len: 8, selected_text: 'A' }, { selected_text: 'A\nB' },
    { selected_text: 'A\n\n' }, { selected_text: 'BA' }, { selected_text: 'A\nB\n' },
    { selection_truncated: true }, { subrole: 'AXSecureTextField' },
  ]) expect(await confirm(attrs, 'A')).toBe(false);
  expect(await confirm({}, 'A', 'line', { x: 0, y: 0, w: 800, h: 800, cx: 600, cy: 700 })).toBe(false);
});

it.each([
  ['版本2', '版本20', false], ['草稿', '旧草稿', false], ['订单A', '订单A_2', false],
  ['版本2', '02、版本2：原稿', true], ['A B', '「A B」草稿', true], ['C++', 'C++17', false],
])('checks Unicode line anchor %s in %s', (expectedText, selected_text, allowed) => {
  const f = { editable: true, focused: true, x: 20, y: 20, w: 200, h: 80, selected_text };
  return expect(confirmInputTarget(async () => ({
    frontmost_window: win, target_pid: win.pid, using_background_target: false, ax_elements: [f],
  }), win, false, f, { mode: 'line', expectedText })).resolves.toBe(allowed);
});
