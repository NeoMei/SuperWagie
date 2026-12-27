import React from 'react';
import { z } from 'zod';
import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { useSessionAssistState, type SessionAssistState } from '@/hooks/useSessionAssist';
import { legacyChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { patchSessionMetadata } from '@/sync/session-actions';
import { useChatQuoteHighlightApi, type ChatQuoteMark } from './hooks/chatQuoteHighlightStore';

interface SessionReplyOptionsProps {
  sessionId: string | null;
  directory?: string;
  hidden: boolean;
  onSend: (text: string) => Promise<void>;
}

const NO_MARKS: ChatQuoteMark[] = [];

const jsonObjectSchema = z.record(z.string(), z.json());

const sendingSessions = new Set<string>();
const sendingListeners = new Set<() => void>();

const emitSendingChange = () => {
  for (const listener of sendingListeners) listener();
};

const beginReplySend = (sessionId: string): boolean => {
  if (sendingSessions.has(sessionId)) return false;
  sendingSessions.add(sessionId);
  emitSendingChange();
  return true;
};

const endReplySend = (sessionId: string): void => {
  if (!sendingSessions.delete(sessionId)) return;
  emitSendingChange();
};

const subscribeReplySends = (listener: () => void) => {
  sendingListeners.add(listener);
  return () => {
    sendingListeners.delete(listener);
  };
};

export const SessionReplyOptions: React.FC<SessionReplyOptionsProps> = React.memo(({ sessionId, directory, hidden, onSend }) => {
  const assistState: SessionAssistState = useSessionAssistState(sessionId ?? '', directory);
  const { assist } = assistState;
  const enabled = useUIStore((state) => state.sessionSuggestionEnabled);
  const { t } = useI18n();
  const [dismissing, setDismissing] = React.useState(false);
  const sending = React.useSyncExternalStore(
    subscribeReplySends,
    () => (sessionId !== null && sendingSessions.has(sessionId)),
    () => false,
  );

  const quoteHighlights = useChatQuoteHighlightApi();
  const quotePublisher = React.useId();
  const activeAssist = enabled ? assist : null;
  const replies = activeAssist?.replies ?? [];
  const messageId = activeAssist?.forMessageID;
  const quote = activeAssist?.quote;

  const marks = React.useMemo<ChatQuoteMark[]>(() => (messageId && quote ? [{
    id: `question:${messageId}`,
    messageId,
    anchor: legacyChatQuoteAnchor(quote),
    comment: '',
    readOnly: true,
    tone: 'question',
  }] : NO_MARKS), [messageId, quote]);

  React.useEffect(() => {
    if (!quoteHighlights) return;
    quoteHighlights.publishMarks(quotePublisher, marks);
    return () => {
      quoteHighlights.publishMarks(quotePublisher, NO_MARKS);
    };
  }, [marks, quoteHighlights, quotePublisher]);

  const handleSend = async (reply: string) => {
    if (!sessionId || !beginReplySend(sessionId)) return;
    try {
      await onSend(reply);
    } finally {
      endReplySend(sessionId);
    }
  };

  const handleDismiss = async () => {
    if (!sessionId || dismissing) return;
    setDismissing(true);
    try {
      await patchSessionMetadata(sessionId, undefined, (metadata) => {
        const namespace = jsonObjectSchema.safeParse(metadata.openchamber).data ?? {};
        const currentAssist = jsonObjectSchema.safeParse(namespace.assist).data ?? {};
        const nextAssist = { ...currentAssist };
        delete nextAssist.suggestion;
        delete nextAssist.replies;
        delete nextAssist.quote;
        delete nextAssist.asked;
        return { ...metadata, openchamber: { ...namespace, assist: nextAssist } };
      });
    } catch (error) {
      console.warn('Failed to dismiss the suggested replies:', error);
    } finally {
      setDismissing(false);
    }
  };

  if (!activeAssist || replies.length === 0 || hidden) return null;

  return (
    <div className="flex oc-composer-row items-start gap-1 border-b border-border/60 py-1.5 ps-2 pe-1.5" data-reply-options="">
      <div role="group" aria-label={t('chat.suggestion.groupAria')} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {replies.map((reply) => (
          <Button
            key={reply}
            type="button"
            variant="secondary"
            size="sm"
            disabled={sending}
            onClick={() => { void handleSend(reply); }}
            onMouseDown={(event) => event.preventDefault()}
            className="h-auto min-h-7 max-w-full shrink items-start whitespace-normal py-1 text-start typography-meta font-normal"
          >
            <Icon name="arrow-up" className="mt-0.5 size-3.5 text-muted-foreground transition-colors group-hover:text-foreground" />
            <span dir="auto" className="min-w-0 break-words">{reply}</span>
          </Button>
        ))}
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => { void handleDismiss(); }}
            onMouseDown={(event) => event.preventDefault()}
            aria-label={t('chat.suggestion.dismissAria')}
            className="size-7 shrink-0"
          >
            <Icon name="close" className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>{t('chat.suggestion.dismissAria')}</TooltipContent>
      </Tooltip>
    </div>
  );
});

SessionReplyOptions.displayName = 'SessionReplyOptions';
