import { MODEL_PURPOSES, MODEL_PROBE_PROTOCOLS } from './catalog.js';
import { accountChatModel, isAccountChatModel } from './account-key-models.js';

const operations = {
  'computer-use': ['computer-use', 'gui', 'cua'],
  vision: ['vision', 'image-input'], embedding: ['embedding', 'embeddings', 'text-embedding'],
  rerank: ['rerank', 'reranking', 'text-rerank'], tts: ['speech', 'tts', 'text-to-speech'],
  'image-generation': ['image-generation', 'image'], ocr: ['ocr', 'ocr-parse'],
  'stt-short': ['transcription', 'stt', 'speech-to-text', 'asr'],
  'stt-realtime': ['transcription', 'stt', 'speech-to-text', 'asr'],
};
const isDedicatedGuiModelId = (id = '') =>
  /^(?:gui-plus|doubao-.*ui-tars|ui-tars)/i.test(String(id || ''));
const supports = (model, purpose) => {
  const values = model.operations.map((operation) => operation.toLowerCase().replaceAll('_', '-'));
  if (values.some((operation) => operations[purpose]?.includes(operation))) return true;
  if (purpose === 'computer-use') {
    return values.includes('chat') && !/ocr/i.test(model.id) && (Boolean(model.input_modalities?.includes('image')) || isDedicatedGuiModelId(model.id));
  }
  return purpose === 'vision' && values.includes('chat') && model.input_modalities?.includes('image');
};
const PREFERRED_PURPOSE_MODELS = {
  'computer-use': [/^deepseek-flash\b/i, /^doubao-seed-2-1-lite/i, /^gui-plus-2026/i, /^gui-plus\b/i, /^doubao-.*ui-tars/i, /^ui-tars/i, /^qwen3-vl-plus\b/i, /^qwen3\.8-max\b/i],
  'image-generation': [/^doubao-seedream-5[._-]5\b/i, /^doubao-seedream\b/i],
  ocr: [/^PaddleOCR-VL-1[._-]8\b/i, /^PaddleOCR-VL\b/i],
};
const SUPERSEDED_PURPOSE_MODELS = {
  ocr: new Set(['paddleocr-vl', 'PaddleOCR-VL-1.6']),
};
const pickPreferredCandidate = (catalog, purpose) => {
  const candidates = catalog.filter((model) => supports(model, purpose));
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
export const selectAccountKeyModels = (catalog, configuration, legacyModels, nativeModels = []) => {
  const defaultModel = nativeModels.find((model) => model.purpose === 'agent');
  const chat = catalog.find((model) => model.id === defaultModel?.modelId && isAccountChatModel(model))
    ?? catalog.find(isAccountChatModel);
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
    const hasDedicatedGuiCatalog = purpose === 'computer-use'
      && catalog.some((m) => isDedicatedGuiModelId(m.id) || m.operations.some((op) => ['computer-use', 'computer_use', 'gui', 'cua'].includes(op.toLowerCase())));
    const supported = purpose === 'computer-use'
      ? hasDedicatedGuiCatalog
      : (status === 'available' && MODEL_PROBE_PROTOCOLS[purpose]?.includes('openai-compatible'));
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
