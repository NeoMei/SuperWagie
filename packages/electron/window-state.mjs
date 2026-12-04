const getWindowStateSnapshot = (browserWindow, { minWidth, minHeight }) => {
  if (browserWindow.isMinimized()) return null;

  const maximized = browserWindow.isMaximized();
  const fullscreen = browserWindow.isFullScreen();
  const bounds = maximized || fullscreen ? browserWindow.getNormalBounds() : browserWindow.getBounds();
  if (bounds.width <= 0 || bounds.height <= 0) return null;

  return {
    x: bounds.x,
    y: bounds.y,
    width: Math.max(bounds.width, minWidth),
    height: Math.max(bounds.height, minHeight),
    maximized,
    fullscreen,
  };
};

export const persistMainWindowState = async ({
  browserWindow,
  mainWindowId,
  quakeActive,
  minWidth,
  minHeight,
  mutateSettingsRoot,
}) => {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  if (browserWindow.id !== mainWindowId || quakeActive) return;

  const windowState = getWindowStateSnapshot(browserWindow, { minWidth, minHeight });
  if (!windowState) return;

  await mutateSettingsRoot((root) => {
    if (browserWindow.isDestroyed()) return root;
    root.desktopWindowState = windowState;
  });
};
