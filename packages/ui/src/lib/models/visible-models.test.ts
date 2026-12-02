import { describe, expect, test } from 'bun:test';

import { providersWithVisibleModels } from './visible-models.ts';

const providers = [
  { id: 'alpha', name: 'Alpha', models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] },
  { id: 'beta', name: 'Beta', models: [{ id: 'three', name: 'Three' }] },
];

describe('providersWithVisibleModels', () => {
  test('drops hidden models and keeps the rest in order', () => {
    const visible = providersWithVisibleModels(providers, [{ providerID: 'alpha', modelID: 'one' }]);
    expect(visible.map((provider) => provider.id)).toEqual(['alpha', 'beta']);
    expect(visible[0].models?.map((model) => model.id)).toEqual(['two']);
    expect(visible[1].models?.map((model) => model.id)).toEqual(['three']);
  });

  test('drops a provider whose every model is hidden', () => {
    const visible = providersWithVisibleModels(providers, [{ providerID: 'beta', modelID: 'three' }]);
    expect(visible.map((provider) => provider.id)).toEqual(['alpha']);
  });

  test('treats a provider without a model list as empty', () => {
    expect(providersWithVisibleModels([{ id: 'empty', name: 'Empty' }], [])).toEqual([]);
  });
});
