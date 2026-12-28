import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createManagedConfigRuntime, MANAGED_CONFIG_FILE_NAME } from './managed-config-file.js';

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const createHarness = async ({
  settings = {},
  env = {},
  memoryAvailable = true,
  workflowAvailable = false,
  listExtensionPluginDirectories,
  listExtensionPlugins,
  getOpenCodePluginDelivery,
  getOpenCodePluginSecretSupport,
  fsPromises = fs,
} = {}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-config-'));
  temporaryDirectories.push(root);
  const dataDir = path.join(root, 'run', 'instances', 'fixture');
  const agentToolRuntime = {
    pluginDirectory: path.join(dataDir, 'agent-tool', 'openchamber-agent-tool'),
    materializePlugin: vi.fn(async (flags) => {
      await fs.mkdir(agentToolRuntime.pluginDirectory, { recursive: true });
      await fs.writeFile(path.join(agentToolRuntime.pluginDirectory, 'flags.json'), JSON.stringify(flags));
      return agentToolRuntime.pluginDirectory;
    }),
    createChildEnv: vi.fn(() => ({
      OPENCHAMBER_AGENT_TOOL_URL: 'http://127.0.0.1:3901/api/openchamber/agent-tool',
      OPENCHAMBER_AGENT_TOOL_TOKEN: 'token',
    })),
  };
  const builtinDirectories = [
    path.join(dataDir, 'session-title', 'openchamber-session-title'),
    path.join(dataDir, 'session-skill-guidance', 'openchamber-session-skill-guidance'),
    path.join(dataDir, 'product-identity', 'superwagie-product-identity'),
    path.join(dataDir, 'agent-shell-env', 'openchamber-agent-shell-env'),
  ];
  const current = { settings };
  const runtime = createManagedConfigRuntime({
    fsPromises,
    path,
    instanceDir: dataDir,
    dataDir,
    env,
    agentToolRuntime,
    readSettings: () => current.settings,
    isAgentMemoryAvailable: () => memoryAvailable,
    isWorkflowAvailable: () => workflowAvailable,
    listExtensionPluginDirectories,
    listExtensionPlugins,
    getOpenCodePluginDelivery,
    getOpenCodePluginSecretSupport,
  });
  const readConfigFile = async () => JSON.parse(await fs.readFile(path.join(dataDir, MANAGED_CONFIG_FILE_NAME), 'utf8'));
  return { dataDir, runtime, agentToolRuntime, current, readConfigFile, builtinDirectories };
};

