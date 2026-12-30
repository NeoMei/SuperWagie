import { expect, it } from 'vitest';
import { affirmativeClausesKeepQuotes, affirmativeGoal, createHybridRecovery, isAppendOnlyGoal, isRetrySafe, nativeCommand, resolveTargetRef, semanticTokenAction } from './superpilot-native.js';

const window = { pid: 42, window_id: 15 };
const target = { element_token: 's0000002a:11', driver_role: 'AXTextField', driver_label: 'Title', single_line: true, editable: true };
const parse = (act, el = target) => JSON.parse(nativeCommand(act, el, window, 'write').slice(10));

it('keeps invalid or stale SoM refs out of the pixel path even with a fallback point', () => {
  const current = { ...target, id: 7, cx: 320, cy: 440 };
  expect(resolveTargetRef({ target_id: '7' }, [current]).target).toBe(current);
  expect(resolveTargetRef({ target_id: 0 }, [current]).visual).toBe(true);
  expect(resolveTargetRef({}, []).visual).toBe(true);
  for (const id of [true, -1, 1.5, '7px', 8]) {
    expect(resolveTargetRef({ target_id: id, point: [500, 500] }, [current])).toBeNull();
  }
  expect(resolveTargetRef({ target_id: 7 }, [current, current])).toBeNull();
  expect(resolveTargetRef({ target_id: 7 }, [{ ...current, cx: null }])).toBeNull();
  expect(parse({ type: 'type_into', value: 'old', text: 'new' }).steps[0].value).toBe('new');
});

it('uses only the captured token for a scoped input and Enter batch', () => {
  const batch = parse({ type: 'type_into', text: 'abc', press_enter: true, element_token: 'model supplied' });
  expect(batch).toMatchObject({ ...window, steps: [{ op: 'set_value', value: 'abc' }, { op: 'enter' }] });
  expect(batch.steps.every((s) => s.element_token === target.element_token && !('x' in s))).toBe(true);
  expect(parse({ type: 'click' }).steps[0].op).toBe('click');
  expect(parse({ type: 'select', value: 'Item' }, { ...target, driver_role: 'AXPopUpButton' }).steps[0].op).toBe('select');
});

it('refuses missing handles, masked windows and implicit overwrite of existing content', () => {
  const act = { type: 'set_value', value: 'abc' };
  expect(nativeCommand(act, null, window, '')).toBeNull();
  expect(nativeCommand(act, target, { ...window, masked: true }, '')).toBeNull();
  expect(nativeCommand(act, { ...target, value: 'old' }, window, 'write')).toBeNull();
  expect(parse({ type: 'type_into', text: 'abc' }, { ...target, value: 'old' }).steps[0].op).toBe('insert');
});

it('requests one scoped foreground step only after an ineffective SmartHybrid background action', async () => {
  for (const detail of ['unchanged', 'background_unavailable', 'suspected_noop']) {
    const calls = [];
    const recovery = createHybridRecovery('smart_hybrid', async (method, params) => {
      if (method === 'pilot.inspect_screen') {
        expect(params.include_jpeg_b64).toBe(false);
        return { frontmost_window: window, target_pid: window.pid };
      }
      calls.push({ method, params });
      return { ok: true };
    }, 17);
    const lanes = [];
    const send = async ({ recovery_id }) => {
      const lane = recovery_id === 17 ? 'foreground_drive_hid' : 'cua_background_ax';
      lanes.push(lane);
      return { outcomes: [{ ok: true, lane, detail: lanes.length === 1 ? detail : '' }] };
    };
    await recovery.observe(true, window);
    expect(calls).toHaveLength(0);
    await recovery.execute(send, {}, { click: true });
    await recovery.observe(true, window);
    await recovery.execute(send, {}, { click: true });
    await recovery.observe(true, window);
    await recovery.execute(send, {});
    expect(calls).toEqual([{ method: 'pilot.system2_verdict', params: { suspected_noop: true, recovery_id: 17 } }]);
    expect(lanes).toEqual(['cua_background_ax', 'foreground_drive_hid', 'cua_background_ax']);
  }
});

it('does not send a pending foreground step after a mid-plan window change or interruption', async () => {
  for (const change of [{ pid: 7 }, { window_id: 5 }, { masked: true }, { x: 10 }, { interrupted: true }]) {
    let sends = 0;
    let active = true;
    const recovery = createHybridRecovery('smart_hybrid', async (method) => {
      if (method !== 'pilot.inspect_screen') return { ok: true };
      active = !change.interrupted;
      return { frontmost_window: { ...window, ...change }, target_pid: window.pid };
    }, 13, () => active);
    const send = async () => {
      sends += 1;
      return { outcomes: [{ lane: 'cua_background_ax', ok: true }] };
    };
    await recovery.observe(false, window);
    await recovery.execute(send, {}, { click: true });
    await recovery.observe(true, window);
    const result = await recovery.execute(send, {});
    expect(result.outcomes[0].detail).toBe('stale_ref');
    expect(sends).toBe(1);
  }
});

