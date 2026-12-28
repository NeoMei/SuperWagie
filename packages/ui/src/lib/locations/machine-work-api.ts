import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { MachineRequestError } from './nodes-api';

const nodesPath = '/api/openchamber/nodes';
const serverError = z.object({ error: z.string(), code: z.string().optional() });

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await runtimeFetch(path, {
    ...init,
    headers: init?.body == null
      ? { Accept: 'application/json' }
      : { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = serverError.safeParse(payload);
    if (parsed.success) throw new MachineRequestError(parsed.data.error, parsed.data.code);
    throw new Error(`Machine request failed (${response.status})`);
  }
  return schema.parse(payload);
}

const machinePath = (id: string) => `${nodesPath}/${encodeURIComponent(id)}`;

const carryCandidatesSchema = z.object({
  files: z.array(z.object({ path: z.string(), size: z.number(), suggested: z.boolean() })),
  truncated: z.boolean(),
});
const checkoutSchema = z.object({ directory: z.string(), name: z.string() });
const moveCheckoutHolderSchema = z.object({
  directory: z.string(),
  dirty: z.boolean(),
  headMatchesCommit: z.boolean(),
  diverged: z.boolean(),
});
const moveCheckoutSchema = checkoutSchema.extend({
  holder: moveCheckoutHolderSchema.nullable().optional(),
  branchDiverged: z.boolean().optional(),
  branchClash: z.boolean().optional(),
});
export type MoveDestination = 'existing' | 'worktree';
const projectMatchSchema = z.object({
  identity: z.string(),
  checkouts: z.array(checkoutSchema),
  routeIsSecure: z.boolean(),
  kept: z.boolean().default(false),
  fileSealError: z.enum(['machine_key_changed', 'unavailable']).optional(),
});
const sentProjectSchema = z.object({ directory: z.string(), key: z.string(), identity: z.string(), cloned: z.boolean(), written: z.number(), kept: z.array(z.string()).default([]) });
const movePlanSchema = z.object({
  identity: z.string(),
  branch: z.string().nullable(),
  commit: z.string(),
  needsPush: z.boolean(),
  canPush: z.boolean(),
  uncommitted: z.boolean(),
  newFiles: z.array(z.string()),
  worktreeSupported: z.boolean().optional().default(false),
  checkouts: z.array(moveCheckoutSchema),
});
const movedSchema = z.object({
  nodeId: z.string().nullable(), machine: z.string(), sessionId: z.string(), directory: z.string(), key: z.string(), at: z.number(), pushed: z.boolean(),
});

export type CarryCandidate = z.infer<typeof carryCandidatesSchema>['files'][number];
export type SessionMovePlan = z.infer<typeof movePlanSchema>;

const query = (directory: string) => `directory=${encodeURIComponent(directory)}`;

export const readCarryCandidates = (directory: string, signal?: AbortSignal) => request(`${nodesPath}/carry-candidates?${query(directory)}`, carryCandidatesSchema, { signal });
export const matchProjectOnMachine = (id: string, directory: string, signal?: AbortSignal) => request(`${machinePath(id)}/projects/match?${query(directory)}`, projectMatchSchema, { signal });
export const sendProjectToMachine = (id: string, body: { directory: string; files: string[]; target: { kind: 'existing'; directory: string } | { kind: 'clone' } }) => (
  request(`${machinePath(id)}/projects/send`, sentProjectSchema, { method: 'POST', body: JSON.stringify(body) })
);
const sessionMovePath = (target: string, sessionId: string, source: string | null) =>
  `${machinePath(target)}/sessions/${encodeURIComponent(sessionId)}/move${source ? `?source=${encodeURIComponent(source)}` : ''}`;

export const planSessionMove = (id: string, sessionId: string, source: string | null, signal?: AbortSignal) => request(sessionMovePath(id, sessionId, source), movePlanSchema, { signal });
export const moveSessionToMachine = (id: string, sessionId: string, source: string | null, body: { projectDirectory: string; push: boolean; destination?: MoveDestination }) => (
  request(sessionMovePath(id, sessionId, source), movedSchema, { method: 'POST', body: JSON.stringify(body) })
);

