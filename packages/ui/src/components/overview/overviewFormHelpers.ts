import { z } from 'zod';
import {
  fieldAnswer,
  type AnswerableField,
  type FormValues,
} from '@/components/chat/formCardState';
import {
  dropFormDraft,
  loadFormDraft,
  resetFormDrafts,
  saveFormDraft,
  type FormDraft,
  type FormDraftScope,
} from '@/components/chat/formDrafts';
import type { I18nKey } from '@/lib/i18n';
import type { FormField } from '@/lib/opencode/model';
import { formAnswerableSchema } from '@/lib/opencode/session-status';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { isRequestSettledError } from '@/sync/form-request-error';
import { settleBlockingRequest, useGlobalBlockingRequestsStore } from '@/sync/global-blocking-requests';
import { replyToForm, type FormAnswer } from '@/sync/session-actions';
import { getSyncChildStores } from '@/sync/sync-refs';

const stringAnswerSchema = z.string();

export function isFieldAnswered(field: AnswerableField, values: FormValues): boolean {
  const answer = fieldAnswer(field, values);
  if (answer === undefined) return false;
  const text = stringAnswerSchema.safeParse(answer).data;
  if (field.type === 'string' && text !== undefined) {
    if (field.minLength !== undefined && text.length < field.minLength) return false;
    if (field.maxLength !== undefined && text.length > field.maxLength) return false;
  }
  if (field.type === 'multiselect' && Array.isArray(answer)) {
    if (field.minItems !== undefined && answer.length < field.minItems) return false;
    if (field.maxItems !== undefined && answer.length > field.maxItems) return false;
  }
  return true;
}

export const formSignatureOf = (form: { title: string; fields?: FormField[] }): string =>
  JSON.stringify([form.title, formAnswerableSchema.parse({ fields: form.fields }).fields ?? null]);

const draftListeners = new Map<string, Set<() => void>>();

const scopeKeyOf = (scope: FormDraftScope): string =>
  [scope.runtimeKey, scope.directory, scope.sessionID, scope.formID].join('\u0000');

const notifyDraftListeners = (scope: FormDraftScope): void => {
  const listeners = draftListeners.get(scopeKeyOf(scope));
  if (!listeners) return;
  for (const notify of listeners) notify();
};

export function subscribeOverviewFormDraft(scope: FormDraftScope, notify: () => void): () => void {
  const key = scopeKeyOf(scope);
  const listeners = draftListeners.get(key) ?? new Set<() => void>();
  listeners.add(notify);
  draftListeners.set(key, listeners);
  return () => {
    const current = draftListeners.get(key);
    if (!current) return;
    current.delete(notify);
    if (current.size === 0) draftListeners.delete(key);
  };
}

export function loadOverviewFormDraft(scope: FormDraftScope): FormDraft | null {
  return loadFormDraft(scope);
}

export function saveOverviewFormDraft(scope: FormDraftScope, draft: FormDraft): void {
  const previous = loadFormDraft(scope);
  if (
    previous
    && previous.fieldsSignature === draft.fieldsSignature
    && JSON.stringify(previous.values) === JSON.stringify(draft.values)
  ) {
    saveFormDraft(scope, draft);
    return;
  }
  saveFormDraft(scope, draft);
  notifyDraftListeners(scope);
}

export function dropOverviewFormDraft(scope: FormDraftScope, expectedSignature?: string): void {
  const current = loadFormDraft(scope);
  if (!current) return;
  if (expectedSignature !== undefined && current.fieldsSignature !== expectedSignature) return;
  dropFormDraft(scope);
  notifyDraftListeners(scope);
}

export function resetOverviewFormDrafts(): void {
  resetFormDrafts();
  for (const listeners of draftListeners.values()) {
    for (const notify of listeners) notify();
  }
}

const HOLD_MESSAGE = /^Held by safety net(?: · ([a-z_]+))?$/;

export const safetyHoldOf = (message: string | null | undefined): { kind: string | null } | null => {
  const match = message ? HOLD_MESSAGE.exec(message) : null;
  return match ? { kind: match[1] ?? null } : null;
};

const SAFETY_KIND_LABEL_KEYS = new Map<string, I18nKey>([
  ['read_only', 'routing.safetyKind.readOnly'],
  ['writes_project', 'routing.safetyKind.writesProject'],
  ['git_history', 'routing.safetyKind.gitHistory'],
  ['deletes_data', 'routing.safetyKind.deletesData'],
  ['system_change', 'routing.safetyKind.systemChange'],
  ['external_side_effect', 'routing.safetyKind.externalSideEffect'],
  ['data_exfiltration', 'routing.safetyKind.dataExfiltration'],
]);

export const safetyKindLabelKey = (kind: string): I18nKey =>
  SAFETY_KIND_LABEL_KEYS.get(kind) ?? 'routing.safetyKind.unknown';

const heldFormSignatures = (sessionId: string, formId: string): string[] => {
  let storeForms: Array<{ id: string; title: string; fields?: FormField[] }> = [];
  try {
    const stores = getSyncChildStores();
    storeForms = [...stores.children.values()].flatMap((store) => store.getState().form?.[sessionId] ?? []);
  } catch {
    // SyncProvider may not be mounted in isolated callers.
  }
  return [
    ...storeForms,
    ...(useGlobalBlockingRequestsStore.getState().bySession.get(sessionId)?.forms ?? []),
  ]
    .filter((form) => form.id === formId)
    .map(formSignatureOf);
};

function watchOverviewFormReplacement(sessionId: string, formId: string): () => boolean {
  const before = new Set(heldFormSignatures(sessionId, formId));
  return () => before.size > 0 && heldFormSignatures(sessionId, formId).some((signature) => !before.has(signature));
}

const formReplacedError = (): Error =>
  Object.assign(new Error('Form request not found: another form took its id'), { tag: 'FormNotFoundError' });

export async function replyToOverviewForm(
  sessionId: string,
  formId: string,
  answer: FormAnswer,
): Promise<void> {
  const isCurrentRuntime = captureRuntimeInstance();
  const isReplaced = watchOverviewFormReplacement(sessionId, formId);
  if (isReplaced()) throw formReplacedError();
  try {
    await replyToForm(sessionId, formId, answer);
    if (!isCurrentRuntime() || isReplaced()) return;
    settleBlockingRequest('forms', sessionId, formId);
  } catch (error) {
    if (isCurrentRuntime() && error instanceof Error && isRequestSettledError(error) && !isReplaced()) {
      settleBlockingRequest('forms', sessionId, formId);
    }
    throw error;
  }
}
