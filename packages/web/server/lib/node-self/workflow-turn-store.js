import fs from "node:fs/promises";
import path from "node:path";
import { writePrivateFileAtomic } from "../opencode/atomic-write.js";
import { z } from "zod";
const turnSchema = z.object({
  sessionId: z.string().optional(),
  afterIdleId: z.string().nullable().optional(),
  admitted: z.boolean().optional(),
  delivered: z.boolean().optional(),
  answer: z.object({ value: z.unknown() }).optional()
});
export const openMachineWorkflowTurn = async (dataDir, key) => {
  const directory = path.join(dataDir, "node-workflow-turns");
  const file = path.join(directory, `${key}.json`);
  let saved;
  try {
    saved = turnSchema.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (error) {
    if (!(error instanceof Error && ("code" in error) && error.code === "ENOENT"))
      throw error;
    saved = null;
  }
  let writing = Promise.resolve();
  const update = (patch) => {
    const next = writing.then(async () => {
      const state = turnSchema.parse({ ...saved, ...patch });
      await fs.mkdir(directory, { recursive: true, mode: 448 });
      writePrivateFileAtomic(file, JSON.stringify(state));
      saved = state;
    });
    writing = next.catch(() => {
      return;
    });
    return next;
  };
  return { get saved() {
    return saved;
  }, update, flush: () => writing };
};
