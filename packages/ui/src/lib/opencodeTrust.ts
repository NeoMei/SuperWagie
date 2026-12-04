
import { normalizePath } from './pathNormalization';
import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';
import { subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { runBackgroundNetworkTask } from '@/lib/background-network';

const OPENCODE_TRUST_ROUTE = '/api/opencode/trust';
const OPENCODE_TRUST_REQUIRED = 'opencode_trust_required';

const itemSchema = z.object({
  kind: z.enum(['plugin', 'package', 'mcp', 'lsp', 'formatter', 'shell', 'config', 'env', 'file', 'permission']),
  source: z.string(),
  name: z.string(),
  detail: z.string(),
});

const assessmentSchema = z.object({
  directory: z.string(),
  trusted: z.boolean(),
  fingerprint: z.string().nullable(),
  items: z.array(itemSchema),
});

const refusalSchema = z.object({ code: z.literal(OPENCODE_TRUST_REQUIRED), directory: z.string() });

export type OpenCodeTrustItem = z.infer<typeof itemSchema>;
type OpenCodeTrustAssessment = z.infer<typeof assessmentSchema>;

export type OpenCodeTrustChoice = 'trust' | 'skip';
type OpenCodeTrustOutcome = 'saved' | 'failed' | 'changed' | 'skipped';

type PendingOpenCodeTrustRequest = {
  directory: string;
  items: OpenCodeTrustItem[];
  settle: (choice: OpenCodeTrustChoice) => Promise<OpenCodeTrustOutcome>;
};

let pendingRequest: PendingOpenCodeTrustRequest | null = null;
const listeners = new Set<() => void>();
const inFlight = new Map<string, { request: Promise<boolean>; spellings: Set<string> }>();
const declined = new Set<string>();
const paused = new Map<string, string>();
let promptQueue: Promise<unknown> = Promise.resolve();
let runtimeGeneration = 0;

const emitChange = (): void => {
  for (const listener of listeners) listener();
};

export const getOpenCodeTrustSnapshot = (): PendingOpenCodeTrustRequest | null => pendingRequest;

export const subscribeOpenCodeTrust = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const settleOpenCodeTrust = (choice: OpenCodeTrustChoice): Promise<OpenCodeTrustOutcome> => (
  pendingRequest ? pendingRequest.settle(choice) : Promise.resolve('skipped')
);

subscribeRuntimeEndpointWillChange(() => {
  runtimeGeneration += 1;
  void pendingRequest?.settle('skip');
  inFlight.clear();
  declined.clear();
  paused.clear();
  promptQueue = Promise.resolve();
  emitChange();
});

export const isOpenCodeTrustPaused = (directory: string | null | undefined): boolean => (
  directory ? paused.has(directory) : false
);

const pauseFolder = (resolved: string, spellings: Iterable<string>): void => {
  paused.set(resolved, resolved);
  for (const spelling of spellings) paused.set(spelling, resolved);
};

export const clearOpenCodeTrustPause = (directory: string): void => {
  const resolved = paused.get(directory);
  if (resolved === undefined) return;
  for (const [spelling, target] of paused) {
    if (target === resolved) paused.delete(spelling);
  }
  emitChange();
};

export const forgetOpenCodeTrustDeclines = (): void => {
  declined.clear();
};

export const openCodeTrustRefusalDirectory = async (response: Response): Promise<string | null> => {
  if (response.status !== 403) return null;
  try {
    const parsed = refusalSchema.safeParse(await response.clone().json());
    return parsed.success ? parsed.data.directory : null;
  } catch {
    return null;
  }
};

const readAssessment = async (response: Response): Promise<OpenCodeTrustAssessment> => (
  assessmentSchema.parse(await response.json())
);

const fetchAssessment = async (directory: string): Promise<OpenCodeTrustAssessment> => {
  const response = await runtimeFetch(OPENCODE_TRUST_ROUTE, { query: { directory } });
  if (!response.ok) throw new Error(`Folder trust check answered ${response.status}`);
  return readAssessment(response);
};

type TrustAnswer = { kind: 'trusted' } | { kind: 'changed'; assessment: OpenCodeTrustAssessment };

const recordTrust = async (assessment: OpenCodeTrustAssessment): Promise<TrustAnswer> => {
  const response = await runtimeFetch(OPENCODE_TRUST_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ directory: assessment.directory, fingerprint: assessment.fingerprint }),
  });
  if (response.status === 409) return { kind: 'changed', assessment: await readAssessment(response) };
  if (!response.ok) throw new Error(`Saving folder trust answered ${response.status}`);
  return { kind: 'trusted' };
};

