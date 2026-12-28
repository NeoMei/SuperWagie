/**
 * `metadata.openchamber.work`: whether a session is in work and what Jev
 * currently suggests about it; `metadata.openchamber.reviewOffer`: Jev's offer
 * to look over the last turn's changes, which does not depend on work;
 * `metadata.openchamber.turnSigns`: whether the last reply seems to wait for
 * the reader. Every function returns a JSON merge patch for the session
 * metadata store, or null when nothing changes, so the store can decide
 * against the record as it is at write time.
 *
 * The rule the patches keep: sending a message opens, the user alone closes.
 * A message reopens a session the user closed, but only one sent after the
 * user closed it.
 */
import { z } from 'zod';

const workSchema = z.object({
  state: z.enum(['open', 'done']),
  openedAt: z.number().optional(),
  // `jev` on records from before every sent message opened a session.
  openedBy: z.enum(['auto', 'jev', 'user']).optional(),
  doneAt: z.number().optional(),
  suggestDoneAt: z.number().optional(),
});

const metadataSchema = z.object({ openchamber: z.object({ work: workSchema }) });
const reviewOfferSchema = z.object({ openchamber: z.object({ reviewOffer: z.object({ at: z.number() }) }) });
const waitingSignSchema = z.object({
  openchamber: z.object({
    turnSigns: z.object({
      forMessageID: z.string(),
      at: z.number(),
      waits_reader: z.literal(true),
    }),
  }),
});

export const readWaitingSign = (metadata) => waitingSignSchema.safeParse(metadata).data?.openchamber.turnSigns ?? null;

/** The session's work record, or null when it has none (or a malformed one). */
export const readWork = (metadata) => metadataSchema.safeParse(metadata).data?.openchamber.work ?? null;

export const renewWaitingSignPatch = (metadata, sign, { now }) => {
  const current = readWaitingSign(metadata);
  if (current?.forMessageID !== sign.forMessageID || current.at !== sign.at) return null;
  const work = readWork(metadata);
  if (work?.state === 'done' && (work.doneAt ?? 0) >= sign.at) return null;
  return { openchamber: { turnSigns: { ...current, at: now } } };
};

export const dropWaitingSignPatch = (metadata, { forMessageID }) => (
  readWaitingSign(metadata)?.forMessageID === forMessageID ? { openchamber: { turnSigns: null } } : null
);

const closesWorkSchema = z.looseObject({
  openchamber: z.looseObject({
    work: z.looseObject({
      state: z.literal('done'),
    }),
  }),
});

export const settleWorkClose = (patch, { now }) => {
  const closing = closesWorkSchema.safeParse(patch).data;
  if (!closing) return patch;
  const { openchamber } = closing;
  return {
    ...closing,
    openchamber: {
      ...openchamber,
      work: { ...openchamber.work, doneAt: now },
      turnSigns: null,
    },
  };
};

const patchOf = (work) => ({ openchamber: { work } });

/** The user sent a message at `requestAt`. */
export const openPatch = (metadata, { requestAt, now }) => {
  // A xuangene task or project-group session belongs to the task panel, not
  // the In work block; the host writes one of these keys when it creates the
  // session for a task or a project group.
  const xuangene = metadata?.openchamber?.xuangene;
  if (xuangene?.taskId || xuangene?.projectGroup) return null;
  const work = readWork(metadata);
  if (work?.state === 'open') return null;
  // Closed after this message was sent: the user's decision stands.
  if (work?.state === 'done' && Number.isFinite(requestAt) && (work.doneAt ?? 0) >= requestAt) return null;
  return patchOf({ state: 'open', openedAt: now, openedBy: 'auto', doneAt: null, suggestDoneAt: null });
};

/** The user explicitly tracked or closed work. */
export const userStatePatch = (metadata, { state, now }) => {
  if (readWork(metadata)?.state === state) return null;
  if (state === 'open') return patchOf({ state: 'open', openedAt: now, openedBy: 'user', doneAt: null, suggestDoneAt: null });
  const patch = patchOf({ state: 'done', doneAt: now, suggestDoneAt: null });
  if (readWaitingSign(metadata)) patch.openchamber.turnSigns = null;
  return patch;
};

/** The turn that just ended looks like the end of the work. */
export const suggestDonePatch = (metadata, { now }) => {
  if (readWork(metadata)?.state !== 'open') return null;
  return patchOf({ suggestDoneAt: now });
};

/** The turn that just ended handed over changes worth a look; any session. */
export const offerReviewPatch = (_metadata, { now }) => ({ openchamber: { reviewOffer: { at: now } } });

/** The turn that just ended seems to wait for the user's answer or decision. */
export const waitingOnYouPatch = (metadata, { forMessageID, answeredAt, workBefore, now }) => {
  const work = readWork(metadata);
  if (work?.state === 'done' && (work.doneAt !== workBefore?.doneAt || (work.doneAt ?? 0) >= answeredAt)) return null;
  if (work?.state === 'open' && workBefore?.state === 'open' && work.openedAt !== workBefore.openedAt) return null;
  return { openchamber: { turnSigns: { forMessageID, at: now, waits_reader: true } } };
};

/** A new turn started: whatever Jev concluded about the last one no longer holds. */
export const clearSuggestionPatch = (metadata) => {
  const patch = {};
  if (readWork(metadata)?.suggestDoneAt !== undefined) patch.work = { suggestDoneAt: null };
  if (reviewOfferSchema.safeParse(metadata).success) patch.reviewOffer = null;
  return Object.keys(patch).length > 0 ? { openchamber: patch } : null;
};
