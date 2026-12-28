import { isDeepStrictEqual } from 'node:util';
import { appendManagedPermissions, appendManagedPlugin } from './managed-plugin-config.js';
import { managedPermissionRules } from '../agent-tool/runtime.js';
import { isLimitFailoverConfigured } from '../limit-failover/policy.js';
import { materializeSessionTitlePlugin } from './session-title-plugin.js';
import { formatModelSelection } from './config-v2.js';
import { MANAGED_CONFIG_FILE_NAME } from './instance-dir.js';
import { titleModelOf } from '../small-model/title-model.js';
import { materializeSessionSkillGuidancePlugin } from './session-skill-guidance-plugin.js';
import { materializeProductIdentityPlugin } from './product-identity-plugin.js';
import { materializeSkillModelPolicyPlugin } from './skill-model-policy-plugin.js';
import { materializeAgentShellPlugin } from '../environment/agent-shell.js';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { isString } from '../shared/guards.js';
import { PLUGIN_SECRETS_DIR_ENV, isPluginSecretMarker } from '../guests/plugin-secret-vault.js';

export { MANAGED_CONFIG_FILE_NAME };
const PLUGIN_RELOAD_GRACE_MS = 5_000;

const withoutPluginSecretMarkers = (entries) => entries.map((entry) => {
  if (isString(entry)) return entry;
  const options = Object.fromEntries(Object.entries(entry.options).filter(([, value]) => !isPluginSecretMarker(value)));
  return Object.keys(options).length > 0 ? { package: entry.package, options } : entry.package;
});

/**
 * Built-in OpenCode plugins OpenChamber switches off for its managed child.
 *
 * Image generation and Claude Agent are new builtins in the upgraded engine
 * and remain outside this release's existing capabilities. These controls
 * apply to the app-owned layer, with user and project overrides unchanged.
 * `opencode.browser` only works when OpenCode's own desktop app attaches a
 * browser to the session; OpenChamber does not implement that protocol, so its
 * tools always fail with `browser.disconnected` and agents conclude browsing is
 * unavailable instead of using `openchamber_web`. A project config that lists
 * `opencode.browser` still re-enables it, because that layer sits above ours.
 */
const DISABLED_BUILTIN_PLUGINS = ['-opencode.browser', '-opencode.tool.image-generate', '-opencode.provider.claude-agent'];

const retiredProviderPolicies = ['superwagie', 'unihub', 'llmrouter', 'superwagie-account-*'].map((resource) => ({
  action: 'provider.use', resource, effect: 'deny',
}));
const retiredManagedProxyPolicies = [{
  action: 'provider.use', resource: 'unihub', effect: 'deny',
}];

/**
 * The managed OpenCode config layer.
 *
 * OpenCode 2 watches every config source it reads, including the file named by
 * the `OPENCODE_CONFIG` environment variable, and reloads its plugin list when
 * that file changes. Writing OpenChamber's own plugin entries into a file we
 * own therefore makes toggling a managed tool take effect in the running
 * process — where `OPENCODE_CONFIG_CONTENT` (an environment variable) could
 * only ever change across a restart.
 *
 * The file is OpenChamber-owned and holds `plugins`: the built-in plugins
 * OpenChamber disables, then its own plugin directories; and `permissions`
 * its tools need, such as the workflow answer tool denied everywhere but in
 * the sessions that allow it. OpenCode appends every layer's permissions to
 * each agent, so ours add to the user's rules and replace none. When the
 * platform runtime is enabled it also writes the managed UniHub provider.
 * It sits above
 * the user's global `opencode.json` and below their project config, so it never
 * shadows a project-level choice.
 *
 * When the user's own environment already sets `OPENCODE_CONFIG`, that file is
 * theirs: OpenChamber does not hijack it and falls back to merging its plugins
 * into `OPENCODE_CONFIG_CONTENT`, which keeps the old restart requirement for
 * managed-tool toggles.
 *
 * @param {object} dependencies
 * @param {typeof import('node:fs/promises')} dependencies.fsPromises
 * @param {typeof import('node:path')} dependencies.path
 * @param {string} dependencies.instanceDir this server's own directory (`instance-dir.js`)
 * @param {NodeJS.ProcessEnv} [dependencies.env] environment the managed child inherits
 * @param {object|null} [dependencies.agentToolRuntime]
 * @param {object|null} [dependencies.limitFailoverRuntime] `../limit-failover/runtime.js`; its plugin calls back through the agent tool's address
 * @param {() => Promise<object|null>} dependencies.readSettings
 * @param {() => boolean} dependencies.isAgentMemoryAvailable
 * @param {() => boolean} [dependencies.isWorkflowAvailable] whether workflows ship in this build (`../workflows/feature-flag.js`)
 */
