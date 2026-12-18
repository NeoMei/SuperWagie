import { createOneAtATime } from './one-at-a-time.js';

const NO_BRIEF = '';

export const createLeadBriefEntry = ({ briefs, putEntry }) => {
  const oneAtATime = createOneAtATime();

  const forEntry = (sessionId) => oneAtATime(sessionId, async () => {
    const delivered = await briefs.readDelivered(sessionId);
    if (delivered !== null) return delivered === NO_BRIEF ? null : delivered;
    const current = await briefs.read(sessionId);
    await briefs.writeDelivered(sessionId, current ?? NO_BRIEF);
    return current;
  });

  const refresh = (sessionId, directory, isLead) => oneAtATime(sessionId, async () => {
    if (!isLead) {
      await briefs.forgetDelivered(sessionId);
      return;
    }
    const current = await briefs.read(sessionId);
    if (current === null) return;
    await briefs.writeDelivered(sessionId, current);
    await putEntry(sessionId, directory, current);
  });

  return { forEntry, refresh };
};
