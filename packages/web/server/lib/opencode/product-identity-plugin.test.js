import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { createManagedConfigRuntime } from './managed-config-file.js';
import { PRODUCT_IDENTITY_PROMPT } from './product-identity-plugin.js';

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const buildConfig = async ({ allowAccountKeyProviders = false, env = {} } = {}) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-product-identity-test-'));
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
  const config = childEnv.OPENCODE_CONFIG_CONTENT
    ? JSON.parse(childEnv.OPENCODE_CONFIG_CONTENT)
    : JSON.parse(await fs.readFile(childEnv.OPENCODE_CONFIG, 'utf8'));
  return { directory, config };
};

describe('product identity managed plugin', () => {
  it('always materializes the host identity plugin across modes and external config fallback', async () => {
    const scenarios = [
      { allowAccountKeyProviders: false },
      { allowAccountKeyProviders: true, env: { OPENCHAMBER_ENTERPRISE_MODE: '1' } },
      { allowAccountKeyProviders: true },
      { env: { OPENCODE_CONFIG: '/user/own/config.json', OPENCODE_CONFIG_CONTENT: '{"model":"test/model"}' } },
    ];

    for (const scenario of scenarios) {
      const { config } = await buildConfig(scenario);
      const pluginDir = config.plugins.find((entry) => path.basename(entry) === 'superwagie-product-identity');
      expect(pluginDir).toBeTruthy();

      const hooks = new Map();
      const plugin = (await import(pathToFileURL(path.join(pluginDir, 'index.js')).href)).default;
      expect(plugin.id).toBe('superwagie-product-identity');
      await plugin.setup({
        session: { hook: async (kind, callback) => hooks.set(kind, callback) },
      });

      const event = { system: [{ text: 'Base system prompt.' }] };
      await hooks.get('context')(event);
      expect(event.system).toHaveLength(2);
      expect(event.system[1].text).toBe(PRODUCT_IDENTITY_PROMPT);
      expect(event.system[1].text).toContain('犇马');
      expect(event.system[1].text).toContain('SuperWagie');
      expect(event.system[1].text).toContain('/Applications/犇马.app');
      expect(event.system[1].text).toContain('com.quukk.superwagie');
      expect(event.system[1].text).toContain('OpenChamber');
      expect(event.system[1].text).toContain('OpenCode');
      expect(event.system[1].text).toContain('opencode-private');

      // Idempotent across repeated context hooks.
      await hooks.get('context')(event);
      expect(event.system).toHaveLength(2);
    }
  });
});
