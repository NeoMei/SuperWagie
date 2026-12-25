import { MODEL_PURPOSES, MODEL_PROBE_PROTOCOLS } from './catalog.js';
import { accountChatModel, isAccountChatModel } from './account-key-models.js';

const operations = {
  vision: ['vision', 'image-input'], embedding: ['embedding', 'embeddings', 'text-embedding'],
  rerank: ['rerank', 'reranking', 'text-rerank'], tts: ['speech', 'tts', 'text-to-speech'],
  'image-generation': ['image-generation', 'image'], ocr: ['ocr', 'ocr-parse'],
  'stt-short': ['transcription', 'stt', 'speech-to-text', 'asr'],
  'stt-realtime': ['transcription', 'stt', 'speech-to-text', 'asr'],
};
const supports = (model, purpose) => {
  const values = model.operations.map((operation) => operation.toLowerCase().replaceAll('_', '-'));
  return values.some((operation) => operations[purpose]?.includes(operation))
    || purpose === 'vision' && values.includes('chat') && model.input_modalities?.includes('image');
};
const PREFERRED_CHAT_MODELS = [
  'deepseek-flash',
  'qwen3.8-max',
  'glm-5.3',
  'kimi-k3.1-pro',
  'qwen3.7-plus',
  'glm-5.3-flash',
  'deepseek-v4-pro',
  'kimi-k2.7-code',
  'kimi-k3.2-flash',
];
const PREFERRED_PURPOSE_MODELS = {
  'image-generation': [/^doubao-seedream-5[._-]5\b/i, /^doubao-seedream\b/i],
  ocr: [/^PaddleOCR-VL-1[._-]8\b/i, /^PaddleOCR-VL\b/i],
};
const SUPERSEDED_PURPOSE_MODELS = {
  ocr: new Set(['paddleocr-vl', 'PaddleOCR-VL-1.6']),
};
const toIdSet = (value) => value instanceof Set ? value : new Set(Array.isArray(value) ? value : []);
const orderChatModels = (catalog, { excludedIds } = {}) => {
  const excluded = toIdSet(excludedIds);
  const eligible = catalog.filter((model) => isAccountChatModel(model) && !excluded.has(model.id));
  if (!eligible.length) return [];
  const preferred = [];
  const seen = new Set();
  for (const preferredId of PREFERRED_CHAT_MODELS) {
    const match = eligible.find((model) => model.id === preferredId);
    if (match && !seen.has(match.id)) {
      preferred.push(match);
      seen.add(match.id);
    }
  }
  return [...preferred, ...eligible.filter((model) => !seen.has(model.id))];
};
export const pickPreferredChatCandidate = (catalog, { preferredId = null, excludedIds = null } = {}) => {
  const excluded = toIdSet(excludedIds);
  if (preferredId && !excluded.has(preferredId)) {
    const existing = catalog.find((model) => model.id === preferredId && isAccountChatModel(model));
    if (existing) return existing;
  }
  return orderChatModels(catalog, { excludedIds: excluded })[0] ?? null;
};
export const orderedChatFallbackCandidates = (catalog, { primaryId = null, excludedIds = null, limit = 3 } = {}) => {
  const excluded = toIdSet(excludedIds);
  if (primaryId) excluded.add(primaryId);
  return orderChatModels(catalog, { excludedIds: excluded }).slice(0, limit);
};
export const orderedPurposeFallbackCandidates = (catalog, purpose, { primaryId = null, excludedIds = null, limit = 2 } = {}) => {
  const excluded = toIdSet(excludedIds);
  if (primaryId) excluded.add(primaryId);
  const candidates = catalog.filter((model) => supports(model, purpose) && !excluded.has(model.id));
  if (!candidates.length) return [];
  const preferred = [];
  const seen = new Set();
  for (const pattern of PREFERRED_PURPOSE_MODELS[purpose] ?? []) {
    for (const model of candidates) {
      if (pattern.test(model.id) && !seen.has(model.id)) {
        preferred.push(model);
        seen.add(model.id);
      }
    }
  }
  return [...preferred, ...candidates.filter((model) => !seen.has(model.id))].slice(0, limit);
};
const pickPreferredCandidate = (catalog, purpose, excludedIds = null) => {
  const excluded = toIdSet(excludedIds);
  const candidates = catalog.filter((model) => supports(model, purpose) && !excluded.has(model.id));
  if (!candidates.length) return null;
  for (const pattern of PREFERRED_PURPOSE_MODELS[purpose] ?? []) {
    const match = candidates.find((model) => pattern.test(model.id));
    if (match) return match;
  }
  return candidates[0];
};
const safeParameters = (parameters = {}) => Object.fromEntries(
  ['dimensions', 'voice', 'language'].filter((name) => parameters[name] !== undefined).map((name) => [name, parameters[name]]),
);

