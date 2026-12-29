import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { pluginModeFromId } from '@/lib/surfaces/modes';
import { useXuangeneWorkspaceStore } from '@/lib/guests/xuangene/workspaceStore';
import { useUIStore } from '@/stores/useUIStore';

/**
 * The Xuangene panel is keyed by the currently displayed ContextPanel directory.
 * Fall back to the task's own directory only when no workspace directory is active.
 */
export const openXuangenePanel = (
  directory: string | null,
  options: { preferLocal?: boolean } = {},
): string | null => {
  const target = resolveEffectiveDirectory() ?? directory;
  if (!target) return null;
  if (options.preferLocal) useXuangeneWorkspaceStore.getState().preferLocal();
  const mode = pluginModeFromId(XUANGENE_GUEST_ID);
  // Opening the workbench must also unhide its rail surface when the user had
  // hidden it in the rail settings.
  useUIStore.getState().setContextRailSurfaceVisible(mode, true);
  useUIStore.getState().openContextPanelTab(target, { mode });
  return target;
};
