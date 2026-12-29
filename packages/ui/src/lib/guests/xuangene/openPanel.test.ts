import { beforeEach, describe, expect, mock, test } from 'bun:test';

let effectiveDirectory: string | undefined;
mock.module('@/hooks/useEffectiveDirectory', () => ({
  resolveEffectiveDirectory: () => effectiveDirectory,
}));

const { useUIStore } = await import('@/stores/useUIStore');
const { XUANGENE_GUEST_ID } = await import('@/components/session/sidebar/xuangene/xuangeneSidebarModel');
const { pluginModeFromId } = await import('@/lib/surfaces/modes');
const { openXuangenePanel } = await import('./openPanel');

const SURFACE_ID = pluginModeFromId(XUANGENE_GUEST_ID);

beforeEach(() => {
  effectiveDirectory = undefined;
  useUIStore.setState({
    contextRailHiddenSurfaces: [SURFACE_ID],
    contextPanelByDirectory: {},
  });
});

describe('openXuangenePanel', () => {
  test('unhides the Xuangene rail surface and opens its tab when there is a directory', () => {
    useUIStore.setState({ contextRailHiddenSurfaces: ['diff', SURFACE_ID] });
    const result = openXuangenePanel('/repo/project');

    expect(result).toBe('/repo/project');
    expect(useUIStore.getState().contextRailHiddenSurfaces).toEqual(['diff']);
    const tabs = useUIStore.getState().contextPanelByDirectory['/repo/project']?.tabs ?? [];
    expect(tabs.some((tab) => tab.mode === SURFACE_ID)).toBe(true);
  });

  test('uses the resolved effective directory and unhides the surface there', () => {
    effectiveDirectory = '/workspace/active';
    const result = openXuangenePanel('/repo/other');

    expect(result).toBe('/workspace/active');
    expect(useUIStore.getState().contextRailHiddenSurfaces).toEqual([]);
    const tabs = useUIStore.getState().contextPanelByDirectory['/workspace/active']?.tabs ?? [];
    expect(tabs.some((tab) => tab.mode === SURFACE_ID)).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo/other']).toBeUndefined();
  });

  test('without a directory it returns null and leaves the rail surface hidden', () => {
    const result = openXuangenePanel(null);

    expect(result).toBeNull();
    expect(useUIStore.getState().contextRailHiddenSurfaces).toEqual([SURFACE_ID]);
    expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
  });
});