describe('managed OpenCode config file', () => {
  it('preserves external config bytes and BYOK image settings while applying only the managed overlay', async () => {
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-external-config-'));
    temporaryDirectories.push(externalDir);
    const externalPath = path.join(externalDir, 'opencode.jsonc');
    const externalText = '// user owned\n{"providers":{"byok":{"name":"Existing"}},"plugins":["claude-code"]}\n';
    await fs.writeFile(externalPath, externalText);
    const env = { OPENCODE_CONFIG: externalPath, OPENCODE_CONFIG_CONTENT: JSON.stringify({
      image: { model: 'byok/image' }, providers: { byok: { name: 'Existing' } }, plugins: ['claude-code'],
      permissions: [{ action: 'edit', resource: '*', effect: 'ask' }],
    }) };
    const { runtime } = await createHarness({ env, workflowAvailable: true, settings: { agentWorkflowToolEnabled: true } });
    const child = await runtime.buildManagedChildEnv();
    const config = JSON.parse(child.OPENCODE_CONFIG_CONTENT);
    expect(config.image).toEqual({ model: 'byok/image' });
    expect(config.providers).toEqual({ byok: { name: 'Existing' } });
    expect(config.plugins).toContain('claude-code');
    expect(config.plugins).toContain('-opencode.tool.image-generate');
    expect(config.plugins).toContain('-opencode.provider.claude-agent');
    expect(config.permissions).toEqual([
      { action: 'edit', resource: '*', effect: 'ask' },
      { action: 'openchamber_workflow_answer', resource: '*', effect: 'deny' },
    ]);
    expect(child.OPENCHAMBER_AGENT_TOOL_TOKEN).toBe('token');
    expect(child.OPENCODE_CONFIG_CONTENT).not.toContain('"token"');
    expect(await runtime.refreshManagedConfigFile()).toEqual({ updated: false, reason: 'external-config' });
    expect(await fs.readFile(externalPath, 'utf8')).toBe(externalText);
    expect(env.OPENCODE_CONFIG_CONTENT).toContain('"image"');
  });

  it('points the child at a config file listing the enabled plugins', async () => {
    const { dataDir, runtime, readConfigFile, builtinDirectories } = await createHarness({
      settings: {},
    });

    const childEnv = await runtime.buildManagedChildEnv();

    expect(childEnv.OPENCODE_CONFIG).toBe(path.join(dataDir, MANAGED_CONFIG_FILE_NAME));
    expect(childEnv.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(childEnv.OPENCHAMBER_AGENT_TOOL_TOKEN).toBe('token');
    expect(await readConfigFile()).toEqual({
      plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', path.join(dataDir, 'agent-tool', 'openchamber-agent-tool'), ...builtinDirectories],
    });
  });

  it('materializes every listed plugin directory before naming it', async () => {
    const { runtime, readConfigFile } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();

    for (const directory of (await readConfigFile()).plugins.filter((entry) => !entry.startsWith('-'))) {
      expect((await fs.stat(directory)).isDirectory()).toBe(true);
    }
  });

  it('gives the title agent the picked model in its own file and leaves the global OpenCode config alone', async () => {
    const { dataDir, runtime, current, readConfigFile } = await createHarness({
      settings: { titleModelOverride: 'gateway/titles', titleModelVariant: 'low' },
    });
    const globalConfig = path.join(dataDir, 'xdg', 'opencode', 'opencode.json');
    const original = '{\n  // mine\n  "agent": { "title": { "prompt": "Name it", "model": "openai/gpt-6" } }\n}\n';
    await fs.mkdir(path.dirname(globalConfig), { recursive: true });
    await fs.writeFile(globalConfig, original);
    const previousXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = path.join(dataDir, 'xdg');
    try {
      await runtime.buildManagedChildEnv();
      expect((await readConfigFile()).agents).toEqual({ title: { model: 'gateway/titles#low' } });

      current.settings = {};
      await runtime.refreshManagedConfigFile();
      expect(await readConfigFile()).not.toHaveProperty('agents');
      expect(await fs.readFile(globalConfig, 'utf8')).toBe(original);
      expect(await fs.readdir(path.dirname(globalConfig))).toEqual(['opencode.json']);
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });

  it('lists the limit failover plugin only while a fallback model or an account switch is set', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-config-'));
    temporaryDirectories.push(dataDir);
    const failoverDirectory = path.join(dataDir, 'limit-failover', 'openchamber-limit-failover');
    const builtinDirectories = [
    path.join(dataDir, 'session-title', 'openchamber-session-title'),
    path.join(dataDir, 'session-skill-guidance', 'openchamber-session-skill-guidance'),
    path.join(dataDir, 'product-identity', 'superwagie-product-identity'),
    path.join(dataDir, 'agent-shell-env', 'openchamber-agent-shell-env'),
  ];
    const toolsOff = { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentSecretToolEnabled: false };
    const current = { settings: toolsOff };
    const runtime = createManagedConfigRuntime({
      fsPromises: fs,
      path,
      instanceDir: dataDir,
      env: {},
      agentToolRuntime: { materializePlugin: vi.fn(), createChildEnv: () => ({}) },
      limitFailoverRuntime: { materializePlugin: vi.fn(async () => failoverDirectory) },
      readSettings: () => current.settings,
      isAgentMemoryAvailable: () => false,
    });
    const readConfig = async () => JSON.parse(await fs.readFile(path.join(dataDir, MANAGED_CONFIG_FILE_NAME), 'utf8'));

    await runtime.buildManagedChildEnv();
    expect(await readConfig()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...builtinDirectories] });

    current.settings = { ...toolsOff, accountSwitchProviders: ['anthropic'] };
    await runtime.refreshManagedConfigFile();
    expect(await readConfig()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', failoverDirectory, ...builtinDirectories] });

    current.settings = { ...toolsOff, fallbackModel: 'openai/gpt-5.6' };
    await runtime.refreshManagedConfigFile();
    expect(await readConfig()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', failoverDirectory, ...builtinDirectories] });

    current.settings = { ...toolsOff, accountSwitchProviders: [] };
    await runtime.refreshManagedConfigFile();
    expect(await readConfig()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...builtinDirectories] });
  });

  it('keeps the callback token in the child env while every tool is off', async () => {
    const { runtime, agentToolRuntime, readConfigFile, builtinDirectories } = await createHarness({
      settings: { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentSecretToolEnabled: false },
    });

    const childEnv = await runtime.buildManagedChildEnv();

    expect(agentToolRuntime.materializePlugin).not.toHaveBeenCalled();
    expect(await readConfigFile()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...builtinDirectories] });
    // A tool switched on later reaches a process that can already call back.
    expect(childEnv.OPENCHAMBER_AGENT_TOOL_TOKEN).toBe('token');
  });

  it('rewrites the file when a tool is turned off, without a new token', async () => {
    const { dataDir, runtime, current, agentToolRuntime, readConfigFile, builtinDirectories } = await createHarness({
      settings: {},
    });
    await runtime.buildManagedChildEnv();

    current.settings = { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentSecretToolEnabled: false };
    expect(await runtime.refreshManagedConfigFile()).toEqual({ updated: true });

    const { plugins } = await readConfigFile();
    expect(plugins).toEqual(['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...builtinDirectories]);
    expect(agentToolRuntime.createChildEnv).toHaveBeenCalledTimes(1);
  });

  it('turns a tool back on without a restart', async () => {
    const { runtime, current, agentToolRuntime, readConfigFile } = await createHarness({
      settings: { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentSecretToolEnabled: false },
    });
    await runtime.buildManagedChildEnv();

    current.settings = { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: true, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false };
    await runtime.refreshManagedConfigFile();

    expect((await readConfigFile()).plugins).toHaveLength(8);
    expect(agentToolRuntime.materializePlugin).toHaveBeenCalledWith({
      includeControl: false,
      includeSchedule: false,
      includeWeb: true,
      includeMemory: false,
      includeKnowledge: false,
      includeLibrary: false,
      includeNotify: false,
      includeRender: false,
      includeSecret: true,
      includeWorkflow: false,
      codeMode: false,
    });
  });

  it('injects the knowledge tool by default and leaves it out once switched off', async () => {
    const { runtime, current, agentToolRuntime } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeKnowledge: true }));

    current.settings = { agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false };
    await runtime.refreshManagedConfigFile();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeKnowledge: false }));
  });

  it('injects the schedule tool by default and leaves it out once switched off', async () => {
    const { runtime, current, agentToolRuntime } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeSchedule: true }));

    current.settings = { agentScheduleToolEnabled: false };
    await runtime.refreshManagedConfigFile();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeControl: true, includeSchedule: false }));
  });

  it('injects the render tool by default and leaves it out once switched off', async () => {
    const { runtime, current, agentToolRuntime } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeRender: true }));

    current.settings = { agentRenderToolEnabled: false };
    await runtime.refreshManagedConfigFile();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeRender: false }));
  });

  it('injects the memory tool by default and leaves it out once switched off', async () => {
    const { runtime, current, agentToolRuntime } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeMemory: true }));

    current.settings = { agentMemoryToolEnabled: false };
    await runtime.refreshManagedConfigFile();
    expect(agentToolRuntime.materializePlugin).toHaveBeenLastCalledWith(expect.objectContaining({ includeMemory: false }));
  });

  it('injects the notify tool only when it is switched on', async () => {
    const { runtime, agentToolRuntime } = await createHarness({
      settings: { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentNotifyToolEnabled: true, agentSecretToolEnabled: true },
    });

    await runtime.buildManagedChildEnv();

    expect(agentToolRuntime.materializePlugin).toHaveBeenCalledWith({
      includeControl: false,
      includeSchedule: false,
      includeWeb: false,
      includeMemory: false,
      includeKnowledge: false,
      includeLibrary: false,
      includeNotify: true,
      includeRender: false,
      includeSecret: true,
      includeWorkflow: false,
      codeMode: false,
    });
  });

  it('puts the tools behind Code Mode only when the user asks for it', async () => {
    const { runtime, agentToolRuntime } = await createHarness({
      settings: { agentToolsCodeMode: true },
    });

    await runtime.buildManagedChildEnv();

    expect(agentToolRuntime.materializePlugin).toHaveBeenCalledWith({
      includeControl: true,
      includeSchedule: true,
      includeWeb: true,
      includeMemory: true,
      includeKnowledge: true,
      includeLibrary: true,
      includeNotify: false,
      includeRender: true,
      includeSecret: true,
      includeWorkflow: false,
      codeMode: true,
    });
  });

  it('leaves a config file the user owns alone and keeps the restart requirement', async () => {
    const { dataDir, runtime, builtinDirectories } = await createHarness({
      settings: {},
      env: { OPENCODE_CONFIG: '/home/user/opencode.json', OPENCODE_CONFIG_CONTENT: '{"model":"test/model"}' },
    });

    const childEnv = await runtime.buildManagedChildEnv();

    expect(childEnv.OPENCODE_CONFIG).toBeUndefined();
    expect(JSON.parse(childEnv.OPENCODE_CONFIG_CONTENT)).toEqual({
      model: 'test/model',
      plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', path.join(dataDir, 'agent-tool', 'openchamber-agent-tool'), ...builtinDirectories],
    });
    await expect(fs.stat(path.join(dataDir, MANAGED_CONFIG_FILE_NAME))).rejects.toThrow();
    expect(await runtime.refreshManagedConfigFile()).toEqual({ updated: false, reason: 'external-config' });
  });

  it('leaves no temp file behind and never publishes a partial list', async () => {
    const { dataDir, runtime } = await createHarness({ settings: {} });

    await runtime.buildManagedChildEnv();
    await runtime.refreshManagedConfigFile();

    const entries = await fs.readdir(dataDir);
    expect(entries.filter((entry) => entry.includes('.tmp-'))).toEqual([]);
    expect(entries).toContain(MANAGED_CONFIG_FILE_NAME);
  });

  it('ignores the memory tool while the feature is unavailable', async () => {
    const { runtime, agentToolRuntime, readConfigFile, builtinDirectories } = await createHarness({
      settings: { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentMemoryToolEnabled: true, agentSecretToolEnabled: false },
      memoryAvailable: false,
    });

    await runtime.buildManagedChildEnv();

    expect(agentToolRuntime.materializePlugin).not.toHaveBeenCalled();
    expect(await readConfigFile()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...builtinDirectories] });
  });

  it('injects the workflow tool only after explicit opt-in', async () => {
    const toolsOff = { agentControlToolEnabled: false, agentScheduleToolEnabled: false, agentWebToolEnabled: false, agentMemoryToolEnabled: false, agentKnowledgeToolEnabled: false, agentLibraryToolEnabled: false, agentRenderToolEnabled: false, agentSecretToolEnabled: false };
    const absent = await createHarness({ settings: toolsOff, workflowAvailable: true });
    await absent.runtime.buildManagedChildEnv();
    expect(absent.agentToolRuntime.materializePlugin).not.toHaveBeenCalled();

    const present = await createHarness({ settings: { ...toolsOff, agentWorkflowToolEnabled: true }, workflowAvailable: true });
    await present.runtime.buildManagedChildEnv();
    expect(present.agentToolRuntime.materializePlugin).toHaveBeenCalledWith(expect.objectContaining({ includeWorkflow: true }));
    // The answer tool is denied everywhere; a workflow agent's session allows it.
    expect((await present.readConfigFile()).permissions).toEqual([{ action: 'openchamber_workflow_answer', resource: '*', effect: 'deny' }]);

    present.current.settings = { ...toolsOff, agentWorkflowToolEnabled: false };
    await present.runtime.refreshManagedConfigFile();
    expect(await present.readConfigFile()).toEqual({ plugins: ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent', ...present.builtinDirectories] });
  });

  it('keeps secret markers out of the managed config when the managed OpenCode is not bundled, and passes markers to the bundled one', async () => {
    const marker = { $openchamberPluginSecret: 1 };
    const listed = [{ package: '/pkg/plugin', options: { endpoint: 'https://api.example.test', apiKey: marker } }];
    const env = { OPENCHAMBER_PLUGIN_KEY_FILE: '/run/secrets/plugin-key' };
    const external = await createHarness({ env, getOpenCodePluginSecretSupport: () => false, listExtensionPlugins: async () => listed });
    const externalEnv = await external.runtime.buildManagedChildEnv();
    expect(externalEnv.OPENCHAMBER_PLUGIN_KEY_FILE).toBeUndefined();
    expect(externalEnv.OPENCHAMBER_PLUGIN_SECRETS_DIR).toBeUndefined();
    expect((await external.readConfigFile()).plugins).toContainEqual({ package: '/pkg/plugin', options: { endpoint: 'https://api.example.test' } });

    const bundled = await createHarness({ env, getOpenCodePluginSecretSupport: () => true, listExtensionPlugins: async () => listed });
    const childEnv = await bundled.runtime.buildManagedChildEnv();
    expect(childEnv.OPENCHAMBER_PLUGIN_KEY_FILE).toBe(env.OPENCHAMBER_PLUGIN_KEY_FILE);
    expect(childEnv.OPENCHAMBER_PLUGIN_SECRETS_DIR).toBe(bundled.dataDir);
    expect(JSON.stringify(await bundled.readConfigFile())).not.toContain(env.OPENCHAMBER_PLUGIN_KEY_FILE);
    expect((await bundled.readConfigFile()).plugins).toContainEqual(listed[0]);
  });

  it('re-notifies OpenCode after a plugin options save that leaves the plugin list as it was', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const touch = vi.fn(fs.utimes);
      const { runtime } = await createHarness({
        getOpenCodePluginDelivery: () => 'file',
        listExtensionPluginDirectories: async () => ['/pkg/plugin'],
        fsPromises: { ...fs, utimes: touch },
      });
      await runtime.buildManagedChildEnv();
      await runtime.refreshManagedConfigFile();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(touch).not.toHaveBeenCalled();
      await runtime.refreshManagedConfigFile({ pluginOptions: true });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(touch.mock.calls.map(([file]) => file)).toEqual([runtime.filePath]);
      await runtime.refreshManagedConfigFile();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(touch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});


describe('managed UniHub model provider', () => {
  it('writes the provider and plugin together and keeps the callback secret only in child env', async () => {
    const { createPlatformModelRuntime } = await import('../platform-model/runtime.js');
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unihub-config-'));
    temporaryDirectories.push(dataDir);
    const model = await createPlatformModelRuntime({ dataDir, instanceDir: dataDir, env: { OPENCHAMBER_UNIHUB_GATEWAY_URL: 'http://127.0.0.1:3001/platform/v1', OPENCHAMBER_UNIHUB_MODELS: JSON.stringify([{ id: 'fixture', name: 'Fixture', context: 8000, maxOutput: 100 }]) }, getAccountRuntime: () => null, readExecution: async () => null, isManaged: () => true, enterprise: () => false });
    try {
      for (const env of [{}, { OPENCODE_CONFIG: '/user/own/config.json', OPENCODE_CONFIG_CONTENT: '{"model":"byok/native","providers":{"byok":{"name":"Existing"}}}' }]) {
        const runtime = createManagedConfigRuntime({ fsPromises: fs, path, instanceDir: dataDir, env, platformModelRuntime: model, readSettings: () => ({}), isAgentMemoryAvailable: () => false });
        const child = await runtime.buildManagedChildEnv();
        const text = child.OPENCODE_CONFIG_CONTENT ?? await fs.readFile(child.OPENCODE_CONFIG, 'utf8');
        const config = JSON.parse(text);
      expect(config.providers.unihub.name).toBe('quukk');
        expect(config.providers.unihub.models.fixture.modelID).toBe('fixture');
        expect(config.plugins.some((file) => file.endsWith('unihub-model-plugin'))).toBe(true);
        expect(text).not.toContain(child.OPENCHAMBER_UNIHUB_PROXY_TOKEN);
        if (env.OPENCODE_CONFIG) { expect(config.model).toBe('byok/native'); expect(config.providers.byok.name).toBe('Existing'); }
      }
    } finally { await model.close(); }
  });
});
