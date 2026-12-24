import { z } from 'zod';
import { createHash } from 'node:crypto';

import { ProvisionError } from './provision.js';
import { managedEmbeddingCatalogEntry } from '../knowledge-library/managed-embedding-catalog.js';

const PURPOSES = ['embedding', 'rerank', 'vision', 'ocr'];
const OCR_TYPES = ['pdf', 'jpg', 'jpeg', 'png', 'bmp', 'tiff'];
const parserRuleSchema = z.looseObject({ file_types: z.array(z.string()), engine: z.string() });
const chunkingSchema = z.looseObject({ parser_engine_rules: z.array(parserRuleSchema).optional() });
const TYPES = { embedding: 'Embedding', rerank: 'Rerank', vision: 'VLLM' };
const modelSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  credentials: z.looseObject({
    api_key: z.looseObject({ configured: z.boolean().optional() }).optional(),
  }).optional(),
  parameters: z.looseObject({
    base_url: z.string().optional(),
    embedding_parameters: z.looseObject({ dimension: z.number().optional() }).optional(),
  }).optional(),
});
const wikiConfigSchema = z.looseObject({ synthesis_model_id: z.string().optional() });
const imageProcessingConfigSchema = z.looseObject({ model_id: z.string().optional() });
const indexingStrategySchema = z.looseObject({
  vector_enabled: z.boolean().optional(),
  keyword_enabled: z.boolean().optional(),
  wiki_enabled: z.boolean().optional(),
  graph_enabled: z.boolean().optional(),
});
const baseSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  embedding_model_id: z.string().optional(),
  vlm_config: z.looseObject({ enabled: z.boolean().optional(), model_id: z.string().optional() }).optional(),
  wiki_config: wikiConfigSchema.nullable().optional(),
  image_processing_config: imageProcessingConfigSchema.nullable().optional(),
  indexing_strategy: indexingStrategySchema.optional(),
  chunking_config: chunkingSchema.optional(),
  config: z.looseObject({
    chunking_config: chunkingSchema.optional(),
    wiki_config: wikiConfigSchema.nullable().optional(),
    image_processing_config: imageProcessingConfigSchema.nullable().optional(),
    indexing_strategy: indexingStrategySchema.optional(),
  }).optional(),
});
const isAccountGatewayBinding = (binding) =>
  (binding?.providerId === 'superwagie' || binding?.providerId === 'llmrouter')
  && binding?.protocol === 'openai-compatible';

export const knowledgeBindingProtocols = (purpose, managed = false, accountKeyOcr = false) => {
  const protocols = purpose === 'ocr' ? ['paddleocr'] : purpose === 'rerank'
    ? ['aliyun', 'openai-compatible']
    : ['openai-compatible', 'aliyun'];
  if (purpose === 'ocr' && accountKeyOcr) protocols.push('openai-compatible');
  return managed ? [...protocols, 'managed-media'] : protocols;
};

export function knowledgeParserConfiguration(binding, existing = {}) {
  return {
    ...existing,
    paddleocr_vl_cloud_token: binding.apiKey,
    paddleocr_vl_cloud_base_url: binding.baseUrl,
    paddleocr_vl_cloud_model: binding.model,
  };
}

