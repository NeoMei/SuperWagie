import { afterEach, describe, expect, test } from 'bun:test';
import { useUIStore } from './useUIStore';

const originalOptions = useUIStore.persist.getOptions();
const originalState = useUIStore.getState();
afterEach(() => {
  useUIStore.persist.setOptions(originalOptions);
  useUIStore.setState(originalState, true);
});

const hydrateFrom = async (version: number, agentMemoryToolEnabled: boolean): Promise<void> => {
  useUIStore.persist.setOptions({ storage: {
    getItem: () => ({ version, state: { ...useUIStore.getInitialState(), agentMemoryToolEnabled } }),
    setItem: () => undefined,
    removeItem: () => undefined,
  } });
  await useUIStore.persist.rehydrate();
};

describe('agent memory tool default', () => {
  test('enables the agent memory tool by default', () => {
    expect(useUIStore.getInitialState().agentMemoryToolEnabled).toBe(true);
  });

  test('turns the agent memory tool on for a v31 store that held the old default', () => (
    hydrateFrom(31, false).then(() => {
      expect(useUIStore.getState().agentMemoryToolEnabled).toBe(true);
    })
  ));

  test('keeps a choice stored after the default changed', () => (
    hydrateFrom(32, false).then(() => {
      expect(useUIStore.getState().agentMemoryToolEnabled).toBe(false);
    })
  ));
});
