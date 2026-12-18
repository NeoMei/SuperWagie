import { z } from 'zod';

import { GUEST_NOTIFY_BODY_MAX, GUEST_NOTIFY_TAG_MAX, GUEST_NOTIFY_TITLE_MAX } from './notify.ts';
import {
  SERVICE_EVENT_TOPIC_MAX,
  SERVICE_STATUS_MESSAGE_MAX,
  type ServiceHostCalls,
} from './service-host.ts';
import { openCodePluginOptionsSetPayloadSchema } from './opencode-plugin-schemas.ts';

const notifyInput = z.object({
  title: z.string().trim().min(1).max(GUEST_NOTIFY_TITLE_MAX),
  body: z.string().trim().min(1).max(GUEST_NOTIFY_BODY_MAX).optional(),
  tag: z.string().trim().min(1).max(GUEST_NOTIFY_TAG_MAX).optional(),
  showWhenFocused: z.boolean().optional(),
}).strict() satisfies z.ZodType<ServiceHostCalls['notifications.send']['input']>;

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
  z.object({ method: z.literal('notifications.send'), input: notifyInput }).strict(),
]);

export type ServiceHostCall = z.output<typeof serviceHostCallSchema>;