export function knowledgeModelParameters(purpose, binding, existing = {}) {
  let baseUrl = binding.baseUrl.replace(/\/+$/, '');
  if (binding.protocol === 'aliyun') {
    const url = new URL(baseUrl);
    if (purpose === 'rerank') url.pathname = '/api/v1/services/rerank/text-rerank/text-rerank';
    else if (!url.pathname || url.pathname === '/') url.pathname = '/compatible-mode/v1';
    baseUrl = url.href.replace(/\/+$/, '');
  }
  const parameters = { ...existing, base_url: baseUrl, api_key: binding.apiKey };
  if (purpose === 'embedding' && binding.protocol === 'managed-media' && !managedEmbeddingCatalogEntry({ ...binding, purpose })) throw new ProvisionError('model_configuration_managed_unavailable', 'Managed embedding space is not certified');
  const isAccountGateway = (binding.providerId === 'superwagie' || binding.providerId === 'llmrouter') && binding.protocol === 'openai-compatible';
  parameters.provider = binding.protocol === 'aliyun' || binding.protocol === 'managed-media' && (purpose === 'rerank' || purpose === 'embedding') ? 'aliyun' : 'openai';
  if (purpose === 'rerank' && binding.protocol === 'openai-compatible') parameters.provider = 'generic';
  if (purpose === 'vision') {
    parameters.supports_vision = true;
    const parsedExtra = z.looseObject({}).safeParse(existing?.extra_config);
    const existingExtra = parsedExtra.success ? parsedExtra.data : null;
    if (isAccountGateway) {
      // The account gateway rejects OpenAI first-party fields (`store`,
      // `prompt_cache_key`) and vLLM `chat_template_kwargs` with
      // `unbounded_billable_request`. `generic` + `thinking_control: 'none'`
      // emits only standard Chat Completions fields accepted by the gateway.
      parameters.provider = 'generic';
      parameters.extra_config = { ...(existingExtra ?? {}), thinking_control: 'none' };
    } else if (binding.protocol === 'aliyun') {
      // DashScope reasoning-capable models (e.g. deepseek-v4.1-flash) default
      // to thinking=on unless `enable_thinking: false` is sent. Never inherit
      // a stale `thinking_control: 'none'` from an earlier account-gateway
      // binding, which would suppress `enable_thinking: false` and exhaust
      // completion tokens on reasoning traces during Wiki synthesis.
      parameters.extra_config = { ...(existingExtra ?? {}), thinking_control: 'enable_thinking' };
    } else if (existingExtra?.thinking_control === 'off') {
      // WeKnora maps unknown legacy `thinking_control` values (like `'off'`)
      // to `chat_template_kwargs`; `'none'` is the canonical no-thinking value.
      parameters.extra_config = { ...existingExtra, thinking_control: 'none' };
    }
  }
  if (purpose === 'embedding' && binding.parameters.dimensions !== undefined) {
    parameters.embedding_parameters = {
      ...existing.embedding_parameters,
      dimension: binding.parameters.dimensions,
      supports_dimension_override: true,
    };
  }
  if (purpose === 'embedding' && isAccountGateway && binding.model === 'text-embedding-v4') {
    const bound = existing.spec?.compat?.max_batch_size;
    // The account gateway rejects an input array with more than one text for
    // this embedding model. Serial requests keep long cards indexable while
    // the caller's batching still preserves the input order.
    const maxBatchSize = Number.isInteger(bound) && bound > 0 ? Math.min(bound, 1) : 1;
    parameters.spec = { ...existing.spec, compat: { ...existing.spec?.compat, max_batch_size: maxBatchSize } };
  }
  return parameters;
}

