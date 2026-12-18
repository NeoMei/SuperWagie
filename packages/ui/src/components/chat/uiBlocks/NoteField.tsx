import React from 'react';
import { Button as UiButton } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function ShortTextarea(props: React.ComponentProps<typeof Textarea>) {
  return <Textarea className="min-h-10" maxLength={4000} {...props} />;
}

export function NoteOnlyButton({ note, disabled, onAnswer, className, outline = false }: {
  note: string;
  disabled?: boolean;
  onAnswer: () => void;
  className?: string;
  outline?: boolean;
}) {
  const { t } = useI18n();
  return (
    <UiButton
      type="button"
      variant={outline ? 'outline' : 'ghost'}
      className={cn(outline ? 'w-fit' : 'text-muted-foreground hover:bg-transparent hover:text-foreground', className)}
      disabled={disabled || !note.trim()}
      onClick={onAnswer}
    >
      {t('chat.uiBlock.note.answerOnly')}
    </UiButton>
  );
}
