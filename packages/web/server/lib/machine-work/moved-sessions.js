import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { checkoutRollbackSchema } from "./intake.js";
const nodeId = z.string().regex(/^[0-9a-f]{12}$/).nullable();
export const moveSessionId = z.string().regex(/^ses_[A-Za-z0-9]{8,64}$/);
export const moveOperationId = z.uuid();
export const movedSchema = z.object({
  nodeId,
  machine: z.string(),
  sessionId: moveSessionId,
  directory: z.string(),
  key: z.string().nullable(),
  at: z.number()
});
const jobBase = z.object({ sessionId: moveSessionId, source: nodeId, target: nodeId, copyId: moveSessionId });
const jobSchema = z.discriminatedUnion("phase", [
  jobBase.extend({ phase: z.enum(["locking", "staging"]) }),
  jobBase.extend({ phase: z.literal("commit"), destination: movedSchema, pushed: z.boolean(), durable: z.literal(true).optional() })
]);
const participantSchema = z.object({
  sessionId: moveSessionId,
  owner: z.string(),
  phase: z.enum(["source", "deleting", "preparing", "checkout-ready", "importing", "prepared", "discarding", "discarded", "released", "deleted"]),
  digest: z.string().optional(),
  directory: z.string().optional(),
  checkoutRollback: checkoutRollbackSchema.optional()
});
const stateSchema = z.object({
  version: z.literal(1),
  redirects: z.record(z.string(), movedSchema),
  hubRedirects: z.record(z.string(), movedSchema).default({}),
  jobs: z.record(moveOperationId, jobSchema),
  participants: z.record(moveOperationId, participantSchema)
});
const readFile = (file, schema) => {
  try {
    return schema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw new Error(`Cannot read the session move journal at ${file}`, { cause: error });
  }
};

export class MoveJournalWriteError extends Error {
}
function syncDirectory(directory) {
  if (process.platform === "win32")
    return;
  const handle = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}
function writeState(file, state) {
  const directory = path.dirname(file);
  if (fs.mkdirSync(directory, { recursive: true, mode: 448 }))
    syncDirectory(path.dirname(directory));
  const temporary = `${file}.${process.pid}.tmp`;
  const handle = fs.openSync(temporary, "w", 384);
  try {
    fs.writeFileSync(handle, JSON.stringify(state));
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, file);
  syncDirectory(directory);
}
const holdsSession = (participant) => participant.phase !== "released" && participant.phase !== "deleted";
export function createMovedSessions(dataDir) {
  const file = path.join(dataDir, "machine-work", "session-moves.json");
  const restored = readFile(file, stateSchema);
  let state = restored ?? { version: 1, redirects: {}, hubRedirects: {}, jobs: {}, participants: {} };
  let writeFailed = false;
  const locked = new Set(Object.values(state.participants).filter(holdsSession).map(({ sessionId }) => sessionId));
  const getLocal = (sessionId) => state.redirects[sessionId] ?? null;
  const update = (edit) => {
    if (writeFailed)
      throw new MoveJournalWriteError("Restart this computer to recover the session move journal");
    const next = structuredClone(state);
    edit(next);
    try {
      writeState(file, next);
    } catch (error) {
      writeFailed = true;
      throw new MoveJournalWriteError("The session move journal could not be made durable", { cause: error });
    }
    state = next;
  };
  return {
    getLocal,
    isWritable: () => !writeFailed,
    confirmDurable() {
      try {
        syncDirectory(path.dirname(file));
      } catch (error) {
        writeFailed = true;
        throw new MoveJournalWriteError("The session move journal could not be made durable", { cause: error });
      }
    },
    get: (sessionId) => getLocal(sessionId) ?? state.hubRedirects[sessionId] ?? null,
    isMoving: (sessionId) => locked.has(sessionId),
    isCheckoutMoving(directory, except) {
      const target = path.resolve(directory);
      return Object.entries(state.participants).some(([operation, entry]) => {
        const checkout = entry.checkoutRollback?.directory ?? entry.directory;
        return operation !== except && checkout !== undefined && path.resolve(checkout) === target;
      });
    },
    participant: (operation) => state.participants[operation],
    job: (operation) => state.jobs[operation],
    jobs: () => Object.entries(state.jobs),
    saveJob: (operation, job) => update((next) => {
      next.jobs[operation] = job;
    }),
    finishJob(operation, redirect) {
      update((next) => {
        const job = next.jobs[operation];
        if (job && redirect && job.source !== null)
          next.hubRedirects[job.sessionId] = redirect;
        delete next.jobs[operation];
      });
    },
    saveParticipant(operation, participant, redirect) {
      update((next) => {
        next.participants[operation] = participant;
        if (redirect)
          next.redirects[participant.sessionId] = redirect;
      });
      if (holdsSession(participant))
        locked.add(participant.sessionId);
      else if (![...Object.values(state.participants)].some((entry) => entry.sessionId === participant.sessionId && holdsSession(entry)))
        locked.delete(participant.sessionId);
    }
  };
}
