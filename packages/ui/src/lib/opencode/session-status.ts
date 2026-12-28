import { z } from "zod"
import type { FormField, FormRequest } from "./model"

// v2 reports active loops globally. A malformed response cannot prove idle.
export const activeSessionSnapshotSchema = z.record(z.string().min(1), z.object({ type: z.literal("running") }))

// Requests the host forwards from OpenCode's own events. Only the fields the
// cross-directory index needs are parsed; zod drops the rest, so a parsed
// entry is exactly the projection `sync/global-blocking-requests.ts` stores.
const hostPermissionRequestSchema = z.object({
  id: z.string().min(1),
  sessionID: z.string().min(1),
  action: z.string(),
  resources: z.array(z.string()),
  // The tray decides whether to offer "Allow always" from these patterns, so a
  // seeded request has to keep them or it looks unsavable.
  save: z.array(z.string()).optional(),
  message: z.string().optional().catch(undefined),
})
const formOptionSchema = z.object({ value: z.string(), label: z.string(), description: z.string().optional() })
const shownField = {
  key: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  hidden: z.literal(false).optional(),
  when: z.array(z.never()).optional(),
}
const formFieldSchema: z.ZodType<FormField> = z.discriminatedUnion("type", [
  z.object({
    ...shownField,
    type: z.literal("string"),
    format: z.enum(["email", "uri", "date", "date-time"]).optional(),
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    pattern: z.string().optional(),
    placeholder: z.string().optional(),
    default: z.string().optional(),
    options: z.array(formOptionSchema).optional(),
    custom: z.boolean().optional(),
  }),
  z.object({
    ...shownField,
    type: z.literal("multiselect"),
    options: z.array(formOptionSchema),
    minItems: z.number().optional(),
    maxItems: z.number().optional(),
    custom: z.boolean().optional(),
    default: z.array(z.string()).optional(),
  }),
  z.object({ ...shownField, type: z.literal("boolean"), default: z.boolean().optional() }),
])
const formMetadataSchema: z.ZodType<NonNullable<FormRequest["metadata"]>> = z.object({ kind: z.string() })
const formAnswerableProperties = {
  fields: z.array(formFieldSchema).min(1).optional().catch(undefined),
  metadata: formMetadataSchema.optional().catch(undefined),
}
export const formAnswerableSchema = z.object(formAnswerableProperties)
// A page an agent showed that waits for the user's answer: base projection.
const hostPageRequestSchema = z.object({
  id: z.string().min(1),
  sessionID: z.string().min(1),
  title: z.string(),
})
const hostFormRequestSchema = hostPageRequestSchema.extend(formAnswerableProperties)

// Cross-project status kept by the OpenChamber host (web server or VS Code
// extension host) from its single upstream event stream. Entries carry the
// host's own clock so staleness is judged against `serverTime`, not the client.
export const hostSessionStatusSnapshotSchema = z.object({
  sessions: z.record(z.string().min(1), z.object({
    status: z.string(),
    lastUpdateAt: z.number(),
    // When the session's latest turn began, on the host's clock (`serverTime`
    // gives "now" on the same clock). Hosts predating the field omit it. The
    // VS Code shim sets it only for a turn its extension host saw begin.
    turnStartedAt: z.number().optional(),
  })),
  // Permission requests and forms the host still sees unanswered, keyed by
  // session. Optional: hosts predating the field, and the VS Code shim, omit it.
  pending: z.record(z.string().min(1), z.object({
    permissions: z.array(hostPermissionRequestSchema),
    forms: z.array(hostFormRequestSchema),
    // Hosts predating waiting pages, and the VS Code shim, omit it.
    pages: z.array(hostPageRequestSchema).optional().default([]),
  })).optional(),
  serverTime: z.number(),
})

export type HostSessionStatusSnapshot = z.infer<typeof hostSessionStatusSnapshotSchema>
