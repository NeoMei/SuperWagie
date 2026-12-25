import { describe, expect, it } from 'vitest';
import { createKnowledgeModelBindings, knowledgeModelParameters } from './model-bindings.js';

function setup({ documents = {}, dimensions = 1024 } = {}) {
  const changes = [];
  let binding = { purpose: 'embedding', protocol: 'openai-compatible', baseUrl: 'https://embedding.example/v1', model: 'existing-embedding', apiKey: 'selected-key', parameters: { dimensions }, revision: 1 };
  const models = [{ id: 'emb-1', name: 'existing-embedding', type: 'Embedding', parameters: { base_url: 'https://embedding.example/v1', api_key: 'old-key', embedding_parameters: { dimension: 1024 }, extra: 'retained' } }];
  const client = {
    login: async () => ({ token: 'local-account' }),
    listModels: async () => models,
    listKnowledge: async () => ({ total: 0 }),
    getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Existing library', embedding_model_id: 'emb-1' }),
    updateModel: async (id, model) => { changes.push({ id, model }); Object.assign(models.find((item) => item.id === id), model); },
  };
  const runtime = createKnowledgeModelBindings({
    createClient: () => client,
    getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
    readDocuments: async () => documents,
    resolveModelBinding: async (purpose) => purpose === 'embedding' ? binding : null,
  });
  return { runtime, changes, setBinding: (value) => { binding = value; }, binding };
}

