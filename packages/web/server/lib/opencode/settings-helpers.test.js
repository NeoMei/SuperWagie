import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_INPUT_HISTORY_LIMIT,
} from './input-history-scope.js';
import { createSettingsHelpers } from './settings-helpers.js';
import { createProjectIdFromPath } from '../projects/project-id.js';
import { isRecord, isString } from '../shared/guards.js';
import { createSettingsNormalizationRuntime } from './settings-normalization-runtime.js';

const testFilePath = fileURLToPath(import.meta.url);
const packagesWebDir = join(dirname(testFilePath), '..', '..', '..');

const createTestHelpers = (isWorkflowSupported = () => true) => createSettingsHelpers({
  isWorkflowSupported,
  normalizePathForPersistence: (value) => value,
  normalizeDirectoryPath: (value) => value,
  normalizeTunnelBootstrapTtlMs: (value) => value,
  normalizeTunnelSessionTtlMs: (value) => value,
  normalizeTunnelProvider: (value) => value,
  normalizeTunnelMode: (value) => value,
  normalizeOptionalPath: (value) => value,
  normalizeManagedRemoteTunnelHostname: (value) => value,
  normalizeManagedRemoteTunnelPresets: () => undefined,
  normalizeManagedRemoteTunnelPresetTokens: () => undefined,
  sanitizeTypographySizesPartial: () => undefined,
  normalizeStringArray: (input) => input,
  sanitizeModelRefs: () => undefined,
  sanitizeSkillCatalogs: () => undefined,
  sanitizeProjects: () => undefined,
});

const createTestHelpersWithRealSanitizers = () => {
  const runtime = createSettingsNormalizationRuntime({
    os: { homedir: () => '/home/testuser' },
    path: {
      resolve: (...args) => args[args.length - 1],
      sep: '/',
      dirname: (p) => p.split('/').slice(0, -1).join('/') || '/',
    },
    processLike: { platform: 'linux', env: {} },
    realpathSync: (p) => p,
    tunnelBootstrapTtlDefaultMs: 600000,
    tunnelBootstrapTtlMinMs: 60000,
    tunnelBootstrapTtlMaxMs: 3600000,
    tunnelSessionTtlDefaultMs: 86400000,
    tunnelSessionTtlMinMs: 3600000,
    tunnelSessionTtlMaxMs: 604800000,
  });
  return createSettingsHelpers({
    isWorkflowSupported: () => true,
    normalizePathForPersistence: (value) => value,
    normalizeDirectoryPath: (value) => value,
    normalizeTunnelBootstrapTtlMs: (value) => value,
    normalizeTunnelSessionTtlMs: (value) => value,
    normalizeTunnelProvider: (value) => value,
    normalizeTunnelMode: (value) => value,
    normalizeOptionalPath: (value) => value,
    normalizeManagedRemoteTunnelHostname: (value) => value,
    normalizeManagedRemoteTunnelPresets: () => undefined,
    normalizeManagedRemoteTunnelPresetTokens: () => undefined,
    sanitizeTypographySizesPartial: () => undefined,
    normalizeStringArray: runtime.normalizeStringArray,
    sanitizeModelRefs: runtime.sanitizeModelRefs,
    sanitizeSkillCatalogs: () => undefined,
    sanitizeProjects: () => undefined,
  });
};

