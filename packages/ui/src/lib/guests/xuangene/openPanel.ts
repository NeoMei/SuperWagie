import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { pluginModeFromId } from '@/lib/surfaces/modes';
import { useUIStore } from '@/stores/useUIStore';

/**
 * The Xuangene panel is keyed by a directory. A task's own directory is the
 * best hint; the open project stands in when the task has none (待办 rows).
 */
export const openXuangenePanel = (directory: string | null): string | null => {
  const target = directory ?? resolveEffectiveDirectory();
  if (!target) return null;
  useUIStore.getState().openContextPanelTab(target, { mode: pluginModeFromId(XUANGENE_GUEST_ID) });
  return target;
};
