import type { AttachmentSaveMode } from '@/stores/useUIStore';
import type { SettingsParser } from './parsers';

export const parseAttachmentSaveMode: SettingsParser<AttachmentSaveMode> = (value, document) => {
  if (value === 'none' || value === 'pasted-images' || value === 'all') return value;
  if (value !== undefined) return undefined;
  if (document.savePastedImagesAsFiles === true) return 'pasted-images';
  if (document.savePastedImagesAsFiles === false) return 'none';
  return undefined;
};
