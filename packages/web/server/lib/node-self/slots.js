const SLOT_HOLD_MS = 60000;

class NoFreeSlotError extends Error {
  code = "no_free_slot";
  statusCode = 409;
  constructor(total) {
    super(`All ${total} agent slots of this machine are taken`);
    this.name = "NoFreeSlotError";
  }
}
export function createSlotReservations({ now = Date.now, holdMs = SLOT_HOLD_MS } = {}) {
  const held = new Set;
  let queue = Promise.resolve();
  const outstanding = (busySessionIds) => {
    for (const reservation of held) {
      const settled = reservation.sessionId !== null && busySessionIds.has(reservation.sessionId);
      if (settled || now() - reservation.at >= holdMs)
        held.delete(reservation);
    }
    return held.size;
  };
  const reserve = (readFree) => {
    const run = queue.then(async () => {
      const slots = await readFree();
      if (slots.free <= 0)
        throw new NoFreeSlotError(slots.total);
      const reservation = { at: now(), sessionId: null };
      held.add(reservation);
      return {
        bind: (sessionId) => {
          reservation.sessionId = sessionId;
        },
        release: () => {
          held.delete(reservation);
        }
      };
    });
    queue = run.catch(() => {
      return;
    });
    return run;
  };
  return { reserve, outstanding };
}
