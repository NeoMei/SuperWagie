import { z } from 'zod';

export const attachmentSaveModeSchema = z.enum(['none', 'pasted-images', 'all']);

export const legacyAttachmentSaveMode = z.boolean().transform((value) => (
  value ? 'pasted-images' : 'none'
));

export const toLegacyPastedImageSetting = (mode) => mode !== 'none';

export const sanitizeAttachmentSaveMode = (settings) => {
  const parsed = settings.attachmentSaveMode === undefined
    ? legacyAttachmentSaveMode.safeParse(settings.savePastedImagesAsFiles)
    : attachmentSaveModeSchema.safeParse(settings.attachmentSaveMode);
  return parsed.success ? { attachmentSaveMode: parsed.data } : {};
};

export const removeMigratedAttachmentSettings = (settings) => {
  if (settings.attachmentSaveMode === undefined) return;
  delete settings.savePastedImagesAsFiles;
  delete settings.saveAllAttachmentsAsFiles;
};