const askForTrust = (assessment: OpenCodeTrustAssessment, generation: number, spellings: ReadonlySet<string>): Promise<boolean> => new Promise<boolean>((resolve) => {
  const show = (current: OpenCodeTrustAssessment): void => {
    if (generation !== runtimeGeneration) { resolve(false); return; }
    pendingRequest = {
      directory: current.directory,
      items: current.items,
      settle: async (choice) => {
        if (choice === 'skip') {
          declined.add(`${current.directory}\n${current.fingerprint}`);
          pauseFolder(current.directory, spellings);
          pendingRequest = null;
          emitChange();
          resolve(false);
          return 'skipped';
        }
        let answer: TrustAnswer;
        try {
          answer = await recordTrust(current);
        } catch (error) {
          console.warn('[opencode-trust] Failed to save the answer:', error);
          return 'failed';
        }
        if (generation !== runtimeGeneration) return 'skipped';
        if (answer.kind === 'changed') {
          show(answer.assessment);
          return 'changed';
        }
        pendingRequest = null;
        clearOpenCodeTrustPause(current.directory);
        emitChange();
        resolve(true);
        return 'saved';
      },
    };
    emitChange();
  };
  show(assessment);
});

export const requestOpenCodeTrust = (directory: string, { deliberate, background = false, throwOnError = false, alias }: { deliberate: boolean; background?: boolean; throwOnError?: boolean; alias?: string }): Promise<boolean> => {
  const resultForCaller = (request: Promise<boolean>): Promise<boolean> => throwOnError ? request : request.catch((error) => {
    console.warn('[opencode-trust] Could not check the folder:', error);
    return false;
  });
  const existing = inFlight.get(directory);
  if (existing) {
    if (alias) existing.spellings.add(alias);
    return resultForCaller(existing.request);
  }
  const spellings = new Set([directory, ...(alias ? [alias] : [])]);
  const stillDeclined = (resolved: string): false => {
    if (paused.has(resolved) && [...spellings].some((spelling) => !paused.has(spelling))) {
      pauseFolder(resolved, spellings);
      emitChange();
    }
    return false;
  };
  const generation = runtimeGeneration;
  const request = (async () => {
    const assessment = await (background
      ? runBackgroundNetworkTask(() => generation === runtimeGeneration ? fetchAssessment(directory) : Promise.resolve(null))
      : fetchAssessment(directory));
    if (!assessment || generation !== runtimeGeneration) return false;
    if (assessment.trusted) {
      clearOpenCodeTrustPause(assessment.directory);
      return true;
    }
    if (!deliberate && declined.has(`${assessment.directory}\n${assessment.fingerprint}`)) return stillDeclined(assessment.directory);
    const turn = promptQueue.then(async () => {
      if (generation !== runtimeGeneration) return false;
      const current = await fetchAssessment(directory);
      if (generation !== runtimeGeneration) return false;
      if (current.trusted) {
        clearOpenCodeTrustPause(current.directory);
        return true;
      }
      if (!deliberate && declined.has(`${current.directory}\n${current.fingerprint}`)) return stillDeclined(current.directory);
      return askForTrust(current, generation, spellings);
    });
    promptQueue = turn.catch(() => undefined);
    return turn;
  })().finally(() => { if (inFlight.get(directory)?.request === request) inFlight.delete(directory); });
  inFlight.set(directory, { request, spellings });
  return resultForCaller(request);
};

export const isOpenCodeTrustPending = async (directory: string): Promise<boolean> => {
  try {
    const assessment = await fetchAssessment(directory);
    if (assessment.trusted) clearOpenCodeTrustPause(assessment.directory);
    return !assessment.trusted;
  } catch {
    return false;
  }
};

const DELIBERATE_ACTION = /\/api\/(?:session|(?:experimental\/)?session\/[^/]+\/(?:prompt|command|shell|skill|move))$/;

export const isDeliberateOpenCodeRequest = (method: string, pathname: string): boolean => (
  method === 'POST' && DELIBERATE_ACTION.test(pathname.replace(/\/+$/, ''))
);

// ---- SuperWagie's own, kept from its committed file (step 13; no authored commit carried it) ----

const route = '/api/opencode/trust';

export type FolderAssessment = z.infer<typeof assessmentSchema>;

type FolderAnswer = { ok: boolean; assessment: FolderAssessment };

type FolderPrompt = { assessment: FolderAssessment; trust: () => Promise<boolean>; decline: () => void };