describe('settings helpers', () => {
  it('migrates the legacy attachment setting and persists one explicit mode', () => {
    const helpers = createTestHelpers();
    expect(helpers.formatSettingsResponse({ savePastedImagesAsFiles: true }).attachmentSaveMode).toBe('pasted-images');
    expect(helpers.formatSettingsResponse({ savePastedImagesAsFiles: false }).attachmentSaveMode).toBe('none');
    expect(helpers.sanitizeSettingsUpdate({ attachmentSaveMode: true })).not.toHaveProperty('attachmentSaveMode');
    for (const attachmentSaveMode of ['none', 'pasted-images', 'all']) {
      const changes = helpers.sanitizeSettingsUpdate({ attachmentSaveMode });
      const persisted = helpers.mergePersistedSettings({ savePastedImagesAsFiles: true }, changes);
      expect(persisted).not.toHaveProperty('savePastedImagesAsFiles');
      expect(helpers.formatSettingsResponse(persisted).attachmentSaveMode).toBe(attachmentSaveMode);
    }
  });
  it('publishes managed workflow support independently of the stored opt-in', () => {
    const helpers = createTestHelpers();
    for (const enabled of [false, true]) {
      expect(helpers.formatSettingsResponse({ agentWorkflowToolEnabled: enabled })).toMatchObject({
        agentWorkflowFeatureAvailable: true,
        agentWorkflowToolEnabled: enabled,
      });
    }
  });

  it.each(['external OpenCode', 'skip-start OpenCode'])('keeps %s workflows unavailable despite a stored or supplied flag', () => {
    const helpers = createTestHelpers(() => false);
    expect(helpers.formatSettingsResponse({
      agentWorkflowToolEnabled: true,
      agentWorkflowFeatureAvailable: true,
    })).toMatchObject({ agentWorkflowFeatureAvailable: false, agentWorkflowToolEnabled: true });
    expect(helpers.sanitizeSettingsUpdate({ agentWorkflowFeatureAvailable: true })).toEqual({});
  });

  it('computes workflow support again for each settings response', () => {
    let supported = true;
    const helpers = createTestHelpers(() => supported);
    const settings = { agentWorkflowToolEnabled: true };
    expect(helpers.formatSettingsResponse(settings).agentWorkflowFeatureAvailable).toBe(true);
    supported = false;
    expect(helpers.formatSettingsResponse(settings).agentWorkflowFeatureAvailable).toBe(false);
    supported = true;
    expect(helpers.formatSettingsResponse(settings).agentWorkflowFeatureAvailable).toBe(true);
  });

  it('accepts Default and Custom Goal audit waits in the supported range', () => {
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({ sessionGoalAuditTimeout: 'default' })).toEqual({ sessionGoalAuditTimeout: 'default' });
    for (const seconds of [1, 3600]) {
      const custom = { sessionGoalAuditTimeout: 'custom', sessionGoalAuditTimeoutSeconds: seconds };
      expect(helpers.sanitizeSettingsUpdate(custom)).toEqual(custom);
    }
    for (const bad of [0, -5, 1.5, 3601, '60']) {
      expect(helpers.sanitizeSettingsUpdate({ sessionGoalAuditTimeoutSeconds: bad })).toEqual({});
    }
    expect(helpers.sanitizeSettingsUpdate({ sessionGoalAuditTimeout: 'forever' })).toEqual({});
  });

  it('keeps the knowledge library keys that provisioning writes', () => {
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({
      knowledgeLibraryEnabled: false,
      agentLibraryToolEnabled: true,
      embeddedKnowledgeBinaryPath: '/x/server',
      embeddedKnowledgePort: 17808,
      embeddedKnowledgeTenantId: 2,
      embeddedKnowledgeApiKey: ' token ',
      embeddedKnowledgeBaseId: 'kb-1',
      embeddedKnowledgeLocalEmail: 'a@b.c',
      embeddedKnowledgeLocalPassword: 'pw',
      embeddedKnowledgeDefaultsVersion: 2,
      embeddedKnowledgeDeepSeekApiKey: ' ds-key ',
    })).toEqual({
      knowledgeLibraryEnabled: false,
      agentLibraryToolEnabled: true,
      embeddedKnowledgeBinaryPath: '/x/server',
      embeddedKnowledgePort: 17808,
      embeddedKnowledgeTenantId: 2,
      embeddedKnowledgeApiKey: 'token',
      embeddedKnowledgeBaseId: 'kb-1',
      embeddedKnowledgeLocalEmail: 'a@b.c',
      embeddedKnowledgeLocalPassword: 'pw',
      embeddedKnowledgeDefaultsVersion: 2,
      embeddedKnowledgeDeepSeekApiKey: 'ds-key',
    });
  });

  it('sanitizes the optional GitLab OAuth client ID', () => {
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({ gitlabClientId: ' client-id ' })).toEqual({ gitlabClientId: 'client-id' });
    expect(helpers.sanitizeSettingsUpdate({ gitlabClientId: '' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ gitlabClientId: 42 })).toEqual({});
  });

  it('keeps the machine of the Docker over SSH place as an SSH destination, and takes it away with an empty string', () => {
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({ isolatedSpacesSshHost: ' debian-box ' })).toEqual({ isolatedSpacesSshHost: 'debian-box' });
    expect(helpers.sanitizeSettingsUpdate({ isolatedSpacesSshHost: 'me@box.local:2222' })).toEqual({ isolatedSpacesSshHost: 'me@box.local:2222' });
    expect(helpers.sanitizeSettingsUpdate({ isolatedSpacesSshHost: '' })).toEqual({ isolatedSpacesSshHost: '' });
    // Anything `ssh` would read as an option or a command is not a destination.
    for (const bad of ['-oProxyCommand=evil', 'box -p 22', 'box;rm', 'ssh://box', 42]) {
      expect(helpers.sanitizeSettingsUpdate({ isolatedSpacesSshHost: bad }), String(bad)).toEqual({});
    }
  });

  it('forgets the last directory when asked with an empty string', () => {
    // Removing the last project sends this. A kept last directory would be
    // turned back into a project on the next read and warmed at every start.
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({ lastDirectory: '' })).toEqual({ lastDirectory: '' });
    expect(helpers.sanitizeSettingsUpdate({ lastDirectory: '/home/testuser/project' })).toEqual({ lastDirectory: '/home/testuser/project' });
    expect(helpers.sanitizeSettingsUpdate({ lastDirectory: 42 })).toEqual({});
  });

  it('round-trips section order and preserves it across unrelated writes', () => {
    const helpers = createTestHelpers();
    const changes = helpers.sanitizeSettingsUpdate({ workStatusSectionOrder: ['mcp', 'session', 'mcp', null, ''] });
    expect(changes.workStatusSectionOrder).toEqual(['mcp', 'session']);
    const saved = helpers.mergePersistedSettings({}, changes);
    const reloaded = helpers.formatSettingsResponse(JSON.parse(JSON.stringify(saved)));
    expect(reloaded.workStatusSectionOrder).toEqual(['mcp', 'session']);
    const next = helpers.mergePersistedSettings(reloaded, helpers.sanitizeSettingsUpdate({ workStatusPanelEnabled: false }));
    expect(helpers.formatSettingsResponse(next).workStatusSectionOrder).toEqual(['mcp', 'session']);
    expect(helpers.sanitizeSettingsUpdate({ workStatusSectionOrder: 'bad' }).workStatusSectionOrder).toBeUndefined();
    expect(helpers.sanitizeSettingsUpdate({ workStatusSectionOrder: [] }).workStatusSectionOrder).toEqual([]);
  });
  it('round-trips telemetry opt-in with the hidden list and preserves it across unrelated writes', () => {
    const helpers = createTestHelpers();
    const legacy = helpers.sanitizeSettingsUpdate({ workStatusHiddenSections: [] });
    expect(legacy.workStatusHiddenSectionsExplicit).toBeUndefined();
    const changes = helpers.sanitizeSettingsUpdate({ workStatusHiddenSections: [], workStatusHiddenSectionsExplicit: true });
    const saved = helpers.mergePersistedSettings(legacy, changes);
    const reloaded = helpers.formatSettingsResponse(JSON.parse(JSON.stringify(saved)));
    expect(reloaded.workStatusHiddenSections).toEqual([]);
    expect(reloaded.workStatusHiddenSectionsExplicit).toBe(true);
    const next = helpers.mergePersistedSettings(reloaded, helpers.sanitizeSettingsUpdate({ workStatusPanelEnabled: false }));
    expect(helpers.formatSettingsResponse(next).workStatusHiddenSectionsExplicit).toBe(true);
    expect(helpers.sanitizeSettingsUpdate({ workStatusHiddenSectionsExplicit: 'true' }).workStatusHiddenSectionsExplicit).toBeUndefined();
  });
  it('imports from the packed @openchamber/web tarball without escaping the published package', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'settings-helpers-pack-'));
    const packDir = join(tempRoot, 'pack');
    const extractDir = join(tempRoot, 'extract');

    try {
      mkdirSync(packDir);
      mkdirSync(extractDir);
      // The package contents are already staged in this checkout. Running
      // npm's prepack hook here would rebuild native presentation runtimes and
      // make this boundary test depend on a platform-specific build worker.
      execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--offline', '--no-update-notifier', '--pack-destination', packDir], {
        cwd: packagesWebDir,
        stdio: 'pipe',
      });

      const tarballName = readdirSync(packDir).find((entry) => entry.endsWith('.tgz'));
      expect(tarballName).toBeTruthy();

      execFileSync('tar', ['-xzf', join(packDir, tarballName), '-C', extractDir], {
        stdio: 'pipe',
      });
      // An install resolves the package's declared dependencies (zod and the
      // rest) from node_modules; only relative imports must stay inside it.
      // Mirror the workspace layout: package-local modules first, then the
      // hoisted root ones.
      const linkModules = (from, to) => {
        if (existsSync(from)) symlinkSync(from, to, 'dir');
      };
      linkModules(join(packagesWebDir, 'node_modules'), join(extractDir, 'package', 'node_modules'));
      linkModules(join(packagesWebDir, '..', '..', 'node_modules'), join(extractDir, 'node_modules'));

      const extractedModule = await import(
        pathToFileURL(join(extractDir, 'package', 'server', 'lib', 'opencode', 'settings-helpers.js')).href
      );

      const helpers = extractedModule.createSettingsHelpers({
        isWorkflowSupported: () => true,
        normalizePathForPersistence: (value) => value,
        normalizeDirectoryPath: (value) => value,
        normalizeTunnelBootstrapTtlMs: (value) => value,
        normalizeTunnelSessionTtlMs: (value) => value,
        normalizeTunnelProvider: (value) => value,
        normalizeTunnelMode: (value) => value,
        normalizeOptionalPath: (value) => value,
        normalizeManagedRemoteTunnelHostname: (value) => value,
        normalizeManagedRemoteTunnelPresets: () => undefined,
        normalizeManagedRemoteTunnelPresetTokens: () => undefined,
        sanitizeTypographySizesPartial: () => undefined,
        normalizeStringArray: (input) => input,
        sanitizeModelRefs: () => undefined,
        sanitizeSkillCatalogs: () => undefined,
        sanitizeProjects: () => undefined,
      });

      expect(helpers.sanitizeSettingsUpdate({ inputHistoryScope: 'global' })).toEqual({
        inputHistoryScope: 'global',
      });
      expect(helpers.sanitizeSettingsUpdate({ inputHistoryScope: 'session' })).toEqual({
        inputHistoryScope: 'session',
      });
      expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 40 })).toEqual({
        inputHistoryLimit: 40,
      });
      expect(helpers.formatSettingsResponse({})).toMatchObject({
        inputHistoryScope: 'session',
        inputHistoryLimit: DEFAULT_INPUT_HISTORY_LIMIT,
      });
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it('accepts only booleans for draft starter visibility', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ draftStartersVisible: true })).toEqual({ draftStartersVisible: true });
    expect(helpers.sanitizeSettingsUpdate({ draftStartersVisible: false })).toEqual({ draftStartersVisible: false });
    expect(helpers.sanitizeSettingsUpdate({ draftStartersVisible: 'false' })).toEqual({});
  });

  it('keeps known selection quick reply icons, caps the list and drops malformed entries', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({
      selectionQuickReplies: [
        { icon: 'thumb-up', prompt: 'Sounds good' },
        { icon: 'question-mark', prompt: 'x'.repeat(1200) },
        { icon: 'unknown', prompt: 'dropped' },
        { icon: 'bug', prompt: 42 },
        { icon: 'fire', prompt: 'a' },
        { icon: 'book-open', prompt: 'b' },
        { icon: 'search', prompt: 'c' },
        { icon: 'sparkling', prompt: 'd' },
      ],
    })).toEqual({
      selectionQuickReplies: [
        { icon: 'thumb-up', prompt: 'Sounds good' },
        { icon: 'fire', prompt: 'a' },
        { icon: 'book-open', prompt: 'b' },
        { icon: 'search', prompt: 'c' },
        { icon: 'sparkling', prompt: 'd' },
      ],
    });
    expect(helpers.sanitizeSettingsUpdate({ selectionQuickReplies: [] })).toEqual({ selectionQuickReplies: [] });
    expect(helpers.sanitizeSettingsUpdate({ selectionQuickReplies: [{ icon: 'check', prompt: 'Use this version' }] }))
      .toEqual({ selectionQuickReplies: [{ icon: 'check', prompt: 'Use this version' }] });
    expect(helpers.sanitizeSettingsUpdate({ selectionQuickReplies: [{ icon: 'checkbox-circle', prompt: 'Use this version' }] }))
      .toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ selectionQuickReplies: 'thumb-up' })).toEqual({});
  });

  it('sanitizes both Enter settings independently', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ enterToSend: true })).toEqual({ enterToSend: true });
    expect(helpers.sanitizeSettingsUpdate({ enterToSendConfigured: false })).toEqual({ enterToSendConfigured: false });
    expect(helpers.sanitizeSettingsUpdate({ enterToSend: 'true', enterToSendConfigured: 1 })).toEqual({});
  });

  it('sanitizes shared sidebar display preferences', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({
      sidebarProjectDisplayMode: 'single',
      sidebarViewMode: 'timeline',
      sidebarProjectSortOrder: 'z-a',
      sidebarShowChatsSection: false,
    })).toEqual({
      sidebarProjectDisplayMode: 'single',
      sidebarViewMode: 'timeline',
      sidebarProjectSortOrder: 'z-a',
      sidebarShowChatsSection: false,
    });
    expect(helpers.sanitizeSettingsUpdate({
      sidebarProjectDisplayMode: 'grid',
      sidebarViewMode: 'grid',
      sidebarProjectSortOrder: 'random',
      sidebarShowChatsSection: 'false',
    })).toEqual({});
  });

  it('keeps every interface language and nothing else', () => {
    const helpers = createTestHelpers();
    // The server cannot import `packages/ui`, so its list is compared with the
    // interface's own here: a language added there and not on the server would
    // never be saved, and would quietly reset again after a restart.
    const source = readFileSync(fileURLToPath(new URL('../../../../ui/src/lib/i18n/runtime.ts', import.meta.url)), 'utf8');
    const match = source.match(/export const LOCALES = \[([^\]]*)\]/);
    if (!match) throw new Error('Could not find LOCALES in the UI i18n runtime');
    const interfaceLocales = match[1].split(',').map((entry) => entry.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);

    expect(interfaceLocales.length).toBeGreaterThan(1);
    for (const locale of interfaceLocales) {
      expect(helpers.sanitizeSettingsUpdate({ locale })).toEqual({ locale });
    }
    expect(helpers.sanitizeSettingsUpdate({ locale: 'xx' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ locale: ['uk'] })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ locale: 1 })).toEqual({});
  });

  it('migrates retired interface languages to Simplified Chinese', () => {
    const helpers = createTestHelpers();
    for (const locale of ['de', 'fr', 'nl', 'zh-TW', 'uk', 'es', 'pt-BR', 'ko', 'pl', 'ja', 'tr', 'ar', 'he']) {
      expect(helpers.sanitizeSettingsUpdate({ locale })).toEqual({ locale: 'zh-CN' });
    }
  });

  it('persists valid tool JSON view modes', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ toolJsonViewMode: 'summary' })).toEqual({ toolJsonViewMode: 'summary' });
    expect(helpers.sanitizeSettingsUpdate({ toolJsonViewMode: 'formatted' })).toEqual({ toolJsonViewMode: 'formatted' });
    expect(helpers.sanitizeSettingsUpdate({ toolJsonViewMode: 'raw' })).toEqual({ toolJsonViewMode: 'raw' });
    expect(helpers.sanitizeSettingsUpdate({ toolJsonViewMode: 'unknown' })).toEqual({});
  });

  it('accepts only booleans for wide chat layout', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ wideChatLayoutEnabled: true })).toEqual({ wideChatLayoutEnabled: true });
    expect(helpers.sanitizeSettingsUpdate({ wideChatLayoutEnabled: false })).toEqual({ wideChatLayoutEnabled: false });
    expect(helpers.sanitizeSettingsUpdate({ wideChatLayoutEnabled: 'true' })).toEqual({});
  });

  it('accepts only booleans for collapsible user messages', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ collapsibleUserMessages: true })).toEqual({ collapsibleUserMessages: true });
    expect(helpers.sanitizeSettingsUpdate({ collapsibleUserMessages: false })).toEqual({ collapsibleUserMessages: false });
    expect(helpers.sanitizeSettingsUpdate({ collapsibleUserMessages: 'true' })).toEqual({});
  });

  it('sanitizes and returns the persisted editor font size', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ editorFontSize: 20.6 })).toEqual({ editorFontSize: 21 });
    expect(helpers.sanitizeSettingsUpdate({ editorFontSize: 8 })).toEqual({ editorFontSize: 9 });
    expect(helpers.sanitizeSettingsUpdate({ editorFontSize: 33 })).toEqual({ editorFontSize: 32 });
    expect(helpers.sanitizeSettingsUpdate({ editorFontSize: Number.NaN })).toEqual({});
    expect(helpers.formatSettingsResponse({ editorFontSize: 20 })).toMatchObject({ editorFontSize: 20 });
  });

  it('accepts messageStreamTransport as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ messageStreamTransport: 'ws' })).toEqual({
      messageStreamTransport: 'ws',
    });
    expect(helpers.sanitizeSettingsUpdate({ messageStreamTransport: 'sse' })).toEqual({
      messageStreamTransport: 'sse',
    });
    expect(helpers.sanitizeSettingsUpdate({ messageStreamTransport: 'auto' })).toEqual({
      messageStreamTransport: 'auto',
    });
  });

  it('rejects invalid messageStreamTransport values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ messageStreamTransport: 'websocket' })).toEqual({});
  });

  it('accepts inputHistoryScope as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ inputHistoryScope: 'global' })).toEqual({
      inputHistoryScope: 'global',
    });
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryScope: 'session' })).toEqual({
      inputHistoryScope: 'session',
    });
  });

  it('accepts valid inputHistoryLimit values as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 1 })).toEqual({
      inputHistoryLimit: 1,
    });
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 40 })).toEqual({
      inputHistoryLimit: 40,
    });
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 100 })).toEqual({
      inputHistoryLimit: 100,
    });
  });

  it('rejects invalid inputHistoryLimit values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 0 })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 101 })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: 1.5 })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: '40' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: Number.NaN })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: Number.POSITIVE_INFINITY })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ inputHistoryLimit: Number.NEGATIVE_INFINITY })).toEqual({});
  });

  it('rejects invalid inputHistoryScope values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ inputHistoryScope: 'workspace' })).toEqual({});
  });

  it('defaults inputHistoryScope to session in formatted settings responses', () => {
    const helpers = createTestHelpers();

    expect(helpers.formatSettingsResponse({ inputHistoryScope: 'global' })).toMatchObject({
      inputHistoryScope: 'global',
    });
    expect(helpers.formatSettingsResponse({})).toMatchObject({
      inputHistoryScope: 'session',
    });
  });

  it('defaults missing inputHistoryLimit to 40 in formatted settings responses and preserves valid values', () => {
    const helpers = createTestHelpers();

    expect(helpers.formatSettingsResponse({})).toMatchObject({
      inputHistoryLimit: DEFAULT_INPUT_HISTORY_LIMIT,
    });
    expect(helpers.formatSettingsResponse({ inputHistoryLimit: 1 })).toMatchObject({
      inputHistoryLimit: 1,
    });
    expect(helpers.formatSettingsResponse({ inputHistoryLimit: 100 })).toMatchObject({
      inputHistoryLimit: 100,
    });
  });

  it('sanitizes the persisted terminal shell', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ terminalShell: ' ZSH ' })).toEqual({ terminalShell: 'zsh' });
    expect(helpers.sanitizeSettingsUpdate({ terminalShell: 'auto' })).toEqual({ terminalShell: 'auto' });
    expect(helpers.sanitizeSettingsUpdate({ terminalShell: '/bin/zsh' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ terminalShell: 'zsh -c whoami' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ terminalLoginShells: [' ZSH ', 'bash', 'zsh', '/bin/fish', 42] })).toEqual({
      terminalLoginShells: ['zsh', 'bash'],
    });
    expect(helpers.sanitizeSettingsUpdate({ terminalLoginShells: [] })).toEqual({ terminalLoginShells: [] });
  });

  it('accepts desktopLanAccessEnabled as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopLanAccessEnabled: true })).toEqual({
      desktopLanAccessEnabled: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopLanAccessEnabled: false })).toEqual({
      desktopLanAccessEnabled: false,
    });
  });

  it('accepts desktopKeepAwakeEnabled as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopKeepAwakeEnabled: true })).toEqual({
      desktopKeepAwakeEnabled: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopKeepAwakeEnabled: false })).toEqual({
      desktopKeepAwakeEnabled: false,
    });
  });

  it('accepts desktopMinimizeToTrayEnabled as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopMinimizeToTrayEnabled: true })).toEqual({
      desktopMinimizeToTrayEnabled: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopMinimizeToTrayEnabled: false })).toEqual({
      desktopMinimizeToTrayEnabled: false,
    });
  });

  it('accepts desktopMacMenuBarEnabled as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopMacMenuBarEnabled: true })).toEqual({
      desktopMacMenuBarEnabled: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopMacMenuBarEnabled: false })).toEqual({
      desktopMacMenuBarEnabled: false,
    });
    expect(helpers.formatSettingsResponse({ desktopMacMenuBarEnabled: false })).toMatchObject({
      desktopMacMenuBarEnabled: false,
    });
  });

  it('normalizes desktopWindowControlsPosition and maps legacy auto to right', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsPosition: 'left' })).toEqual({
      desktopWindowControlsPosition: 'left',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsPosition: 'right' })).toEqual({
      desktopWindowControlsPosition: 'right',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsPosition: 'auto' })).toEqual({
      desktopWindowControlsPosition: 'right',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsPosition: 'center' })).toEqual({});
  });

  it('sanitizes desktopWindowControlsStyle and rejects unknown values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsStyle: 'classic' })).toEqual({
      desktopWindowControlsStyle: 'classic',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsStyle: 'traffic-lights' })).toEqual({
      desktopWindowControlsStyle: 'traffic-lights',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsStyle: 'macos' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ desktopWindowControlsStyle: 'auto' })).toEqual({});
  });

  it('sanitizes the persisted permission auto-accept policy', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({
      permissionAutoAccept: {
        sessions: { root: true, child: false, guarded: 'safety', open: 'auto', manual: 'ask', invalid: 'true' },
      },
    })).toEqual({
      permissionAutoAccept: {
        sessions: { root: true, child: false, guarded: 'safety', open: 'auto', manual: 'ask' },
        revision: 0,
      },
    });
  });

  it('accepts only a known default permission mode', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ permissionDefaultMode: 'safety' })).toEqual({ permissionDefaultMode: 'safety' });
    expect(helpers.sanitizeSettingsUpdate({ permissionDefaultMode: 'always' })).toEqual({});
  });

  it('accepts desktopUiPassword as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ desktopUiPassword: ' secret ' })).toEqual({
      desktopUiPassword: 'secret',
    });
    expect(helpers.sanitizeSettingsUpdate({ desktopUiPassword: '' })).toEqual({
      desktopUiPassword: '',
    });
  });

  it('accepts mobileKeyboardMode as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ mobileKeyboardMode: 'native' })).toEqual({
      mobileKeyboardMode: 'native',
    });
    expect(helpers.sanitizeSettingsUpdate({ mobileKeyboardMode: 'resize-content' })).toEqual({
      mobileKeyboardMode: 'resize-content',
    });
    expect(helpers.sanitizeSettingsUpdate({ mobileKeyboardMode: ' resize-content ' })).toEqual({
      mobileKeyboardMode: 'resize-content',
    });
  });

  it('rejects invalid mobileKeyboardMode values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ mobileKeyboardMode: 'fixed-layout' })).toEqual({});
  });

  it('accepts collapsibleThinkingBlocks as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ collapsibleThinkingBlocks: true })).toEqual({
      collapsibleThinkingBlocks: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ collapsibleThinkingBlocks: false })).toEqual({
      collapsibleThinkingBlocks: false,
    });
  });

  it('accepts shortcut overrides as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({
      shortcutOverrides: {
        open_settings: 'mod+comma',
        new_chat: '__unassigned__',
        invalid: 123,
        empty: '',
      },
    })).toEqual({
      shortcutOverrides: {
        open_settings: 'mod+comma',
        new_chat: '__unassigned__',
      },
    });
  });

  it('preserves empty shortcut overrides when resetting all shortcuts', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ shortcutOverrides: {} })).toEqual({
      shortcutOverrides: {},
    });
  });

  it('accepts OpenCode update notification preference as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ showOpenCodeUpdateNotifications: false })).toEqual({
      showOpenCodeUpdateNotifications: false,
    });
    expect(helpers.sanitizeSettingsUpdate({ showOpenCodeUpdateNotifications: true })).toEqual({
      showOpenCodeUpdateNotifications: true,
    });
  });

  it('accepts and rejects invalid Enter-to-send preference values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ enterToSend: true, enterToSendConfigured: true })).toEqual({
      enterToSend: true,
      enterToSendConfigured: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ enterToSend: false, enterToSendConfigured: true })).toEqual({
      enterToSend: false,
      enterToSendConfigured: true,
    });
    expect(helpers.sanitizeSettingsUpdate({ enterToSend: false, enterToSendConfigured: false })).toEqual({
      enterToSend: false,
      enterToSendConfigured: false,
    });
    expect(helpers.sanitizeSettingsUpdate({ enterToSend: 'true' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ enterToSend: 1 })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ enterToSendConfigured: 'true' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ enterToSendConfigured: 1 })).toEqual({});
  });

  it('accepts dismissed OpenCode update toast version as a persisted shared setting', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ openCodeUpdateToastDismissedVersion: ' 1.16.0 ' })).toEqual({
      openCodeUpdateToastDismissedVersion: '1.16.0',
    });
    expect(helpers.sanitizeSettingsUpdate({ openCodeUpdateToastDismissedVersion: '' })).toEqual({
      openCodeUpdateToastDismissedVersion: '',
    });
  });

  it('rejects non-boolean collapsibleThinkingBlocks values', () => {
    const helpers = createTestHelpers();

    expect(helpers.sanitizeSettingsUpdate({ collapsibleThinkingBlocks: 'true' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ collapsibleThinkingBlocks: 1 })).toEqual({});
  });

  it('defaults mobile push suppression to false and round-trips both boolean values', () => {
    const helpers = createTestHelpers();
    expect(helpers.formatSettingsResponse({}).suppressMobilePushWhileDesktopActive).toBe(false);
    expect(helpers.sanitizeSettingsUpdate({ suppressMobilePushWhileDesktopActive: 'true' })).not.toHaveProperty('suppressMobilePushWhileDesktopActive');
    let settings = {};
    for (const enabled of [true, false]) {
      settings = helpers.mergePersistedSettings(settings, helpers.sanitizeSettingsUpdate({ suppressMobilePushWhileDesktopActive: enabled }));
      expect(helpers.formatSettingsResponse(JSON.parse(JSON.stringify(settings))).suppressMobilePushWhileDesktopActive).toBe(enabled);
    }
  });

  it('shows reasoning by default when the profile has no saved preference', () => {
    const helpers = createTestHelpers();

    expect(helpers.formatSettingsResponse({}).showReasoningTraces).toBe(true);
  });

  it('keeps an explicit reasoning opt-out through save and response formatting', () => {
    const helpers = createTestHelpers();
    const changes = helpers.sanitizeSettingsUpdate({ showReasoningTraces: false });
    const saved = helpers.mergePersistedSettings({}, changes);

    expect(helpers.formatSettingsResponse(saved).showReasoningTraces).toBe(false);
  });

  it('includes collapsibleThinkingBlocks in formatSettingsResponse', () => {
    const helpers = createTestHelpers();

    const response = helpers.formatSettingsResponse({ collapsibleThinkingBlocks: false });
    expect(response.collapsibleThinkingBlocks).toBe(false);

    const responseTrue = helpers.formatSettingsResponse({ collapsibleThinkingBlocks: true });
    expect(responseTrue.collapsibleThinkingBlocks).toBe(true);
  });

  it('defaults collapsibleThinkingBlocks to true in formatSettingsResponse when absent', () => {
    const helpers = createTestHelpers();

    const response = helpers.formatSettingsResponse({});
    expect(response.collapsibleThinkingBlocks).toBe(true);
  });

  it('defaults agentMemoryToolEnabled to true in formatSettingsResponse and preserves explicit false', () => {
    const helpers = createTestHelpers();

    expect(helpers.formatSettingsResponse({}).agentMemoryToolEnabled).toBe(true);
    expect(helpers.formatSettingsResponse({
      agentMemoryToolEnabled: false,
      agentMemoryToolDefaultEnabledMigrated: true,
    })).toMatchObject({ agentMemoryToolEnabled: false });
    expect(helpers.formatSettingsResponse({
      agentMemoryToolEnabled: true,
      agentMemoryToolDefaultEnabledMigrated: true,
    })).not.toHaveProperty('agentMemoryToolDefaultEnabledMigrated');
  });

  it('includes transient desktop LAN access runtime status in desktop settings response', () => {
    const helpers = createTestHelpers();
    const previousRuntime = process.env.OPENCHAMBER_RUNTIME;
    const previousActive = process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_ACTIVE;
    const previousReason = process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON;
    try {
      process.env.OPENCHAMBER_RUNTIME = 'desktop';
      process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_ACTIVE = 'false';
      process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON = 'missing-password';

      const response = helpers.formatSettingsResponse({ desktopLanAccessEnabled: true });
      expect(response.desktopLanAccessActive).toBe(false);
      expect(response.desktopLanAccessBlockedReason).toBe('missing-password');
    } finally {
      if (typeof previousRuntime === 'string') process.env.OPENCHAMBER_RUNTIME = previousRuntime;
      else delete process.env.OPENCHAMBER_RUNTIME;
      if (typeof previousActive === 'string') process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_ACTIVE = previousActive;
      else delete process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_ACTIVE;
      if (typeof previousReason === 'string') process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON = previousReason;
      else delete process.env.OPENCHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON;
    }
  });

  describe('previously-dropped model selector persistence fields', () => {
    it('round-trips hiddenModels through the sanitizer', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      const input = [
        { providerID: 'anthropic', modelID: 'claude-opus-4' },
        { providerID: 'openai', modelID: 'gpt-5' },
      ];

      expect(helpers.sanitizeSettingsUpdate({ hiddenModels: input })).toEqual({
        hiddenModels: input,
      });
    });

    it('handles empty hiddenModels the same way as empty favoriteModels', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      const hiddenResult = helpers.sanitizeSettingsUpdate({ hiddenModels: [] });
      const favoriteResult = helpers.sanitizeSettingsUpdate({ favoriteModels: [] });

      expect(hiddenResult.hiddenModels).toEqual([]);
      expect(favoriteResult.favoriteModels).toEqual([]);
      expect(hiddenResult.hiddenModels).toEqual(favoriteResult.favoriteModels);
    });

    it('keeps custom provider icons it knows and drops the rest entry by entry', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      expect(helpers.sanitizeSettingsUpdate({
        customProviderIcons: { 'campus-llm': 'cloud', other: 'rocket', '': 'server', local: 'ai' },
      })).toEqual({ customProviderIcons: { 'campus-llm': 'cloud', local: 'ai' } });
    });

    it('round-trips collapsedModelProviders and recentAgents as string arrays', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ collapsedModelProviders: ['anthropic', 'openai'] })).toEqual({
        collapsedModelProviders: ['anthropic', 'openai'],
      });
      expect(helpers.sanitizeSettingsUpdate({ recentAgents: ['build', 'plan'] })).toEqual({
        recentAgents: ['build', 'plan'],
      });
      expect(helpers.sanitizeSettingsUpdate({ favoriteAgents: ['build', 'incident'] })).toEqual({
        favoriteAgents: ['build', 'incident'],
      });
    });

    it('round-trips recentEfforts as a Record<string, string[]>', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      const input = {
        'anthropic/claude-opus-4': ['high', 'default'],
        'openai/gpt-5': ['low'],
      };

      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: input })).toEqual({
        recentEfforts: input,
      });
    });

    it('rejects garbage hiddenModels input the same way sanitizeModelRefs rejects bad refs', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ hiddenModels: 'not-an-array' })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ hiddenModels: null })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ hiddenModels: 123 })).toEqual({});
      expect(
        helpers.sanitizeSettingsUpdate({
          hiddenModels: [
            { providerID: 'anthropic' },
            { modelID: 'gpt-5' },
            'not-an-object',
            null,
            { providerID: '  ', modelID: 'x' },
            { providerID: 'openai', modelID: '' },
          ],
        })
      ).toEqual({ hiddenModels: [] });
    });

    it('rejects garbage collapsedModelProviders and recentAgents input', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ collapsedModelProviders: 'anthropic' })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ collapsedModelProviders: null })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentAgents: 42 })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentAgents: { build: 1 } })).toEqual({});
    });

    it('rejects garbage recentEfforts input', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: 'not-an-object' })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: [] })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: null })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: { 'anthropic/claude-opus-4': 'high' } })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: { '': ['high'] } })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: { 'anthropic/claude-opus-4': [] } })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ recentEfforts: { 'anthropic/claude-opus-4': [123, ''] } })).toEqual({});
    });

    it('persists only boolean system prompt optimization values', () => {
      const helpers = createTestHelpersWithRealSanitizers();

    });

    it('survives a full settings.json payload containing all four previously-dropped fields (regression)', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      const payload = {
        themeId: 'default',
        hiddenModels: [
          { providerID: 'anthropic', modelID: 'claude-opus-4' },
          { providerID: 'openai', modelID: 'gpt-5' },
        ],
        collapsedModelProviders: ['anthropic', 'openai'],
        recentAgents: ['build', 'plan'],
        recentEfforts: {
          'anthropic/claude-opus-4': ['high', 'default'],
          'openai/gpt-5': ['low'],
        },
        favoriteModels: [{ providerID: 'anthropic', modelID: 'claude-haiku-4' }],
        recentModels: [{ providerID: 'openai', modelID: 'gpt-5' }],
      };

      const sanitized = helpers.sanitizeSettingsUpdate(payload);

      expect(sanitized.hiddenModels).toEqual(payload.hiddenModels);
      expect(sanitized.collapsedModelProviders).toEqual(payload.collapsedModelProviders);
      expect(sanitized.recentAgents).toEqual(payload.recentAgents);
      expect(sanitized.recentEfforts).toEqual(payload.recentEfforts);
      expect(sanitized.favoriteModels).toEqual(payload.favoriteModels);
      expect(sanitized.recentModels).toEqual(payload.recentModels);
    });
  });

  describe('session retention settings persistence', () => {
    it('round-trips archived-only retention and rejects non-boolean values', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      for (const sessionRetentionOnlyArchived of [true, false]) {
        expect(helpers.sanitizeSettingsUpdate({ sessionRetentionOnlyArchived })).toEqual({ sessionRetentionOnlyArchived });
      }
      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionOnlyArchived: 'true' })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionOnlyArchived: null })).toEqual({});
    });
    it('round-trips sessionRetentionAction archive and delete through the sanitizer', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionAction: 'archive' })).toEqual({
        sessionRetentionAction: 'archive',
      });
      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionAction: 'delete' })).toEqual({
        sessionRetentionAction: 'delete',
      });
    });

    it('rejects invalid sessionRetentionAction values', () => {
      const helpers = createTestHelpersWithRealSanitizers();

      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionAction: 'remove' })).toEqual({});
      expect(helpers.sanitizeSettingsUpdate({ sessionRetentionAction: true })).toEqual({});
    });

    it('survives a full settings payload containing sessionRetentionAction (regression)', () => {
      const helpers = createTestHelpersWithRealSanitizers();
      const payload = {
        autoDeleteEnabled: true,
        autoDeleteAfterDays: 60,
        sessionRetentionAction: 'delete',
        sessionRetentionOnlyArchived: true,
      };

      const sanitized = helpers.sanitizeSettingsUpdate(payload);

      expect(sanitized.autoDeleteEnabled).toBe(true);
      expect(sanitized.autoDeleteAfterDays).toBe(60);
      expect(sanitized.sessionRetentionAction).toBe('delete');
      expect(sanitized.sessionRetentionOnlyArchived).toBe(true);
    });
  });
});

