import React from 'react';
import { z } from 'zod';

import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { leadI18n } from '@/lib/i18n/messages/lead.i18n';
import { opencodeClient } from '@/lib/opencode/client';
import { ascendingId } from '@/lib/opencode/ids';
import type { Metadata } from '@/lib/opencode/model';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey, subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { answeredQuestionKey, LEAD_ANSWER_METADATA_KEY, leadReplyText, withDismissedSuggestions, type LeadReply } from '@/lib/sessionLead';
import { spaceIdOfDirectory } from '@/lib/spaces/space-route';
import { commitStagedRevert, createSession, patchSessionMetadata } from './session-actions';
import { useSessionUIStore } from './session-ui-store';

const endpoint = (id: string) => `/api/openchamber/sessions/${encodeURIComponent(id)}/lead`;
const errorSchema = z.object({ error: z.string() });
const capabilitySchema = z.object({ enabled: z.boolean() });
const answerReconciliationSchema = z.union([z.object({ confirmed: z.literal(true) }), z.object({ answered: z.array(z.string()) })]);
const capabilities = new Map<string, Promise<boolean>>();

export function useLeadStrings() {
  const { locale } = useI18n();
  return leadI18n[locale];
}

export function useLeadAvailability(request = true) {
  const [available, setAvailable] = React.useState(false);
  React.useEffect(() => {
    if (!request || isVSCodeRuntime()) return;
    let current = true;
    const refresh = () => {
      const key = getRuntimeKey();
      setAvailable(false);
      let lookup = capabilities.get(key);
      if (!lookup) {
        lookup = runtimeFetch('/api/openchamber/sessions/lead-capability')
          .then(async (response) => response.ok && capabilitySchema.safeParse(await response.json()).data?.enabled === true)
          .catch(() => false);
        capabilities.set(key, lookup);
        void lookup.then(() => { if (capabilities.get(key) === lookup) capabilities.delete(key); });
      }
      void lookup.then((enabled) => { if (current && getRuntimeKey() === key) setAvailable(enabled); });
    };
    refresh();
    const unsubscribe = subscribeRuntimeEndpointChanged(refresh);
    return () => { current = false; unsubscribe(); };
  }, [request]);
  return request && available;
}

type LeadMutation = { action: 'mark' | 'unmark' | 'takeOver' } | { action: 'handover'; leadId: string };
export async function mutateLead(sessionId: string, directory: string, mutation: LeadMutation): Promise<void> {
  const response = await runtimeFetch(endpoint(sessionId), {
    method: 'POST', headers: { 'content-type': 'application/json' }, directory, body: JSON.stringify(mutation),
  });
  if (response.ok) return;
  const body = errorSchema.safeParse(await response.json().catch(() => null));
  throw new Error(body.data?.error ?? `Lead request failed (${response.status})`);
}

export function setDraftLead(lead: boolean): void {
  const { newSessionDraft } = useSessionUIStore.getState();
  if (!newSessionDraft.open || (newSessionDraft.lead === true) === lead) return;
  useSessionUIStore.setState({ newSessionDraft: { ...newSessionDraft, lead: lead ? true : undefined } });
}

export async function createProjectLead(directory: string): Promise<void> {
  const current = captureRuntimeInstance();
  const session = await createSession(undefined, directory);
  if (!current()) return;
  if (!session) throw new Error('Could not create the session');
  await mutateLead(session.id, session.directory, { action: 'mark' });
}

type LeadActionInput = Record<string, string | number | boolean | null | readonly string[] | LeadReply>;

function requestLeadAction(action: string, input: LeadActionInput, directory?: string): Promise<Response> {
  return runtimeFetch('/api/openchamber/control', {
    method: 'POST',
    directory,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, input }),
  });
}

async function postLeadAction(action: string, input: LeadActionInput, directory?: string): Promise<void> {
  const response = await requestLeadAction(action, input, directory);
  if (response.ok) return;
  const body = errorSchema.safeParse(await response.json().catch(() => null));
  throw new Error(body.data?.error ?? `${action} failed with ${response.status}`);
}

function retryAnswerRollback(spaceId: string | null, reconcile: () => Promise<boolean | null>) {
  let running = false;
  let pending = false;
  const stop = () => {
    pending = false;
    unsubscribe();
    unsubscribeRuntime();
  };
  const retry = () => {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    pending = false;
    void reconcile().then((settled) => {
      running = false;
      if (settled !== null) stop();
      else if (pending) retry();
    });
  };
  const unsubscribe = subscribeOpenchamberEvents((event) => {
    if (event.type === 'event-stream-ready'
      || (event.type === 'space-queue-stream' && event.spaceId === spaceId)) retry();
  });
  const unsubscribeRuntime = subscribeRuntimeEndpointWillChange(({ runtimeKey, previousRuntimeKey }) => {
    if (runtimeKey !== previousRuntimeKey) stop();
  });
}

export async function sendLeadReply(sessionId: string, directory: string, reply: LeadReply): Promise<void> {
  const runtimeKey = getRuntimeKey();
  const isCurrentVisit = captureRuntimeInstance();
  const answered = reply.answers.flatMap(({ id, at }) => (id && at !== undefined ? [answeredQuestionKey({ id, at })] : []));
  const messageId = ascendingId('msg');
  try {
    await postLeadAction('lead.answer', { sessionId, messageId, add: answered, reply }, directory);
    if (!isCurrentVisit()) throw new Error('Runtime changed before sending the answer');
    await commitStagedRevert(sessionId, directory);
    if (!isCurrentVisit()) throw new Error('Runtime changed before sending the answer');
    await opencodeClient.resumeWithSyntheticInput({
      runtimeKey,
      id: messageId,
      sessionId,
      directory,
      text: leadReplyText(reply),
      metadata: { [LEAD_ANSWER_METADATA_KEY]: reply },
    });
  } catch (error) {
    if (isCurrentVisit()) {
      const reconcile = async () => {
        const response = await requestLeadAction('lead.answer', { sessionId, messageId, remove: answered }, directory).catch(() => null);
        if (!response || response.status >= 500) return null;
        if (!response.ok) return false;
        const result = answerReconciliationSchema.safeParse(await response.json().catch(() => null));
        return result.success ? 'confirmed' in result.data : null;
      };
      const confirmed = await reconcile();
      if (confirmed) return;
      const spaceId = spaceIdOfDirectory(directory);
      if (confirmed === null && spaceId && isCurrentVisit()) retryAnswerRollback(spaceId, reconcile);
    }
    throw error;
  }
  if (isCurrentVisit()) await postLeadAction('lead.answer', { sessionId, messageId, confirm: true }, directory).catch(() => undefined);
}

const leadPatches = new Map<string, Promise<void>>();

function patchLead(sessionId: string, directory: string, change: (metadata: Metadata) => Metadata): Promise<void> {
  const runtimeKey = getRuntimeKey();
  const run = (leadPatches.get(sessionId) ?? Promise.resolve())
    .then(() => patchSessionMetadata(sessionId, directory, change, runtimeKey))
    .then(() => undefined);
  const settled = run.catch(() => undefined);
  leadPatches.set(sessionId, settled);
  void settled.then(() => {
    if (leadPatches.get(sessionId) === settled) leadPatches.delete(sessionId);
  });
  return run;
}

export function dismissLeadSuggestions(sessionId: string, directory: string, items: readonly string[]): Promise<void> {
  return patchLead(sessionId, directory, (metadata) => withDismissedSuggestions(metadata, items));
}
