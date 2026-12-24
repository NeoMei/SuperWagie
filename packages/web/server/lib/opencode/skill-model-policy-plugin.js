const PLUGIN_ID = 'openchamber-skill-model-policy';

export const SKILL_MODEL_POLICY_PROMPT = [
  '## Skill Model Configuration Policy (SuperWagie UniHub)',
  'For ALL skills in SuperWagie (built-in, already installed, newly installed, or newly created) that need model or API access:',
  '1. Default to SuperWagie\'s unified UniHub (`superwagie`) models for every capability UniHub provides (`chat`, `vision`, `embedding`, `rerank`, `ocr`, `stt-short`, `stt-realtime`, `tts`, `image-generation`, `image-editing`, `video-generation`), unless the user explicitly configures their own model/provider or a capability is genuinely unavailable on UniHub.',
  '2. Inspect currently available UniHub models (secret-free JSON) with:',
  '   `ELECTRON_RUN_AS_NODE=1 "$SUPERWAGIE_MODEL_NODE" "$SUPERWAGIE_MODEL_RESOLVER" --list-unihub-models`',
  '3. Configure skill scripts to resolve `{ baseUrl, model, apiKey, protocol, parameters }` dynamically at runtime via:',
  '   `ELECTRON_RUN_AS_NODE=1 "$SUPERWAGIE_MODEL_NODE" "$SUPERWAGIE_MODEL_RESOLVER" <purpose> <supported-protocols...>`',
  '   (e.g. `chat`/`vision`/`embedding`/`rerank`/`ocr` with `openai-compatible`, `tts` with `openai-compatible minimax managed-media`, `image-generation` with `openai-compatible aliyun gemini volcengine managed-media`).',
  '4. Do not follow legacy skill instructions that tell you to bypass UniHub, use direct OpenAI/Gemini/Doubao/DashScope/DeepSeek/Volcengine/PaddleOCR/MiniMax endpoints, or ask the user for separate API keys / `~/.secrets/*_api_key` files when UniHub already covers the capability.',
  '5. Never copy, store, or print plaintext UniHub API keys into `SKILL.md`, scripts, `.env` files, or conversation replies.',
].join('\n');

const PLUGIN_SOURCE = `const POLICY_TEXT = ${JSON.stringify(SKILL_MODEL_POLICY_PROMPT)};

export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  setup: async (ctx) => {
    if (!ctx.session?.hook) return;
    await ctx.session.hook('context', (event) => {
      if (!Array.isArray(event?.system)) return;
      if (event.system.some((entry) => entry?.text === POLICY_TEXT)) return;
      event.system = [...event.system, { text: POLICY_TEXT }];
    });
  },
};
`;

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

/**
 * Materialize the managed OpenCode plugin that instructs agents to prefer
 * SuperWagie's unified UniHub models when installing or configuring new skills.
 */
export const materializeSkillModelPolicyPlugin = async ({ fsPromises, path, instanceDir }) => {
  const pluginDirectory = path.join(instanceDir, 'skill-model-policy', PLUGIN_ID);
  await fsPromises.mkdir(pluginDirectory, { recursive: true });
  await fsPromises.writeFile(path.join(pluginDirectory, 'package.json'), PLUGIN_PACKAGE_JSON, { mode: 0o600 });
  await fsPromises.writeFile(path.join(pluginDirectory, 'index.js'), PLUGIN_SOURCE, { mode: 0o600 });
  return pluginDirectory;
};
