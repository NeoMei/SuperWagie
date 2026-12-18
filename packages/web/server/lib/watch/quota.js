import { z } from 'zod';
import { OpenChamberControlError } from '../openchamber-control/error.js';

export const sampleSchema = z.object({
  at: z.number(),
  remaining: z.number().nullable(),
  resetAt: z.number().nullable(),
});
const providerSchema = z.object({
  ok: z.literal(true),
  fetchedAt: z.number(),
  usage: z.object({
    windows: z.record(z.string(), z.object({
      remainingPercent: z.number().nullable(),
      resetAt: z.union([
        z.number().transform((time) => (time < 1e12 ? time * 1000 : time)),
        z.string().transform((text) => Date.parse(text)),
      ]).nullish(),
      resetAfterSeconds: z.number().nullish(),
    })),
  }),
});

export const readSample = (config, raw) => {
  const result = providerSchema.safeParse(raw);
  if (!result.success) throw new OpenChamberControlError('Usage is unavailable for this provider', 503);
  const { fetchedAt: at, usage } = result.data;
  const window = Object.hasOwn(usage.windows, config.window) ? usage.windows[config.window] : undefined;
  if (!window) throw new OpenChamberControlError(`Choose a usage window: ${Object.keys(usage.windows).join(', ')}`, 400);
  const stamp = window.resetAt ?? NaN;
  const resetAt = Number.isFinite(stamp) ? stamp : window.resetAfterSeconds == null ? null : at + window.resetAfterSeconds * 1000;
  if ((config.reset && resetAt === null) || (config.remainingPercent !== undefined && window.remainingPercent === null)) {
    throw new OpenChamberControlError('This usage window does not report the requested limit or reset', 400);
  }
  return { at, resetAt, remaining: window.remainingPercent };
};

export const quotaNews = (config, before, after) => {
  if (after.at <= before.at) return null;
  const reset = config.reset && before.resetAt !== null && after.at >= before.resetAt && after.resetAt !== null && after.resetAt > after.at;
  const low = config.remainingPercent !== undefined && before.remaining !== null && before.remaining > config.remainingPercent
    && after.remaining !== null && after.remaining <= config.remainingPercent;
  if (!low && !reset) return null;
  return `${config.providerId} ${config.window}: ${reset ? 'usage window reset' : 'usage threshold reached'}.${after.remaining === null ? '' : ` ${after.remaining}% remaining.`}`;
};
