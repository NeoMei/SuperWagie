import { expect, it } from 'vitest';
import { createHybridRecovery, nativeCommand, resolveTargetRef } from './superpilot-native.js';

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
      calls.push({ method, params });
      return { ok: true };
    }, 17);
    const lanes = [];
    const send = async ({ recovery_id }) => {
      const lane = recovery_id === 17 ? 'foreground_drive_hid' : 'cua_background_ax';
      lanes.push(lane);
      return { outcomes: [{ ok: true, lane, detail: lanes.length === 1 ? detail : '' }] };
    };
    await recovery.observe(true);
    expect(calls).toHaveLength(0);
    await recovery.execute(send, {}, { click: true });
    await recovery.observe(true);
    await recovery.execute(send, {}, { click: true });
    await recovery.observe(true);
    await recovery.execute(send, {});
    expect(calls).toEqual([{ method: 'pilot.system2_verdict', params: { suspected_noop: true, recovery_id: 17 } }]);
    expect(lanes).toEqual(['cua_background_ax', 'foreground_drive_hid', 'cua_background_ax']);
  }
});
