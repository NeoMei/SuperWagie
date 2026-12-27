import { buildAttachmentCitationText } from '@/components/chat/attachmentCitations';
import { toast } from '@/components/ui';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { unsavedCommentEdits, type CommentImages } from '@/lib/unfinishedComments';
import { getInlineCommentDraftKey, useInlineCommentDraftStore, type InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';
import { useInputStore } from '@/sync/input-store';

type SaveResult = boolean | Promise<boolean>;

type OpenEditor = { targetKey: string; save: () => SaveResult };

type CommentEditsRefusal = { reason: 'empty' | 'no-room' | 'image' | 'reported'; file: string };

type SavedCommentEdits = {
  saved: Array<{ draftId: string; text: string }>;
  refused: CommentEditsRefusal | null;
};

const openEditors = new Set<OpenEditor>();
const attachingImages = new Map<Promise<boolean>, string | null>();
const imageLandings = new WeakMap<File, { key: string | null; landed: boolean; landing: Promise<boolean> }>();

const targetKeyOf = (target: InlineCommentDraftTarget) => getInlineCommentDraftKey(getRuntimeKey(), target.directory, target.sessionKey);

const baseName = (file: string) => file.split(/[\\/]/).pop() ?? '';

export const registerCommentEditor = (target: InlineCommentDraftTarget, save: () => SaveResult): (() => void) => {
  const targetKey = targetKeyOf(target);
  if (!targetKey) return () => {};
  const editor = { targetKey, save };
  openEditors.add(editor);
  return () => {
    openEditors.delete(editor);
  };
};

const landImage = (file: File, ownerKey: string | null): Promise<boolean> => {
  const known = imageLandings.get(file);
  if (known?.key === ownerKey) return known.landing;
  const landing = useInputStore.getState().addAttachedFile(file).catch(() => false).then((landed) => {
    if (landed) entry.landed = true;
    else imageLandings.delete(file);
    return landed;
  });
  const entry = { key: ownerKey, landed: false, landing };
  imageLandings.set(file, entry);
  return landing;
};

export const attachCommentImages = (images: CommentImages, text: string, ownerKey: string | null = null, ownsDraft?: () => boolean): Promise<boolean> | null => {
  const waiting = [...images].flatMap(([filename, file]) => {
    const known = imageLandings.get(file);
    const landed = known?.key === ownerKey && known.landed;
    return !landed && text.includes(buildAttachmentCitationText([filename])) ? [file] : [];
  });
  if (waiting.length === 0) return null;
  const attaching = (async () => {
    let complete = true;
    for (const file of waiting) {
      // Each read claims the currently selected chat's attachment slot.
      if (ownsDraft && !ownsDraft()) return false;
      if (!await landImage(file, ownerKey)) complete = false;
    }
    return complete;
  })();
  attachingImages.set(attaching, ownerKey);
  void attaching.then(() => attachingImages.delete(attaching));
  return attaching;
};

export const reportCommentImageFailure = (message: string): void => {
  toast.error(message, { id: 'comment-image-failed' });
};

const reportEmptyCommentEdit = (t: (key: I18nKey, params?: I18nParams) => string, file: string): void => {
  toast.error(t('inlineComment.toast.emptyEdit', { file: baseName(file) }));
};

const imagesAttachingTo = (ownerKey: string | null): Promise<boolean>[] =>
  [...attachingImages].flatMap(([attaching, owner]) => (owner === ownerKey ? [attaching] : []));

const saveOpenCommentEdits = async (
  target: InlineCommentDraftTarget,
  ownsDraft: () => boolean,
): Promise<SavedCommentEdits & { waited: boolean }> => {
  const targetKey = targetKeyOf(target);
  if (!targetKey) return { saved: [], refused: null, waited: false };
  const refuse = (reason: CommentEditsRefusal['reason'], file = '') => ({ saved: [], refused: { reason, file }, waited: false });
  for (let waited = false; ; waited = true) {
    if (!ownsDraft()) return refuse('reported');
    const edits = unsavedCommentEdits(targetKey);
    const empty = edits.find(({ text }) => !text);
    if (empty) return refuse('empty', empty.file);
    const savedByEditors: Promise<boolean>[] = [];
    for (const editor of [...openEditors]) {
      const result = editor.targetKey === targetKey ? editor.save() : true;
      if (result === false) return refuse('reported');
      if (result !== true) savedByEditors.push(result);
    }
    for (const { images, text } of edits) if (images) attachCommentImages(images, text, targetKey, ownsDraft);
    const attaching = imagesAttachingTo(targetKey);
    if (savedByEditors.length + attaching.length > 0) {
      const imagesLanded = await Promise.all(attaching);
      if ((await Promise.all(savedByEditors)).includes(false) || !ownsDraft()) return refuse('reported');
      if (imagesLanded.includes(false)) return refuse('image');
      continue;
    }
    const saved: SavedCommentEdits['saved'] = [];
    for (const { draftId, text, file, close } of edits) {
      if (!useInlineCommentDraftStore.getState().updateDraft(target, draftId, { text })) return { saved, refused: { reason: 'no-room', file }, waited };
      close();
      saved.push({ draftId, text });
    }
    return { saved, refused: null, waited };
  }
};

type SendEditsCheck = {
  target: InlineCommentDraftTarget | null;
  ownsDraft: () => boolean;
  t: (key: I18nKey, params?: I18nParams) => string;
};

export const saveCommentEditsForSend = async ({ target, t, ownsDraft }: SendEditsCheck): Promise<'ready' | 'waited' | 'held'> => {
  if (!target) return 'ready';
  const held = ({ refused }: SavedCommentEdits): boolean => {
    if (refused?.reason === 'empty') reportEmptyCommentEdit(t, refused.file);
    if (refused?.reason === 'no-room') toast.error(t('inlineComment.toast.noRoom'));
    if (refused?.reason === 'image') reportCommentImageFailure(t('chat.chatInput.toast.clipboardAttachFailed'));
    return refused !== null;
  };
  const own = await saveOpenCommentEdits(target, ownsDraft);
  if (held(own)) return 'held';
  if (!own.waited) return 'ready';
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
  return 'waited';
};