describe('settings registry gate', () => {
  it('round-trips selection quick replies and keeps the legacy approval text readable for migration', () => {
    const helpers = createTestHelpers();
    for (const replies of [[{ icon: 'thumb-up', prompt: 'Sounds good' }], []]) {
      const changes = helpers.sanitizeSettingsUpdate({ selectionQuickReplies: replies });
      const stored = helpers.mergePersistedSettings({ selectionQuickReplies: [{ icon: 'bug', prompt: 'previous' }] }, changes);
      const response = helpers.formatSettingsResponse(JSON.parse(JSON.stringify(stored)));
      expect(response.selectionQuickReplies).toEqual(replies);
    }
    const invalid = helpers.sanitizeSettingsUpdate({ selectionQuickReplies: null });
    expect(helpers.mergePersistedSettings({ selectionQuickReplies: [{ icon: 'bug', prompt: 'previous' }] }, invalid).selectionQuickReplies)
      .toEqual([{ icon: 'bug', prompt: 'previous' }]);
    const legacy = helpers.sanitizeSettingsUpdate({ selectionApprovalText: 'Keep this' });
    expect(helpers.formatSettingsResponse(JSON.parse(JSON.stringify(helpers.mergePersistedSettings({}, legacy)))).selectionApprovalText).toBe('Keep this');
  });

  const registryPath = join(dirname(testFilePath), 'settings-registry.json');
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
  const persistableKeys = Object.entries(registry.fields)
    .filter(([, field]) => !field.computed && !field.local && field.owner !== 'desktop-shell')
    .map(([key]) => key);

  // One valid value per persistable registry key. The test below fails when a
  // key is added to the registry without a line here, and when the sanitizer
  // stops accepting a key the registry still lists — that is the drift the
  // registry exists to end.
  const validValues = {
    themeId: 'openchamber-dark', locale: 'zh-CN', useSystemTheme: true, themeVariant: 'dark', lightThemeId: 'openchamber-light', darkThemeId: 'openchamber-dark',
    splashBgLight: '#fff', splashFgLight: '#000', splashBgDark: '#000', splashFgDark: '#fff',
    lastDirectory: '/home/testuser/project', homeDirectory: '/home/testuser', opencodeBinary: '/usr/local/bin/opencode',
    projects: [{ id: 'p', path: '/home/testuser/project' }], activeProjectId: 'p',
    securityScopedBookmarks: ['bookmark'], pinnedDirectories: ['/home/testuser/project'],
    desktopLanAccessEnabled: true, desktopKeepAwakeEnabled: true, desktopMinimizeToTrayEnabled: true, desktopMacMenuBarEnabled: true, desktopLinuxNativeFrame: true, sidebarShowChatsSection: false, sidebarShowWorkSection: false, sidebarShowPinnedSection: true, sidebarDetailedZoneRows: true,
    desktopUiPassword: 'secret', githubClientId: 'client', githubScopes: 'repo', gitlabClientId: 'gitlab-client', skillCatalogs: [{ id: 'c', label: 'C', source: 'https://x' }],
    defaultGitIdentityId: 'global', permissionAutoAccept: { sessions: { s: true }, revision: 1 }, permissionDefaultMode: 'safety', messageSearchEnabled: true, messageSearchReasoningEnabled: true, knowledgeLibraryEnabled: true, agentLibraryToolEnabled: true, embeddedKnowledgeBinaryPath: '/x/server', embeddedKnowledgePort: 17808, embeddedKnowledgeApiKey: 'token', embeddedKnowledgeTenantId: 2, embeddedKnowledgeBaseId: 'kb', embeddedKnowledgeLocalEmail: 'a@b.c', embeddedKnowledgeLocalPassword: 'pw', embeddedKnowledgeDefaultsVersion: 2, embeddedKnowledgeDeepSeekApiKey: 'ds-key',
    agentControlToolEnabled: true, agentScheduleToolEnabled: true, agentWebToolEnabled: true, browserProvider: 'builtin', agentMemoryToolEnabled: true, agentKnowledgeToolEnabled: true, agentNotifyToolEnabled: true, agentRenderToolEnabled: true, agentSecretToolEnabled: true, agentWorkflowToolEnabled: true, agentToolsCodeMode: true, isolatedSpacesEnabled: true, isolatedSpacesIdleStop: { enabled: true, hours: 4 }, isolatedSpacesSshHost: 'me@box.local:2222', openCodeUpdateToastDismissedVersion: '1.0.0',
    autoDeleteEnabled: true, autoDeleteAfterDays: 30, sessionRetentionOnlyArchived: false, sessionRetentionAction: 'archive', mergedWorktreeCleanupEnabled: true, worktreeArchiveOnDoneEnabled: true, terminalShell: 'zsh', terminalLoginShells: ['zsh'],
    openInAppId: 'vscode', dictationEnabled: true, sttProvider: 'local', sttServerUrl: 'http://localhost:8001/v1', sttModel: 'm', sttLocalModel: 'm', sttLanguage: 'en',
    tunnelProvider: 'cloudflare', tunnelMode: 'quick', tunnelHttpsPort: 8443, tunnelBootstrapTtlMs: 600000, tunnelSessionTtlMs: 86400000, managedLocalTunnelConfigPath: '/tmp/x',
    managedRemoteTunnelHostname: 'x.example', managedRemoteTunnelToken: 'token', managedRemoteTunnelPresets: [{ id: 'a', name: 'A', hostname: 'a.example' }],
    managedRemoteTunnelSelectedPresetId: 'a', managedRemoteTunnelPresetTokens: { a: 'token' },
    sidebarProjectDisplayMode: 'all', sidebarViewMode: 'timeline', sidebarListSessionGrouping: 'time', sidebarGrouping: 'time', sidebarKeepWorkInPlace: true, sidebarKeepPinnedInPlace: false, sidebarSessionBatchSize: 12, sidebarProjectSortOrder: 'manual',
    sidebarSections: [{ kind: 'builtin', id: 'chats' }, { kind: 'custom', id: 'mine', name: 'Mine', grouping: 'time', filter: { states: ['running'] }, claims: false, hideWhenEmpty: true }],
    sidebarPinLists: [{ id: 'rel', name: 'Release' }],
    sidebarHiddenSections: ['mine'],
    workStatusPanelEnabled: true, workStatusHiddenSections: ['mcp'], workStatusHiddenSectionsExplicit: true, workStatusSectionOrder: ['mcp', 'session'],
    showReasoningTraces: true, streamingAutoFollowEnabled: true, collapsibleThinkingBlocks: true, expandReasoningWhileStreaming: true, showTextJustificationActivity: true,
    chatRenderMode: 'live', activityRenderMode: 'summary', mermaidRenderingMode: 'svg', userMessageRenderingMode: 'markdown', collapsibleUserMessages: true,
    stickyUserHeader: true, promptNavigatorEnabled: true, wideChatLayoutEnabled: true, showSplitAssistantMessageActions: true, showToolFileIcons: true,
    selectionApprovalText: 'Agreed.',
    selectionQuickReplies: [{ icon: 'thumb-up', prompt: 'Agreed.' }],
    codeBlockLineWrap: true, tableCellWrap: true, copyMessagesAsPlainText: true, imageExportTarget: 'both', showTurnChangedFiles: true, toolJsonViewMode: 'raw',
    timeFormatPreference: '24h', weekStartPreference: 'monday', messageStreamTransport: 'ws', diffLayoutPreference: 'inline', diffWrapLines: true, diffHideWhitespace: true,
    gitChangesViewMode: 'tree', gitmojiEnabled: true, defaultFileViewerPreview: true, directoryShowHidden: true, filesViewShowGitignored: true,
    fileEditorKeymap: 'vim', fileEditorVimMappings: 'inoremap jk <Esc>', autoSaveEnabled: true, fileEditorLineBlame: true, confirmFileTreeMove: false, layoutAnimations: false, openLinksInBrowserPanel: true, liveBrowserTabLimit: 8, openTrackerLinksOnBoard: true, fileTreeSide: 'left', autoCreateWorktree: true, sessionTabsEnabled: true,
    allowPromptingSubagentSessions: true, inputSpellcheckEnabled: true, enterToSend: true, enterToSendConfigured: true, mobileReturnKeySends: true,
    largeTextPasteBehavior: 'attach', attachmentSaveMode: 'all', followUpBehavior: 'steer', queueModeEnabled: true, inputHistoryScope: 'global', inputHistoryLimit: 40,
    draftStarters: [{ type: 'command', name: 'plan-feature' }], draftStartersVisible: true, draftStartersCraftGoalAdded: true, draftStartersScheduleTaskAdded: true,
    fontSize: 100, terminalFontSize: 14, editorFontSize: 14, uiFont: 'inter', monoFont: 'jetbrains-mono', customUiFont: 'Maple Mono NF CN', customMonoFont: 'Maple Mono', padding: 100, chatLineHeight: 115, cornerRadius: 8,
    shortcutOverrides: { 'chat.send': 'mod+enter' },
    defaultModel: 'anthropic/claude', defaultVariant: 'high', defaultAgent: 'build', smallModelUseDefault: false, smallModelOverride: 'anthropic/haiku', smallModelVariant: 'high',
    walkthroughModelOverride: 'anthropic/claude', walkthroughModelVariant: 'high', titleModelOverride: 'anthropic/haiku', titleModelVariant: 'low', zenModel: 'zen/model', fallbackModel: 'openai/gpt', fallbackVariant: 'high', accountSwitchProviders: ['anthropic'],
    favoriteModels: [{ providerID: 'anthropic', modelID: 'claude' }], hiddenModels: [{ providerID: 'openai', modelID: 'gpt' }], collapsedModelProviders: ['openai'],
    recentModels: [{ providerID: 'anthropic', modelID: 'claude' }], lastSelectedModel: 'anthropic/claude', recentAgents: ['build'], favoriteAgents: ['build'], recentEfforts: { 'anthropic/claude': ['high'] }, providerOrder: ['anthropic'],
    sessionRecapEnabled: true, sessionSuggestionEnabled: true, sessionWorkEnabled: true, sessionReviewOfferEnabled: true, sessionGoalEnabled: true, sessionGoalChecker: 'small-model', sessionGoalMaxAutoTurns: 50, sessionGoalAuditTimeout: 'custom', sessionGoalAuditTimeoutSeconds: 90, sessionGoalDefaultBudgetEnabled: true, sessionGoalDefaultBudget: 5,
    summarizeLastMessage: true, summaryThreshold: 100, summaryLength: 50, maxLastMessageLength: 200, showDeletionDialog: true,
    nativeNotificationsEnabled: true, notificationMode: 'always', suppressMobilePushWhileDesktopActive: true, notifyOnSubtasks: true, notifyOnCompletion: true, notifyOnError: true, notifyOnQuestion: true, notifyOnTaskArrival: true,
    notificationTemplates: { completion: { title: 't', message: 'm' } }, showOpenCodeUpdateNotifications: true, reportUsage: true,
    usageDisplayMode: 'usage', usageDropdownProviders: ['anthropic'], usageSelectedModels: { anthropic: ['claude'] }, usageCollapsedFamilies: { anthropic: ['f'] },
    usageExpandedFamilies: { anthropic: ['f'] }, usageModelGroups: { anthropic: { customGroups: [{ id: 'g', label: 'G', models: ['claude'], order: 0 }] } },
    globalBehaviorPrompt: 'Be brief.', responseStyleEnabled: true, responseStylePreset: 'concise', responseStyleCustomInstructions: 'x',
    pwaAppName: 'OpenChamber', pwaOrientation: 'portrait', mobileKeyboardMode: 'native', desktopWindowControlsPosition: 'left', desktopWindowControlsStyle: 'classic',
    inputBarOffset: 10,
    customProviderIcons: { 'campus-llm': 'cloud' },
    nodeAgentSlots: 4,
    autoIncludesLocal: true,
    nodeProjectsRoot: '~/projects',
    machinePreviewDomain: 'https://preview.example.com',
  };

  it('accepts a valid value for every persistable registry key (no server-side drift)', () => {
    // The shared test helpers stub the injected list sanitizers to `undefined`
    // (they are covered by their own suites); here they must pass values through
    // so a key is judged by the sanitizer's own branch, not by a stub.
    const helpers = createSettingsHelpers({
      isWorkflowSupported: () => true,
      normalizePathForPersistence: (value) => value,
      normalizeDirectoryPath: (value) => value,
      normalizeTunnelBootstrapTtlMs: (value) => value,
      normalizeTunnelSessionTtlMs: (value) => value,
      normalizeTunnelProvider: (value) => value,
      normalizeTunnelMode: (value) => value,
      normalizeOptionalPath: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      normalizeStringArray: (input) => input,
      sanitizeModelRefs: (value) => value,
      sanitizeSkillCatalogs: (value) => value,
      sanitizeProjects: (value) => value,
    });
    const missingFixture = persistableKeys.filter((key) => !(key in validValues));
    expect(missingFixture).toEqual([]);

    const rejected = persistableKeys.filter((key) => {
      const result = helpers.sanitizeSettingsUpdate({ [key]: validValues[key] });
      // `queueModeEnabled` is absorbed into `followUpBehavior` on purpose.
      const landedAs = key === 'queueModeEnabled' ? 'followUpBehavior' : key;
      return result[landedAs] === undefined;
    });
    expect(rejected).toEqual([]);
  });

  it('drops keys the registry does not list, computed flags, and desktop-shell-owned keys', () => {
    const helpers = createTestHelpers();
    expect(helpers.sanitizeSettingsUpdate({
      markdownDisplayMode: 'raw',
      toolCallExpansion: 'collapsed',
      expandedEditorToolbar: true,
      typographySizes: { base: 14 },
      gitProviderId: 'anthropic',
      gitModelId: 'claude',
      messageLimit: 200,
      agentMemoryFeatureAvailable: true,
      desktopHosts: [],
      notARealKey: 1,
    })).toEqual({});
  });

  it('never returns secret keys from a formatted response', () => {
    const helpers = createTestHelpers();
    const secretKeys = Object.entries(registry.fields).filter(([, field]) => field.secret).map(([key]) => key);
    expect(secretKeys).toContain('managedRemoteTunnelToken');
    expect(secretKeys).toContain('desktopUiPassword');
    expect(secretKeys).toContain('managedRemoteTunnelPresetTokens');
    const response = helpers.formatSettingsResponse({
      managedRemoteTunnelToken: 'token',
      desktopUiPassword: 'pw',
      managedRemoteTunnelPresetTokens: { a: 'tok' },
      themeId: 'x',
    });
    for (const key of secretKeys) {
      expect(response).not.toHaveProperty(key);
    }
    expect(response.hasManagedRemoteTunnelToken).toBe(true);
    expect(response.hasDesktopUiPassword).toBe(true);
    expect(helpers.formatSettingsResponse({ desktopUiPassword: '' }).hasDesktopUiPassword).toBe(false);
  });

  it('accepts the newly shared profile fields', () => {
    const helpers = createTestHelpersWithRealSanitizers();
    for (const mode of ['ask', 'attach', 'inline', 'inline-double-paste']) {
      const accepted = helpers.sanitizeSettingsUpdate({ largeTextPasteBehavior: mode });
      expect(accepted).toEqual({ largeTextPasteBehavior: mode });
      expect(helpers.formatSettingsResponse(helpers.mergePersistedSettings({}, accepted))).toMatchObject({ largeTextPasteBehavior: mode });
    }
    expect(helpers.sanitizeSettingsUpdate({
      providerOrder: ['b', 'a', 'a'],
      diffWrapLines: true,
      largeTextPasteBehavior: 'inline',
      fileEditorKeymap: 'vim',
      allowPromptingSubagentSessions: true,
      codeBlockLineWrap: true,
      streamingAutoFollowEnabled: false,
      autoSaveEnabled: false,
    })).toEqual({
      providerOrder: ['b', 'a'],
      diffWrapLines: true,
      largeTextPasteBehavior: 'inline',
      fileEditorKeymap: 'vim',
      allowPromptingSubagentSessions: true,
      codeBlockLineWrap: true,
      streamingAutoFollowEnabled: false,
      autoSaveEnabled: false,
    });
    expect(helpers.sanitizeSettingsUpdate({ largeTextPasteBehavior: 'maybe', imageExportTarget: 'printer', fileEditorKeymap: 'emacs' })).toEqual({});
  });
});

