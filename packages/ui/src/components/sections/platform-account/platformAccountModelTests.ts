import type { I18nKey } from '@/lib/i18n';
import type { ModelPurposeId } from '@/lib/platformApiKeys';

export const MODEL_PURPOSE_LABELS = {
  agent: 'modelConfiguration.purpose.agent',
  auxiliary: 'modelConfiguration.purpose.auxiliary',
  'computer-use': 'modelConfiguration.purpose.computer-use',
  ocr: 'modelConfiguration.purpose.ocr',
  vision: 'modelConfiguration.purpose.vision',
  embedding: 'modelConfiguration.purpose.embedding',
  rerank: 'modelConfiguration.purpose.rerank',
  'stt-short': 'modelConfiguration.purpose.stt-short',
  'stt-realtime': 'modelConfiguration.purpose.stt-realtime',
  'stt-file': 'modelConfiguration.purpose.stt-file',
  tts: 'modelConfiguration.purpose.tts',
  'image-generation': 'modelConfiguration.purpose.image-generation',
  'image-editing': 'modelConfiguration.purpose.image-editing',
  routing: 'modelConfiguration.purpose.routing',
  'multimodal-embedding': 'modelConfiguration.purpose.multimodal-embedding',
  'video-generation': 'modelConfiguration.purpose.video-generation',
} as const satisfies Record<ModelPurposeId, I18nKey>;

/** Public provider failures stay actionable without exposing upstream messages. */
export function modelTestErrorKey(code: string): I18nKey {
  if (['model_configuration_provider_http_402', 'platform_insufficient_funds', 'platform_model_credits_required'].includes(code)) return 'platformAccount.keySetup.managedCredits';
  if (['model_configuration_provider_http_401', 'model_configuration_credential_missing', 'model_configuration_credential_unavailable'].includes(code)) return 'modelConfiguration.overview.error.credentials';
  if (code === 'model_configuration_provider_http_400') return 'modelConfiguration.overview.error.parameters';
  if (code === 'model_configuration_provider_http_403') return 'modelConfiguration.overview.error.permission';
  if (code === 'model_configuration_provider_http_404') return 'modelConfiguration.overview.error.model';
  if (code === 'model_configuration_provider_http_429') return 'modelConfiguration.overview.error.limit';
  if (code === 'model_configuration_provider_unreachable') return 'modelConfiguration.overview.error.network';
  if (code === 'model_configuration_revision_conflict' || code === 'model_configuration_credential_changed') return 'modelConfiguration.revisionConflict';
  if (code === 'model_configuration_dimension_mismatch') return 'modelConfiguration.overview.error.dimensions';
  if (code === 'model_configuration_invalid_provider_response') return 'modelConfiguration.overview.error.response';
  return 'modelConfiguration.overview.error.request';
}
