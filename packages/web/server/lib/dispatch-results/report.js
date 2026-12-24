import { z } from 'zod';

export const REPORT_STATES = ['done', 'waiting', 'needs-decision', 'failed'];
export const REPORT_MAX_MINUTES = 1440;
export const REPORT_NO_IDLE = '';

export const nextEpisode = (previous, { state, minutes, at, waitOver }) => {
  if (state === 'done' || state === 'failed') return null;
  const going = waitOver ? undefined : previous?.episode;
  if (state === 'needs-decision' || minutes === undefined) return going ?? null;
  if (going) return { ...going, reports: going.reports + 1 };
  const heldByFollowerOnly = previous?.state === 'waiting' && !waitOver;
  return heldByFollowerOnly ? null : { since: at, first: minutes, reports: 1 };
};

const episodeSchema = z.object({
  since: z.number().finite().nonnegative(),
  first: z.number().finite().positive(),
  reports: z.number().int().positive(),
});

const boundItemSchema = z.object({
  kind: z.string(),
  id: z.string(),
  label: z.string().optional(),
}).passthrough();

const reportSchema = z.object({
  state: z.enum(REPORT_STATES),
  summary: z.string(),
  waitingFor: z.string().optional(),
  waitingOn: z.array(boundItemSchema).optional(),
  minutes: z.number().finite().positive().optional(),
  question: z.string().optional(),
  at: z.number().finite().nonnegative(),
  afterIdleId: z.string().optional(),
  episode: episodeSchema.optional().catch(undefined),
});

export const waitNoteSchema = z.object({
  since: z.number().finite().nonnegative(),
  at: z.number().finite().nonnegative(),
  minutes: z.number().finite().positive(),
  first: z.number().finite().positive(),
  reports: z.number().int().positive(),
  waitingFor: z.string(),
  escalated: z.literal(true).optional(),
});

export const sessionReportMetadataSchema = z.object({ openchamber: z.object({ report: reportSchema }) })
  .transform(({ openchamber: { report } }) => (report.afterIdleId === REPORT_NO_IDLE ? { ...report, afterIdleId: null } : report));

export const reportForSessionList = (report, watched = null) => {
  const shown = { state: report.state, summary: report.summary, at: report.at };
  if (report.waitingFor !== undefined) shown.waitingFor = report.waitingFor;
  if (report.minutes !== undefined) shown.minutes = report.minutes;
  if (report.question !== undefined) shown.question = report.question;
  const ended = (id) => watched?.some((item) => item.id === id && item.ended) === true;
  if (report.waitingOn) {
    shown.waitingOn = report.waitingOn.map((item) => `${item.label || item.id}: ${ended(item.id) ? 'ended' : 'running'}`);
  }
  return shown;
};
