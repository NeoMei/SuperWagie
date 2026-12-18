import type { ZodType } from 'zod';

export type AttachmentSaveMode = 'none' | 'pasted-images' | 'all';
export type AttachmentSettings = { attachmentSaveMode?: AttachmentSaveMode };

export declare const attachmentSaveModeSchema: ZodType<AttachmentSaveMode>;
export declare const legacyAttachmentSaveMode: ZodType<AttachmentSaveMode>;
export declare const toLegacyPastedImageSetting: (mode: AttachmentSaveMode) => boolean;
export declare const sanitizeAttachmentSaveMode: <T>(settings: T) => AttachmentSettings;
export declare const removeMigratedAttachmentSettings: <T>(settings: T) => void;
