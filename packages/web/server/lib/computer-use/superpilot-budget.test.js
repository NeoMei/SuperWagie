import { expect, it } from 'vitest';
import { createCycleGuard, stepBudget } from './superpilot-budget.js';
import { isCompoundOrReasoningGoal } from './superpilot-runtime.js';

it('budgets 24 rounds for compound goals, 20 for document creation and 8 for simple tasks', () => {
  for (const goal of ['打开笔记然后输入标题和正文', 'Open Notes then type the title and save']) {
    expect(stepBudget(isCompoundOrReasoningGoal(goal), true)).toBe(24);
  }
  expect(stepBudget(false, true)).toBe(20);
  expect(stepBudget(false, false)).toBe(8);
});

it('stops repeating cycles despite token churn, but allows advancing fields and scrolls', () => {
  for (const length of [1, 2, 3]) {
    const guard = createCycleGuard();
    for (let i = 0; i < length * 3; i++) {
      expect(guard({ action: { type: 'press', keys: 'tab' }, targets: [{ label: i % length, element_token: i }] }))
        .toBe(i === length * 3 - 1);
    }
  }
  const guard = createCycleGuard();
  for (let i = 1; i <= 24; i++) {
    expect(guard({ targets: [{ value: i }], action: { type: 'type_into' } })).toBe(false);
    expect(guard({ targets: [], action: { type: 'scroll' }, changedRatio: 0.1 })).toBe(false);
  }
  // Distinct gui-plus `coordinate` clicks on an unchanged canvas must not false-trip cycle guard.
  const coordGuard = createCycleGuard();
  for (const coordinate of [[100, 120], [240, 180], [420, 310], [600, 450]]) {
    expect(coordGuard({ targets: [], action: { type: 'click', coordinate } })).toBe(false);
  }
});
