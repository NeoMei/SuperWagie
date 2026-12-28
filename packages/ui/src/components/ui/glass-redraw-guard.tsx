import * as React from "react"
import { holdGlassRedrawGuard } from "@/lib/glassRedrawGuard"

/**
 * Rendered inside a glass popup (menu, select, tooltip): while any is open,
 * <html> carries data-glass-redraw-guard and design-system.css mounts the
 * full-viewport blurred layer that keeps Chromium from repainting glass under
 * the popup from a stale blur. Only open popups pay for that layer.
 */
function GlassRedrawGuard(): null {
  React.useLayoutEffect(() => holdGlassRedrawGuard(), [])
  return null
}

export { GlassRedrawGuard }