/** Updates only explicitly selected models, retaining the KB and every index record. */
export function createKnowledgeModelBindings({ createClient, getState, readDocuments, resolveModelBinding, resolveManagedBinding, resolveAccountKeyOcr }) {
  let appliedIdentity = null;
  let synchronizePromise = null;
  let resetGeneration = 0;

  const materialize = async (binding) => {
    if (binding?.purpose === 'ocr' && binding.protocol === 'openai-compatible') {
      if (!resolveAccountKeyOcr) throw new ProvisionError('model_configuration_unsupported_protocol', 'The account OCR adapter is unavailable');
      const scoped = await resolveAccountKeyOcr(binding);
      let endpoint;
      try { endpoint = new URL(scoped?.baseUrl); } catch { throw new ProvisionError('model_configuration_unsupported_protocol', 'The account OCR scope is invalid'); }
      if (scoped?.purpose !== 'ocr' || scoped.model !== binding.model || scoped.connectionId !== binding.connectionId || scoped.protocol !== 'paddleocr' || !z.string().min(1).safeParse(scoped.apiKey).success
        || scoped.apiKey === binding.apiKey || endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port || endpoint.pathname !== '/api/v2/ocr/jobs' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new ProvisionError('model_configuration_unsupported_protocol', 'The account OCR scope is invalid');
      }
      return scoped;
    }
    if (!binding || binding.protocol !== 'managed-media') return binding;
    if (!resolveManagedBinding) throw new ProvisionError('model_configuration_managed_unavailable', 'Managed knowledge scope is not active');
    const scoped = await resolveManagedBinding(binding);
    let endpoint;
    try { endpoint = new URL(scoped?.baseUrl); } catch { throw new ProvisionError('model_configuration_managed_unavailable', 'Managed knowledge scope is invalid'); }
    const expectedPath = binding.purpose === 'ocr' ? '/api/v2/ocr/jobs' : binding.purpose === 'rerank' ? '/api/v1/services/rerank/text-rerank/text-rerank' : '/v1';
    if (scoped?.purpose !== binding.purpose || scoped.model !== binding.model || scoped.protocol !== 'managed-media' || !z.string().min(1).safeParse(scoped.apiKey).success || endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port || endpoint.pathname !== expectedPath || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new ProvisionError('model_configuration_managed_unavailable', 'Managed knowledge scope is invalid');
    }
    return { ...binding, baseUrl: scoped.baseUrl, apiKey: scoped.apiKey };
  };

  const inspect = async () => {
    const state = getState();
    if (!state.email || !state.password || !state.knowledgeBaseId) {
      throw new ProvisionError('model_configuration_knowledge_not_ready', 'Provision the knowledge backend before applying its model configuration');
    }
    try {
      const session = await createClient().login(state.email, state.password);
      const client = createClient({ sessionToken: session.token });
      const models = z.array(modelSchema).parse(await client.listModels());
      const base = baseSchema.parse(await client.getKnowledgeBase(state.knowledgeBaseId));
      return { client, models, base };
    } catch (cause) {
      throw new ProvisionError('model_configuration_knowledge_not_ready', 'Start the knowledge backend before changing its model configuration', { cause });
    }
  };

  const currentModel = ({ models, base }, purpose) => {
    const id = purpose === 'embedding' ? base.embedding_model_id : purpose === 'vision' ? base.vlm_config?.model_id : null;
    if (purpose === 'embedding') return models.find((model) => model.id === id) ?? null;
    if (purpose === 'rerank') {
      return models.find((model) => model.type === TYPES.rerank && model.is_default === true)
        ?? models.find((model) => model.type === TYPES.rerank)
        ?? null;
    }
    return (id ? models.find((model) => model.id === id) : null) ?? models.find((model) => model.type === TYPES[purpose]) ?? null;
  };

  const isCompatibleAccountGatewayEmbeddingMigration = (binding, existing, nextBaseUrl) => {
    if (!isAccountGatewayBinding(binding)) return false;
    if (binding.model !== 'text-embedding-v4' || existing.name !== 'text-embedding-v4') return false;
    const dimensions = binding.parameters.dimensions;
    const previousDimensions = existing.parameters?.embedding_parameters?.dimension;
    if (dimensions !== undefined && previousDimensions !== undefined && dimensions !== previousDimensions) return false;
    if (dimensions !== undefined && dimensions !== 1024) return false;
    if (previousDimensions !== undefined && previousDimensions !== 1024) return false;
    const previousBaseUrl = existing.parameters?.base_url?.replace(/\/+$/, '') || '';
    if (previousBaseUrl === nextBaseUrl) return true;
    let previousHost = '';
    try { previousHost = new URL(previousBaseUrl).hostname.toLowerCase().replace(/\.$/, ''); } catch {}
    return previousHost === 'dashscope.aliyuncs.com' || previousHost === 'llmrouter.quukk.com';
  };

  const validateEmbedding = async (binding, context) => {
    const existing = currentModel(context, 'embedding');
    if (!existing) throw new ProvisionError('model_configuration_knowledge_not_ready', 'The knowledge base has no active embedding model; repair it before applying model configuration');
    const documents = Object.values(await readDocuments());
    const remote = await context.client.listKnowledge({ knowledgeBaseId: context.base.id, pageSize: 1 });
    const indexed = remote.total > 0 || documents.some((document) => document.knowledgeId && document.state !== 'missing');
    if (!indexed) return;
    // The existing model row has no certified, durable embedding-space
    // identity. A matching name, endpoint or width cannot establish one.
    if (binding.protocol === 'managed-media') throw new ProvisionError('model_configuration_embedding_rebuild_required', 'The existing index has no verified managed embedding space');
    const dimensions = binding.parameters.dimensions;
    const previousDimensions = existing.parameters?.embedding_parameters?.dimension;
    const baseUrl = knowledgeModelParameters('embedding', binding).base_url;
    if (isCompatibleAccountGatewayEmbeddingMigration(binding, existing, baseUrl)) return;
    if (existing.name !== binding.model || existing.parameters?.base_url?.replace(/\/+$/, '') !== baseUrl || (dimensions !== undefined && dimensions !== previousDimensions)) {
      throw new ProvisionError('model_configuration_embedding_rebuild_required', 'This knowledge library already has an index. Keep its embedding model, endpoint and dimensions, or rebuild the library explicitly before replacing them');
    }
  };

  const prepareModelBindingChange = async (purpose, next) => {
    if (!PURPOSES.includes(purpose) || !next) return;
    if (!knowledgeBindingProtocols(purpose, Boolean(resolveManagedBinding), Boolean(resolveAccountKeyOcr)).includes(next.protocol) || purpose === 'ocr' && next.protocol === 'openai-compatible' && next.providerId !== 'superwagie' && next.providerId !== 'llmrouter') {
      throw new ProvisionError('model_configuration_unsupported_protocol', 'This knowledge consumer does not support the selected model protocol');
    }
    const state = getState();
    if (!state.knowledgeBaseId) return;
    if (purpose === 'embedding') {
      if (state.backendReady === false) return;
      await validateEmbedding(await materialize(next), await inspect());
    }
    if (purpose === 'ocr') {
      if (state.backendReady === false) return;
      const context = await inspect();
      let engines;
      try { engines = await context.client.listParserEngines(); }
      catch (cause) { throw new ProvisionError('model_configuration_knowledge_not_ready', 'The backend parser capabilities could not be read', { cause }); }
      // Available can be false until the token is configured. Registration
      // proves that this binary includes the adapter without a cloud call.
      if (!Array.isArray(engines) || !engines.some((engine) => engine.Name === 'paddleocr_vl_cloud')) {
        throw new ProvisionError('model_configuration_ocr_unavailable', 'This knowledge backend does not include the PaddleOCR parser');
      }
    }
  };

  const synchronize = async () => {
    const generation = resetGeneration;
    let deferredOcrError = null;
    const bindings = await Promise.all(PURPOSES.map(async (purpose) => {
      try {
        return await materialize(await resolveModelBinding(purpose, { supportedProtocols: knowledgeBindingProtocols(purpose, Boolean(resolveManagedBinding), Boolean(resolveAccountKeyOcr)) }));
      } catch (error) {
        if (purpose === 'ocr' && error?.code === 'account_key_consumer_owner_unavailable') {
          deferredOcrError = error;
          return null;
        }
        throw error;
      }
    }));
    const selected = bindings.filter(Boolean);
    if (selected.length === 0) {
      if (deferredOcrError) throw deferredOcrError;
      return;
    }
    const identity = createHash('sha256').update(JSON.stringify(selected.map(({ purpose, providerId, protocol, baseUrl, model, apiKey, parameters }) => ({ purpose, providerId, protocol, baseUrl, model, apiKey, parameters })))).digest('hex');
    if (!deferredOcrError && identity === appliedIdentity) return;
    const context = await inspect();
    for (let index = 0; index < PURPOSES.length; index += 1) {
      const purpose = PURPOSES[index];
      const binding = bindings[index];
      if (!binding) continue;
      if (purpose === 'ocr') {
        const parser = await context.client.getTenantParserConfig();
        await context.client.updateTenantParserConfig(knowledgeParserConfiguration(binding, parser));
        const engines = await context.client.listParserEngines();
        if (!engines.some((engine) => engine.Name === 'paddleocr_vl_cloud' && engine.Available)) {
          throw new ProvisionError('model_configuration_ocr_unavailable', 'This knowledge backend does not include the PaddleOCR parser');
        }
        const chunking = context.base.config?.chunking_config ?? context.base.chunking_config ?? {};
        const rules = (chunking.parser_engine_rules ?? []).map((rule) => ({
          ...rule, file_types: rule.file_types.filter((type) => !OCR_TYPES.includes(type.toLowerCase())),
        })).filter((rule) => rule.file_types.length > 0);
        const config = { ...context.base.config, chunking_config: { ...chunking, parser_engine_rules: [{ file_types: OCR_TYPES, engine: 'paddleocr_vl_cloud' }, ...rules] } };
        const patch = { name: context.base.name, config };
        if (context.base.description !== undefined) patch.description = context.base.description;
        await context.client.updateKnowledgeBase(context.base.id, patch);
        context.base.config = config;
        continue;
      }
      if (purpose === 'embedding') await validateEmbedding(binding, context);
      const existing = currentModel(context, purpose);
      const model = {
        name: binding.model,
        display_name: binding.model,
        type: TYPES[purpose],
        source: 'remote',
        description: 'SuperWagie model configuration',
        parameters: knowledgeModelParameters(purpose, binding, existing?.parameters),
      };
      let modelId = existing?.id;
      if (existing) {
        await context.client.updateModel(existing.id, model);
        if ((purpose === 'rerank' || purpose === 'vision') && isAccountGatewayBinding(binding)) {
          for (const extra of context.models) {
            if (extra.type !== TYPES[purpose] || extra.id === existing.id) continue;
            await context.client.updateModel(extra.id, {
              ...model,
              parameters: knowledgeModelParameters(purpose, binding, extra.parameters),
            });
          }
        }
      } else {
        const created = modelSchema.parse(await context.client.createModel(model));
        context.models.push(created);
        modelId = created.id;
      }
      if (purpose === 'vision') {
        const previousVlmId = context.base.vlm_config?.model_id;
        const needsVlmUpdate = !context.base.vlm_config?.enabled || previousVlmId !== modelId;
        const currentWikiConfig = context.base.config?.wiki_config ?? context.base.wiki_config ?? null;
        const currentImageProcessing = context.base.config?.image_processing_config ?? context.base.image_processing_config ?? null;
        const currentStrategy = context.base.config?.indexing_strategy ?? context.base.indexing_strategy ?? null;
        const currentSynthesisId = currentWikiConfig?.synthesis_model_id || '';
        const synthesisExists = Boolean(currentSynthesisId && context.models.some((entry) => entry.id === currentSynthesisId));
        const needsWikiSynthesisUpdate = currentStrategy?.wiki_enabled === true
          && currentSynthesisId !== modelId
          && (isAccountGatewayBinding(binding) || !currentSynthesisId || !synthesisExists || currentSynthesisId === previousVlmId);
        const needsImageProcessingUpdate = Boolean(currentImageProcessing && currentImageProcessing.model_id !== modelId);
        if (needsVlmUpdate || needsWikiSynthesisUpdate || needsImageProcessingUpdate) {
          const patch = { name: context.base.name };
          if (context.base.description !== undefined) patch.description = context.base.description;
          if (needsVlmUpdate) {
            const vlmConfig = { ...context.base.vlm_config, enabled: true, model_id: modelId };
            patch.vlm_config = vlmConfig;
            context.base.vlm_config = vlmConfig;
          }
          if (needsWikiSynthesisUpdate || needsImageProcessingUpdate) {
            const chunking = context.base.config?.chunking_config ?? context.base.chunking_config ?? {};
            const nextConfig = { ...context.base.config, chunking_config: chunking };
            if (needsWikiSynthesisUpdate) {
              const wikiConfig = { ...(currentWikiConfig ?? {}), synthesis_model_id: modelId };
              nextConfig.wiki_config = wikiConfig;
              context.base.wiki_config = wikiConfig;
            }
            if (needsImageProcessingUpdate) {
              const imageProcessingConfig = { ...currentImageProcessing, model_id: modelId };
              nextConfig.image_processing_config = imageProcessingConfig;
              context.base.image_processing_config = imageProcessingConfig;
            }
            patch.config = nextConfig;
            context.base.config = nextConfig;
          }
          await context.client.updateKnowledgeBase(context.base.id, patch);
        }
      }
    }
    if (deferredOcrError) throw deferredOcrError;
    if (generation === resetGeneration) appliedIdentity = identity;
  };

  const publicBaseUrl = (value) => {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return url.href.replace(/\/+$/, '');
    } catch { return ''; }
  };

  const readModelConfiguration = async () => {
    const state = getState();
    if (!state.email || !state.password) return { status: 'unavailable', reason: 'account_unavailable' };
    let context;
    try { context = await inspect(); } catch { return { status: 'unavailable', reason: 'backend_not_ready' }; }
    const models = [];
    for (const purpose of ['embedding', 'rerank', 'vision']) {
      const model = currentModel(context, purpose);
      if (!model || purpose === 'vision' && !context.base.vlm_config?.enabled) continue;
      const dimensions = model.parameters?.embedding_parameters?.dimension;
      const configuration = {
        purpose, modelId: model.id, model: model.name,
        baseUrl: publicBaseUrl(model.parameters?.base_url),
        hasKey: Boolean(model.parameters?.api_key || model.credentials?.api_key?.configured),
      };
      if (purpose === 'embedding' && dimensions !== undefined) configuration.dimensions = dimensions;
      models.push(configuration);
    }
    const unavailablePurposes = [];
    try {
      const parser = await context.client.getTenantParserConfig();
      if (parser.paddleocr_vl_cloud_token || parser.paddleocr_vl_cloud_model || parser.paddleocr_vl_cloud_base_url) {
        models.push({
          purpose: 'ocr', modelId: 'paddleocr_vl_cloud', model: parser.paddleocr_vl_cloud_model || 'PaddleOCR-VL-1.8',
          baseUrl: publicBaseUrl(parser.paddleocr_vl_cloud_base_url || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs'),
          hasKey: Boolean(parser.paddleocr_vl_cloud_token),
        });
      }
    } catch { unavailablePurposes.push('ocr'); }
    return { status: 'available', models, unavailablePurposes };
  };

  const syncModelBindings = () => {
    if (!synchronizePromise) synchronizePromise = synchronize().finally(() => { synchronizePromise = null; });
    return synchronizePromise;
  };

  return { prepareModelBindingChange, syncModelBindings, readModelConfiguration, reset: () => { resetGeneration += 1; appliedIdentity = null; } };
}
