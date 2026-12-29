import { expect, it } from 'vitest';
import { createTrajectory } from './superpilot-trajectory.js';

const add = (history, i, type = 'click') => history.append({
  frameId: i, diff: 'AX +' + i, plan: { thought: 'step ' + i },
  actions: [{ type, target_id: i, text: 'input', element_token: 'driver-secret' }],
  parts: [{ type: 'text', text: 'prompt ' + i }, { type: 'image_url', image_url: { url: 'jpeg' + i } }],
});

it('appends stable pairs, retains three prior JPEGs and archives the rest with AX evidence', () => {
  const history = createTrajectory();
  add(history, 1);
  const first = history.messages();
  add(history, 2);
  expect(history.messages().slice(0, 2)).toEqual(first);
  for (let i = 3; i <= 29; ++i) add(history, i);
  const messages = history.messages();
  expect(messages).toHaveLength(58);
  expect(messages.filter((m) => Array.isArray(m.content))).toHaveLength(3);
  expect(messages[0].content).toBe('[Frame #1] AX +1');
  expect(messages[1].content).toContain('step 1');
  expect(messages[57].content).toContain('step 29');
  expect(JSON.stringify(history.history())).not.toMatch(/jpeg|driver-secret/);
  expect(createTrajectory().messages()).toEqual([]);
});

it('respects the daemon window, keeps archived observations untrusted and excludes clipboard actions', () => {
  const history = createTrajectory();
  for (let i = 1; i <= 5; ++i) add(history, i);
  add(history, 6, 'clipboard_set');
  const messages = history.messages({ first_pair: 2, keep_recent_images: 3, summary: 'old frames' });
  expect(messages[0]).toMatchObject({ role: 'user', content: expect.stringContaining('old frames') });
  expect(messages.filter((m) => Array.isArray(m.content))).toHaveLength(2);
  expect(messages.at(-1).content).not.toMatch(/input|step 6/);
  expect(history.messages({ budget_tokens: 2048 }).some((m) => Array.isArray(m.content))).toBe(false);
});

it('keeps long Unicode plans as complete decisions and drops whole pairs under a tight budget', () => {
  const trajectory = createTrajectory();
  trajectory.append({ frameId: 1, diff: '长'.repeat(2000), parts: [{ type: 'text', text: 'first' }],
    plan: { thought: '🚀'.repeat(4500) }, actions: [{ type: 'type_into', text: 'sensitive'.repeat(3000) }] });
  const row = trajectory.history()[0];
  expect(Buffer.byteLength(row.decision)).toBeLessThanOrEqual(16384);
  expect(JSON.parse(row.decision)).toMatchObject({ compacted: true, actions: [{ type: 'type_into' }] });
  expect(row.decision).not.toContain('sensitive');
  add(trajectory, 2);
  expect(trajectory.messages({ budget_tokens: 2048 })).toEqual([]);
  const pair = trajectory.messages({ budget_tokens: 16300, first_pair: 0.5 });
  expect(pair.map(m => m.role)).toEqual(['user', 'assistant']);
  expect(pair[0].content).toContain('Frame #2');
});
