import { GUEST_COMPOSE_TEXT_MAX } from '@openchamber/sdk';
import { toast } from 'sonner';

import { CREATION_PROMPT_KEY, CREATION_TITLE_KEY, CREATION_WORK_URL_PREFIX, type CreationIntent } from '@/lib/creation';
import { startGuestSession } from '@/lib/guests/start-session';
import { formatMessage, useI18nStore, type I18nKey, type I18nParams } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance } from '@/lib/runtime-switch';

type Translate = (key: I18nKey, params?: I18nParams) => string;

const today = (): string => {
  const date = new Date();
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;
};

export const buildCreationBrief = (kind: CreationIntent, title: string, t: Translate, requestText?: string): string => [
  `# ${title}`,
  '',
  `- ${t('creation.brief.kind', { kind })}`,
  `- ${t('creation.brief.created', { date: today() })}`,
  '',
  `## ${t('creation.brief.user')}`,
  '',
  requestText?.trim() || t('creation.brief.empty'),
  '',
].join('\n');

export const buildCreationPrompt = (kind: CreationIntent, requestText: string | undefined, t: Translate): string => {
  const base = t(CREATION_PROMPT_KEY[kind]);
  const trimmed = requestText?.trim();
  if (!trimmed) return base;
  const emptySuffix = t('creation.prompt.userRequest', { text: '' });
  const budget = Math.max(0, GUEST_COMPOSE_TEXT_MAX - base.length - emptySuffix.length);
  return `${base}${t('creation.prompt.userRequest', { text: trimmed.slice(0, budget) })}`;
};

type CreationStartRequest = { kind: CreationIntent; text?: string };
type CreationStarter = (kind: CreationIntent, text?: string) => Promise<void>;

/**
 * Serializes creation starts so an entry clicked while a previous one is
 * preparing is handled after it finishes instead of being dropped.
 */
export const createCreationIntentQueue = (start: CreationStarter) => {
  const pending: CreationStartRequest[] = [];
  let running = false;

  const drain = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (pending.length > 0) {
        const entry = pending.shift();
        if (entry === undefined) continue;
        await start(entry.kind, entry.text);
      }
    } finally {
      running = false;
      if (pending.length > 0) void drain();
    }
  };

  return {
    enqueue: (entry: CreationStartRequest) => {
      pending.push(entry);
      void drain();
    },
  };
};

/**
 * A creation entry starts the skill in a fresh work folder and lands in the
 * chat. The whole task is then the skill's own question-by-question flow; no
 * guide page stands between the user and the assistant.
 */
export const startCreationChat = async (kind: CreationIntent, initialText?: string): Promise<void> => {
  const isCurrent = captureRuntimeInstance();
  const { dictionary } = useI18nStore.getState();
  const t: Translate = (key, params) => formatMessage(dictionary, key, params);
  const title = t(CREATION_TITLE_KEY[kind]);
  const requestText = initialText?.trim().slice(0, GUEST_COMPOSE_TEXT_MAX) || undefined;
  toast.loading(t('creation.start.loading'), { id: 'creation-start' });
  try {
    const response = await runtimeFetch('/api/creation/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, title, brief: buildCreationBrief(kind, title, t, requestText) }),
    });
    if (!response.ok) throw new Error(t('creation.start.projectFailed'));
    // SAFETY: the creation route returns this small envelope; a missing id is
    // checked on the next line and treated as a failed start.
    const created = await response.json() as { projectId?: string };
    if (!created.projectId) throw new Error(t('creation.start.missingProject'));
    if (!isCurrent()) throw new Error(t('creation.start.connectionFailed'));
    const session = await startGuestSession({
      request: {
        providerId: 'creation',
        id: t('creation.workLabel'),
        title,
        url: `${CREATION_WORK_URL_PREFIX}${kind}`,
        text: buildCreationPrompt(kind, requestText, t),
        projectId: created.projectId,
        navigation: 'open',
      },
      creationIntent: kind,
      directory: null,
      t: (key, params) => formatMessage(useI18nStore.getState().dictionary, key, params),
      assertAuthorized: () => {
        if (!isCurrent()) throw new Error(t('creation.start.connectionFailed'));
      },
    });
    if (!session?.sessionId) throw new Error(t('creation.start.sessionFailed'));
    if (session.sent !== 'sent') {
      toast.error(t('creation.start.firstMessageFailed'), { id: 'creation-start' });
      return;
    }
    toast.success(t('creation.start.success'), { id: 'creation-start' });
  } catch (error) {
    const reason = error instanceof Error ? error.message : t('creation.start.connectionFailed');
    toast.error(t('creation.start.failed', { reason }), { id: 'creation-start' });
  }
};