describe('knowledge model binding consumption', () => {
  it('materializes account OCR through an owner-bound loopback parser capability', async () => {
    const binding = { purpose: 'ocr', protocol: 'openai-compatible', providerId: 'llmrouter', model: 'ocr', connectionId: 'account', baseUrl: 'https://llmrouter.quukk.com/v1', apiKey: 'private-key', parameters: {} };
    let materialized = 0;
    const writes = [];
    const client = {
      login: async () => ({ token: 'session' }), listModels: async () => [],
      getKnowledgeBase: async () => ({ id: 'kb', name: 'Library' }),
      listParserEngines: async () => [{ Name: 'paddleocr_vl_cloud', Available: true }],
      getTenantParserConfig: async () => ({}), updateTenantParserConfig: async (value) => writes.push(value),
      updateKnowledgeBase: async () => {},
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client, getState: () => ({ email: 'local', password: 'private', knowledgeBaseId: 'kb' }), readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => purpose === 'ocr' ? binding : null,
      resolveAccountKeyOcr: async () => { materialized += 1; return { ...binding, protocol: 'paddleocr', baseUrl: 'http://127.0.0.1:43210/api/v2/ocr/jobs', apiKey: 'opaque-capability' }; },
    });
    await runtime.prepareModelBindingChange('ocr', binding);
    expect(materialized).toBe(0);
    await runtime.syncModelBindings();
    expect(writes).toEqual([{ paddleocr_vl_cloud_token: 'opaque-capability', paddleocr_vl_cloud_base_url: 'http://127.0.0.1:43210/api/v2/ocr/jobs', paddleocr_vl_cloud_model: 'ocr' }]);
    expect(JSON.stringify(writes)).not.toContain('private-key');
  });
  it('maps compatible rerank bindings to the generic engine adapter while retaining the existing model record', async () => {
    const binding = { purpose: 'rerank', providerId: 'llmrouter', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.example/v1/', model: 'qwen3-rerank', apiKey: 'fixture-key', parameters: {}, revision: 1 };
    expect(knowledgeModelParameters('rerank', binding)).toMatchObject({ provider: 'generic', base_url: 'https://llmrouter.example/v1' });
    const writes = [];
    const client = {
      login: async () => ({ token: 'local-session' }),
      listModels: async () => [{ id: 'rerank-existing', name: 'previous-model', type: 'Rerank', parameters: { provider: 'aliyun', extra: 'retained' } }],
      getKnowledgeBase: async () => ({ id: 'kb', name: 'Library' }),
      updateModel: async (id, model) => writes.push({ id, model }),
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose, { supportedProtocols }) => {
        if (purpose !== 'rerank') return null;
        expect(supportedProtocols).toContain('openai-compatible');
        return binding;
      },
    });
    await expect(runtime.prepareModelBindingChange('rerank', binding)).resolves.toBeUndefined();
    await runtime.syncModelBindings();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ id: 'rerank-existing', model: { name: binding.model, type: 'Rerank', source: 'remote', parameters: { provider: 'generic', extra: 'retained', base_url: 'https://llmrouter.example/v1', api_key: 'fixture-key' } } });
  });

  it('uses the Aliyun compatible protocol for the certified managed text embedding model', () => {
    const value = knowledgeModelParameters('embedding', { protocol: 'managed-media', providerId: 'unihub', model: 'text-embedding-v4', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'scoped-token', parameters: {} });
    expect(value.provider).toBe('aliyun');
  });
  it('rotates a selected key on the existing model record without changing index dimensions or IDs', async () => {
    const { runtime, changes } = setup({ documents: { a: { knowledgeId: 'document-1', state: 'ready' } } });
    await runtime.syncModelBindings();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ id: 'emb-1', model: { name: 'existing-embedding', parameters: { api_key: 'selected-key', base_url: 'https://embedding.example/v1', embedding_parameters: { dimension: 1024 }, extra: 'retained' } } });
    await runtime.syncModelBindings();
    expect(changes).toHaveLength(1);
  });

  it('applies native credential rotation even when the model configuration revision is unchanged', async () => {
    const { runtime, changes, binding, setBinding } = setup({ documents: { a: { knowledgeId: 'document-1', state: 'ready' } } });
    await runtime.syncModelBindings();
    setBinding({ ...binding, apiKey: 'native-rotated-key' });
    await runtime.syncModelBindings();
    expect(changes).toHaveLength(2);
    expect(changes[1].model.parameters.api_key).toBe('native-rotated-key');
  });

  it('preserves a newly attached vision model when OCR is applied in the same synchronization', async () => {
    let base = { id: 'kb-1', name: 'Library', vlm_config: { enabled: false, model_id: '' }, chunking_config: { parser_engine_rules: [] } };
    const client = {
      login: async () => ({ token: 'local-account' }),
      listModels: async () => [],
      getKnowledgeBase: async () => base,
      createModel: async (model) => ({ ...model, id: 'new-vision' }),
      getTenantParserConfig: async () => ({}),
      updateTenantParserConfig: async () => {},
      listParserEngines: async () => [{ Name: 'paddleocr_vl_cloud', Available: true }],
      updateKnowledgeBase: async (id, patch) => { base = { ...base, ...patch }; },
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => ['vision', 'ocr'].includes(purpose) ? { purpose, revision: 1, protocol: purpose === 'ocr' ? 'paddleocr' : 'openai-compatible', baseUrl: 'https://provider.example/v1', model: `${purpose}-model`, apiKey: 'fixture-key', parameters: {} } : null,
    });
    await runtime.syncModelBindings();
    expect(base.vlm_config).toEqual({ enabled: true, model_id: 'new-vision' });
    expect(base.config.chunking_config.parser_engine_rules[0].engine).toBe('paddleocr_vl_cloud');
  });

  it('wires wiki synthesis_model_id to the synced vision model when Wiki is enabled without one', async () => {
    let base = {
      id: 'kb-1',
      name: 'Library',
      vlm_config: { enabled: false, model_id: '' },
      chunking_config: { chunk_size: 512, parser_engine_rules: [{ file_types: ['docx'], engine: 'anydoc' }] },
      indexing_strategy: { vector_enabled: true, keyword_enabled: true, wiki_enabled: true, graph_enabled: false },
      wiki_config: { synthesis_model_id: '' },
    };
    const client = {
      login: async () => ({ token: 'local-account' }),
      listModels: async () => [],
      getKnowledgeBase: async () => base,
      createModel: async (model) => ({ ...model, id: 'new-vision' }),
      updateKnowledgeBase: async (_id, patch) => { base = { ...base, ...patch }; },
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => purpose === 'vision'
        ? { purpose, revision: 1, protocol: 'openai-compatible', baseUrl: 'https://provider.example/v1', model: 'vision-model', apiKey: 'fixture-key', parameters: {} }
        : null,
    });
    await runtime.syncModelBindings();
    expect(base.vlm_config).toEqual({ enabled: true, model_id: 'new-vision' });
    expect(base.config.wiki_config).toEqual({ synthesis_model_id: 'new-vision' });
    expect(base.config.chunking_config).toEqual({ chunk_size: 512, parser_engine_rules: [{ file_types: ['docx'], engine: 'anydoc' }] });
  });

  it('refuses replacing an indexed embedding model before saving or calling update', async () => {
    const { runtime, changes, binding } = setup({ documents: { a: { knowledgeId: 'document-1', state: 'ready' } } });
    await expect(runtime.prepareModelBindingChange('embedding', { ...binding, model: 'new-embedding' })).rejects.toMatchObject({ code: 'model_configuration_embedding_rebuild_required' });
    expect(changes).toHaveLength(0);
  });

  it('refuses an OCR binding before save when the provisioned backend has no registered parser adapter', async () => {
    let writes = 0;
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({ login: async () => ({ token: 'session' }), listModels: async () => [], getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library' }), listParserEngines: async () => [{ Name: 'anydoc', Available: true }], updateTenantParserConfig: async () => { writes += 1; } }),
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}), resolveModelBinding: async () => null,
    });
    await expect(runtime.prepareModelBindingChange('ocr', { protocol: 'paddleocr' })).rejects.toMatchObject({ code: 'model_configuration_ocr_unavailable' });
    expect(writes).toBe(0);
  });

  it('allows a registered OCR parser that awaits its token and allows unprovisioned setup without cloud calls', async () => {
    const client = { login: async () => ({ token: 'session' }), listModels: async () => [], getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library' }), listParserEngines: async () => [{ Name: 'paddleocr_vl_cloud', Available: false }] };
    const runtime = createKnowledgeModelBindings({ createClient: () => client, getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }), readDocuments: async () => ({}), resolveModelBinding: async () => null });
    await expect(runtime.prepareModelBindingChange('ocr', { protocol: 'paddleocr' })).resolves.toBeUndefined();
    const fresh = createKnowledgeModelBindings({ createClient: () => { throw new Error('must not query unprovisioned backend'); }, getState: () => ({}), readDocuments: async () => ({}), resolveModelBinding: async () => null });
    await expect(fresh.prepareModelBindingChange('ocr', { protocol: 'paddleocr' })).resolves.toBeUndefined();
    await expect(fresh.prepareModelBindingChange('vision', { protocol: 'openai-compatible' })).resolves.toBeUndefined();
    await expect(fresh.prepareModelBindingChange('vision', { protocol: 'anthropic' })).rejects.toMatchObject({ code: 'model_configuration_unsupported_protocol' });
  });

  it('refuses unsupported missing-embedding recovery instead of creating an orphan model', async () => {
    let creates = 0;
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({
        login: async () => ({ token: 'local-account' }), listModels: async () => [],
        getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library', embedding_model_id: 'missing-record' }),
        createModel: async () => { creates += 1; },
      }),
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => purpose === 'embedding' ? { purpose, protocol: 'openai-compatible', baseUrl: 'https://provider.example/v1', model: 'new-model', apiKey: 'fixture-key', parameters: {} } : null,
    });
    await expect(runtime.syncModelBindings()).rejects.toMatchObject({ code: 'model_configuration_knowledge_not_ready' });
    expect(creates).toBe(0);
  });

  it('refuses changing indexed embedding dimensions and rechecks at actual invocation', async () => {
    const { runtime, changes } = setup({ documents: { a: { knowledgeId: 'document-1', state: 'ready' } }, dimensions: 1536 });
    await expect(runtime.syncModelBindings()).rejects.toMatchObject({ code: 'model_configuration_embedding_rebuild_required' });
    expect(changes).toHaveLength(0);
  });

  it('does not infer a managed embedding space from an existing matching model row', async () => {
    const binding = { purpose: 'embedding', protocol: 'managed-media', providerId: 'unihub', model: 'text-embedding-v4', parameters: { dimensions: 1024 } };
    const model = { id: 'emb', name: binding.model, type: 'Embedding', parameters: { base_url: 'http://127.0.0.1:1234/v1', embedding_parameters: { dimension: 1024 } } };
    const client = { login: async () => ({ token: 'fixture' }), listModels: async () => [model], listKnowledge: async () => ({ total: 1 }), getKnowledgeBase: async () => ({ id: 'kb', name: 'Library', embedding_model_id: 'emb' }) };
    const runtime = createKnowledgeModelBindings({ createClient: () => client, getState: () => ({ email: 'local', password: 'local', knowledgeBaseId: 'kb' }), readDocuments: async () => ({}), resolveModelBinding: async () => binding, resolveManagedBinding: async () => ({ ...binding, baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'fixture' }) });
    await expect(runtime.prepareModelBindingChange('embedding', binding)).rejects.toMatchObject({ code: 'model_configuration_embedding_rebuild_required' });
  });

  it('uses an explicitly changed model and endpoint on an empty library and re-reads key rotation', async () => {
    const { runtime, changes, binding, setBinding } = setup();
    setBinding({ ...binding, baseUrl: 'https://new.example/v1', model: 'new-model' });
    await runtime.syncModelBindings();
    expect(changes[0]).toMatchObject({ id: 'emb-1', model: { name: 'new-model', parameters: { base_url: 'https://new.example/v1' } } });
    setBinding({ ...binding, revision: 2, baseUrl: 'https://new.example/v1', model: 'new-model', apiKey: 'rotated-key' });
    await runtime.syncModelBindings();
    expect(changes[1].model.parameters.api_key).toBe('rotated-key');
  });

  it('applies the saved PaddleOCR jobs endpoint, model and token to parser configuration without removing other parser rules', async () => {
    const updates = [];
    const parser = { anydoc_timeout: 90, paddleocr_vl_cloud_use_chart_recognition: true };
    const client = {
      login: async () => ({ token: 'local-account' }),
      listModels: async () => [],
      getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library', chunking_config: { chunk_size: 512, parser_engine_rules: [{ file_types: ['pdf', 'docx'], engine: 'anydoc' }] } }),
      getTenantParserConfig: async () => parser,
      updateTenantParserConfig: async (config) => updates.push(config),
      listParserEngines: async () => [{ Name: 'paddleocr_vl_cloud', Available: true }],
      updateKnowledgeBase: async (id, body) => updates.push({ id, body }),
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => purpose === 'ocr' ? { purpose, revision: 1, protocol: 'paddleocr', baseUrl: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs', model: 'PaddleOCR-VL-1.8', apiKey: 'selected-ocr-token', parameters: {} } : null,
    });
    await runtime.syncModelBindings();
    expect(updates[0]).toEqual({ ...parser, paddleocr_vl_cloud_token: 'selected-ocr-token', paddleocr_vl_cloud_base_url: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs', paddleocr_vl_cloud_model: 'PaddleOCR-VL-1.8' });
    expect(updates[1]).toMatchObject({ id: 'kb-1', body: { config: { chunking_config: { chunk_size: 512, parser_engine_rules: [{ file_types: ['pdf', 'jpg', 'jpeg', 'png', 'bmp', 'tiff'], engine: 'paddleocr_vl_cloud' }, { file_types: ['docx'], engine: 'anydoc' }] } } } });
  });

  it('projects actual legacy model metadata without exposing keys or URL credentials', async () => {
    const client = {
      login: async () => ({ token: 'local-account' }),
      listModels: async () => [{ id: 'legacy-embedding-id', name: 'legacy-embedding', type: 'Embedding', parameters: { base_url: 'https://username:password@provider.example/v1?api_key=private-url-key#secret', api_key: 'private-model-key', embedding_parameters: { dimension: 1024 } } }],
      getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Existing library', embedding_model_id: 'legacy-embedding-id' }),
      getTenantParserConfig: async () => ({ paddleocr_vl_cloud_token: 'private-parser-key', paddleocr_vl_cloud_model: 'PaddleOCR-VL-1.8' }),
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'private-account-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async () => null,
    });
    const configuration = await runtime.readModelConfiguration();
    expect(configuration).toMatchObject({ status: 'available', models: [{ purpose: 'embedding', modelId: 'legacy-embedding-id', model: 'legacy-embedding', baseUrl: 'https://provider.example/v1', dimensions: 1024, hasKey: true }, { purpose: 'ocr', model: 'PaddleOCR-VL-1.8', hasKey: true }] });
    const publicText = JSON.stringify(configuration);
    for (const secret of ['username', 'password', 'private-url-key', 'private-model-key', 'private-parser-key', 'private-account-password', 'local-account']) expect(publicText).not.toContain(secret);
  });

  it('reports an unavailable projection after a backend failure instead of a valid empty configuration', async () => {
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({ login: async () => { throw new Error('unavailable'); } }),
      getState: () => ({ email: 'local@example.invalid', password: 'local-password', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}), resolveModelBinding: async () => null,
    });
    expect(await runtime.readModelConfiguration()).toEqual({ status: 'unavailable', reason: 'backend_not_ready' });
  });

  it('does not touch existing models when no binding was selected', async () => {
    const { runtime, changes, setBinding } = setup();
    setBinding(null);
    await runtime.syncModelBindings();
    expect(changes).toHaveLength(0);
  });

  it('injects only a matching loopback managed capability and refuses it without an active scope', async () => {
    const selected = { purpose: 'vision', protocol: 'managed-media', model: 'vision-model', parameters: {} };
    const writes = [];
    let scoped = { ...selected, baseUrl: 'http://127.0.0.1:43210/v1', apiKey: 'scoped-token' };
    const client = {
      login: async () => ({ token: 'session' }), listModels: async () => [],
      getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library' }),
      createModel: async (model) => { writes.push(model); return { ...model, id: 'vision-id' }; },
      updateKnowledgeBase: async () => {},
    };
    const options = { createClient: () => client, getState: () => ({ email: 'local', password: 'private', knowledgeBaseId: 'kb-1' }), readDocuments: async () => ({}), resolveModelBinding: async (purpose) => purpose === 'vision' ? selected : null };
    const unavailable = createKnowledgeModelBindings(options);
    await expect(unavailable.syncModelBindings()).rejects.toMatchObject({ code: 'model_configuration_managed_unavailable' });
    const runtime = createKnowledgeModelBindings({ ...options, resolveManagedBinding: async () => scoped });
    await runtime.syncModelBindings();
    expect(writes[0]).toMatchObject({ name: selected.model, parameters: { provider: 'openai', base_url: scoped.baseUrl, api_key: scoped.apiKey } });
    runtime.reset();
    scoped = { ...scoped, baseUrl: 'http://127.0.0.1:43210/admin' };
    await expect(runtime.syncModelBindings()).rejects.toMatchObject({ code: 'model_configuration_managed_unavailable' });
    expect(writes).toHaveLength(1);
  });
});

