import { z } from 'zod';

const chatEnumSettingsSchema = z.object({
  largeTextPasteBehavior: z.string().trim().pipe(z.enum(['ask', 'attach', 'inline', 'inline-double-paste'])).catch(undefined),
  imageExportTarget: z.string().trim().pipe(z.enum(['file', 'clipboard', 'both'])).catch(undefined),
  fileEditorKeymap: z.string().trim().pipe(z.enum(['default', 'vim'])).catch(undefined),
});

export const sanitizeChatEnumSettings = (candidate) => {
  const parsed = chatEnumSettingsSchema.parse(candidate);
  const result = {};
  if (parsed.largeTextPasteBehavior !== undefined) result.largeTextPasteBehavior = parsed.largeTextPasteBehavior;
  if (parsed.imageExportTarget !== undefined) result.imageExportTarget = parsed.imageExportTarget;
  if (parsed.fileEditorKeymap !== undefined) result.fileEditorKeymap = parsed.fileEditorKeymap;
  return result;
};
