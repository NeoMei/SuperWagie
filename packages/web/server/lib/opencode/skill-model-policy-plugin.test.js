import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { createManagedConfigRuntime } from './managed-config-file.js';
import { SKILL_MODEL_POLICY_PROMPT } from './skill-model-policy-plugin.js';

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const buildConfig = async ({ allowAccountKeyProviders, env = {} }) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-skill-policy-test-'));
  directories.push(directory);
  const runtime = createManagedConfigRuntime({
    fsPromises: fs,
    path,
    instanceDir: directory,
    env,
    allowAccountKeyProviders,
    readSettings: () => ({}),
    isAgentMemoryAvailable: () => false,
  });
  const childEnv = await runtime.buildManagedChildEnv();
  const config = JSON.parse(await fs.readFile(childEnv.OPENCODE_CONFIG, 'utf8'));
  return { directory, config };
};

describe('skill model policy managed plugin', () => {
  it('materializes the UniHub skill model policy plugin only when account-key providers are enabled outside enterprise mode', async () => {
    const disabled = await buildConfig({ allowAccountKeyProviders: false });
    expect(disabled.config.plugins.some((entry) => path.basename(entry) === 'openchamber-skill-model-policy')).toBe(false);

    const enterprise = await buildConfig({ allowAccountKeyProviders: true, env: { OPENCHAMBER_ENTERPRISE_MODE: '1' } });
    expect(enterprise.config.plugins.some((entry) => path.basename(entry) === 'openchamber-skill-model-policy')).toBe(false);

    const enabled = await buildConfig({ allowAccountKeyProviders: true });
    const pluginDir = enabled.config.plugins.find((entry) => path.basename(entry) === 'openchamber-skill-model-policy');
    expect(pluginDir).toBeTruthy();

    const hooks = new Map();
    const plugin = (await import(pathToFileURL(path.join(pluginDir, 'index.js')).href)).default;
    await plugin.setup({
      session: { hook: async (kind, callback) => hooks.set(kind, callback) },
    });

    const event = {
      system: [{ text: 'Base system prompt.' }],
    };
    await hooks.get('context')(event);
    expect(event.system).toHaveLength(2);
    expect(event.system[1].text).toBe(SKILL_MODEL_POLICY_PROMPT);
    expect(event.system[1].text).toContain('--list-unihub-models');
    expect(event.system[1].text).toContain('SUPERWAGIE_MODEL_RESOLVER');

    // Idempotent across repeated context hooks.
    await hooks.get('context')(event);
    expect(event.system).toHaveLength(2);
  });
});
