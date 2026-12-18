const POLL_MS = 25;
const LIMIT_MS = 5_000;

const sleep = (ms, signal) => new Promise((resolve) => {
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

export const waitForPluginList = async (listPlugins, signal) => {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), LIMIT_MS);
  const bounded = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  try {
    while (!bounded.aborted) {
      let plugins;
      try {
        plugins = await listPlugins(bounded);
      } catch {
        return false;
      }
      if (plugins.length > 0) return true;
      await sleep(POLL_MS, bounded);
    }
    return false;
  } finally {
    clearTimeout(timer);
  }
};
