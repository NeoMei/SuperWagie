const UPSTREAM_NOTICE_INTERVAL_MS = 1000;
export function createNoticePacer(send) {
  const windows = new Map;
  const note = (key) => {
    const open = windows.get(key);
    if (open) {
      open.again = true;
      return;
    }
    send(key);
    const window = { again: false, timer: setTimeout(() => {
      windows.delete(key);
      if (window.again)
        note(key);
    }, UPSTREAM_NOTICE_INTERVAL_MS) };
    window.timer.unref?.();
    windows.set(key, window);
  };
  const close = () => {
    for (const { timer } of windows.values())
      clearTimeout(timer);
    windows.clear();
  };
  return { note, close };
}
