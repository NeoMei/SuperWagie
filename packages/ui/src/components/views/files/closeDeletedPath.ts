import { rebaseMovedPath } from '@/lib/filePathMoves';
import { discardFileCommentsUnder } from '@/lib/unfinishedComments';
import { resolveZoneActiveTab, zoneOfMode } from '@/lib/workspace/zones';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { closeContextPanelTabs, normalizeContextPanelDirectoryKey, useUIStore, type ContextPanelDirectoryState } from '@/stores/useUIStore';

export const isPathAtOrUnder = (path: string, parent: string): boolean => rebaseMovedPath(path, parent, parent) !== null;

const deletedFileTabIds = (panel: ContextPanelDirectoryState, path: string) => panel.tabs
  .filter((tab) => tab.mode === 'file' && tab.targetPath && isPathAtOrUnder(tab.targetPath, path))
  .map((tab) => tab.id);

const closeDeletedPanelTabs = (directory: string, path: string) => {
  const key = normalizeContextPanelDirectoryKey(directory);
  const live = useUIStore.getState().contextPanelByDirectory[key];
  if (live) useUIStore.getState().closeContextPanelTabs(directory, deletedFileTabIds(live, path));

  // A tab closed while sharing can still exist in the saved folder layout.
  const shared = useUIStore.getState().sharedContextPanels;
  const saved = shared?.remembered.byDirectory[key];
  if (!shared || !saved) return;
  const { byDirectory, placement } = shared.remembered;
  const next = closeContextPanelTabs(saved, deletedFileTabIds(saved, path), placement);
  if (next === saved) return;
  useUIStore.setState({
    sharedContextPanels: {
      ...shared,
      remembered: { placement, byDirectory: { ...byDirectory, [key]: next } },
    },
  });
};

export const closeDeletedPath = (directories: { tabs: string; files: string }, deletedPath: string): void => {
  discardFileCommentsUnder(deletedPath);

  const filesStore = useFilesViewTabsStore.getState();
  const selectedPath = directories.files ? filesStore.byRoot[directories.files]?.selectedPath : null;
  if (directories.tabs) closeDeletedPanelTabs(directories.tabs, deletedPath);
  if (directories.files) {
    filesStore.removeOpenPathsByPrefix(directories.files, deletedPath);
  }

  if (!directories.files || !directories.tabs || !selectedPath || !isPathAtOrUnder(selectedPath, deletedPath)) return;
  const panelKey = normalizeContextPanelDirectoryKey(directories.tabs);
  const { contextPanelByDirectory, contextSurfaceZones } = useUIStore.getState();
  const panel = contextPanelByDirectory[panelKey];
  const activeTab = panel ? resolveZoneActiveTab(panel, contextSurfaceZones, zoneOfMode(contextSurfaceZones, 'file')) : null;
  if (activeTab?.mode === 'file' && activeTab.targetPath && !isPathAtOrUnder(activeTab.targetPath, deletedPath)) {
    filesStore.setSelectedPath(directories.files, activeTab.targetPath);
  } else {
    filesStore.setSelectedPath(directories.files, null);
  }
};
