import { z } from 'zod';
import { CONTEXT_SURFACES } from '@/lib/surfaces/registry';
import { isContextPanelMode, isPluginContextPanelMode, type ContextPanelMode } from '@/lib/surfaces/modes';
import {
  CONTEXT_ZONES,
  getZoneView,
  resolveZoneActiveTab,
  settleZones,
  shownContextModes,
  withZoneView,
  zoneOfMode,
  zonePlacementSchema,
  type ContextZone,
  type ContextZonePlacement,
} from '@/lib/workspace/zones';
import {
  closeContextPanelTabs,
  sanitizeContextPanelByDirectory,
  upsertContextPanelTab,
  withoutForeignComparisons,
  type ContextPanelDirectoryState,
} from './useUIStore';

type ContextPanels = Record<string, ContextPanelDirectoryState>;

export type SharedContextPanels = {
  open: ContextPanelMode[];
  remembered: { byDirectory: ContextPanels; placement: ContextZonePlacement };
};

type SharedState = {
  sharedContextPanels: SharedContextPanels | null;
  contextSurfaceZones: ContextZonePlacement;
};

type ShownPatch = {
  sharedContextPanels?: SharedContextPanels | null;
  sharedPanelsFollowedChat?: boolean;
};

export const canShareContextPanel = (mode: ContextPanelMode): boolean => (
  isPluginContextPanelMode(mode) || (mode !== 'chat' && CONTEXT_SURFACES.some((surface) => surface.mode === mode))
);

const carryShownSurfaces = (
  byDirectory: ContextPanels,
  before: ContextZonePlacement,
  after: ContextZonePlacement,
): ContextPanels => (
  Object.fromEntries(Object.entries(byDirectory).map(([directory, panel]) => {
    let next: ContextPanelDirectoryState = {
      ...panel,
      isOpen: false,
      expanded: false,
      zones: {
        left: { ...panel.zones.left, isOpen: false, expanded: false },
        bottom: { ...panel.zones.bottom, isOpen: false, expanded: false },
      },
    };
    for (const zone of CONTEXT_ZONES) {
      if (!getZoneView(panel, zone).isOpen) continue;
      const tab = resolveZoneActiveTab(panel, before, zone);
      if (!tab) continue;
      next = withZoneView(next, zoneOfMode(after, tab.mode), { isOpen: true, activeTabId: tab.id });
    }
    return [directory, settleZones(next, after)];
  }))
);

export const sharedContextPanelsSchema = z.object({
  open: z.array(z.string().catch('')).catch([]).transform((modes) => modes.filter(isContextPanelMode).filter(canShareContextPanel)),
  remembered: z.object({
    byDirectory: z.unknown().transform((value) => sanitizeContextPanelByDirectory(value)),
    placement: zonePlacementSchema,
  }),
}).nullable().catch(null);

const lastOpenedPerZone = (open: readonly ContextPanelMode[], placement: ContextZonePlacement): ContextPanelMode[] => (
  open.filter((mode, index) => !open.slice(index + 1).some((later) => zoneOfMode(placement, later) === zoneOfMode(placement, mode)))
);

export const sharedPanelInZone = (
  shared: SharedContextPanels,
  placement: ContextZonePlacement,
  zone: ContextZone,
): ContextPanelMode | undefined => shared.open.filter((mode) => zoneOfMode(placement, mode) === zone).at(-1);

export const startSharingPanels = (
  byDirectory: ContextPanels,
  placement: ContextZonePlacement,
  directory: string,
): SharedContextPanels => ({
  open: [...shownContextModes(byDirectory[directory], placement)].filter(canShareContextPanel),
  remembered: { byDirectory: withoutForeignComparisons(byDirectory), placement },
});

export const sharedPanelShown = (state: SharedState, mode: ContextPanelMode): ShownPatch => {
  const { sharedContextPanels: shared, contextSurfaceZones: placement } = state;
  if (!shared) return {};
  if (shared.open.includes(mode) || !canShareContextPanel(mode)) return { sharedPanelsFollowedChat: false };
  return { sharedPanelsFollowedChat: false, sharedContextPanels: { ...shared, open: lastOpenedPerZone([...shared.open, mode], placement) } };
};

export const sharedPanelClosed = (state: SharedState, mode: ContextPanelMode): Partial<SharedState> => {
  const { sharedContextPanels: shared } = state;
  if (!shared?.open.includes(mode)) return {};
  return { sharedContextPanels: { ...shared, open: shared.open.filter((other) => other !== mode) } };
};

export const sharedPanelMoved = (state: SharedState, mode: ContextPanelMode, placement: ContextZonePlacement): Partial<SharedState> => {
  const { sharedContextPanels: shared } = state;
  if (!shared?.open.includes(mode)) return {};
  return { sharedContextPanels: { ...shared, open: lastOpenedPerZone([...shared.open.filter((other) => other !== mode), mode], placement) } };
};

const showSurface = (
  panel: ContextPanelDirectoryState,
  mode: ContextPanelMode,
  placement: ContextZonePlacement,
): ContextPanelDirectoryState => {
  const tabs = panel.tabs.filter((tab) => tab.mode === mode);
  if (tabs.length === 0) return upsertContextPanelTab(panel, { mode }, placement);
  const recent = tabs.reduce((best, tab) => (tab.touchedAt >= best.touchedAt ? tab : best));
  return withZoneView(panel, zoneOfMode(placement, mode), { isOpen: true, activeTabId: recent.id });
};

export const restoreRememberedPanels = (
  state: {
    contextPanelByDirectory: ContextPanels;
    contextSurfaceZones: ContextZonePlacement;
    agentWorkflowToolEnabled: boolean;
  },
  { remembered }: SharedContextPanels,
) => {
  const placement = state.contextSurfaceZones;
  const restored = { ...state.contextPanelByDirectory };
  for (const [directory, saved] of Object.entries(carryShownSurfaces(remembered.byDirectory, remembered.placement, placement))) {
    const retired = state.agentWorkflowToolEnabled ? [] : saved.tabs.filter((tab) => tab.mode === 'workflows').map((tab) => tab.id);
    const was = closeContextPanelTabs(saved, retired, placement);
    const now = state.contextPanelByDirectory[directory];
    const touchedAt = Date.now();
    if (!now) {
      restored[directory] = { ...was, touchedAt };
      continue;
    }
    let next: ContextPanelDirectoryState = { ...now, touchedAt };
    for (const zone of CONTEXT_ZONES) {
      next = withZoneView(next, zone, { isOpen: false });
      const tab = getZoneView(was, zone).isOpen ? resolveZoneActiveTab(was, placement, zone) : null;
      if (!tab) continue;
      if (next.tabs.some((other) => other.id === tab.id)) next = withZoneView(next, zone, { isOpen: true, activeTabId: tab.id });
      else if (tab.id !== tab.mode) next = upsertContextPanelTab(next, { ...tab, preview: false }, placement);
      else if (canShareContextPanel(tab.mode)) next = showSurface(next, tab.mode, placement);
    }
    restored[directory] = next;
  }
  return restored;
};
