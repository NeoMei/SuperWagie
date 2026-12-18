import { z } from 'zod';

import {
  SERVICE_EVENT_TOPIC_MAX,
  SERVICE_STATUS_MESSAGE_MAX,
} from './service-host.ts';
import { openCodePluginOptionsSetPayloadSchema } from './opencode-plugin-schemas.ts';

export const serviceHostCallSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('panels.emit'),
    input: z.object({ topic: z.string().trim().min(1).max(SERVICE_EVENT_TOPIC_MAX), data: z.json().optional() }).strict(),
  }).strict(),
  z.object({ method: z.literal('settings.read'), input: z.object({}).strict() }).strict(),
  z.object({ method: z.literal('locale.read'), input: z.object({}).strict() }).strict(),
  z.object({ method: z.literal('opencodePlugin.getOptions'), input: z.object({}).strict() }).strict(),
  z.object({ method: z.literal('opencodePlugin.setOptions'), input: openCodePluginOptionsSetPayloadSchema }).strict(),
  z.object({
    method: z.literal('status.set'),
    input: z.object({ needsConfiguration: z.string().trim().min(1).max(SERVICE_STATUS_MESSAGE_MAX).nullable() }).strict(),
  }).strict(),
]);

export type ServiceHostCall = z.output<typeof serviceHostCallSchema>;