it('accepts the persisted Show notes mode and rejects invalid mode names', () => {
  const helpers = createTestHelpers();
  expect(helpers.sanitizeSettingsUpdate({ activityRenderMode: ' text ' })).toEqual({ activityRenderMode: 'text' });
  expect(helpers.sanitizeSettingsUpdate({ activityRenderMode: 'notes' })).toEqual({});
});

describe('project registry merge', () => {
  const createProjectHelpers = (sanitizeProjects = (value) => value) => createSettingsHelpers({
    isWorkflowSupported: () => true,
    normalizePathForPersistence: (value) => value,
    normalizeDirectoryPath: (value) => value,
    normalizeTunnelBootstrapTtlMs: (value) => value,
    normalizeTunnelSessionTtlMs: (value) => value,
    normalizeTunnelProvider: (value) => value,
    normalizeTunnelMode: (value) => value,
    normalizeOptionalPath: (value) => value,
    normalizeManagedRemoteTunnelHostname: (value) => value,
    normalizeManagedRemoteTunnelPresets: () => undefined,
    normalizeManagedRemoteTunnelPresetTokens: () => undefined,
    normalizeStringArray: (input) => (Array.isArray(input) ? input : []),
    sanitizeModelRefs: () => undefined,
    sanitizeSkillCatalogs: () => undefined,
    sanitizeProjects: (value) => (Array.isArray(value) ? sanitizeProjects(value) : undefined),
  });

  const project = (id, path, extra = {}) => ({ id, path, ...extra });

  it('preserves omitted stored projects on stale fold, rename, reorder, and empty saves', () => {
    const helpers = createProjectHelpers();
    const alpha = project('a', '/work/alpha', { label: 'Alpha', addedAt: 10, lastOpenedAt: 50 });
    const beta = project('b', '/work/beta', { label: 'Beta', addedAt: 20, lastOpenedAt: 60 });
    const gamma = project('c', '/work/gamma', { label: 'Gamma', addedAt: 30, lastOpenedAt: 70 });
    const delta = project('d', '/work/delta', { label: 'Delta', addedAt: 40, lastOpenedAt: 80 });

    // Stale fold keeps projects added at the end and at the front in their stored slots.
    const stored = { projects: [gamma, alpha, beta, delta] };
    const afterFold = helpers.mergePersistedSettings(stored, helpers.sanitizeSettingsUpdate({
      projects: [{ ...alpha, sidebarCollapsed: true }, { ...beta, label: 'Beta Renamed' }],
    }));
    expect(afterFold.projects.map((entry) => entry.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(afterFold.projects.find((entry) => entry.id === 'a')?.sidebarCollapsed).toBe(true);
    expect(afterFold.projects.find((entry) => entry.id === 'b')?.label).toBe('Beta Renamed');

    // Stale reorder keeps later appended projects after the reordered prefix.
    const afterReorder = helpers.mergePersistedSettings(
      { projects: [alpha, beta, gamma, delta] },
      helpers.sanitizeSettingsUpdate({ projects: [beta, alpha] }),
    );
    expect(afterReorder.projects.map((entry) => entry.id)).toEqual(['b', 'a', 'c', 'd']);

    // An empty list without explicit removal intent cannot wipe stored projects.
    const afterEmpty = helpers.mergePersistedSettings(
      { projects: [alpha, beta] },
      helpers.sanitizeSettingsUpdate({ projects: [] }),
    );
    expect(afterEmpty.projects.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('applies explicit clears on matched entries while preserving metadata and newer icons', () => {
    const helpers = createProjectHelpers();
    const storedIcon = { mime: 'image/png', updatedAt: 200, source: 'custom' };
    const staleIcon = { mime: 'image/svg+xml', updatedAt: 100, source: 'auto' };
    const stored = {
      projects: [project('a', '/work/alpha', {
        label: 'Alpha',
        defaultModel: 'anthropic/claude',
        defaultVariant: 'high',
        color: '#ff0000',
        addedAt: 10,
        lastOpenedAt: 500,
        iconImage: storedIcon,
      })],
    };

    const cleared = helpers.mergePersistedSettings(stored, helpers.sanitizeSettingsUpdate({
      projects: [project('a', '/work/alpha', { label: 'Alpha', lastOpenedAt: 300, iconImage: staleIcon })],
    }));
    expect(cleared.projects[0]).toEqual({
      id: 'a',
      path: '/work/alpha',
      label: 'Alpha',
      addedAt: 10,
      lastOpenedAt: 500,
      iconImage: storedIcon,
    });

    // A stale client's older addedAt does not move a stored project in the recently-added order.
    const staleAddedAt = helpers.mergePersistedSettings(stored, helpers.sanitizeSettingsUpdate({
      projects: [project('a', '/work/alpha', { addedAt: 900 })],
    }));
    expect(staleAddedAt.projects[0].addedAt).toBe(10);

    // Explicit icon removal sends iconImage: null and clears the stored icon.
    const iconRemoved = helpers.mergePersistedSettings(stored, helpers.sanitizeSettingsUpdate({
      projects: [project('a', '/work/alpha', { iconImage: null })],
    }));
    expect(iconRemoved.projects[0].iconImage).toBeNull();

    // Matching by canonical path avoids duplicating an entry across an ID change.
    const byPath = helpers.mergePersistedSettings(
      { projects: [project('legacy-a', '/work/alpha', { addedAt: 10, iconImage: storedIcon })] },
      helpers.sanitizeSettingsUpdate({ projects: [project('path-a', '/work/alpha', { label: 'Alpha' })] }),
    );
    expect(byPath.projects).toEqual([{
      id: 'path-a',
      path: '/work/alpha',
      label: 'Alpha',
      addedAt: 10,
      iconImage: storedIcon,
    }]);
  });

  it('deletes only projects named in removedProjectIds and keeps removedProjectIds transient', () => {
    const helpers = createProjectHelpers();
    const alpha = project('a', '/work/alpha');
    const beta = project('b', '/work/beta');
    const gamma = project('c', '/work/gamma');

    expect(helpers.sanitizeSettingsUpdate({ removedProjectIds: ['a'], projects: [beta] })).toEqual({ projects: [beta] });

    // Stale client removes alpha while gamma was added on another client.
    const afterRemove = helpers.mergePersistedSettings(
      { projects: [alpha, beta, gamma] },
      helpers.sanitizeSettingsUpdate({ projects: [beta] }),
      { removedProjectIds: ['a'] },
    );
    expect(afterRemove.projects.map((entry) => entry.id)).toEqual(['b', 'c']);
    expect(afterRemove).not.toHaveProperty('removedProjectIds');
    expect(helpers.formatSettingsResponse(afterRemove)).not.toHaveProperty('removedProjectIds');

    // Removal-only save without a projects array still removes the named IDs.
    const removalOnly = helpers.mergePersistedSettings(
      { projects: [alpha, beta, gamma] },
      {},
      { removedProjectIds: ['b'] },
    );
    expect(removalOnly.projects.map((entry) => entry.id)).toEqual(['a', 'c']);

    // Re-adding the same ID in the same save keeps it instead of deleting it.
    const readded = helpers.mergePersistedSettings(
      { projects: [alpha, beta] },
      helpers.sanitizeSettingsUpdate({ projects: [alpha, beta] }),
      { removedProjectIds: ['a'] },
    );
    expect(readded.projects.map((entry) => entry.id)).toEqual(['a', 'b']);

    // Removing a stored project with an unmigrated legacy ID matches its canonical path-derived ID.
    const legacyAlpha = project('legacy-alpha-id', '/work/alpha');
    const canonicalAlphaId = createProjectIdFromPath('/work/alpha');
    const removedLegacy = helpers.mergePersistedSettings(
      { projects: [legacyAlpha, beta] },
      helpers.sanitizeSettingsUpdate({ projects: [beta] }),
      { removedProjectIds: [canonicalAlphaId] },
    );
    expect(removedLegacy.projects.map((entry) => entry.id)).toEqual(['b']);

    const removedLegacyOnly = helpers.mergePersistedSettings(
      { projects: [legacyAlpha, beta] },
      {},
      { removedProjectIds: [canonicalAlphaId] },
    );
    expect(removedLegacyOnly.projects.map((entry) => entry.id)).toEqual(['b']);

    // A stale client's path spelling (/tmp vs /private/tmp on macOS) still removes the stored canonical project.
    const canonicalHelpers = createProjectHelpers((entries) => entries.map((entry) => {
      if (!isRecord(entry) || !isString(entry.path) || !entry.path.startsWith('/tmp/')) return entry;
      const resolvedPath = `/private${entry.path}`;
      return { ...entry, id: createProjectIdFromPath(resolvedPath), path: resolvedPath };
    }));
    const canonicalPath = '/private/tmp/work/alpha';
    const canonicalProject = project(createProjectIdFromPath(canonicalPath), canonicalPath);
    const removedByStalePath = canonicalHelpers.mergePersistedSettings(
      { projects: [canonicalProject, beta] },
      {},
      { removedProjectIds: [createProjectIdFromPath('/tmp/work/alpha')] },
    );
    expect(removedByStalePath.projects.map((entry) => entry.id)).toEqual(['b']);
    const aliasId = createProjectIdFromPath('/tmp/work/alpha');
    const alias = { ...canonicalProject, id: aliasId, path: '/tmp/work/alpha' };
    const staleAlias = canonicalHelpers.sanitizeSettingsUpdate({ projects: [alias, beta] });
    const reopened = canonicalHelpers.mergePersistedSettings(removedByStalePath, staleAlias, {
      projectAdditions: { [aliasId]: 1 },
    });
    expect(reopened.projects.map((entry) => entry.path)).toEqual([canonicalPath, beta.path]);
    const delayedAliasClose = canonicalHelpers.mergePersistedSettings(reopened, { projects: [beta] }, {
      removedProjectIds: [aliasId],
      projectRemovals: { [aliasId]: 0 },
    });
    expect(delayedAliasClose.projects.map((entry) => entry.path)).toEqual([canonicalPath, beta.path]);
  });
});

describe('sidebar custom sections and filter exclusions', () => {
  it('sanitizes custom sections, pin lists, hidden sections, batch size, and filter exclusions', () => {
    const helpers = createTestHelpers();
    const sanitized = helpers.sanitizeSettingsUpdate({
      sidebarKeepPinnedInPlace: false,
      sidebarSessionBatchSize: 100,
      sidebarPinLists: [
        { id: 'rel', name: '  Release  ' },
        { id: 'rel', name: 'Dup' },
        { id: 'pinned', name: 'Clash' },
        { id: 'bad', name: '' },
      ],
      sidebarHiddenSections: ['s1', 's1', ''],
      sidebarSections: [
        { kind: 'builtin', id: 'chats' },
        {
          kind: 'custom',
          id: 's1',
          name: '  Idle work  ',
          grouping: 'time',
          filter: {
            work: ['in-work', 'bogus'],
            exclude: {
              states: ['running', 'running', 'unknown'],
              links: ['plan', 42],
              text: [' relay ', 'relay'],
              exclude: { states: ['unread'] },
            },
          },
          claims: true,
          hideWhenEmpty: false,
        },
        {
          kind: 'custom',
          id: 's2',
          name: 'Malformed exclude',
          filter: { states: ['unread'], exclude: 42 },
        },
      ],
    });
    expect(sanitized.sidebarKeepPinnedInPlace).toBe(false);
    expect(sanitized.sidebarSessionBatchSize).toBe(50);
    expect(sanitized.sidebarPinLists).toEqual([{ id: 'rel', name: 'Release' }]);
    expect(sanitized.sidebarHiddenSections).toEqual(['s1']);
    expect(sanitized.sidebarSections).toHaveLength(3);
    expect(sanitized.sidebarSections[1].name).toBe('Idle work');
    expect(sanitized.sidebarSections[1].filter.work).toEqual(['in-work']);
    expect(sanitized.sidebarSections[1].filter.exclude).toEqual({
      states: ['running'],
      links: ['plan'],
      text: ['relay'],
    });
    expect(sanitized.sidebarSections[2].filter.exclude).toBeUndefined();
  });

  it('preserves omitted built-in sections beside their stored neighbours on merge', () => {
    const helpers = createTestHelpers();
    const current = {
      sidebarSections: [
        { kind: 'builtin', id: 'chats' },
        { kind: 'builtin', id: 'pinned' },
        { kind: 'builtin', id: 'work' },
        { kind: 'builtin', id: 'projects' },
      ],
    };
    const merged = helpers.mergePersistedSettings(current, {
      sidebarSections: [
        { kind: 'builtin', id: 'projects' },
        { kind: 'builtin', id: 'chats' },
      ],
    });
    expect(merged.sidebarSections.map((entry) => entry.id)).toEqual(['projects', 'chats', 'pinned', 'work']);
  });
});
