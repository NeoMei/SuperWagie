import React from 'react';
import { toast } from '@/components/ui';
import { getChatDraftIdentityKey, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import type { useI18n } from '@/lib/i18n';
import type { InlineCommentDraft } from '@/stores/useInlineCommentDraftStore';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import type { ModelMetadata } from '@/types';
import { getAttachmentInputModality } from '@/sync/attachment-files';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { selectComposerAttachments } from './attachments/attachmentSubmission';

type AttachmentInputModality = NonNullable<ReturnType<typeof getAttachmentInputModality>>;

const MAX_CHECKED_DRAFTS = 50;

type CheckedDraft = {
    modelKey: string;
    modalitySignature: string;
    attachmentIds: Set<string>;
};

function selectDraftAttachmentsToSend(
    text: string,
    attachedFiles: readonly AttachedFile[],
    inlineDrafts: readonly Pick<InlineCommentDraft, 'source' | 'text' | 'code' | 'fileLabel'>[] | undefined,
): AttachedFile[] {
    if (attachedFiles.length === 0) return [];
    if (!inlineDrafts || inlineDrafts.length === 0) {
        return selectComposerAttachments(text, attachedFiles);
    }
    const combinedText = [
        text,
        ...inlineDrafts.map((draft) => (
            draft.source === 'preview-annotation'
                ? `${draft.text}\n[${draft.fileLabel}]\n${draft.code}`
                : draft.text
        )),
    ].join('\n');
    return selectComposerAttachments(combinedText, attachedFiles);
}

function getUnsupportedAttachmentInputs(
    files: readonly AttachedFile[],
    supportedModalities: readonly string[],
): Array<{ attachment: AttachedFile; modality: AttachmentInputModality }> {
    const supported = new Set(supportedModalities.map((entry) => entry.trim().toLowerCase()));
    const unsupported: Array<{ attachment: AttachedFile; modality: AttachmentInputModality }> = [];
    for (const attachment of files) {
        const modality = getAttachmentInputModality(attachment.mimeType);
        if (!modality || modality === 'text') continue;
        if (!supported.has(modality)) {
            unsupported.push({ attachment, modality });
        }
    }
    return unsupported;
}

export function useComposerAttachmentCompatibility({
    message,
    attachedFiles,
    inlineDrafts,
    chatDraftIdentity,
    currentSessionId,
    isBtwActive,
    columnPinned,
    currentModelMetadata,
    btwModelMetadata,
    t,
}: {
    message: string;
    attachedFiles: readonly AttachedFile[];
    inlineDrafts: readonly InlineCommentDraft[] | undefined;
    chatDraftIdentity: ChatDraftIdentity | null;
    currentSessionId: string | null;
    isBtwActive: boolean;
    columnPinned: boolean;
    currentModelMetadata: ModelMetadata | undefined;
    btwModelMetadata: ModelMetadata | undefined;
    t: ReturnType<typeof useI18n>['t'];
}) {
    const model = isBtwActive ? btwModelMetadata : currentModelMetadata;
    const draftKey = chatDraftIdentity ? getChatDraftIdentityKey(chatDraftIdentity) : '';
    const checkedDrafts = React.useRef(new Map<string, CheckedDraft>());
    const selectionMatches = useSessionUIStore(
        (state) => columnPinned || isBtwActive || state.currentSessionId === currentSessionId,
    );

    React.useEffect(() => {
        if (!selectionMatches) return;
        const checked = checkedDrafts.current;
        const cited = selectDraftAttachmentsToSend(message, attachedFiles, inlineDrafts);
        const files = cited.filter((file) => !file.sourceDocumentId);
        if (files.length === 0) {
            checked.delete(draftKey);
            return;
        }

        const inputModalities = model?.modalities?.input;
        if (!inputModalities) return;
        const modelKey = `${model.providerId}/${model.id}`;
        const modalitySignature = inputModalities.slice().sort().join(',');
        const previous = checked.get(draftKey);
        const filesToCheck = previous?.modelKey === modelKey && previous.modalitySignature === modalitySignature
            ? files.filter((file) => !previous.attachmentIds.has(file.id))
            : files;

        if (filesToCheck.length === 0 && previous?.attachmentIds.size === files.length) return;
        checked.delete(draftKey);
        checked.set(draftKey, {
            modelKey,
            modalitySignature,
            attachmentIds: new Set(files.map((file) => file.id)),
        });
        if (checked.size > MAX_CHECKED_DRAFTS) {
            const oldest = checked.keys().next().value;
            if (oldest !== undefined) checked.delete(oldest);
        }
        if (filesToCheck.length === 0) return;

        const unsupported = getUnsupportedAttachmentInputs(filesToCheck, inputModalities);
        if (unsupported.length === 0) return;

        const summarize = (filenames: string[]) => (filenames.length > 3
            ? `${filenames.slice(0, 3).join(', ')} (+${filenames.length - 3})`
            : filenames.join(', '));
        const modelName = model.name || model.id;

        const images = unsupported.filter(({ modality }) => modality === 'image');
        if (images.length > 0) {
            toast.info(t('chat.chatInput.toast.imagesSentAsPathsForTextModel', {
                model: modelName,
                files: summarize(images.map(({ attachment }) => attachment.filename)),
            }), { id: `image-paths:${modelKey}` });
        }

        const incompatibleFiles = unsupported.filter(({ modality }) => modality !== 'image');
        if (incompatibleFiles.length === 0) return;

        const unsupportedModalities = Array.from(new Set(incompatibleFiles.map(({ modality }) => modality)));
        const modalityLabels = {
            text: t('chat.modelControls.modality.text'),
            image: t('chat.modelControls.modality.image'),
            pdf: t('chat.modelControls.modality.pdf'),
            audio: t('chat.modelControls.modality.audio'),
            video: t('chat.modelControls.modality.video'),
        } satisfies Record<AttachmentInputModality, string>;
        toast.info(t('chat.chatInput.toast.unsupportedAttachmentModalities', {
            model: modelName,
            modalities: unsupportedModalities.map((modality) => modalityLabels[modality]).join(', '),
            files: summarize(incompatibleFiles.map(({ attachment }) => attachment.filename)),
        }), { id: `attachment-modalities:${modelKey}` });
    }, [attachedFiles, columnPinned, currentSessionId, draftKey, inlineDrafts, isBtwActive, message, model, selectionMatches, t]);
}
