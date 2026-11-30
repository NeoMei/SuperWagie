// Channel reachability for the install button.
//
// `/status` is a 30s polling hot path and must never block on the network, so a
// read only starts a probe and answers with whatever is known. A success is
// final for the process lifetime; a failure is retried after five minutes so a
// fixed channel heals without reopening the panel.

export type ChannelProbe = { ok: boolean; probing: boolean };

const RETRY_MS = 5 * 60_000;

export const createChannelProbe = (
  probeOnce: () => Promise<boolean>,
  options: { now?: () => number; retryMs?: number } = {},
): (() => ChannelProbe) => {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? RETRY_MS;
  let ok = false;
  let settled = false;
  let probedAt = 0;
  let inflight = false;
  return () => {
    if (!inflight && (!settled || (!ok && now() - probedAt >= retryMs))) {
      inflight = true;
      void probeOnce()
        .then((answer) => { ok = answer; }, () => { ok = false; })
        .finally(() => { settled = true; probedAt = now(); inflight = false; });
    }
    return { ok, probing: inflight };
  };
};
