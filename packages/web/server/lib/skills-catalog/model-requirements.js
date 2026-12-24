import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_SCAN_BYTES = 128 * 1024;
const CANDIDATE_FILES = [
  'SKILL.md',
  'README.md',
  '.env.example',
  '.env.sample',
  '.env.template',
  'config.example.json',
  'config.example.yaml',
  'config.example.yml',
];

const ENV_KEY_PATTERN = /\b(DASHSCOPE_API_KEY|DEEPSEEK_API_KEY|DOUBAO_API_KEY|ARK_API_KEY|VOLCENGINE_API_KEY|PADDLEOCR_[A-Z0-9_]*TOKEN|MINIMAX_API_KEY|ZHIPU_API_KEY|GLM_API_KEY|MOONSHOT_API_KEY|KIMI_API_KEY|OPENAI_API_KEY|OPENAI_BASE_URL|GEMINI_API_KEY|GOOGLE_API_KEY|ANTHROPIC_API_KEY|ELEVENLABS_API_KEY|OPENROUTER_API_KEY)\b/g;

const FOREIGN_ONLY_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'ELEVENLABS_API_KEY',
  'OPENROUTER_API_KEY',
]);

const PURPOSE_PATTERNS = [
  ['image-generation', /\b(images\/generations|image[_ -]?generation|text[- ]to[- ]image|seedream|qwen-image|dall-e|gpt-image|imagen|文生图|生图|绘图)\b/i],
  ['vision', /\b(image_url|vision|vlm|multimodal|qwen[\d.]*-vl|图片理解|视觉模型|识图)\b/i],
  ['ocr', /\b(paddleocr|ocr[_ -]?parse|\/ocr\b|文字识别|扫描件识别)\b/i],
  ['embedding', /\b(\/embeddings\b|text-embedding|embedding[_ -]?model|向量化|嵌入模型)\b/i],
  ['rerank', /\b(\/rerank\b|rerank|重排模型)\b/i],
  ['tts', /\b(\/audio\/speech|text[- ]to[- ]speech|\btts\b|qwen3-tts|elevenlabs|语音合成|旁白|朗读)\b/i],
  ['stt-short', /\b(\/audio\/transcriptions|speech[- ]to[- ]text|\bstt\b|\basr\b|qwen3-asr|whisper|语音转文字|语音识别)\b/i],
  ['chat', /\b(chat\/completions|OPENAI_BASE_URL|DASHSCOPE_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|ZHIPU_API_KEY|OPENAI_API_KEY|llm[_ -]?api|chat[_ -]?model|大语言模型)\b/i],
];

const readBoundedSkillCorpus = async (skillDir) => {
  const chunks = [];
  let remaining = MAX_SCAN_BYTES;
  for (const name of CANDIDATE_FILES) {
    if (remaining <= 0) break;
    const filePath = path.join(skillDir, name);
    try {
      const stat = await fs.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
      const bytes = await fs.readFile(filePath, 'utf8');
      const slice = bytes.slice(0, remaining);
      chunks.push(slice);
      remaining -= Buffer.byteLength(slice, 'utf8');
    } catch {
      // Missing or unreadable optional file; continue scanning.
    }
  }
  return chunks.join('\n\n');
};

/**
 * Inspect an installed skill directory (read-only, bounded) to detect whether
 * it requires model/API configuration and which capabilities it uses.
 */
export const inspectSkillModelRequirements = async (skillDir) => {
  const corpus = await readBoundedSkillCorpus(skillDir);
  if (!corpus) {
    return { needsModelConfiguration: false, detectedPurposes: [], detectedEnvVars: [], foreignOnly: false };
  }
  const detectedEnvVars = [...new Set(Array.from(corpus.matchAll(ENV_KEY_PATTERN), (match) => match[1]))];
  const detectedPurposes = [];
  for (const [purpose, pattern] of PURPOSE_PATTERNS) {
    if (pattern.test(corpus)) detectedPurposes.push(purpose);
  }
  const needsModelConfiguration = detectedEnvVars.length > 0 || detectedPurposes.length > 0;
  const foreignOnly = detectedEnvVars.length > 0
    && detectedEnvVars.every((name) => FOREIGN_ONLY_ENV_KEYS.has(name))
    && detectedPurposes.length === 0;
  return {
    needsModelConfiguration,
    detectedPurposes,
    detectedEnvVars,
    foreignOnly,
  };
};

const SUPPORTED_PROTOCOLS_BY_PURPOSE = {
  'image-generation': 'openai-compatible aliyun gemini volcengine managed-media',
  vision: 'openai-compatible aliyun managed-media',
  tts: 'openai-compatible minimax managed-media',
};

/**
 * Map a newly installed skill's detected model needs onto active UniHub models
 * without ever exposing plaintext credentials.
 */
export const recommendUniHubModelsForSkill = (requirements, summary) => {
  if (!requirements?.needsModelConfiguration || requirements.foreignOnly || !summary?.unified || !summary.providerId) {
    return null;
  }
  const purposes = requirements.detectedPurposes.length > 0 ? requirements.detectedPurposes : ['chat'];
  const recommendedBindings = [];
  for (const purpose of purposes) {
    const binding = summary.bindings?.[purpose];
    if (!binding) continue;
    const protocols = SUPPORTED_PROTOCOLS_BY_PURPOSE[purpose] || 'openai-compatible';
    recommendedBindings.push({
      purpose,
      model: binding.model,
      protocol: binding.protocol,
      baseUrl: binding.baseUrl,
      resolverCommand: `ELECTRON_RUN_AS_NODE=1 "$SUPERWAGIE_MODEL_NODE" "$SUPERWAGIE_MODEL_RESOLVER" ${purpose} ${protocols}`,
    });
  }
  if (recommendedBindings.length === 0) return null;
  return {
    preferUniHub: true,
    providerId: summary.providerId,
    baseUrl: summary.baseUrl,
    detectedPurposes: purposes,
    detectedEnvVars: requirements.detectedEnvVars,
    recommendedBindings,
  };
};
