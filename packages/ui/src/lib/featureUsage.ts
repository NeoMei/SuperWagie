type Feature = 'session_created' | 'message_sent' | 'model_switched';
type Count = { name: Feature; at: number };
type Counter = (name: Feature) => void;

// Capture before an async action. A late completion belongs to the original
// workspace even if the same user has since signed in again.
let active: Counter | undefined;
export const captureFeatureCounter = () => active;

export function startFeatureCounts(submit: (events: Count[]) => Promise<boolean>) {
  const pending: Count[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  let retryAfter = 0;
  const schedule = () => {
    if (active !== count || !pending.length || sending || timer !== undefined) return;
    timer = setTimeout(flush, Math.max(30000, retryAfter - Date.now()) + Math.random() * 15000);
  };
  const flush = () => {
    if (sending || !pending.length || active !== count) return;
    clearTimeout(timer);
    timer = undefined;
    if (Date.now() < retryAfter) {
      schedule();
      return;
    }
    sending = true;
    // Best effort. Never replay an ambiguous send or persist a user's queue.
    void submit(pending.splice(0, 20)).catch(() => false).then((accepted) => {
      sending = false;
      if (!accepted) retryAfter = Date.now() + 60000;
      schedule();
    });
  };
  const count: Counter = (name) => {
    if (active !== count || pending.length >= 100) return;
    pending.push({ name, at: Date.now() });
    schedule();
  };
  active = count;
  const stop = () => {
    if (active === count) active = undefined;
    clearTimeout(timer);
    pending.length = 0;
  };
  return { flush, stop };
}
