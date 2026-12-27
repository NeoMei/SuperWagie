import { expect, it } from 'vitest';
import { nativeCommand } from './superpilot-native.js';

const window = { pid: 42, window_id: 15 };
const target = { element_token: 's0000002a:11', driver_role: 'AXTextField', driver_label: 'Title', single_line: true, editable: true };
const parse = (act, el = target) => JSON.parse(nativeCommand(act, el, window, 'write').slice(10));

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