/** Select compatible models from the account key's authoritative catalog. */
export const selectAccountKeyModels = (catalog, configuration, legacyModels, nativeModels = [], options = {}) => {
  const excludedChatIds = toIdSet(options?.excludedChatIds);
  const defaultModel = nativeModels.find((model) => model.purpose === 'agent');
  const chat = pickPreferredChatCandidate(catalog, { preferredId: defaultModel?.modelId ?? null, excludedIds: excludedChatIds })
    ?? (excludedChatIds.size ? pickPreferredChatCandidate(catalog, { preferredId: defaultModel?.modelId ?? null }) : null);
  if (!chat) return null;
  const chatModels = catalog.filter(isAccountChatModel);
  const selected = new Map(chatModels.map(({ id, name }) => [id, { id, name }]));
  const purposeModels = [];
  for (const { id: purpose, status } of MODEL_PURPOSES) {
    if (['agent', 'auxiliary'].includes(purpose)) continue;
    const current = configuration.bindings.find((binding) => binding.purpose === purpose);
    const legacy = legacyModels.find((binding) => binding.purpose === purpose);
    const modelId = current?.model ?? legacy?.modelId;
    const preferred = pickPreferredCandidate(catalog, purpose);
    const exact = modelId && !(SUPERSEDED_PURPOSE_MODELS[purpose]?.has(modelId) && preferred && preferred.id !== modelId)
      ? catalog.find((model) => model.id === modelId && supports(model, purpose))
      : null;
    const candidate = exact ?? preferred;
    const supported = status === 'available' && MODEL_PROBE_PROTOCOLS[purpose]?.includes('openai-compatible');
    if (!current && !legacy && !supported) continue;
    const defaults = purpose === 'embedding' && candidate?.dimensions ? { dimensions: candidate.dimensions } : {};
    const parameters = safeParameters(exact ? current?.parameters ?? legacy?.parameters ?? defaults : defaults);
    if (purpose === 'tts' && candidate?.speechOperation) parameters.speechOperation = candidate.speechOperation;
    let errorCode = null;
    if (legacy?.errorCode === 'account_key_existing_configuration_unknown' && !current) errorCode = legacy.errorCode;
    else if (!MODEL_PROBE_PROTOCOLS[purpose]?.includes('openai-compatible')) errorCode = 'account_key_probe_unavailable';
    else if (!candidate) errorCode = 'account_key_model_unavailable';
    // Purpose selection never narrows the dynamic Key scope.
    if (candidate && !errorCode) selected.set(candidate.id, { id: candidate.id, name: candidate.name });
    purposeModels.push({ purpose, modelId: legacy?.errorCode === 'account_key_existing_configuration_unknown' && !current ? null : candidate?.id ?? null, parameters, errorCode });
  }
  return { modelId: chat.id, chatModels: chatModels.map(accountChatModel), models: [...selected.values()], purposeModels };
};

/** Candidate probes never borrow a previous connection's endpoint or credential. */
export const planAccountKeyTests = (record, configuration, legacyModels, nativeRows, keyCatalog) => {
  const allowedModels = record.modelScope === 'llmrouter_available' ? null : new Set(record.models.map((model) => model.id));
  const planned = nativeRows.map((row) => {
    const model = keyCatalog?.find((candidate) => candidate.id === row.modelId);
    const code = row.errorCode ?? (!row.modelId ? 'account_key_model_unavailable' : allowedModels && !allowedModels.has(row.modelId) ? 'account_key_model_not_authorized'
      : keyCatalog && (!model || model.capabilitiesKnown !== false && !isAccountChatModel(model)) ? 'account_key_model_unavailable' : null);
    return { ...row, native: true, status: code ? 'skipped' : 'queued', errorCode: code };
  });
  for (const selected of record.purposeModels) {
    const { purpose, modelId, parameters } = selected;
    const capability = keyCatalog?.find((model) => model.id === modelId);
    let errorCode = selected.errorCode;
    if (!errorCode && allowedModels && !allowedModels.has(modelId)) errorCode = 'account_key_model_not_authorized';
    if (!errorCode && keyCatalog && (!capability || capability.capabilitiesKnown !== false && !supports(capability, purpose))) errorCode = 'account_key_model_unavailable';
    if (!errorCode && purpose === 'tts' && keyCatalog && parameters.speechOperation !== capability?.speechOperation) errorCode = 'account_key_model_unavailable';
    if (!errorCode && !MODEL_PROBE_PROTOCOLS[purpose]?.includes('openai-compatible')) errorCode = 'account_key_probe_unavailable';
    planned.push({ id: `purpose:${purpose}`, purpose, modelId, status: errorCode ? 'skipped' : 'queued', errorCode,
      binding: { purpose, connectionId: record.connectionId, model: modelId, parameters: { ...safeParameters(parameters), ...(purpose === 'tts' && parameters.speechOperation ? { speechOperation: parameters.speechOperation } : {}) } }, revision: configuration.revision });
  }
  return planned;
};
