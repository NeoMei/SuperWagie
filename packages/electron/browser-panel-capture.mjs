/**
 * Captures a browser panel viewport.
 *
 * Fill mode uses Electron's regular `capturePage()` and falls back to CDP when
 * the compositor has no surface (`UnknownVizError`) or returns an empty image.
 * Fixed-viewport mode (`fullViewport: true`) skips `capturePage()` and captures
 * Chromium's visual viewport directly via CDP so narrow panels do not shrink
 * the guest raster, measuring the returned JPEG in physical pixels via
 * `measureCapture`.
 */

/** @param {{ measureCapture?: (base64: string) => { width: number; height: number } }} options */
export const createBrowserPanelCapture = ({ measureCapture } = {}) => {
  /** @param {Electron.WebContents} contents */
  const captureViewport = async (contents, fullViewport = false) => {
    if (!fullViewport) {
      try {
        const image = await contents.capturePage();
        if (!image.isEmpty()) {
          return { mime: 'image/jpeg', base64: image.toJPEG(82).toString('base64'), ...image.getSize() };
        }
      } catch (error) {
        if (!String(error).includes('UnknownVizError')) throw error;
      }
    }

    const attachedHere = !contents.debugger.isAttached();
    if (attachedHere) {
      try {
        contents.debugger.attach('1.3');
      } catch {
        // DevTools owns the only debugger session a page can have.
        if (fullViewport) {
          const image = await contents.capturePage();
          if (!image.isEmpty()) {
            return { mime: 'image/jpeg', base64: image.toJPEG(82).toString('base64'), ...image.getSize() };
          }
        }
        throw new Error('Close DevTools for this page before capturing it');
      }
    }

    try {
      const { cssVisualViewport: viewport } = await contents.debugger.sendCommand('Page.getLayoutMetrics');
      const clip = {
        x: viewport.pageX,
        y: viewport.pageY,
        width: viewport.clientWidth,
        height: viewport.clientHeight,
        scale: 1,
      };
      const { data } = await contents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 82,
        captureBeyondViewport: true,
        clip,
      });
      const size = fullViewport && measureCapture ? measureCapture(data) : { width: clip.width, height: clip.height };
      return { mime: 'image/jpeg', base64: data, ...size };
    } finally {
      if (attachedHere && contents.debugger.isAttached()) {
        try {
          contents.debugger.detach();
        } catch {
          // Already detached or destroyed.
        }
      }
    }
  };

  return { captureViewport };
};
