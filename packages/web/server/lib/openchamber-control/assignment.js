import { z } from 'zod';
import { asNonEmptyString } from '../shared/guards.js';
import { OpenChamberControlError } from './error.js';

const receipt = z.object({ assignmentId: z.string(), sessionId: z.string(), directory: z.string() });

export async function withAssignment(action, input, options, lead, now, run) {
  if (!['session.create', 'session.send', 'session.fork'].includes(action)) return run();
  const owner = asNonEmptyString(options.contextSessionId);
  const direction = asNonEmptyString(input.directionId);
  if (input.directionId !== undefined) {
    if (!owner || !direction || !lead || !asNonEmptyString(input.prompt) || input.wait === true
      || (action === 'session.create' ? input.ownWork !== true || input.returnResult === false : input.returnResult !== true)) {
      throw new OpenChamberControlError('directionId needs a lead prompt with ownWork on create or returnResult on send or fork', 400);
    }
    await lead.checkDirection(owner, direction);
  }
  const sent = now();
  const result = await run();
  if (owner && lead && (direction || lead.eligible(owner))) {
    const landed = receipt.safeParse(result).data;
    if (landed) {
      lead.assign(owner, landed.assignmentId, landed.sessionId, direction, sent);
    }
  }
  return result;
}