it('does not transfer a verdict to a different window, an extra turn or a hidden target', async () => {
  for (const condition of ['switch', 'expired', 'hidden', 'data']) {
    const calls = [];
    const recovery = createHybridRecovery('smart_hybrid', async (method) => {
      calls.push(method);
      return { ok: true };
    }, 11);
    const detail = condition === 'data' ? '{"diff":"suspected_noop"}' : 'background_unavailable';
    await recovery.observe(false, window);
    await recovery.execute(async () => ({ outcomes: [{ lane: 'cua_background_ax', detail }] }), {});
    await recovery.observe(false, condition === 'switch' ? { ...window, window_id: 9 } : window);
    if (condition === 'expired') await recovery.observe(false, window);
    let sent = null;
    await recovery.execute(async (params) => { sent = params; }, {}, { visible: condition !== 'hidden' });
    expect(sent).toEqual({});
    expect(calls).toEqual(condition === 'data' ? [] : ['pilot.system2_verdict']);
  }
});

it('blocks a disabled or masked reference even when the action supplies fallback pixels', () => {
  for (const block of [{ enabled: false }, { masked: true }]) {
    const field = { ...target, ...block, id: 4, cx: 15, cy: 30 };
    const action = { type: 'click', target_id: 4, point: [500, 500] };
    expect(resolveTargetRef(action, [field])).toBeNull();
    expect(nativeCommand(action, field, window, 'click')).toBeNull();
  }
});

it.each([
  '追加二期，不要覆盖',
  '补充“替换”',
  '不替换正文',
  'append without overwrite',
  '在项目名称后面加上 V2',
  '在搜索框末尾写上 教程',
])(
  'does not authorize AX overwrite for %s', (goal) => {
    const field = { ...target, role: 'SearchInput', value: 'old' };
    expect(nativeCommand({ type: 'set_value', value: 'new' }, field, window, goal)).toBeNull();
    expect(nativeCommand({ type: 'type_into', text: 'new', replace: true }, field, window, goal)).toContain('"op":"insert"');
  },
);

it('preserves double-negative imperatives, quoted UI click targets, and affirmative quoted word targets', () => {
  expect(affirmativeGoal('别忘了把旧标题替换成新标题')).toContain('替换');
  expect(affirmativeGoal('不要忘了删除草稿那一行')).toContain('删除');
  expect(affirmativeGoal('别把旧标题替换成新标题')).toBe('');
  expect(affirmativeGoal('请点击菜单里的“移到废纸篓”')).toContain('移到废纸篓');
  expect(affirmativeGoal('不要点击菜单里的“移到废纸篓”')).toBe('');
  expect(affirmativeGoal('在标题为“移到废纸篓”的文档里输入“删除全部”')).not.toMatch(/废纸篓|删除/);
  expect(affirmativeClausesKeepQuotes('把单词 "DRAFT" 删掉，不要删除单词 "FINAL"')).toContain('"DRAFT"');
  expect(affirmativeClausesKeepQuotes('把单词 "DRAFT" 删掉，不要删除单词 "FINAL"')).not.toContain('FINAL');
  expect(isAppendOnlyGoal('在输入框后面加上 V2')).toBe(true);
});

it('builds durable remote-token semantic actions for check/uncheck/scroll_into_view and enforces honest retry safety', () => {
  const tokTarget = { id: 9, remote_token: 'deadbeef01020304', editable: true, role: 'CheckBox', value: '' };
  expect(semanticTokenAction({ type: 'check' }, tokTarget, window, '勾选自动保存')).toEqual({
    target_pid: 42,
    remote_token: 'deadbeef01020304',
    op: 'check',
  });
  expect(semanticTokenAction({ type: 'scroll_into_view' }, tokTarget, window, '滚动到选项')).toEqual({
    target_pid: 42,
    remote_token: 'deadbeef01020304',
    op: 'scroll_into_view',
  });
  const populated = { ...tokTarget, role: 'TextField', value: 'existing note' };
  expect(semanticTokenAction({ type: 'set_value', value: 'overwrite' }, populated, window, '补充一行')).toBeNull();
  expect(semanticTokenAction({ type: 'set_value', value: 'new' }, populated, window, '把标题替换成 new')).toEqual({
    target_pid: 42,
    remote_token: 'deadbeef01020304',
    op: 'set_value',
    value: 'new',
  });
  expect(isRetrySafe({ ok: false, retry: 'safe' })).toBe(true);
  expect(isRetrySafe({ ok: false, retry: 'unsafe' })).toBe(false);
  expect(isRetrySafe({ ok: true, retry: 'unsafe' })).toBe(false);
});
