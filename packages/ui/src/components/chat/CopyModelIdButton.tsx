import { Icon } from '@/components/icon/Icon';
import type { ModelPickerEntry } from '@/components/model-picker/ModelPickerList';
import { toast } from 'sonner';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { formatModelSelection } from '@/lib/modelIdentifier';
import { cn } from '@/lib/utils';

interface CopyModelIdButtonProps {
    entry: ModelPickerEntry;
    variant?: string;
    isSelected: boolean;
}

export function CopyModelIdButton({ entry, variant, isSelected }: CopyModelIdButtonProps) {
    const { t } = useI18n();
    const reference = formatModelSelection({ ...entry, variant });
    if (!reference) return null;

    const copyLabel = `${t('chat.modelControls.copyId')}: ${reference}`;
    return (
        <button
            type="button"
            data-replaces-check={isSelected || undefined}
            className={cn(
                '-m-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-interactive-selection-foreground/70 transition-colors hover:bg-interactive-hover hover:text-interactive-selection-foreground cursor-pointer',
                isSelected && 'hidden group-hover/row:inline-flex',
            )}
            aria-label={copyLabel}
            title={copyLabel}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={async (event) => {
                event.stopPropagation();
                const focused = document.activeElement;
                const result = await copyTextToClipboard(reference);
                if (document.activeElement === document.body && focused instanceof HTMLInputElement) {
                    focused.focus({ preventScroll: true });
                }
                if (result.ok) toast.success(t('chat.modelControls.idCopied'), { description: reference });
                else toast.error(t('chat.modelControls.copyFailed'));
            }}
        >
            <Icon name="file-copy" className="size-3.5" />
        </button>
    );
}
