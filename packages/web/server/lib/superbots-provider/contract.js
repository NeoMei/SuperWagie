import { createHash } from 'node:crypto';
import { z } from 'zod';

export const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
export const ref = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const revision = z.int().positive();
const time = z.iso.datetime({ offset: true });
const credential = z.string().regex(/^[A-Za-z0-9._~+/-]{16,4096}={0,2}$/);
const identity = {
  protocolRev: z.literal(1), provider: z.literal('benma'),
  workspaceRef: ref, remoteAgentRef: ref,
};
const versions = { agentRev: revision, connectionRev: revision };
const profile = {
  modelRef: ref, effort: z.enum(['low', 'medium', 'high']),
};
export const grants = z.array(z.strictObject({
  ...identity, ...versions, tenantRef: ref, ownerRef: ref, agentName: z.string().min(1).max(128),
  inviteId: ref, inviteExpiresAt: time, proofRef: ref,
  profiles: z.array(z.strictObject({
    ...profile, model: z.string().regex(/^[A-Za-z0-9._:/-]{1,160}$/),
  })).min(1).max(16),
  token: credential, modelToken: credential, expiresAt: time,
})).min(1).max(8).superRefine((entries, ctx) => {
  const unique = (ids) => new Set(ids).size === ids.length;
  if (!unique(entries.map((g) => g.inviteId))
    || !unique(entries.map((g) => digest(g.tenantRef, g.workspaceRef, g.remoteAgentRef)))
    || entries.some((g) => g.token === g.modelToken || !unique(g.profiles.map((p) => p.modelRef)))) {
    ctx.addIssue({ code: 'custom', message: 'Ambiguous grants' });
  }
});

export const claimBody = ({ provider, workspaceRef, remoteAgentRef, proofRef, protocolRev }) =>
  ({ provider, workspaceRef, remoteAgentRef, proofRef, protocolRev });
export const admission = z.strictObject({ admissionId: ref, challenge: ref });
const request = {
  ...versions, requestId: ref, contextRef: ref, opaqueSession: ref,
  kind: z.enum(['challenge', 'trial', 'generate', 'draft', 'cancel', 'status']), deadline: time,
};
export const page = z.strictObject({
  items: z.array(z.strictObject(request)).max(16), nextCursor: ref.optional(), viewRev: z.int().nonnegative(),
});
export const ack = z.strictObject({ rev: revision, recordId: ref });
export const artifacts = z.strictObject({
  proofRefs: z.array(ref).min(1).max(16).refine((ids) => new Set(ids).size === ids.length),
  contentRef: ref.optional(), usageRef: ref.optional(),
});

const text = z.string().trim().min(1).max(1200);
const envelope = {
  ...identity, ...request, tenantRef: ref, admissionId: ref, challenge: ref, expiresAt: time,
  phase: z.enum(['testing', 'registered']), modelRef: ref,
};
const generation = z.strictObject({
  ...envelope, ...profile, runId: ref, billingRef: ref, instructionRef: ref, instruction: text,
  prompt: text, risk: z.enum(['standard', 'handoff']), redacted: z.literal(true),
  knowledge: z.strictObject({
    rev: revision, state: z.enum(['current', 'unavailable', 'revoked']),
    facts: z.array(z.strictObject({ ref, text })).max(8),
  }),
  memory: z.strictObject({ opaqueSession: ref, summary: text }).nullable(),
  probe: z.strictObject({
    key: z.enum(['settings', 'knowledge', 'memory', 'handoff', 'stop', 'draft']),
    probeRef: ref,
  }).optional(),
  template: z.strictObject({ templateRef: ref, text }).optional(),
});
const control = z.strictObject({
  ...envelope, kind: z.enum(['cancel', 'status']), targetRequestId: ref,
});

export function validateContext(payload, binding, work, connection) {
  const isControl = ['status', 'cancel'].includes(work.kind);
  const ctx = (isControl ? control : generation).parse(payload);
  const { provider, workspaceRef, remoteAgentRef, protocolRev, tenantRef } = binding;
  const expected = { ...work, provider, workspaceRef, remoteAgentRef, protocolRev, tenantRef };
  const profileMatch = binding.profiles.find((candidate) => candidate.modelRef === ctx.modelRef);
  if (Object.entries(expected).some(([key, value]) => ctx[key] !== value)
      || !profileMatch || ctx.admissionId !== connection.admissionId
      || digest(ctx.challenge) !== connection.challengeHash
      || Date.parse(ctx.expiresAt) < Date.parse(work.deadline)
      || (ctx.phase === 'testing' && Date.parse(work.deadline) > Date.parse(binding.inviteExpiresAt))) {
    throw new Error('scope');
  }
  if (isControl) return ctx;
  const testing = ctx.phase === 'testing';
  const draft = work.kind === 'draft' || ctx.probe?.key === 'draft';
  if (profileMatch.effort !== ctx.effort || (work.kind === 'challenge') !== Boolean(ctx.probe)
      || (testing && !['challenge', 'trial'].includes(work.kind))
      || (!testing && ctx.probe) || draft !== Boolean(ctx.template)
      || (ctx.memory && ctx.memory.opaqueSession !== work.opaqueSession)
      || (ctx.template && ctx.template.text.split('{{fact}}').length !== 2)) {
    throw new Error('scope');
  }
  return ctx;
}
