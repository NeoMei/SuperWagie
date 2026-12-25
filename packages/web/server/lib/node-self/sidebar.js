import { z } from "zod";
import { sanitizeSidebarSections } from "../opencode/settings-sidebar.js";
const settingsSchema = z.object({
  sidebarSections: z.array(z.unknown()).catch([]),
  sidebarHiddenSections: z.array(z.string()).catch([]),
  sidebarShowPinnedSection: z.boolean().catch(true),
  sidebarShowWorkSection: z.boolean().catch(true),
  sessionWorkEnabled: z.boolean().catch(true)
});
const SIDEBAR_KEYS = new Set(settingsSchema.keyof().options);
export const changesNodeSidebar = (changedKeys) => changedKeys.some((key) => SIDEBAR_KEYS.has(key));
export const nodeSidebarOf = (settings) => {
  const saved = settingsSchema.parse(settings);
  return {
    sections: sanitizeSidebarSections(saved.sidebarSections),
    hiddenSections: [
      ...saved.sidebarHiddenSections,
      ...saved.sidebarShowPinnedSection ? [] : ["pinned"],
      ...saved.sidebarShowWorkSection && saved.sessionWorkEnabled ? [] : ["work"]
    ]
  };
};