export function createFolderTrustCoordinator({ read, save }: {
    read: (directory: string) => Promise<FolderAssessment>;
    save: (assessment: FolderAssessment) => Promise<FolderAnswer>;
}) {
    const listeners = new Set<() => void>();
    const active = new Map<string, Promise<boolean>>();
    const pausedDirectories = new Map<string, string>();
    let pending: FolderPrompt | null = null;
    let tail: Promise<boolean> = Promise.resolve(false);
    let generation = 0;
    const notify = () => listeners.forEach((listener) => listener());
    const show = (prompt: FolderPrompt | null) => {
        pending = prompt;
        notify();
    };

    const aliasesFor = new Map<string, Set<string>>();
    const ask = (directory: string, deliberate: boolean, isCurrent: () => boolean, alias?: string): Promise<boolean> => {
        if (!isCurrent()) return Promise.resolve(false);
        const existing = active.get(directory);
        if (alias && existing) aliasesFor.get(directory)?.add(normalizePath(alias) ?? alias);
        if (existing) return existing;
        const aliases = new Set([normalizePath(directory) ?? directory, ...(alias ? [normalizePath(alias) ?? alias] : [])]);
        const pause = (resolved: string) => {
            aliases.add(normalizePath(resolved) ?? resolved);
            let changed = false;
            for (const name of aliases) {
                if (pausedDirectories.get(name) === resolved) continue;
                pausedDirectories.set(name, resolved);
                changed = true;
            }
            if (changed) notify();
        };
        if (!deliberate) {
            // The host already refused this read. Startup can expose the review
            // action without fetching the assessment or waiting for a dialog.
            pause(directory);
            return Promise.resolve(false);
        }
        aliasesFor.set(directory, aliases);
        const owner = generation;
        const current = () => generation === owner && isCurrent();
        const unpause = (resolved: string) => {
            for (const [name, canonical] of pausedDirectories) {
                if (canonical === resolved || aliases.has(name)) pausedDirectories.delete(name);
            }
            notify();
        };
        const confirm = async () => {
            if (!current()) return false;
            const assessment = await read(directory);
            if (!current()) return false;
            if (assessment.trusted) {
                unpause(assessment.directory);
                return true;
            }
            return new Promise<boolean>((resolve) => {
                const display = (shown: FolderAssessment) => {
                    let saving = false;
                    const answerable = () => current() && pending === prompt;
                    const finish = (trusted: boolean) => {
                        if (pending === prompt) show(null);
                        resolve(trusted);
                    };
                    const prompt: FolderPrompt = {
                        assessment: shown,
                        decline: () => {
                            if (answerable()) pause(shown.directory);
                            finish(false);
                        },
                        trust: async () => {
                            if (saving || !answerable()) return false;
                            saving = true;
                            try {
                                const answer = await save(shown);
                                if (!answerable()) return false;
                                if (answer.ok || answer.assessment.trusted) {
                                    unpause(answer.assessment.directory);
                                    finish(true);
                                } else display(answer.assessment);
                                return true;
                            } catch {
                                return false;
                            } finally {
                                saving = false;
                            }
                        },
                    };
                    show(prompt);
                };
                display(assessment);
            });
        };
        const request = tail.then(confirm).catch(() => false).finally(() => {
            if (active.get(directory) === request) {
                active.delete(directory);
                aliasesFor.delete(directory);
            }
        });
        tail = request;
        active.set(directory, request);
        return request;
    };

    return {
        ask,
        getPrompt: () => pending,
        isPaused: (directory: string | null | undefined) => {
            const key = normalizePath(directory);
            return key !== null && pausedDirectories.has(key);
        },
        pausedTarget: (directory: string) => pausedDirectories.get(normalizePath(directory) ?? directory) ?? directory,
        subscribe: (notify: () => void) => {
            listeners.add(notify);
            return () => { listeners.delete(notify); };
        },
        reset: () => {
            generation++;
            pending?.decline();
            active.clear();
            aliasesFor.clear();
            pausedDirectories.clear();
            tail = Promise.resolve(false);
            notify();
        },
    };
}

export const folderTrust = createFolderTrustCoordinator({
    read: async (directory) => {
        const response = await runtimeFetch(route, { query: { directory }, directory, cache: 'no-store' });
        if (!response.ok) throw new Error('Folder assessment is unavailable');
        return assessmentSchema.parse(await response.json());
    },
    save: async ({ directory, fingerprint }) => {
        const response = await runtimeFetch(route, {
            method: 'POST',
            directory,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory, fingerprint }),
        });
        if (!response.ok && response.status !== 409) throw new Error('Folder trust answer could not be saved');
        return { ok: response.ok, assessment: assessmentSchema.parse(await response.json()) };
    },
});
