import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { inspectSkillModelRequirements, recommendUniHubModelsForSkill } from './model-requirements.js';

const tempDirs = [];
const makeTempSkill = async (files) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-skill-model-req-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), content, 'utf8');
  }
  return dir;
};

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

const unihubSummary = {
  unified: true,
  providerId: 'superwagie',
  baseUrl: 'https://llmrouter.quukk.com/v1',
  bindings: {
    chat: { model: 'qwen3.7-plus', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
    vision: { model: 'qwen3-vl-plus', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
    'image-generation': { model: 'doubao-seedream-5-5-261028', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
    embedding: { model: 'text-embedding-v4', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
  },
};

describe('skill install model requirement detection & UniHub recommendation', () => {
  it('detects model capabilities and recommends active UniHub bindings without secrets', async () => {
    const dir = await makeTempSkill({
      'SKILL.md': '# Slide Maker\nConfigure `DASHSCOPE_API_KEY` for image-generation and vision inspection via `/chat/completions`.\n',
    });
    const req = await inspectSkillModelRequirements(dir);
    expect(req.needsModelConfiguration).toBe(true);
    expect(req.foreignOnly).toBe(false);
    expect(req.detectedEnvVars).toEqual(['DASHSCOPE_API_KEY']);
    expect(req.detectedPurposes).toEqual(['image-generation', 'vision', 'chat']);

    const guidance = recommendUniHubModelsForSkill(req, unihubSummary);
    expect(guidance).toMatchObject({
      preferUniHub: true,
      providerId: 'superwagie',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      recommendedBindings: [
        expect.objectContaining({ purpose: 'image-generation', model: 'doubao-seedream-5-5-261028' }),
        expect.objectContaining({ purpose: 'vision', model: 'qwen3-vl-plus' }),
        expect.objectContaining({ purpose: 'chat', model: 'qwen3.7-plus' }),
      ],
    });
    expect(JSON.stringify(guidance)).not.toContain('apiKey');
  });

  it('returns no recommendation for pure non-model skills or foreign-only API skills', async () => {
    const pureDir = await makeTempSkill({ 'SKILL.md': '# Git Helper\nRun `git status` and format commit messages.\n' });
    const pureReq = await inspectSkillModelRequirements(pureDir);
    expect(pureReq.needsModelConfiguration).toBe(false);
    expect(recommendUniHubModelsForSkill(pureReq, unihubSummary)).toBeNull();

    const foreignDir = await makeTempSkill({ 'SKILL.md': '# Claude Direct\nSet `ANTHROPIC_API_KEY` to call Claude directly.\n' });
    const foreignReq = await inspectSkillModelRequirements(foreignDir);
    expect(foreignReq.foreignOnly).toBe(true);
    expect(recommendUniHubModelsForSkill(foreignReq, unihubSummary)).toBeNull();
  });
});
