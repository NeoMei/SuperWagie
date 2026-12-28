const UPDATE_INSTALL_GRACE_MS = 15_000;
const UPDATE_SHUTDOWN_TIMEOUT_MS = 40_000;
const OS_SHUTDOWN_POLL_MS = 250;

/**
 * Hand the downloaded update to the platform installer and keep the IPC call
 * open until the app quits or the updater reports a failure, so a rejected
 * install reaches the renderer instead of dying in the log. Restores the
 * quit/install flags when the install never happens, and holds the installer
 * while an OS shutdown query is pending.
 */
export const installDownloadedDesktopUpdate = ({
  state,
  systemShutdown,
  autoUpdater,
  log,
  shutdownBackgroundServices,
  flushRendererStorage = async () => {},
  isLinuxPackageInstall,
  installLinuxPackage,
  readLinuxPackageType,
  performConfirmedQuit,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setImmediateFn = setImmediate,
}) => new Promise((resolve, reject) => {
  let settled = false;
  let graceTimer;
  let backendStopped = false;

  // Hold the process from here until the installer has control. Every quit
  // path checks this, so closing the last window during shutdown can no longer
  // end the app with the install still pending.
  state.updateInstallPending = true;

  const rollbackQuitState = () => {
    state.updateInstallPending = false;
    state.quitRequested = false;
    state.installingUpdate = false;
  };

  const fail = (error) => {
    if (settled) return;
    settled = true;
    clearTimeoutFn(graceTimer);
    autoUpdater.off('error', fail);
    rollbackQuitState();
    log.error('[electron] update install failed', error);
    reject(error instanceof Error ? error : new Error(String(error)));
    // The backend is gone and does not restart in place, so a failure from
    // here on (a cancelled Linux password prompt is the common one) would
    // leave a window that reaches no server. Come back on the current version.
    if (backendStopped) {
      log.info('[electron] relaunching on the current version after the failed install');
      void performConfirmedQuit({ relaunch: true });
    }
  };

  const holdWhileSystemShutdownPending = async () => {
    if (!settled && systemShutdown?.isActive?.()) {
      log.info('[electron] OS shutdown requested; holding the update install');
    }
    while (!settled && state.updateInstallPending && systemShutdown?.isActive?.()) {
      await new Promise((resume) => setTimeoutFn(resume, OS_SHUTDOWN_POLL_MS));
    }
    if (settled) return false;
    if (!state.updateInstallPending) {
      settled = true;
      autoUpdater.off('error', fail);
      resolve(null);
      return false;
    }
    return true;
  };

  autoUpdater.on('error', fail);

  // Defer so the renderer's invoke channel is idle before the app starts
  // shutting down.
  setImmediateFn(async () => {
    let shutdownTimer;
    try {
      // Stop the backend first, then declare the quit intent, then hand over.
      // The flags exist only to let the installer's own quit through the
      // hide-on-close and confirmation guards, so nothing sets them while the
      // app is still doing work that can fail.
      backendStopped = true;
      await Promise.race([
        shutdownBackgroundServices(),
        new Promise((resolveTimeout) => {
          shutdownTimer = setTimeoutFn(() => {
            log.warn('[electron] background shutdown timed out before update install; continuing');
            resolveTimeout(null);
          }, UPDATE_SHUTDOWN_TIMEOUT_MS);
        }),
      ]);
      if (!await holdWhileSystemShutdownPending()) return;
      if (isLinuxPackageInstall()) {
        // Our own async install: the window keeps drawing through the
        // password prompt, and a rejection lands in fail() like any other.
        log.info('[electron] installing the downloaded package');
        // The prompt can stay open for minutes, and a background update check
        // failing meanwhile must not relaunch the app under a running install.
        // This install reports its own failure through the await.
        autoUpdater.off('error', fail);
        await installLinuxPackage({
          packageType: readLinuxPackageType(),
          file: state.pendingUpdate?.downloadedFile,
        });
        settled = true;
        autoUpdater.off('error', fail);
        resolve(null);
        log.info('[electron] package installed; restarting into the new version');
        state.updateInstallPending = false;
        void performConfirmedQuit({ relaunch: true });
        return;
      }
      await flushRendererStorage();
      if (!await holdWhileSystemShutdownPending()) return;
      // Start the installer error window after terminal cleanup, which can
      // legitimately take longer than UPDATE_INSTALL_GRACE_MS.
      graceTimer = setTimeoutFn(() => {
        if (settled) return;
        settled = true;
        autoUpdater.off('error', fail);
        resolve(null);
      }, UPDATE_INSTALL_GRACE_MS);
      state.quitRequested = true;
      state.installingUpdate = true;
      state.quitConfirmationPending = false;
      log.info('[electron] handing control to the platform installer');
      autoUpdater.quitAndInstall();
      // The installer owns the exit from here; other quit paths may run again.
      state.updateInstallPending = false;
    } catch (error) {
      fail(error);
    } finally {
      clearTimeoutFn(shutdownTimer);
    }
  });
});
