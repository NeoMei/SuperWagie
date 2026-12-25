const RELAY_HEADSTART_MS = 1500;
const ROUTE_PREFERENCE_MS = 150;
const waitHeadstart = (ms = RELAY_HEADSTART_MS) => new Promise((resolve) => {
  setTimeout(resolve, ms).unref?.();
});
export async function chooseRoute({ routes, probe, includeRelay, headstart = waitHeadstart, preference = () => waitHeadstart(ROUTE_PREFERENCE_MS) }) {
  const candidates = routes.map((route, index) => ({ route, index }));
  const direct = candidates.filter((candidate) => candidate.route.kind !== "relay");
  const relay = includeRelay ? candidates.find((candidate) => candidate.route.kind === "relay") ?? null : null;
  const failures = [];
  const attempt = (candidate) => probe(candidate.route, candidate.index).then((result) => ({ ok: true, result }), (error) => ({ ok: false, error: error instanceof Error ? error : new Error(String(error)) }));
  const firstDirect = () => new Promise((resolve) => {
    const pending = new Set(direct.map(({ index }) => index));
    let best = null;
    let finished = false;
    let waitingForPreference = false;
    const finish = () => {
      finished = true;
      resolve(best);
    };
    if (pending.size === 0)
      finish();
    for (const candidate of direct) {
      attempt(candidate).then((outcome) => {
        if (finished)
          return;
        pending.delete(candidate.index);
        if (outcome.ok) {
          if (!best || candidate.index < best.index)
            best = { ...candidate, result: outcome.result };
        } else {
          failures.push({ ...candidate, error: outcome.error });
        }
        const firstPending = pending.values().next().value;
        if (firstPending === undefined || best && firstPending > best.index)
          finish();
        else if (best && !waitingForPreference) {
          waitingForPreference = true;
          preference().then(finish);
        }
      });
    }
  });
  if (!relay)
    return { winner: await firstDirect(), failures };
  return new Promise((resolve) => {
    let finished = false;
    let directDone = direct.length === 0;
    let relayStarted = false;
    let relayFailed = false;
    const finish = (winner) => {
      if (finished)
        return;
      finished = true;
      resolve({ winner, failures: [...failures] });
    };
    const startRelay = () => {
      if (relayStarted || finished)
        return;
      relayStarted = true;
      attempt(relay).then((settled) => {
        if (finished)
          return;
        if (settled.ok) {
          finish({ ...relay, result: settled.result });
          return;
        }
        failures.push({ ...relay, error: settled.error });
        relayFailed = true;
        if (directDone)
          finish(null);
      });
    };
    if (directDone) {
      startRelay();
      return;
    }
    headstart().then(startRelay);
    firstDirect().then((winner) => {
      directDone = true;
      if (winner)
        finish(winner);
      else if (!relayStarted)
        startRelay();
      else if (relayFailed)
        finish(null);
    });
  });
}
