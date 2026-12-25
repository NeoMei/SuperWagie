const NODE_STATUS_EVENT = "openchamber:node.status";
const STATUS_PUBLISH_INTERVAL_MS = 2000;
const changeOf = (status) => JSON.stringify([status.slots, status.satellite, status.agentsOff]);
export function createNodeStatusPublisher({ readStatus, publish, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, logger = console }) {
  let last = null;
  let publishedAt = -1 / 0;
  let timer = null;
  let reading = null;
  let again = false;
  let closed = false;
  const readAndPublish = async () => {
    const status = await readStatus();
    const change = changeOf(status);
    if (change === last || closed)
      return;
    last = change;
    publishedAt = now();
    publish({ type: NODE_STATUS_EVENT, properties: status });
  };
  const run = () => {
    if (reading) {
      again = true;
      return;
    }
    reading = readAndPublish().catch((error) => logger.warn?.(`[node-self] the status could not be published: ${error instanceof Error ? error.message : "error"}`)).finally(() => {
      reading = null;
      if (again) {
        again = false;
        notify();
      }
    });
  };
  const notify = () => {
    if (closed || timer !== null)
      return;
    const wait = Math.max(0, publishedAt + STATUS_PUBLISH_INTERVAL_MS - now());
    if (wait === 0) {
      run();
      return;
    }
    timer = setTimer(() => {
      timer = null;
      run();
    }, wait);
    timer.unref?.();
  };
  return {
    notify,
    close() {
      closed = true;
      if (timer !== null)
        clearTimer(timer);
      timer = null;
    }
  };
}