export const createManagedConfigRuntime = ({
  fsPromises,
  path,
  instanceDir,
  dataDir,
  env = process.env,
  agentToolRuntime = null,
  limitFailoverRuntime = null,
  platformModelRuntime = null,
  disablePlatformProviders = false,
  allowAccountKeyProviders = false,
  readSettings,
  isAgentMemoryAvailable = () => false,
  isWorkflowAvailable = () => false,
  listExtensionPluginDirectories = async () => [],
  listExtensionPlugins,
  getOpenCodePluginDelivery,
  getOpenCodePluginSecretSupport,
}) => {
  const filePath = path.join(instanceDir, MANAGED_CONFIG_FILE_NAME);
  let managedDir = instanceDir;
  let writing = null;
  let writeAgain = false;
  let fileMutations = Promise.resolve();
  const writtenExtensionPlugins = new Map();
  let reloadTimer;
  let pluginOptionsChanged = false;
  let closed = false;

  const mutateConfigFile = (operation) => {
    const run = fileMutations.then(operation, operation);
    fileMutations = run.catch(() => {});
    return run;
  };

  const cancelPluginReload = () => {
    if (!reloadTimer) return;
    clearTimeout(reloadTimer);
    reloadTimer = undefined;
  };

  const schedulePluginReload = (targetDir) => {
    cancelPluginReload();
    if (closed || getOpenCodePluginDelivery?.() !== 'file') return;
    const timer = setTimeout(() => {
      void mutateConfigFile(async () => {
        if (reloadTimer !== timer) return;
        reloadTimer = undefined;
        if (closed || managedDir !== targetDir || getOpenCodePluginDelivery?.() !== 'file') return;
        const now = new Date();
        await fsPromises.utimes(path.join(targetDir, MANAGED_CONFIG_FILE_NAME), now, now);
      }).catch(() => {});
    }, PLUGIN_RELOAD_GRACE_MS);
    timer.unref?.();
    reloadTimer = timer;
  };

  /** The user owns `OPENCODE_CONFIG` when their environment already set it. */
  // A config under this server's own run directory is a leftover from an
  // earlier OpenChamber instance (inherited through the shell), not a config
  // the user owns. Treat it as ours so the current instance can write its
  // plugin list and point the child at it.
  const runInstancesRoot = path.resolve(path.dirname(instanceDir));
  const ownsConfigFile = () => {
    const configured = (env.OPENCODE_CONFIG ?? '').trim();
    if (!configured) return true;
    const resolved = path.resolve(configured);
    return resolved === runInstancesRoot || resolved.startsWith(`${runInstancesRoot}${path.sep}`);
  };

  const activeRetiredPolicies = () => (allowAccountKeyProviders ? retiredManagedProxyPolicies : retiredProviderPolicies);

  const writeConfigFile = async (targetDir, { directories, extensionPlugins = [], permissions = [], titleModel = null }) => {
    const targetFilePath = path.join(targetDir, MANAGED_CONFIG_FILE_NAME);
    await fsPromises.mkdir(targetDir, { recursive: true });
    const providers = platformModelRuntime?.enabled() ? platformModelRuntime.providerConfig() : {};
    const config = { plugins: [...DISABLED_BUILTIN_PLUGINS, ...directories, ...extensionPlugins] };
    if (titleModel) config.agents = { title: { model: titleModel } };
    if (Object.keys(providers).length) config.providers = providers;
    if (permissions.length > 0) config.permissions = permissions;
    if (disablePlatformProviders) config.policies = activeRetiredPolicies();
    const text = `${JSON.stringify(config, null, 2)}\n`;
    // Temp + rename: OpenCode reacts to the write immediately, and a partial
    // read would make it drop every managed plugin until the next change.
    const tmp = `${targetFilePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fsPromises.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
      await fsPromises.rename(tmp, targetFilePath);
    } catch (error) {
      await fsPromises.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  };

  /**
   * Materialize the plugins the current settings ask for and return their
   * directories in load order, with the permission rules their tools need.
   * Directories exist on disk before the config file names them.
   */
  const materializeEnabledPlugins = async () => {
    const settings = await Promise.resolve(readSettings()).catch(() => null);
    const includeControl = settings?.agentControlToolEnabled !== false;
    const includeSchedule = settings?.agentScheduleToolEnabled !== false;
    const includeWeb = settings?.agentWebToolEnabled !== false;
    const includeMemory = isAgentMemoryAvailable() && settings?.agentMemoryToolEnabled !== false;
    const includeKnowledge = settings?.agentKnowledgeToolEnabled !== false;
    const includeLibrary = settings?.agentLibraryToolEnabled !== false;
    const includeNotify = settings?.agentNotifyToolEnabled === true;
    const includeRender = settings?.agentRenderToolEnabled !== false;
    const includeSecret = settings?.agentSecretToolEnabled !== false;
    // On by default wherever the build has workflows: the build flag is the opt-in.
    const includeWorkflow = isWorkflowAvailable() && settings?.agentWorkflowToolEnabled === true;
    const codeMode = settings?.agentToolsCodeMode === true;

    let permissions = [];
    const directories = [];
    if (agentToolRuntime && (includeControl || includeSchedule || includeWeb || includeMemory || includeKnowledge || includeLibrary || includeNotify || includeRender || includeSecret || includeWorkflow)) {
      directories.push(await agentToolRuntime.materializePlugin({ includeControl, includeSchedule, includeWeb, includeMemory, includeKnowledge, includeLibrary, includeNotify, includeRender, includeSecret, includeWorkflow, codeMode }));
      permissions = managedPermissionRules({ includeWorkflow });
    }
    // Only while an option is on: otherwise every limit error would cost the
    // plugin a round trip to hear "do nothing".
    if (agentToolRuntime && limitFailoverRuntime && isLimitFailoverConfigured(settings)) {
      directories.push(await limitFailoverRuntime.materializePlugin());
    }
    if (platformModelRuntime?.enabled()) directories.push(await platformModelRuntime.materializePlugin());
    directories.push(await materializeSessionTitlePlugin({ fsPromises, path, instanceDir }));
    directories.push(await materializeSessionSkillGuidancePlugin({ fsPromises, path, instanceDir }));
    directories.push(await materializeProductIdentityPlugin({ fsPromises, path, instanceDir }));
    directories.push(await materializeAgentShellPlugin({ fsPromises, path, instanceDir }));
    if ((allowAccountKeyProviders || platformModelRuntime?.enabled()) && !isEnterpriseMode({ env })) {
      directories.push(await materializeSkillModelPolicyPlugin({ fsPromises, path, instanceDir }));
    }
    const listedExtensionPlugins = listExtensionPlugins
      ? await listExtensionPlugins()
      : await listExtensionPluginDirectories();
    const extensionPlugins = getOpenCodePluginSecretSupport?.() === false
      ? withoutPluginSecretMarkers(listedExtensionPlugins)
      : listedExtensionPlugins;
    return { directories, extensionPlugins, permissions, titleModel: formatModelSelection(titleModelOf(settings)) };
  };

  const writeLatestConfigFile = () => {
    if (!ownsConfigFile()) return Promise.resolve();
    if (writing) {
      writeAgain = true;
      return writing;
    }
    const run = mutateConfigFile(async () => {
      do {
        writeAgain = false;
        const targetDir = managedDir;
        const enabled = await materializeEnabledPlugins();
        await writeConfigFile(targetDir, enabled);
        const previous = writtenExtensionPlugins.get(targetDir);
        writtenExtensionPlugins.set(targetDir, enabled.extensionPlugins);
        const reload = pluginOptionsChanged || (previous && !isDeepStrictEqual(previous, enabled.extensionPlugins));
        pluginOptionsChanged = false;
        if (reload && managedDir === targetDir) {
          schedulePluginReload(targetDir);
        }
      } while (writeAgain);
    });
    const tracked = run.finally(() => {
      if (writing === tracked) writing = null;
    });
    writing = tracked;
    return tracked;
  };

  /**
   * Environment for a managed OpenCode child: the callback URL and per-child
   * token are always present, so a tool enabled later in the session can still
   * call back without a restart.
   */
  const buildManagedChildEnv = async () => {
    managedDir = instanceDir;
    cancelPluginReload();
    const childEnv = {};
    if (agentToolRuntime) Object.assign(childEnv, agentToolRuntime.createChildEnv());
    if (platformModelRuntime) Object.assign(childEnv, platformModelRuntime.createChildEnv());
    if (dataDir && getOpenCodePluginSecretSupport?.() !== false) {
      childEnv[PLUGIN_SECRETS_DIR_ENV] = dataDir;
      if (env.OPENCHAMBER_PLUGIN_KEY_FILE !== undefined) childEnv.OPENCHAMBER_PLUGIN_KEY_FILE = env.OPENCHAMBER_PLUGIN_KEY_FILE;
    }
    if (ownsConfigFile()) {
      await writeLatestConfigFile();
      cancelPluginReload();
      return { ...childEnv, OPENCODE_CONFIG: filePath };
    }
    const enabled = await mutateConfigFile(() => materializeEnabledPlugins());
    let content = env.OPENCODE_CONFIG_CONTENT;
    for (const entry of [...DISABLED_BUILTIN_PLUGINS, ...enabled.directories, ...enabled.extensionPlugins]) {
      content = appendManagedPlugin(content, entry, 'managed plugin');
    }
    if (platformModelRuntime?.enabled()) {
      const config = JSON.parse(content);
      if (config.providers?.unihub || config.provider?.unihub) throw new Error('The unihub provider identifier is reserved for managed platform sessions');
      config.providers = { ...config.providers, ...platformModelRuntime.providerConfig() };
      content = JSON.stringify(config);
    }
    if (disablePlatformProviders) {
      const config = JSON.parse(content);
      if (config.policies !== undefined && !Array.isArray(config.policies)) {
        throw new Error('OPENCODE_CONFIG_CONTENT policies must be an array');
      }
      config.policies = [...(config.policies ?? []), ...activeRetiredPolicies()];
      content = JSON.stringify(config);
    }
    if (enabled.permissions.length > 0) content = appendManagedPermissions(content, enabled.permissions);
    return { ...childEnv, OPENCODE_CONFIG_CONTENT: content };
  };

  /**
   * Rewrite the managed config file after a managed-plugin setting changed, so
   * the running OpenCode picks the new plugin list up. A no-op when the user
   * owns `OPENCODE_CONFIG`; those installs still need a restart.
   *
   * @returns {Promise<{updated: boolean, reason?: string}>}
   */
  const refreshManagedConfigFile = async ({ pluginOptions = false } = {}) => {
    if (pluginOptions) pluginOptionsChanged = true;
    await writeLatestConfigFile();
    return ownsConfigFile() ? { updated: true } : { updated: false, reason: 'external-config' };
  };

  const close = () => {
    closed = true;
    cancelPluginReload();
  };

  return {
    filePath,
    ownsConfigFile,
    buildManagedChildEnv,
    refreshManagedConfigFile,
    close,
  };
};