describe('account text-embedding-v4 batch compatibility', () => {
  it('pins the native supplier ceiling while retaining stricter bounds and unrelated spec fields', () => {
    const binding = { providerId: 'llmrouter', protocol: 'openai-compatible', model: 'text-embedding-v4', baseUrl: 'https://llmrouter.quukk.com/v1', apiKey: 'key', parameters: { dimensions: 1024 } };
    expect(knowledgeModelParameters('embedding', binding).spec).toEqual({ compat: { max_batch_size: 1 } });
    const previous = { spec: { api: 'openai-embeddings', compat: { max_batch_size: 1, send_encoding_format: false } } };
    expect(knowledgeModelParameters('embedding', binding, previous).spec).toEqual(previous.spec);
    expect(knowledgeModelParameters('embedding', binding, { spec: { compat: { max_batch_size: 2048 } } }).spec.compat.max_batch_size).toBe(1);
    expect(knowledgeModelParameters('embedding', { ...binding, providerId: 'custom' }).spec).toBeUndefined();
    expect(knowledgeModelParameters('embedding', { ...binding, model: 'other' }).spec).toBeUndefined();
  });

  it('uses generic provider with thinking_control none for account-gateway vision models and repairs legacy off values', () => {
    const binding = {
      providerId: 'superwagie',
      protocol: 'openai-compatible',
      model: 'qwen3-vl-plus',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      apiKey: 'key',
      parameters: {},
    };
    expect(knowledgeModelParameters('vision', binding, {
      provider: 'openai',
      extra_config: { thinking_control: 'off', custom: 'kept' },
    })).toMatchObject({
      provider: 'generic',
      supports_vision: true,
      extra_config: { thinking_control: 'none', custom: 'kept' },
    });
    expect(knowledgeModelParameters('vision', { ...binding, providerId: 'custom' }, {
      extra_config: { thinking_control: 'off' },
    })).toMatchObject({
      provider: 'openai',
      extra_config: { thinking_control: 'none' },
    });
    expect(knowledgeModelParameters('vision', {
      ...binding,
      providerId: 'aliyun',
      protocol: 'aliyun',
      model: 'deepseek-v4.1-flash',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    }, {
      extra_config: { thinking_control: 'none', custom: 'kept' },
    })).toMatchObject({
      provider: 'aliyun',
      supports_vision: true,
      extra_config: { thinking_control: 'enable_thinking', custom: 'kept' },
    });
  });

  it('sets supports_dimension_override when embedding dimensions are configured and reads redacted credential status', async () => {
    const binding = { providerId: 'custom', protocol: 'openai-compatible', model: 'text-embedding-v4', baseUrl: 'https://provider.example/v1', apiKey: 'key', parameters: { dimensions: 512 } };
    expect(knowledgeModelParameters('embedding', binding).embedding_parameters).toEqual({
      dimension: 512,
      supports_dimension_override: true,
    });
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({
        login: async () => ({ token: 'session' }),
        listModels: async () => [{
          id: 'e1', name: 'text-embedding-v4', type: 'Embedding',
          parameters: { base_url: 'https://provider.example/v1', embedding_parameters: { dimension: 512 } },
          credentials: { api_key: { configured: true } },
        }],
        getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library', embedding_model_id: 'e1' }),
        getTenantParserConfig: async () => ({}),
      }),
      getState: () => ({ email: 'local@example.invalid', password: 'pw', knowledgeBaseId: 'kb-1' }),
      readDocuments: async () => ({}),
      resolveModelBinding: async () => null,
    });
    const config = await runtime.readModelConfiguration();
    expect(config.models[0]).toMatchObject({ purpose: 'embedding', hasKey: true, dimensions: 512 });
  });

  it('seamlessly migrates indexed DashScope text-embedding-v4 (1024) to the UniHub account gateway without requiring rebuild', async () => {
    const updates = [];
    const models = [{
      id: 'emb-dashscope',
      name: 'text-embedding-v4',
      type: 'Embedding',
      parameters: {
        base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        api_key: 'sk-old-dashscope',
        embedding_parameters: { dimension: 1024 },
      },
    }];
    const binding = {
      purpose: 'embedding',
      providerId: 'superwagie',
      protocol: 'openai-compatible',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      model: 'text-embedding-v4',
      apiKey: 'uh_live_unified_key',
      parameters: { dimensions: 1024 },
      revision: 2,
    };
    const client = {
      login: async () => ({ token: 'session' }),
      listModels: async () => models,
      listKnowledge: async () => ({ total: 5 }),
      getKnowledgeBase: async () => ({ id: 'kb-1', name: 'Library', embedding_model_id: 'emb-dashscope' }),
      updateModel: async (id, model) => { updates.push({ id, model }); Object.assign(models[0], model); },
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => client,
      getState: () => ({ email: 'local@example.invalid', password: 'pw', knowledgeBaseId: 'kb-1', backendReady: true }),
      readDocuments: async () => ({ doc1: { knowledgeId: 'k1', state: 'ready' } }),
      resolveModelBinding: async (purpose) => (purpose === 'embedding' ? binding : null),
    });

    await expect(runtime.prepareModelBindingChange('embedding', binding)).resolves.toBeUndefined();
    await runtime.syncModelBindings();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      id: 'emb-dashscope',
      model: {
        name: 'text-embedding-v4',
        parameters: {
          base_url: 'https://llmrouter.quukk.com/v1',
          api_key: 'uh_live_unified_key',
          embedding_parameters: { dimension: 1024, supports_dimension_override: true },
          spec: { compat: { max_batch_size: 1 } },
        },
      },
    });
    // A different model or dimension still refuses replacement on an indexed library.
    await expect(runtime.prepareModelBindingChange('embedding', { ...binding, model: 'other-embedding' }))
      .rejects.toMatchObject({ code: 'model_configuration_embedding_rebuild_required' });
    await expect(runtime.prepareModelBindingChange('embedding', { ...binding, parameters: { dimensions: 512 } }))
      .rejects.toMatchObject({ code: 'model_configuration_embedding_rebuild_required' });
  });

  it('defers embedding inspection when backend is stopped, syncs other purposes when OCR owner is unavailable, and updates wiki/rerank models', async () => {
    const modelUpdates = [];
    const kbUpdates = [];
    const models = [
      { id: 'emb-1', name: 'text-embedding-v4', type: 'Embedding', parameters: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', api_key: 'old', embedding_parameters: { dimension: 1024 } } },
      { id: 'rerank-old', name: 'qwen3-rerank', type: 'Rerank', is_default: false, parameters: { base_url: 'https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank', api_key: 'old' } },
      { id: 'rerank-default', name: 'gte-rerank-v2', type: 'Rerank', is_default: true, parameters: { base_url: 'https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank', api_key: 'old' } },
      { id: 'vlm-old', name: 'deepseek-v4.1-flash', type: 'VLLM', parameters: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', api_key: 'old' } },
      { id: 'qa-imported', name: 'deepseek-flash', type: 'KnowledgeQA', parameters: { base_url: 'https://api.deepseek.com/v1', api_key: 'old-ds' } },
    ];
    let base = {
      id: 'kb-1',
      name: 'Library',
      embedding_model_id: 'emb-1',
      vlm_config: { enabled: true, model_id: 'vlm-old' },
      indexing_strategy: { vector_enabled: true, keyword_enabled: true, wiki_enabled: true, graph_enabled: false },
      wiki_config: { synthesis_model_id: 'qa-imported' },
      image_processing_config: { model_id: 'qa-imported' },
    };
    const bindings = {
      embedding: { purpose: 'embedding', providerId: 'superwagie', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1', model: 'text-embedding-v4', apiKey: 'uh-key', parameters: { dimensions: 1024 }, revision: 1 },
      rerank: { purpose: 'rerank', providerId: 'superwagie', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1', model: 'gte-rerank-v2', apiKey: 'uh-key', parameters: {}, revision: 1 },
      vision: { purpose: 'vision', providerId: 'superwagie', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1', model: 'qwen3-vl-plus', apiKey: 'uh-key', parameters: {}, revision: 1 },
      ocr: { purpose: 'ocr', providerId: 'superwagie', protocol: 'openai-compatible', connectionId: 'superwagie', baseUrl: 'https://llmrouter.quukk.com/v1', model: 'PaddleOCR-VL-1.8', apiKey: 'uh-key', parameters: {}, revision: 1 },
    };
    let backendReady = false;
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({
        login: async () => ({ token: 'session' }),
        listModels: async () => models,
        listKnowledge: async () => ({ total: 1 }),
        getKnowledgeBase: async () => base,
        updateModel: async (id, model) => { modelUpdates.push({ id, model }); Object.assign(models.find((m) => m.id === id), model); },
        updateKnowledgeBase: async (_id, patch) => { kbUpdates.push(patch); base = { ...base, ...patch }; },
      }),
      getState: () => ({ email: 'local@example.invalid', password: 'pw', knowledgeBaseId: 'kb-1', backendReady }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => bindings[purpose] ?? null,
      resolveAccountKeyOcr: async () => { throw Object.assign(new Error('owner unavailable'), { code: 'account_key_consumer_owner_unavailable' }); },
    });

    // Stopped backend must not block saving the UniHub embedding binding.
    await expect(runtime.prepareModelBindingChange('embedding', bindings.embedding)).resolves.toBeUndefined();

    // When backend is running but OCR owner is not restored yet, embedding/rerank/vision STILL sync,
    // and the deferred OCR error is still raised so OCR retries after session restore.
    backendReady = true;
    await expect(runtime.syncModelBindings()).rejects.toMatchObject({ code: 'account_key_consumer_owner_unavailable' });
    expect(modelUpdates.map((u) => u.id)).toEqual(['emb-1', 'rerank-default', 'rerank-old', 'vlm-old']);
    for (const u of modelUpdates) {
      expect(u.model.parameters.base_url).toBe('https://llmrouter.quukk.com/v1');
      expect(u.model.parameters.api_key).toBe('uh-key');
    }
    expect(kbUpdates).toHaveLength(1);
    expect(kbUpdates[0].config.wiki_config).toEqual({ synthesis_model_id: 'vlm-old' });
    expect(kbUpdates[0].config.image_processing_config).toEqual({ model_id: 'vlm-old' });
  });

  it('syncs duplicate VLLM rows to the account gateway config and generic/none thinking_control', async () => {
    const modelUpdates = [];
    const models = [
      { id: 'emb-1', name: 'text-embedding-v4', type: 'Embedding', parameters: { base_url: 'https://llmrouter.quukk.com/v1', api_key: 'uh-key', embedding_parameters: { dimension: 1024 } } },
      { id: 'vlm-stale', name: 'qwen3-vl-plus', type: 'VLLM', parameters: { base_url: 'https://llmrouter.quukk.com/v1', api_key: 'old-key', provider: 'openai', extra_config: { thinking_control: 'off' } } },
      { id: 'vlm-active', name: 'qwen3-vl-plus', type: 'VLLM', parameters: { base_url: 'https://llmrouter.quukk.com/v1', api_key: 'old-key', provider: 'generic', extra_config: { thinking_control: 'none' } } },
    ];
    const base = {
      id: 'kb-1',
      name: 'Library',
      embedding_model_id: 'emb-1',
      vlm_config: { enabled: true, model_id: 'vlm-active' },
      indexing_strategy: { vector_enabled: true, keyword_enabled: true, wiki_enabled: true, graph_enabled: false },
      wiki_config: { synthesis_model_id: 'vlm-active' },
    };
    const runtime = createKnowledgeModelBindings({
      createClient: () => ({
        login: async () => ({ token: 'session' }),
        listModels: async () => models,
        listKnowledge: async () => ({ total: 0 }),
        getKnowledgeBase: async () => base,
        updateModel: async (id, model) => { modelUpdates.push({ id, model }); },
        updateKnowledgeBase: async () => {},
      }),
      getState: () => ({ email: 'local@example.invalid', password: 'pw', knowledgeBaseId: 'kb-1', backendReady: true }),
      readDocuments: async () => ({}),
      resolveModelBinding: async (purpose) => purpose === 'vision'
        ? { purpose: 'vision', providerId: 'superwagie', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1', model: 'qwen3-vl-plus', apiKey: 'uh-new', parameters: {}, revision: 2 }
        : null,
    });

    await runtime.syncModelBindings();
    expect(modelUpdates.map((u) => u.id)).toEqual(['vlm-active', 'vlm-stale']);
    for (const u of modelUpdates) {
      expect(u.model.parameters.provider).toBe('generic');
      expect(u.model.parameters.api_key).toBe('uh-new');
      expect(u.model.parameters.extra_config).toEqual({ thinking_control: 'none' });
    }
  });
});
