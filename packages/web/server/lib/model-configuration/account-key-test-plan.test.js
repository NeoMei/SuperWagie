import { describe, expect, it } from 'vitest';
import { orderedChatFallbackCandidates, orderedPurposeFallbackCandidates, planAccountKeyTests, selectAccountKeyModels } from './account-key-test-plan.js';

const model = (id, operations, rest = {}) => ({ id, name: id, operations, ...rest });
const configuration = { revision: 7, connections: [{ id: 'previous', providerId: 'private-provider', baseUrl: 'https://previous.example/v1' }], bindings: [] };
const account = (purposeModels = []) => ({ connectionId: 'account-connection', providerId: 'account-provider', modelId: 'chat', models: [{ id: 'chat', name: 'Chat' }, { id: 'small', name: 'Small' }, { id: 'embed', name: 'Embed' }], purposeModels });
const keyPurposes = ['ocr', 'vision', 'embedding', 'rerank', 'stt-short', 'stt-realtime', 'tts', 'image-generation'];

describe('account key candidate test plan', () => {
  it('carries the authoritative speech operation into the shared account binding', () => {
    const catalog = [model('chat', ['chat']), model('qwen', ['speech'], { capabilitiesKnown: true, speechOperation: 'bailian.audio.speech.create' })];
    const selected = selectAccountKeyModels(catalog, configuration, []);
    expect(selected.purposeModels.find((entry) => entry.purpose === 'tts')).toEqual({ purpose: 'tts', modelId: 'qwen', parameters: { speechOperation: 'bailian.audio.speech.create' }, errorCode: null });
    const plan = planAccountKeyTests({ ...account(), ...selected, modelScope: 'llmrouter_available' }, configuration, [], [], catalog);
    expect(plan.find((entry) => entry.purpose === 'tts').binding).toEqual({ purpose: 'tts', connectionId: 'account-connection', model: 'qwen', parameters: { speechOperation: 'bailian.audio.speech.create' } });
    const changed = planAccountKeyTests({ ...account(), ...selected, modelScope: 'llmrouter_available' }, configuration, [], [], [model('qwen', ['speech'], { capabilitiesKnown: true })]);
    expect(changed.find((entry) => entry.purpose === 'tts')).toMatchObject({ status: 'skipped', errorCode: 'account_key_model_unavailable' });
  });
  it('includes every supported Key purpose when a fresh chat-only catalog has no feature candidate', () => {
    const catalog = [model('chat', ['chat'])];
    const selected = selectAccountKeyModels(catalog, configuration, []);
    expect(selected.purposeModels).toEqual(keyPurposes.map((purpose) => ({ purpose, modelId: null, parameters: {}, errorCode: 'account_key_model_unavailable' })));
    const plan = planAccountKeyTests({ ...account(), ...selected }, configuration, [], [], catalog);
    expect(plan.map(({ purpose, modelId, status, errorCode }) => ({ purpose, modelId, status, errorCode }))).toEqual(keyPurposes.map((purpose) => ({ purpose, modelId: null, status: 'skipped', errorCode: 'account_key_model_unavailable' })));
  });

  it('selects the LLMRouter ASR model for both voice purposes from the account catalog', () => {
    const catalog = [model('chat', ['chat']), model('qwen3-asr-flash', ['transcription'])];
    const selected = selectAccountKeyModels(catalog, configuration, []);
    expect(selected.purposeModels.filter(({ purpose }) => purpose.startsWith('stt-'))).toEqual([
      { purpose: 'stt-short', modelId: 'qwen3-asr-flash', parameters: {}, errorCode: null },
      { purpose: 'stt-realtime', modelId: 'qwen3-asr-flash', parameters: {}, errorCode: null },
    ]);
    const plan = planAccountKeyTests({ ...account(), ...selected, modelScope: 'llmrouter_available' }, configuration, [], [], catalog);
    expect(plan.filter(({ purpose }) => purpose.startsWith('stt-')).map(({ status, binding }) => ({ status, binding }))).toEqual([
      { status: 'queued', binding: { purpose: 'stt-short', connectionId: 'account-connection', model: 'qwen3-asr-flash', parameters: {} } },
      { status: 'queued', binding: { purpose: 'stt-realtime', connectionId: 'account-connection', model: 'qwen3-asr-flash', parameters: {} } },
    ]);
  });

  it('omits unconfigured purposes without a supported Key probe even when catalog operations exist', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('other', ['routing', 'video', 'image-editing', 'multimodal-embedding'])], configuration, []);
    expect(selected.purposeModels.map(({ purpose }) => purpose)).toEqual(keyPurposes);
    expect(selected.models.map(({ id }) => id)).toEqual(['chat']);
  });

  it('registers and probes native protocols without replacing the selected native model ID', () => {
    const catalog = [model('responses', ['responses']), model('claude', ['claude']), model('gemini', ['gemini'])];
    const native = [{ id: 'native-agent', purpose: 'agent', providerId: 'old', modelId: 'claude' }];
    const selection = selectAccountKeyModels(catalog, configuration, [], native);
    expect(selection.modelId).toBe('claude');
    expect(selection.chatModels).toEqual([
      { id: 'responses', name: 'responses', package: 'aisdk:@ai-sdk/openai' },
      { id: 'claude', name: 'claude', package: 'aisdk:@ai-sdk/anthropic' },
      { id: 'gemini', name: 'gemini', package: 'aisdk:@ai-sdk/google' },
    ]);
    expect(planAccountKeyTests({ ...account(), ...selection, modelScope: 'llmrouter_available' }, configuration, [], native, catalog)[0]).toMatchObject({ modelId: 'claude', status: 'queued' });
  });
  it('uses the live catalog for dynamic scope while retaining finite scope for legacy keys', () => {
    const row = { id: 'account-chat', purpose: 'agent', providerId: 'account-provider', modelId: 'new-chat' };
    const catalog = [model('new-chat', ['chat'], { capabilitiesKnown: true })];
    expect(planAccountKeyTests({ ...account(), modelScope: 'llmrouter_available', models: [] }, configuration, [], [row], catalog)[0]).toMatchObject({ status: 'queued', errorCode: null });
    expect(planAccountKeyTests(account(), configuration, [], [row], catalog)[0]).toMatchObject({ status: 'skipped', errorCode: 'account_key_model_not_authorized' });
  });
  it('replaces unavailable models with compatible catalog models and resets model-specific parameters', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('image', ['image_generation']), model('embed', ['embedding'], { dimensions: 2048 })], { ...configuration, bindings: [
      { purpose: 'image-generation', connectionId: 'previous', model: 'missing-image', parameters: {} },
      { purpose: 'embedding', connectionId: 'previous', model: 'indexed-embedding', parameters: { dimensions: 1024 } },
    ] }, []);
    expect(selected.purposeModels).toEqual(expect.arrayContaining([
      { purpose: 'image-generation', modelId: 'image', parameters: {}, errorCode: null },
      { purpose: 'embedding', modelId: 'embed', parameters: { dimensions: 2048 }, errorCode: null },
    ]));
    expect(selected.models.map((entry) => entry.id)).toEqual(['chat', 'embed', 'image']);
  });

  it('replaces an unavailable legacy model and configures compatible unconfigured purposes', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('vision', ['chat'], { input_modalities: ['image'] }), model('image', ['image_generation'])], configuration, [
      { purpose: 'vision', modelId: 'legacy-vision', parameters: {} },
    ]);
    expect(selected.purposeModels).toEqual(expect.arrayContaining([
      { purpose: 'vision', modelId: 'vision', parameters: {}, errorCode: null },
      { purpose: 'image-generation', modelId: 'image', parameters: {}, errorCode: null },
    ]));
    expect(selected.models.map(({ id }) => id)).toEqual(['chat', 'vision', 'image']);
  });
  it('uses capability support and catalog order when an existing model has the wrong operation', () => {
    const selected = selectAccountKeyModels([
      model('text-only', ['chat']), model('vision-first', ['chat'], { input_modalities: ['text', 'image'] }),
      model('vision-second', ['chat'], { input_modalities: ['image'] }), model('rerank', ['rerank']),
    ], { ...configuration, bindings: [
      { purpose: 'vision', model: 'text-only', parameters: {} },
      { purpose: 'embedding', model: 'rerank', parameters: { dimensions: 1024 } },
    ] }, []);
    expect(selected.purposeModels).toEqual(expect.arrayContaining([
      { purpose: 'vision', modelId: 'vision-first', parameters: {}, errorCode: null },
      { purpose: 'embedding', modelId: null, parameters: {}, errorCode: 'account_key_model_unavailable' },
    ]));
  });
  it('keeps compatible current choices and their parameters ahead of earlier catalog entries', () => {
    const selected = selectAccountKeyModels([
      model('chat', ['chat']), model('embed-first', ['embedding'], { dimensions: 2048 }),
      model('embed-current', ['embedding'], { dimensions: 4096 }), model('speech-first', ['speech']), model('speech-current', ['speech']),
    ], { ...configuration, bindings: [
      { purpose: 'embedding', model: 'embed-current', parameters: { dimensions: 1024 } },
      { purpose: 'tts', model: 'speech-current', parameters: { voice: 'chosen-voice', language: 'zh' } },
    ] }, []);
    expect(selected.purposeModels).toEqual(expect.arrayContaining([
      { purpose: 'embedding', modelId: 'embed-current', parameters: { dimensions: 1024 }, errorCode: null },
      { purpose: 'tts', modelId: 'speech-current', parameters: { voice: 'chosen-voice', language: 'zh' }, errorCode: null },
    ]));
  });
  it('does not carry parameters from an unavailable model into a new model', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('embed', ['embedding']), model('speech', ['speech'])], configuration, [
      { purpose: 'embedding', modelId: 'old-embed', parameters: { dimensions: 1024 } },
      { purpose: 'tts', modelId: 'old-speech', parameters: { voice: 'old-voice', language: 'zh' } },
    ]);
    expect(selected.purposeModels).toEqual(expect.arrayContaining([
      { purpose: 'embedding', modelId: 'embed', parameters: {}, errorCode: null },
      { purpose: 'tts', modelId: 'speech', parameters: {}, errorCode: null },
    ]));
  });
  it('moves candidate probes to the account connection without carrying old provider settings', () => {
    const existing = { ...configuration, bindings: [{ purpose: 'embedding', connectionId: 'previous', model: 'embed', parameters: { dimensions: 1024, privateSetting: 'private-value' } }] };
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('embed', ['embedding'])], existing, []);
    const plan = planAccountKeyTests({ ...account(), ...selected }, existing, [], [], [model('embed', ['embedding'], { capabilitiesKnown: true })]);
    expect(plan.find((row) => row.purpose === 'embedding')).toEqual({ id: 'purpose:embedding', purpose: 'embedding', modelId: 'embed', status: 'queued', errorCode: null, binding: { purpose: 'embedding', connectionId: 'account-connection', model: 'embed', parameters: { dimensions: 1024 } }, revision: 7 });
    expect(plan.filter((row) => row.purpose !== 'embedding')).toEqual(keyPurposes.filter((purpose) => purpose !== 'embedding').map((purpose) => ({ id: `purpose:${purpose}`, purpose, modelId: null, status: 'skipped', errorCode: 'account_key_model_unavailable', binding: { purpose, connectionId: 'account-connection', model: null, parameters: {} }, revision: 7 })));
    expect(JSON.stringify(plan)).not.toMatch(/previous|private-provider|private-value/);
  });

  it('does not infer vision chat capability from OCR image input', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('ocr', ['ocr'], { input_modalities: ['image'] })], configuration, []);
    expect(selected.purposeModels.find((entry) => entry.purpose === 'vision')).toEqual({ purpose: 'vision', modelId: null, parameters: {}, errorCode: 'account_key_model_unavailable' });
    expect(selected.purposeModels.find((entry) => entry.purpose === 'ocr')).toMatchObject({ modelId: 'ocr', errorCode: null });
  });

  it('keeps native auxiliary purposes visible when their model cannot use the current key', () => {
    const plan = planAccountKeyTests(account(), configuration, [], [
      { id: 'native-auxiliary', purpose: 'auxiliary', providerId: 'account-provider', modelId: 'outside-key' },
    ], [model('chat', ['chat'], { capabilitiesKnown: true })]);
    expect(plan).toEqual([{ id: 'native-auxiliary', purpose: 'auxiliary', providerId: 'account-provider', modelId: 'outside-key', native: true, status: 'skipped', errorCode: 'account_key_model_not_authorized' }]);
  });

  it('refuses explicitly disabled chat operations for auxiliary as well as account chat', () => {
    const plan = planAccountKeyTests(account(), configuration, [], [
      { id: 'account-chat', purpose: 'agent', providerId: 'account-provider', modelId: 'chat', account: true },
      { id: 'native-auxiliary', purpose: 'auxiliary', providerId: 'account-provider', modelId: 'small' },
    ], [model('chat', [], { capabilitiesKnown: true }), model('small', [], { capabilitiesKnown: true })]);
    expect(plan.map(({ id, status, errorCode }) => ({ id, status, errorCode }))).toEqual([
      { id: 'account-chat', status: 'skipped', errorCode: 'account_key_model_unavailable' },
      { id: 'native-auxiliary', status: 'skipped', errorCode: 'account_key_model_unavailable' },
    ]);
  });

  it('permits actual probes for older key catalogs only when metadata is explicitly unknown', () => {
    const record = account([{ purpose: 'embedding', modelId: 'embed', parameters: { dimensions: 1024 }, errorCode: null }]);
    const native = [{ id: 'account-chat', purpose: 'agent', providerId: 'account-provider', modelId: 'chat', account: true }];
    const plan = planAccountKeyTests(record, configuration, [], native, [model('chat', [], { capabilitiesKnown: false }), model('embed', [], { capabilitiesKnown: false })]);
    expect(plan.map(({ status, errorCode }) => ({ status, errorCode }))).toEqual([{ status: 'queued', errorCode: null }, { status: 'queued', errorCode: null }]);
    const denied = planAccountKeyTests(record, configuration, [], native, [model('chat', [], { capabilitiesKnown: true }), model('embed', [], { capabilitiesKnown: true })]);
    expect(denied.map(({ status }) => status)).toEqual(['skipped', 'skipped']);
  });

  it('refuses a model absent from the credential-scoped catalog even if the receipt contains it', () => {
    const record = account([{ purpose: 'embedding', modelId: 'embed', parameters: {}, errorCode: null }]);
    const plan = planAccountKeyTests(record, configuration, [], [], []);
    expect(plan[0]).toMatchObject({ status: 'skipped', errorCode: 'account_key_model_unavailable' });
  });

  it('keeps an unreadable existing configuration blocked even when discovery has a model', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('embed', ['embedding'])], configuration, [{ purpose: 'embedding', modelId: 'embed', errorCode: 'account_key_existing_configuration_unknown' }]);
    expect(selected.purposeModels.find((entry) => entry.purpose === 'embedding')).toMatchObject({ errorCode: 'account_key_existing_configuration_unknown' });
    expect(selected.models.map(({ id }) => id)).toEqual(['chat']);
  });

  it('matches ocr_parse gateway operations for the ocr purpose and upgrades superseded 1.6 bindings to 1.8', () => {
    const selected = selectAccountKeyModels([model('chat', ['chat']), model('PaddleOCR-VL-1.8', ['ocr_parse'])], configuration, []);
    expect(selected.purposeModels.find((entry) => entry.purpose === 'ocr')).toMatchObject({ modelId: 'PaddleOCR-VL-1.8', errorCode: null });

    const withLegacySaved = {
      ...configuration,
      bindings: [...configuration.bindings, { purpose: 'ocr', connectionId: 'superwagie', model: 'PaddleOCR-VL-1.6', parameters: {} }],
    };
    const upgraded = selectAccountKeyModels(
      [model('chat', ['chat']), model('PaddleOCR-VL-1.6', ['ocr_parse']), model('PaddleOCR-VL-1.8', ['ocr_parse'])],
      withLegacySaved,
      [],
    );
    expect(upgraded.purposeModels.find((entry) => entry.purpose === 'ocr')).toMatchObject({ modelId: 'PaddleOCR-VL-1.8', errorCode: null });
  });

  it('prefers doubao-seedream-5.5 for image-generation ahead of earlier catalog image models', () => {
    const catalog = [
      model('qwen3.7-plus', ['chat']),
      model('qwen-image-3.0-pro', ['image_generation']),
      model('doubao-seedream-5-5-261028', ['image_generation']),
    ];
    const selected = selectAccountKeyModels(catalog, configuration, []);
    expect(selected.purposeModels.find((entry) => entry.purpose === 'image-generation')).toMatchObject({
      modelId: 'doubao-seedream-5-5-261028',
      errorCode: null,
    });
  });

  it('unifies all 10 capabilities including Doubao ASR/TTS, OCR, and vision under the superwagie provider', () => {
    const catalog = [
      model('qwen3.7-plus', ['chat'], { capabilitiesKnown: true }),
      model('PaddleOCR-VL-1.8', ['ocr_parse'], { capabilitiesKnown: true }),
      model('qwen3-vl-plus', ['chat'], { capabilitiesKnown: true, input_modalities: ['text', 'image'] }),
      model('text-embedding-v4', ['embedding'], { capabilitiesKnown: true, dimensions: 1024 }),
      model('gte-rerank-v2', ['rerank'], { capabilitiesKnown: true }),
      model('doubao-asr', ['transcription'], { capabilitiesKnown: true }),
      model('doubao-tts', ['speech'], { capabilitiesKnown: true }),
      model('doubao-seedream-5-5-261028', ['image_generation'], { capabilitiesKnown: true }),
    ];
    const native = [
      { id: 'account-chat', purpose: 'agent', providerId: 'superwagie', modelId: 'qwen3.7-plus' },
      { id: 'native-auxiliary', purpose: 'auxiliary', providerId: 'superwagie', modelId: 'qwen3.7-plus' },
    ];
    const selected = selectAccountKeyModels(catalog, configuration, [], native);
    const plan = planAccountKeyTests({
      connectionId: 'superwagie', providerId: 'superwagie', modelScope: 'llmrouter_available', ...selected,
    }, configuration, [], native, catalog);
    expect(plan).toHaveLength(10);
    expect(plan.every((row) => row.status === 'queued' && row.errorCode === null)).toBe(true);
    expect(plan.filter((row) => !row.native).every((row) => row.binding.connectionId === 'superwagie')).toBe(true);
    expect(Object.fromEntries(plan.map((row) => [row.purpose, row.modelId]))).toEqual({
      agent: 'qwen3.7-plus',
      auxiliary: 'qwen3.7-plus',
      ocr: 'PaddleOCR-VL-1.8',
      vision: 'qwen3-vl-plus',
      embedding: 'text-embedding-v4',
      rerank: 'gte-rerank-v2',
      'stt-short': 'doubao-asr',
      'stt-realtime': 'doubao-asr',
      tts: 'doubao-tts',
      'image-generation': 'doubao-seedream-5-5-261028',
    });
  });

  it('prefers SuperWagie default chat models ahead of arbitrary catalog order and honors exclusions', () => {
    const catalog = [
      model('random-first', ['chat']),
      model('qwen3.7-plus', ['chat']),
      model('deepseek-flash', ['chat']),
      model('qwen3.8-max', ['chat']),
      model('glm-5.3', ['chat']),
    ];
    expect(selectAccountKeyModels(catalog, configuration, []).modelId).toBe('deepseek-flash');
    expect(selectAccountKeyModels(catalog, configuration, [], [], { excludedChatIds: ['deepseek-flash'] }).modelId).toBe('qwen3.8-max');
    // If every chat model is excluded, fall back gracefully instead of returning null.
    expect(selectAccountKeyModels([model('deepseek-flash', ['chat'])], configuration, [], [], { excludedChatIds: ['deepseek-flash'] }).modelId).toBe('deepseek-flash');
    expect(orderedChatFallbackCandidates(catalog, { primaryId: 'deepseek-flash', limit: 2 }).map((entry) => entry.id)).toEqual(['qwen3.8-max', 'glm-5.3']);
  });

  it('orders purpose fallback candidates excluding the failing model and honoring limits', () => {
    const catalog = [
      model('qwen3-vl-plus', ['chat'], { input_modalities: ['text', 'image'] }),
      model('qwen-vl-ocr', ['chat'], { input_modalities: ['text', 'image'] }),
      model('vision-extra', ['chat'], { input_modalities: ['text', 'image'] }),
      model('PaddleOCR-VL-1.6', ['ocr_parse']),
      model('PaddleOCR-VL-1.8', ['ocr_parse']),
    ];
    expect(orderedPurposeFallbackCandidates(catalog, 'vision', { primaryId: 'qwen3-vl-plus', limit: 2 }).map((entry) => entry.id)).toEqual(['qwen-vl-ocr', 'vision-extra']);
    expect(orderedPurposeFallbackCandidates(catalog, 'ocr', { primaryId: 'PaddleOCR-VL-1.8', limit: 2 }).map((entry) => entry.id)).toEqual(['PaddleOCR-VL-1.6']);
  });
});
