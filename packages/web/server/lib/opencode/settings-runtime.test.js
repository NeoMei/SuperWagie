import { describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import fsPromises from 'fs/promises';
import os from 'os';
import path from 'path';
import { createProjectIdFromPath, projectConfigFileStemOf } from '../projects/project-id.js';
import { isRecord, isString } from '../shared/guards.js';
import { createSettingsRuntime } from './settings-runtime.js';

const createRuntime = async ({
  mergePersistedSettings = (_current, changes) => changes,
  onManagedPluginSettingsChanged = undefined,
  onPermissionDefaultModeChanged = undefined,
  onLastDirectoryChanged = undefined,
  onKnowledgeLibraryEnabledChanged = undefined,
  chatRoots = undefined,
  isDirectoryOffline,
  fs = fsPromises,
  settingsFilePath: providedSettingsFilePath = undefined,
} = {}) => {
  const tempRoot = providedSettingsFilePath
    ? path.dirname(providedSettingsFilePath)
    : await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
  const settingsFilePath = providedSettingsFilePath ?? path.join(tempRoot, 'settings.json');
  const runtime = createSettingsRuntime({
    fsPromises: fs,
    isDirectoryOffline,
    path,
    crypto,
    SETTINGS_FILE_PATH: settingsFilePath,
    sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
    sanitizeSettingsUpdate: (settings) => settings,
    mergePersistedSettings,
    normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
    normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
    formatSettingsResponse: (settings) => settings,
    resolveDirectoryCandidate: (value) => value,
    normalizeManagedRemoteTunnelHostname: (value) => value,
    normalizeManagedRemoteTunnelPresets: (value) => value,
    normalizeManagedRemoteTunnelPresetTokens: (value) => value,
    syncManagedRemoteTunnelConfigWithPresets: async () => {},
    upsertManagedRemoteTunnelToken: async () => {},
    chatRoots,
    onManagedPluginSettingsChanged,
    onPermissionDefaultModeChanged,
    onLastDirectoryChanged,
    onKnowledgeLibraryEnabledChanged,
  });

  return {
    runtime,
    settingsFilePath,
    tempRoot,
    cleanup: async () => {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    },
  };
};

describe('settings runtime', () => {
  it.each([[true, 'pasted-images'], [false, 'none']])(
    'migrates an attachment preference stored only in preferences.json (%s)',
    async (legacy, mode) => {
      const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({
        mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      });
      try {
        const preferences = path.join(tempRoot, 'preferences.json');
        await fsPromises.writeFile(settingsFilePath, '{}');
        await fsPromises.writeFile(preferences, JSON.stringify({
          version: 1, fields: { savePastedImagesAsFiles: { value: legacy, updatedAt: 42 } },
        }));
        expect((await runtime.readSettingsFromDisk()).attachmentSaveMode).toBe(mode);
        await runtime.persistSettings({ lastDirectory: '/unrelated' });
        expect((await runtime.readSettingsFromDisk()).attachmentSaveMode).toBe(mode);
        const saved = JSON.parse(await fsPromises.readFile(preferences, 'utf8'));
        expect(saved.fields.attachmentSaveMode).toEqual({ value: mode, updatedAt: 42 });
        expect(saved.fields.savePastedImagesAsFiles).toEqual({ value: legacy, updatedAt: 42 });
        const instance = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
        expect(instance).not.toHaveProperty('attachmentSaveMode');
        expect(instance.savePastedImagesAsFiles).toBe(legacy);
        await runtime.persistSettings({ attachmentSaveMode: 'all' });
        expect((await runtime.readSettingsFromDisk()).attachmentSaveMode).toBe('all');
        const rollback = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
        expect(rollback.savePastedImagesAsFiles).toBe(true);
        expect(rollback).not.toHaveProperty('saveAllAttachmentsAsFiles');
      } finally {
        await cleanup();
      }
    },
  );
  it('retries deferred orphan recovery once after all candidate projects reconnect', async () => {
    let offline = true;
    const readdir = vi.fn(fsPromises.readdir);
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({
      fs: { ...fsPromises, readdir },
      isDirectoryOffline: async (directory) => offline && path.basename(directory) === 'disconnected',
    });
    try {
      const projects = ['local', 'disconnected'].map((name) => {
        const directory = path.join(tempRoot, name);
        return { path: directory, id: createProjectIdFromPath(directory) };
      });
      const storage = path.join(tempRoot, 'projects');
      await fsPromises.mkdir(storage);
      await Promise.all(projects.map((project) => fsPromises.mkdir(project.path)));
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ projects }));
      const orphan = path.join(storage, 'old-id.json');
      const legacy = { projectNotes: 'Recovered notes', 'setup-worktree': ['build local'] };
      await fsPromises.writeFile(orphan, JSON.stringify(legacy));
      const projectScans = () => readdir.mock.calls.filter(([dir]) => dir === storage).length;
      await runtime.readSettingsFromDiskMigrated();
      await runtime.readSettingsFromDiskMigrated();
      expect(projectScans()).toBe(1);
      expect(JSON.parse(await fsPromises.readFile(orphan, 'utf8'))).toEqual(legacy);
      offline = false;
      await Promise.all(Array.from({ length: 3 }, () => runtime.readSettingsFromDiskMigrated()));
      await runtime.readSettingsFromDiskMigrated();
      const recovered = path.join(storage, projectConfigFileStemOf(projects[0].id) + '.json');
      expect(JSON.parse(await fsPromises.readFile(recovered, 'utf8'))).toMatchObject(legacy);
      expect(await fsPromises.readdir(storage)).toEqual([path.basename(recovered)]);
      expect(projectScans()).toBe(2);
    } finally {
      await cleanup();
    }
  });

  it('keeps the active project on an offline drive and removes a deleted neighbor on save', async () => {
    const offline = 'Z:\\offline-project';
    const { runtime, tempRoot, cleanup } = await createRuntime({ isDirectoryOffline: async (directory) => directory === offline });
    const project = (directory) => ({ id: createProjectIdFromPath(directory), path: directory });
    const offlineProject = project(offline);
    try {
      await runtime.persistSettings({
        projects: [offlineProject, project(tempRoot), project(path.join(tempRoot, 'deleted'))],
        activeProjectId: offlineProject.id,
      });
      expect(await runtime.readSettingsFromDiskMigrated()).toMatchObject({
        projects: [offlineProject, project(tempRoot)], activeProjectId: offlineProject.id,
      });
    } finally {
      await cleanup();
    }
  });

  it('persists the mobile push suppression switch on the instance', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    try {
      for (const enabled of [true, false]) {
        await runtime.persistSettings({ suppressMobilePushWhileDesktopActive: enabled }, { surface: 'desktop' });
        const disk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
        expect(disk.suppressMobilePushWhileDesktopActive).toBe(enabled);
        await expect(runtime.readSettingsFromDisk({ surface: 'mobile' })).resolves.toMatchObject({ suppressMobilePushWhileDesktopActive: enabled });
      }
    } finally {
      await cleanup();
    }
  });

  it('keeps projects visible during a read lock and resumes saves from the recovered file', async () => {
    let locked = false;
    const fs = { ...fsPromises, readFile: (file, ...args) => {
      if (locked && path.basename(file) === 'settings.json') {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      return fsPromises.readFile(file, ...args);
    } };
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({
      fs, mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    const project = { id: createProjectIdFromPath(tempRoot), path: tempRoot };
    const saved = { projects: [project], activeProjectId: project.id, fontSize: 110, customInstanceKey: 1 };
    const preferences = path.join(tempRoot, 'preferences.json');
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(saved));
      await runtime.persistSettings({ fontSize: 130 }, { surface: 'mobile' });
      const before = await fsPromises.readFile(settingsFilePath, 'utf8');
      const profileBefore = await fsPromises.readFile(preferences, 'utf8');
      locked = true;
      const cached = await runtime.readSettingsFromDiskMigrated({ surface: 'mobile' });
      expect(cached).toMatchObject({ ...saved, fontSize: 130 });
      cached.projects.length = 0;
      expect((await runtime.readSettingsFromDisk()).projects).toEqual([project]);
      await expect(runtime.persistSettings({ fontSize: 140 }, { beforeWrite: () => {} })).rejects.toThrow();
      await expect(runtime.writeSettingsToDisk({})).rejects.toThrow();
      await expect(runtime.readSettingsFromDiskStrict()).rejects.toThrow();
      expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe(before);
      expect(await fsPromises.readFile(preferences, 'utf8')).toBe(profileBefore);
      locked = false;
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ ...JSON.parse(before), customInstanceKey: 2 }));
      await runtime.persistSettings({ desktopKeepAwakeEnabled: true });
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toMatchObject({
        projects: [project], activeProjectId: project.id, customInstanceKey: 2, desktopKeepAwakeEnabled: true,
      });
    } finally { await cleanup(); }
  });

  it.each([false, true])('refuses a save when settings.json locks during staging, guarded=%s', async (guarded) => {
    let arm = false;
    let locked = false;
    const fs = {
      ...fsPromises,
      writeFile: async (file, ...args) => {
        await fsPromises.writeFile(file, ...args);
        if (arm) locked = true;
      },
      readFile: (file, ...args) => {
        if (locked && path.basename(file) === 'settings.json') throw Object.assign(new Error('locked'), { code: 'EACCES' });
        return fsPromises.readFile(file, ...args);
      },
    };
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ fs });
    const profile = path.join(tempRoot, 'preferences.json');
    try {
      await runtime.persistSettings({ fontSize: 110 });
      const before = await Promise.all([settingsFilePath, profile].map((file) => fsPromises.readFile(file, 'utf8')));
      arm = true;
      await expect(runtime.persistSettings({ fontSize: 130 }, guarded ? { beforeWrite: () => {} } : {})).rejects.toThrow();
      expect(await Promise.all([settingsFilePath, profile].map((file) => fsPromises.readFile(file, 'utf8')))).toEqual(before);
      expect((await fsPromises.readdir(tempRoot)).sort()).toEqual(['preferences.json', 'settings.json']);
    } finally { await cleanup(); }
  });

  it('keeps the committed project list when an earlier disk read finishes late', async () => {
    let hold = false;
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const fs = { ...fsPromises, readFile: async (file, ...args) => {
      const text = await fsPromises.readFile(file, ...args);
      if (hold && path.basename(file) === 'settings.json') {
        hold = false;
        started.resolve();
        await release.promise;
      }
      return text;
    } };
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ fs });
    try {
      await fsPromises.writeFile(settingsFilePath, '{"projects":[]}');
      await runtime.readSettingsFromDisk();
      hold = true;
      const pending = runtime.readSettingsFromDisk();
      await started.promise;
      const projects = [{ id: createProjectIdFromPath(tempRoot), path: tempRoot }];
      await runtime.persistSettings({ projects });
      release.resolve();
      expect((await pending).projects).toEqual(projects);
      await fsPromises.writeFile(settingsFilePath, '{');
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual(projects);
    } finally { release.resolve(); await cleanup(); }
  });

  it('restores a missing known file on explicit save and accepts an intentionally empty document', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    try {
      await runtime.persistSettings({ customInstanceKey: 'keep' });
      await fsPromises.unlink(settingsFilePath);
      expect(await runtime.readSettingsFromDiskMigrated()).toMatchObject({ customInstanceKey: 'keep' });
      await expect(fsPromises.stat(settingsFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await runtime.persistSettings({ desktopKeepAwakeEnabled: true });
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toMatchObject({
        customInstanceKey: 'keep', desktopKeepAwakeEnabled: true,
      });
      await fsPromises.writeFile(settingsFilePath, '{}');
      expect(await runtime.readSettingsFromDisk()).toEqual({});
    } finally { await cleanup(); }
  });

  it.each(['{', 'null', '[]'])('refuses a malformed first read (%s) before any migration or seed', async (raw) => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, raw);
      await expect(runtime.readSettingsFromDiskMigrated()).rejects.toThrow();
      await expect(runtime.persistSettings({ desktopKeepAwakeEnabled: true })).rejects.toThrow();
      expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe(raw);
      expect(await fsPromises.readdir(tempRoot)).toEqual(['settings.json']);
      await fsPromises.writeFile(settingsFilePath, '{}');
      expect(await runtime.readSettingsFromDisk()).toEqual({});
    } finally { await cleanup(); }
  });

  it('rechecks guarded ownership at the authoritative preferences commit before writing the legacy copy', async () => {
    let cancel = false;
    let armed = false;
    const guardedFs = { ...fsPromises, writeFile: async (file, ...args) => {
      const result = await fsPromises.writeFile(file, ...args);
      if (armed && String(file).includes('preferences.json.tmp-')) cancel = true;
      return result;
    } };
    const { runtime, cleanup, settingsFilePath, tempRoot } = await createRuntime({ fs: guardedFs });
    try {
      await runtime.persistSettings({ defaultModel: 'old/model' });
      const settingsBefore = await fsPromises.readFile(settingsFilePath, 'utf8');
      const preferencesBefore = await fsPromises.readFile(path.join(tempRoot, 'preferences.json'), 'utf8');
      armed = true;
      await expect(runtime.persistSettings({ defaultModel: 'new/model' }, { beforeWrite: async () => { if (cancel) throw new Error('owner changed'); } })).rejects.toThrow('owner changed');
      expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe(settingsBefore);
      expect(await fsPromises.readFile(path.join(tempRoot, 'preferences.json'), 'utf8')).toBe(preferencesBefore);
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ defaultModel: 'old/model' });
    } finally { await cleanup(); }
  });

  it('refuses a guarded model selection before writing either settings document', async () => {
    const { runtime, cleanup } = await createRuntime();
    try {
      await runtime.persistSettings({ defaultModel: 'old/model' });
      await expect(runtime.persistSettings({ defaultModel: 'new/model' }, {
        beforeWrite: async () => { throw new Error('owner changed'); },
      })).rejects.toThrow('owner changed');
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ defaultModel: 'old/model' });
      await runtime.persistSettings({ defaultModel: 'new/model' }, { beforeWrite: async () => {} });
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ defaultModel: 'new/model' });
    } finally { await cleanup(); }
  });

  it('reports the directory the UI moved to, once per change', async () => {
    const onLastDirectoryChanged = vi.fn();
    const { runtime, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      onLastDirectoryChanged,
    });
    try {
      await runtime.persistSettings({ lastDirectory: '/work/a' });
      await runtime.persistSettings({ lastDirectory: '/work/a' });
      await runtime.persistSettings({ lightThemeId: 'flexoki-light' });
      await runtime.persistSettings({ lastDirectory: '/work/b' });
      expect(onLastDirectoryChanged.mock.calls).toEqual([['/work/a'], ['/work/b']]);
    } finally {
      await cleanup();
    }
  });

  it('reports each committed library switch value to its owner', async () => {
    const seen = [];
    const { runtime, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      onKnowledgeLibraryEnabledChanged: (enabled, wasEnabled) => seen.push([enabled, wasEnabled]),
    });
    try {
      await runtime.persistSettings({ knowledgeLibraryEnabled: false });
      await runtime.persistSettings({ knowledgeLibraryEnabled: false });
      await runtime.persistSettings({ knowledgeLibraryEnabled: true });
      await runtime.persistSettings({ knowledgeLibraryEnabled: true });
      expect(seen).toEqual([[false, true], [false, false], [true, false], [true, true]]);
    } finally { await cleanup(); }
  });

  it('waits for the library switch owner and keeps the saved settings response when it fails', async () => {
    const seen = [];
    let fail = false;
    const { runtime, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      onKnowledgeLibraryEnabledChanged: async (enabled, wasEnabled) => {
        seen.push([enabled, wasEnabled]);
        if (fail) throw new Error('learning state unavailable');
      },
    });
    try {
      await runtime.persistSettings({ knowledgeLibraryEnabled: false });
      fail = true;
      await expect(runtime.persistSettings({ knowledgeLibraryEnabled: true })).resolves.toMatchObject({ knowledgeLibraryEnabled: true });
      expect(seen).toEqual([[false, true], [true, false]]);
    } finally { await cleanup(); }
  });

  it('refreshes the managed OpenCode config only when a managed plugin setting changed', async () => {
    const onManagedPluginSettingsChanged = vi.fn(async () => {});
    const { runtime, cleanup } = await createRuntime({ onManagedPluginSettingsChanged });
    try {
      await runtime.persistSettings({ lightThemeId: 'flexoki-light' });
      expect(onManagedPluginSettingsChanged).not.toHaveBeenCalled();

      await runtime.persistSettings({ agentWebToolEnabled: false });
      expect(onManagedPluginSettingsChanged).toHaveBeenCalledTimes(1);

      // The limit failover plugin loads only while one of its options is set.
      await runtime.persistSettings({ fallbackModel: 'openai/gpt-5.6' });
      await runtime.persistSettings({ accountSwitchProviders: ['anthropic'] });
      expect(onManagedPluginSettingsChanged).toHaveBeenCalledTimes(3);

      // The title model reaches OpenCode through the managed config.
      await runtime.persistSettings({ titleModelOverride: 'openai/gpt-5.6-mini', titleModelVariant: '' });
      await runtime.persistSettings({ titleModelVariant: 'low' });
      expect(onManagedPluginSettingsChanged).toHaveBeenCalledTimes(5);
    } finally {
      await cleanup();
    }
  });

  it('tells the running spaces the default permission mode only when it changed, once it is written', async () => {
    const seen = [];
    let settingsFilePath = '';
    const { runtime, cleanup, settingsFilePath: filePath } = await createRuntime({
      onPermissionDefaultModeChanged: async (mode) => {
        seen.push([mode, JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8')).permissionDefaultMode]);
      },
    });
    settingsFilePath = filePath;
    try {
      await runtime.persistSettings({ lightThemeId: 'flexoki-light' });
      await runtime.persistSettings({ permissionDefaultMode: 'auto' });
      await runtime.persistSettings({ permissionDefaultMode: 'auto' });
      await vi.waitFor(() => expect(seen).toEqual([['auto', 'auto']]));
      await runtime.persistSettings({ permissionDefaultMode: 'ask' });
      await vi.waitFor(() => expect(seen).toEqual([['auto', 'auto'], ['ask', 'ask']]));
    } finally {
      await cleanup();
    }
  });

  it('still answers the settings write when the managed config refresh fails', async () => {
    const onManagedPluginSettingsChanged = vi.fn(async () => { throw new Error('disk full'); });
    const { runtime, cleanup } = await createRuntime({ onManagedPluginSettingsChanged });
    try {
      await expect(runtime.persistSettings({ agentMemoryToolEnabled: true }))
        .resolves.toMatchObject({ agentMemoryToolEnabled: true });
    } finally {
      await cleanup();
    }
  });

  it('round-trips both archived-only retention states through instance settings', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      for (const sessionRetentionOnlyArchived of [true, false]) {
        const settings = { sessionRetentionOnlyArchived, sessionRetentionAction: 'delete', autoDeleteAfterDays: 30 };
        await runtime.persistSettings(settings);
        expect(await runtime.readSettingsFromDisk()).toEqual(settings);
        expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toEqual(settings);
      }
    } finally {
      await cleanup();
    }
  });

  it('keeps scheduling off for someone who had switched the control tool off', async () => {
    const { runtime, cleanup } = await createRuntime();
    try {
      await runtime.persistSettings({ agentControlToolEnabled: false });
      expect(await runtime.readSettingsFromDiskMigrated()).toMatchObject({ agentControlToolEnabled: false, agentScheduleToolEnabled: false });

      // A choice made after the split stays.
      await runtime.persistSettings({ agentControlToolEnabled: false, agentScheduleToolEnabled: true });
      expect((await runtime.readSettingsFromDiskMigrated()).agentScheduleToolEnabled).toBe(true);

      await runtime.persistSettings({ agentControlToolEnabled: true });
      expect(await runtime.readSettingsFromDiskMigrated()).not.toHaveProperty('agentScheduleToolEnabled');
    } finally {
      await cleanup();
    }
  });

  it('promotes the legacy false agentMemoryToolEnabled default once and preserves later opt-outs', async () => {
    const onManagedPluginSettingsChanged = vi.fn(async () => {});
    const { runtime, cleanup } = await createRuntime({ onManagedPluginSettingsChanged });
    try {
      await runtime.writeSettingsToDisk({ agentMemoryToolEnabled: false });
      const migrated = await runtime.readSettingsFromDiskMigrated();
      expect(migrated).toMatchObject({
        agentMemoryToolEnabled: true,
        agentMemoryToolDefaultEnabledMigrated: true,
      });
      expect(onManagedPluginSettingsChanged).toHaveBeenCalledTimes(1);

      await runtime.persistSettings({ agentMemoryToolEnabled: false });
      expect((await runtime.readSettingsFromDiskMigrated()).agentMemoryToolEnabled).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('turns a stored last directory into a project only while one is stored', async () => {
    const { runtime, tempRoot, cleanup } = await createRuntime();
    try {
      const directory = path.join(tempRoot, 'removed-project');
      await fsPromises.mkdir(directory);
      // The legacy migration: no projects, a last directory on disk.
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: directory });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([
        expect.objectContaining({ path: directory }),
      ]);
      // Removing the last project forgets the last directory with ''.
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: '' });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  it('never turns a chat folder stored as the last directory into a project', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-chats-'));
    const chatsRoot = path.join(tempRoot, 'chats');
    const { runtime, cleanup } = await createRuntime({ chatRoots: [chatsRoot] });
    try {
      const chat = path.join(chatsRoot, '2026-10-12', 'session-a');
      await fsPromises.mkdir(chat, { recursive: true });
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: chat });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([]);

      // The same folder reached through a link to the chats root.
      const alias = path.join(tempRoot, 'chats-alias');
      await fsPromises.symlink(chatsRoot, alias, 'junction');
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: path.join(alias, '2026-10-12', 'session-a') });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([]);
    } finally {
      await cleanup();
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('uses OpenChamber themes when a new install has no theme preferences', async () => {
    const { runtime, cleanup } = await createRuntime();
    try {
      await expect(runtime.readSettingsFromDiskMigrated()).resolves.toMatchObject({
        lightThemeId: 'openchamber-light',
        darkThemeId: 'openchamber-dark',
      });
    } finally {
      await cleanup();
    }
  });

  it('preserves existing theme preferences during theme migration', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({
        lightThemeId: 'flexoki-light',
        darkThemeId: 'flexoki-dark',
      }), 'utf8');

      await expect(runtime.readSettingsFromDiskMigrated()).resolves.toMatchObject({
        lightThemeId: 'flexoki-light',
        darkThemeId: 'flexoki-dark',
      });
    } finally {
      await cleanup();
    }
  });

  it('round-trips shared sidebar preferences through preferences.json', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    const preferences = {
      sidebarProjectDisplayMode: 'single',
      sidebarViewMode: 'timeline',
      sidebarProjectSortOrder: 'date-added',
      sidebarShowChatsSection: false,
    };
    try {
      await runtime.persistSettings(preferences);

      await expect(runtime.readSettingsFromDisk()).resolves.toEqual(preferences);
      // Profile keys live in preferences.json; settings.json keeps a legacy copy for older builds.
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toEqual(preferences);
      const stored = JSON.parse(await fsPromises.readFile(path.join(tempRoot, 'preferences.json'), 'utf8'));
      expect(Object.fromEntries(Object.entries(stored.fields).map(([key, entry]) => [key, entry.value]))).toEqual(preferences);
    } finally {
      await cleanup();
    }
  });

  it.skipIf(process.platform === 'win32')('writes settings with restrictive directory and file permissions', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await runtime.writeSettingsToDisk({ desktopUiPassword: 'secret' });

      expect((await fsPromises.stat(tempRoot)).mode & 0o777).toBe(0o700);
      expect((await fsPromises.stat(settingsFilePath)).mode & 0o777).toBe(0o600);
    } finally {
      await cleanup();
    }
  });

  it('only remaps project plan paths within the bounded migrated storage directory for a long project id', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const projectPath = path.join(tempRoot, 'a'.repeat(160));
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      expect(newProjectId.length).toBeGreaterThan(200);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const oldStorageDir = path.join(projectsRoot, oldProjectId);
      const newStorageDir = path.join(projectsRoot, projectConfigFileStemOf(newProjectId));
      const siblingStorageDir = `${oldStorageDir}-sibling`;

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(projectsRoot, { recursive: true });
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({
          projectPlanFiles: [
            { id: 'inside', path: path.join(oldStorageDir, 'plans', 'inside.md') },
            { id: 'sibling', path: path.join(siblingStorageDir, 'plans', 'outside.md') },
          ],
        }, null, 2),
        'utf8',
      );

      await runtime.readSettingsFromDiskMigrated();

      const migratedConfig = JSON.parse(await fsPromises.readFile(path.join(projectsRoot, `${projectConfigFileStemOf(newProjectId)}.json`), 'utf8'));
      expect(migratedConfig.projectPlanFiles).toEqual([
        { id: 'inside', path: path.join(newStorageDir, 'plans', 'inside.md') },
        { id: 'sibling', path: path.join(siblingStorageDir, 'plans', 'outside.md') },
      ]);
    } finally {
      await cleanup();
    }
  });

  it('migrates a legacy id into the bounded file of a project whose path is too long for a file name', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const projectPath = path.join(tempRoot, 'a'.repeat(160));
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      expect(newProjectId.length).toBeGreaterThan(200);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const boundedPath = path.join(projectsRoot, `${projectConfigFileStemOf(newProjectId)}.json`);
      expect(path.basename(boundedPath).startsWith('path_sha256_')).toBe(true);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(projectsRoot, { recursive: true });
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({ 'setup-worktree': ['bun install'] }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects[0].id).toBe(newProjectId);
      const migratedConfig = JSON.parse(await fsPromises.readFile(boundedPath, 'utf8'));
      expect(migratedConfig['setup-worktree']).toEqual(['bun install']);
      await expect(fsPromises.readFile(path.join(projectsRoot, `${oldProjectId}.json`), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      // A second pass sees the bounded file beside the settings; it is the
      // project's own file, not a stray from the random-id era.
      await runtime.readSettingsFromDiskMigrated();
      expect(JSON.parse(await fsPromises.readFile(boundedPath, 'utf8'))['setup-worktree']).toEqual(['bun install']);
      expect(warn.mock.calls.some((call) => String(call[0]).includes('orphan'))).toBe(false);
    } finally {
      warn.mockRestore();
      await cleanup();
    }
  });

  it.skipIf(process.platform !== 'win32')('falls back when Windows blocks atomic settings replacement', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
    const settingsFilePath = path.join(tempRoot, 'settings.json');
    const wrappedFs = {
      ...fsPromises,
      rename: async () => {
        const error = new Error('operation not permitted');
        error.code = 'EPERM';
        throw error;
      },
    };
    const runtime = createSettingsRuntime({
      fsPromises: wrappedFs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
      sanitizeSettingsUpdate: (settings) => settings,
      mergePersistedSettings: (_current, changes) => changes,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
      formatSettingsResponse: (settings) => settings,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => {},
      upsertManagedRemoteTunnelToken: async () => {},
    });

    try {
      await runtime.writeSettingsToDisk({ theme: 'dark' });

      await expect(fsPromises.readFile(settingsFilePath, 'utf8')).resolves.toBe(JSON.stringify({ theme: 'dark' }, null, 2));
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('moves project storage into the bounded folder when the canonical id is too long for a folder name', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const projectPath = path.join(tempRoot, `${'segment-'.repeat(18)}`, 'demo-repo');
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      const stem = projectConfigFileStemOf(newProjectId);
      expect(newProjectId.length).toBeGreaterThan(240);
      expect(stem).not.toBe(newProjectId);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const oldStorageDir = path.join(projectsRoot, oldProjectId);
      const newStorageDir = path.join(projectsRoot, stem);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(path.join(oldStorageDir, 'plans'), { recursive: true });
      await fsPromises.writeFile(path.join(oldStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [], todos: [{ id: 't1', text: 'keep', completed: false, createdAt: 1 }], plans: [] }), 'utf8');
      await fsPromises.writeFile(path.join(oldStorageDir, 'plans', 'inside.md'), '# Inside\n', 'utf8');
      await fsPromises.writeFile(path.join(oldStorageDir, 'memory.json'), JSON.stringify({ version: 1, entries: [] }), 'utf8');
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({ projectPlanFiles: [{ id: 'inside', path: path.join(oldStorageDir, 'plans', 'inside.md') }] }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects.map((project) => project.id)).toEqual([newProjectId]);
      const migratedConfig = JSON.parse(await fsPromises.readFile(path.join(projectsRoot, `${stem}.json`), 'utf8'));
      expect(migratedConfig.projectPlanFiles).toEqual([{ id: 'inside', path: path.join(newStorageDir, 'plans', 'inside.md') }]);
      expect(JSON.parse(await fsPromises.readFile(path.join(newStorageDir, 'context.json'), 'utf8')).todos).toHaveLength(1);
      await fsPromises.access(path.join(newStorageDir, 'plans', 'inside.md'));
      await fsPromises.access(path.join(newStorageDir, 'memory.json'));
      expect((await fsPromises.readdir(projectsRoot)).sort()).toEqual([stem, `${stem}.json`]);
    } finally {
      await cleanup();
    }
  });

  it('moves a folder an older build created under a raw id that still fit a folder name into the bounded folder', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      // Long enough for the bounded name, short enough that an older build
      // could still have created `<id>/` on this filesystem. The temp root
      // differs per OS (a few characters on Linux runners, dozens on macOS),
      // so pad to a fixed path length instead of a fixed segment.
      const projectPathLength = 170;
      const segment = 'x'.repeat(Math.max(1, projectPathLength - path.join(tempRoot, 'demo-repo').length - 1));
      const projectPath = path.join(tempRoot, segment, 'demo-repo');
      const projectId = createProjectIdFromPath(projectPath);
      const stem = projectConfigFileStemOf(projectId);
      expect(projectId.length).toBeGreaterThan(200);
      expect(projectId.length).toBeLessThanOrEqual(255);
      expect(stem).not.toBe(projectId);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const rawStorageDir = path.join(projectsRoot, projectId);
      const boundedStorageDir = path.join(projectsRoot, stem);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(path.join(rawStorageDir, 'plans'), { recursive: true });
      await fsPromises.writeFile(path.join(rawStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [{ id: 'n1', body: 'old note', createdAt: 1, updatedAt: 1 }], todos: [], plans: [] }), 'utf8');
      await fsPromises.writeFile(path.join(rawStorageDir, 'plans', 'old.md'), '# Old\n', 'utf8');
      await fsPromises.writeFile(path.join(rawStorageDir, 'memory.json'), JSON.stringify({ version: 1, entries: [{ id: 'm1', title: 'Old memory', body: 'x', type: 'fact', createdAt: 1, updatedAt: 1 }] }), 'utf8');
      // The bounded folder already holds newer context: both sides survive.
      await fsPromises.mkdir(boundedStorageDir, { recursive: true });
      await fsPromises.writeFile(path.join(boundedStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [{ id: 'n2', body: 'new note', createdAt: 2, updatedAt: 2 }], todos: [], plans: [] }), 'utf8');
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({ projects: [{ id: projectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }], activeProjectId: projectId }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects.map((project) => project.id)).toEqual([projectId]);
      const context = JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'context.json'), 'utf8'));
      expect(context.notes.map((note) => note.id).sort()).toEqual(['n1', 'n2']);
      await fsPromises.access(path.join(boundedStorageDir, 'plans', 'old.md'));
      expect(JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'memory.json'), 'utf8')).entries).toHaveLength(1);
      await expect(fsPromises.access(rawStorageDir)).rejects.toMatchObject({ code: 'ENOENT' });

      // A second startup finds nothing left to move.
      await runtime.readSettingsFromDiskMigrated();
      expect(JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'context.json'), 'utf8')).notes).toHaveLength(2);
    } finally {
      await cleanup();
    }
  });

  it('cleans up orphaned settings.json.tmp files during startup migration', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      const settingsDir = path.dirname(settingsFilePath);
      const oldTimestamp = Date.now() - 120_000;
      const orphan1 = path.join(settingsDir, `settings.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174000`);
      const orphan2 = path.join(settingsDir, `settings.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174111`);
      const unrelated = path.join(settingsDir, 'other-file.json');

      await fsPromises.writeFile(orphan1, '{"broken": true}', 'utf8');
      await fsPromises.writeFile(orphan2, '{"broken": true}', 'utf8');
      await fsPromises.writeFile(unrelated, '{"keep": true}', 'utf8');
      await fsPromises.utimes(orphan1, oldTimestamp / 1000, oldTimestamp / 1000);
      await fsPromises.utimes(orphan2, oldTimestamp / 1000, oldTimestamp / 1000);
      await fsPromises.writeFile(settingsFilePath, '{"theme": "light"}', 'utf8');

      await runtime.readSettingsFromDiskMigrated();

      const files = await fsPromises.readdir(settingsDir);
      expect(files).toContain('settings.json');
      expect(files).toContain('other-file.json');
      expect(files).not.toContain(path.basename(orphan1));
      expect(files).not.toContain(path.basename(orphan2));
    } finally {
      await cleanup();
    }
  });

  it('does not remove the temporary file of a save another server is making', async () => {
    const { runtime, tempRoot, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    try {
      const oldTimestamp = Date.now() - 120_000;
      const active = path.join(tempRoot, `settings.json.tmp-${process.pid}-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174000`);
      const abandoned = path.join(tempRoot, `settings.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174111`);
      await Promise.all([active, abandoned].map((file) => fsPromises.writeFile(file, '{}')));
      await fsPromises.utimes(active, oldTimestamp / 1000, oldTimestamp / 1000);
      await fsPromises.utimes(abandoned, oldTimestamp / 1000, oldTimestamp / 1000);
      await runtime.readSettingsFromDiskMigrated();
      expect((await fsPromises.readdir(tempRoot)).filter((name) => name.includes('.tmp-'))).toEqual([path.basename(active)]);
    } finally {
      await cleanup();
    }
  });

  it('preserves symbolic links for settings.json and preferences.json across saves', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-symlink-'));
    try {
      const sharedDir = path.join(tempRoot, 'shared');
      const localDir = path.join(tempRoot, 'local');
      await fsPromises.mkdir(sharedDir, { recursive: true });
      await fsPromises.mkdir(localDir, { recursive: true });

      const sharedSettingsPath = path.join(sharedDir, 'settings.json');
      const sharedPreferencesPath = path.join(sharedDir, 'preferences.json');
      const localSettingsPath = path.join(localDir, 'settings.json');
      const localPreferencesPath = path.join(localDir, 'preferences.json');

      await fsPromises.writeFile(sharedSettingsPath, JSON.stringify({ themeVariant: 'light' }));
      await fsPromises.writeFile(sharedPreferencesPath, JSON.stringify({
        version: 1,
        fields: { themeVariant: { value: 'light', updatedAt: 1 } },
      }));

      try {
        await fsPromises.symlink(sharedSettingsPath, localSettingsPath, 'file');
        await fsPromises.symlink(sharedPreferencesPath, localPreferencesPath, 'file');
      } catch (error) {
        if (error != null && Object(error) === error && error.code === 'EPERM') {
          return;
        }
        throw error;
      }

      const { runtime } = await createRuntime({
        settingsFilePath: localSettingsPath,
        mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      });
      const saved = await runtime.persistSettings({ themeVariant: 'dark' });

      expect(saved.themeVariant).toBe('dark');
      expect((await fsPromises.lstat(localSettingsPath)).isSymbolicLink()).toBe(true);
      expect((await fsPromises.lstat(localPreferencesPath)).isSymbolicLink()).toBe(true);
      expect(JSON.parse(await fsPromises.readFile(sharedSettingsPath, 'utf8')).themeVariant).toBe('dark');
      expect(JSON.parse(await fsPromises.readFile(sharedPreferencesPath, 'utf8')).fields.themeVariant.value).toBe('dark');
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('cleans abandoned temp files in the shared directory of symlinked settings files', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-symlink-cleanup-'));
    try {
      const sharedDir = path.join(tempRoot, 'shared');
      const localDir = path.join(tempRoot, 'local');
      await fsPromises.mkdir(sharedDir, { recursive: true });
      await fsPromises.mkdir(localDir, { recursive: true });

      const sharedSettingsPath = path.join(sharedDir, 'openchamber-settings.json');
      const sharedPreferencesPath = path.join(sharedDir, 'openchamber-preferences.json');
      const localSettingsPath = path.join(localDir, 'settings.json');
      const localPreferencesPath = path.join(localDir, 'preferences.json');
      const settingsText = JSON.stringify({ themeVariant: 'light' });
      const preferencesText = JSON.stringify({
        version: 1,
        fields: { themeVariant: { value: 'light', updatedAt: 1 } },
      });

      await fsPromises.writeFile(sharedSettingsPath, settingsText);
      await fsPromises.writeFile(sharedPreferencesPath, preferencesText);

      try {
        await fsPromises.symlink(sharedSettingsPath, localSettingsPath, 'file');
        await fsPromises.symlink(sharedPreferencesPath, localPreferencesPath, 'file');
      } catch (error) {
        if (error != null && Object(error) === error && error.code === 'EPERM') {
          return;
        }
        throw error;
      }

      const oldTimestamp = Date.now() - 120_000;
      const abandonedSettingsTemp = path.join(sharedDir, `openchamber-settings.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174000`);
      const abandonedPreferencesTemp = path.join(sharedDir, `openchamber-preferences.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174111`);
      const manualBackup = path.join(sharedDir, 'openchamber-settings.json.tmp-manual-backup');
      const wrongBasenameTemp = path.join(sharedDir, `settings.json.tmp-2147483647-${oldTimestamp}-123e4567-e89b-42d3-a456-426614174222`);
      await Promise.all([abandonedSettingsTemp, abandonedPreferencesTemp, manualBackup, wrongBasenameTemp].map((file) => fsPromises.writeFile(file, '{"broken": true}')));
      for (const file of [abandonedSettingsTemp, abandonedPreferencesTemp, manualBackup, wrongBasenameTemp]) {
        await fsPromises.utimes(file, oldTimestamp / 1000, oldTimestamp / 1000);
      }

      const { runtime } = await createRuntime({
        settingsFilePath: localSettingsPath,
        mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
      });
      await runtime.readSettingsFromDiskMigrated();

      const files = await fsPromises.readdir(sharedDir);
      expect(files).not.toContain(path.basename(abandonedSettingsTemp));
      expect(files).not.toContain(path.basename(abandonedPreferencesTemp));
      expect(files).toContain(path.basename(manualBackup));
      expect(files).toContain(path.basename(wrongBasenameTemp));
      expect((await fsPromises.lstat(localSettingsPath)).isSymbolicLink()).toBe(true);
      expect((await fsPromises.lstat(localPreferencesPath)).isSymbolicLink()).toBe(true);
      expect(await fsPromises.realpath(localSettingsPath)).toBe(await fsPromises.realpath(sharedSettingsPath));
      expect(await fsPromises.realpath(localPreferencesPath)).toBe(await fsPromises.realpath(sharedPreferencesPath));
      expect((await fsPromises.lstat(sharedSettingsPath)).isFile()).toBe(true);
      expect((await fsPromises.lstat(sharedPreferencesPath)).isFile()).toBe(true);
      expect(JSON.parse(await fsPromises.readFile(sharedSettingsPath, 'utf8')).themeVariant).toBe('light');
      expect(JSON.parse(await fsPromises.readFile(sharedPreferencesPath, 'utf8')).fields.themeVariant.value).toBe('light');
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('writes the next save after one failed with a full disk', async () => {
    let failNextSettingsWrite = true;
    const fs = {
      ...fsPromises,
      writeFile: async (file, ...rest) => {
        if (failNextSettingsWrite && path.basename(String(file)).startsWith('settings.json.tmp-')) {
          failNextSettingsWrite = false;
          const error = new Error('ENOSPC: no space left on device, write');
          error.code = 'ENOSPC';
          throw error;
        }
        return fsPromises.writeFile(file, ...rest);
      },
    };
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      fs,
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(runtime.persistSettings({ lightThemeId: 'flexoki-light' })).rejects.toThrow('ENOSPC');
      await expect(runtime.persistSettings({ lastDirectory: '/work/a' })).resolves.toMatchObject({ lastDirectory: '/work/a' });
      const onDisk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(onDisk.lastDirectory).toBe('/work/a');
      expect((await runtime.readSettingsFromDisk()).lightThemeId).toBeUndefined();
    } finally {
      warn.mockRestore();
      await cleanup();
    }
  });

  it('writes a save already queued behind one that fails with a full disk', async () => {
    let failNextSettingsWrite = true;
    const fs = {
      ...fsPromises,
      writeFile: async (file, ...rest) => {
        if (failNextSettingsWrite && path.basename(String(file)).startsWith('settings.json.tmp-')) {
          failNextSettingsWrite = false;
          const error = new Error('ENOSPC: no space left on device, write');
          error.code = 'ENOSPC';
          throw error;
        }
        return fsPromises.writeFile(file, ...rest);
      },
    };
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      fs,
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const first = runtime.persistSettings({ lightThemeId: 'flexoki-light' });
      const second = runtime.persistSettings({ lastDirectory: '/work/b' });
      await expect(first).rejects.toThrow('ENOSPC');
      await expect(second).resolves.toMatchObject({ lastDirectory: '/work/b' });
      const onDisk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(onDisk.lastDirectory).toBe('/work/b');
      expect((await runtime.readSettingsFromDisk()).lightThemeId).toBeUndefined();
    } finally {
      warn.mockRestore();
      await cleanup();
    }
  });

  it('removes temp file when writeSettingsToDisk encounters a write error', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
    const settingsFilePath = path.join(tempRoot, 'settings.json');
    let capturedTmp = null;
    const wrappedFs = {
      ...fsPromises,
      rename: async (src, dst) => {
        capturedTmp = src;
        const error = new Error('unexpected disk failure');
        error.code = 'EIO';
        throw error;
      },
    };
    const runtime = createSettingsRuntime({
      fsPromises: wrappedFs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
      sanitizeSettingsUpdate: (settings) => settings,
      mergePersistedSettings: (_current, changes) => changes,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
      formatSettingsResponse: (settings) => settings,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => {},
      upsertManagedRemoteTunnelToken: async () => {},
    });

    try {
      await expect(runtime.writeSettingsToDisk({ theme: 'dark' })).rejects.toThrow('unexpected disk failure');
      expect(capturedTmp).toBeTruthy();
      const files = await fsPromises.readdir(tempRoot);
      expect(files.some((f) => f.startsWith('settings.json.tmp-'))).toBe(false);
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('settings runtime: preferences.json split', () => {
  const readJson = async (filePath) => JSON.parse(await fsPromises.readFile(filePath, 'utf8'));

  it('seeds preferences.json from the profile keys of an existing settings.json and leaves that file intact', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const legacy = { projects: [], fontSize: 110, themeId: 'openchamber-dark', desktopLanAccessEnabled: true };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(legacy));

      const merged = await runtime.readSettingsFromDisk();
      expect(merged).toMatchObject(legacy);

      const preferences = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(preferences.version).toBe(1);
      expect(Object.keys(preferences.fields).sort()).toEqual(['fontSize', 'themeId']);
      expect(preferences.fields.fontSize.value).toBe(110);
      expect(typeof preferences.fields.fontSize.updatedAt).toBe('number');
      expect(await readJson(settingsFilePath)).toEqual(legacy);
    } finally {
      await cleanup();
    }
  });

  it('routes profile keys to preferences.json, keeps a legacy copy of them in settings.json, and drops device keys', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await runtime.persistSettings({ fontSize: 120, desktopLanAccessEnabled: true, mobileKeyboardMode: 'native' });

      const settings = await readJson(settingsFilePath);
      expect(settings.desktopLanAccessEnabled).toBe(true);
      // Older builds read only settings.json: the profile's base values stay there as a copy.
      expect(settings.fontSize).toBe(120);
      expect(settings).not.toHaveProperty('mobileKeyboardMode');

      const preferences = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(preferences.fields.fontSize.value).toBe(120);
      expect(preferences.fields).not.toHaveProperty('mobileKeyboardMode');
      expect(preferences.fields).not.toHaveProperty('desktopLanAccessEnabled');

      expect(await runtime.readSettingsFromDisk()).toMatchObject({ fontSize: 120, desktopLanAccessEnabled: true });
    } finally {
      await cleanup();
    }
  });

  it('keeps the timestamp of an unchanged profile key and restamps a changed one', async () => {
    const { runtime, tempRoot, cleanup } = await createRuntime();
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await runtime.persistSettings({ fontSize: 100, padding: 100 });
      const first = await readJson(preferencesPath);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await runtime.persistSettings({ fontSize: 100, padding: 120 });
      const second = await readJson(preferencesPath);

      expect(second.fields.fontSize.updatedAt).toBe(first.fields.fontSize.updatedAt);
      expect(second.fields.padding.updatedAt).toBeGreaterThan(first.fields.padding.updatedAt);
      expect(second.fields.padding.value).toBe(120);
    } finally {
      await cleanup();
    }
  });

  it('treats an unreadable preferences.json as failure: no seed, no overwrite, profile writes refused, instance still served', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ desktopLanAccessEnabled: true }));
      await fsPromises.writeFile(preferencesPath, '{ not json');

      expect(await runtime.readSettingsFromDisk()).toEqual({ desktopLanAccessEnabled: true });

      await runtime.persistSettings({ fontSize: 130, desktopKeepAwakeEnabled: true });

      expect(await fsPromises.readFile(preferencesPath, 'utf8')).toBe('{ not json');
      const settings = await readJson(settingsFilePath);
      expect(settings.desktopKeepAwakeEnabled).toBe(true);
      // The refused profile write must not land in the legacy copy either.
      expect(settings).not.toHaveProperty('fontSize');
    } finally {
      await cleanup();
    }
  });
});

describe('settings runtime: per-surface profile keys', () => {
  const readJson = async (filePath) => JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
  // These sequences persist several times; the default stub replaces the
  // document with the changes, the real merge keeps the current document.
  const createMergingRuntime = () => createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }) });

  it('stores a per-surface key under the writing surface and leaves the base alone', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 100 }); // base (no surface): migrations and legacy callers
      await runtime.persistSettings({ fontSize: 130, showReasoningTraces: false }, { surface: 'mobile' });

      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(100);
      expect(stored.fields.fontSize.surfaces.mobile.value).toBe(130);
      // Not per-surface: written to the base regardless of the surface.
      expect(stored.fields.showReasoningTraces.value).toBe(false);
      expect(stored.fields.showReasoningTraces.surfaces).toBeUndefined();

      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).fontSize).toBe(130);
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).fontSize).toBe(100);
      expect((await runtime.readSettingsFromDisk()).fontSize).toBe(100);
      expect((await runtime.readSettingsFromDiskMigrated({ surface: 'mobile' })).fontSize).toBe(130);
    } finally {
      await cleanup();
    }
  });

  it('a per-surface key set only from one surface has no base and stays absent elsewhere', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ stickyUserHeader: false }, { surface: 'mobile' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.stickyUserHeader).not.toHaveProperty('value');
      expect(stored.fields.stickyUserHeader.surfaces.mobile.value).toBe(false);
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).stickyUserHeader).toBeUndefined();
      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).stickyUserHeader).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('a surface write of an unrelated key does not copy the resolved per-surface view into the file', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 100 });
      await runtime.persistSettings({ fontSize: 130 }, { surface: 'mobile' });
      await runtime.persistSettings({ showReasoningTraces: true }, { surface: 'mobile' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(100);
      expect(stored.fields.fontSize.surfaces.mobile.value).toBe(130);
      expect(stored.fields.fontSize.surfaces.desktop).toBeUndefined();
    } finally {
      await cleanup();
    }
  });

  it('ignores an unknown surface header value and writes the base', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 90 }, { surface: 'toaster' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(90);
      expect(stored.fields.fontSize.surfaces).toBeUndefined();
    } finally {
      await cleanup();
    }
  });
});

describe('settings runtime: notification templates', () => {
  const emptyTemplates = {
    completion: { title: '', message: '' },
    error: { title: '', message: '' },
    question: { title: '', message: '' },
    subtask: { title: '', message: '' },
  };
  const legacySeed = {
    completion: { title: '{agent_name} is ready', message: '{model_name} completed the task' },
    error: { title: 'Tool error', message: '{last_message}' },
    question: { title: 'Input needed', message: '{last_message}' },
    subtask: { title: '{agent_name} is ready', message: '{model_name} completed the task' },
  };

  it('clears the English seed older builds wrote, so the defaults follow the interface language', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ locale: 'zh-CN', notificationTemplates: legacySeed }));
      const settings = await runtime.readSettingsFromDiskMigrated();
      expect(settings.notificationTemplates).toEqual(emptyTemplates);
    } finally {
      await cleanup();
    }
  });

  it('keeps templates the user wrote', async () => {
    const custom = {
      completion: { title: 'Fertig', message: '{last_message}' },
      error: { title: 'Fehler', message: '{last_message}' },
      question: { title: 'Eingabe', message: '{last_message}' },
      subtask: { title: 'Unteraufgabe fertig', message: '' },
    };
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ notificationTemplates: custom }));
      const settings = await runtime.readSettingsFromDiskMigrated();
      expect(settings.notificationTemplates).toEqual(custom);
    } finally {
      await cleanup();
    }
  });

  it('fills a missing event with empty fields and leaves the others alone', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({
        notificationTemplates: { completion: { title: 'Fertig', message: '' } },
      }));
      const settings = await runtime.readSettingsFromDiskMigrated();
      expect(settings.notificationTemplates).toEqual({
        ...emptyTemplates,
        completion: { title: 'Fertig', message: '' },
      });
    } finally {
      await cleanup();
    }
  });

  it('reads and updates settings.json and preferences.json saved with a leading UTF-8 BOM', async () => {
    const { runtime, tempRoot, settingsFilePath, cleanup } = await createRuntime({
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await fsPromises.writeFile(settingsFilePath, `\uFEFF${JSON.stringify({ customKey: 'from-bom' })}`);
      await fsPromises.writeFile(preferencesPath, `\uFEFF${JSON.stringify({
        version: 1,
        fields: { fontSize: { value: 110, updatedAt: 100 } },
      })}`);

      const loaded = await runtime.readSettingsFromDiskMigrated();
      expect(loaded.customKey).toBe('from-bom');
      expect(loaded.fontSize).toBe(110);

      await runtime.persistSettings({ customKey: 'updated' });
      const persisted = await runtime.readSettingsFromDiskMigrated();
      expect(persisted.customKey).toBe('updated');
      expect(persisted.fontSize).toBe(110);
    } finally {
      await cleanup();
    }
  });
});

describe('settings runtime with the real sanitizer', () => {
  const createRealSanitizerRuntime = async (settingsFilePath, extra = {}, projectHelpers = {}) => {
    const { createSettingsHelpers } = await import('./settings-helpers.js');
    const sanitizeProjects = projectHelpers.sanitizeProjects ?? ((projects) => (Array.isArray(projects) ? projects : undefined));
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
      normalizeManagedRemoteTunnelPresets: () => undefined,
      normalizeManagedRemoteTunnelPresetTokens: () => undefined,
      normalizeStringArray: (input) => (Array.isArray(input) ? input : []),
      sanitizeModelRefs: () => undefined,
      sanitizeSkillCatalogs: () => undefined,
      sanitizeProjects,
    });
    return createSettingsRuntime({
      fsPromises,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects,
      refreshCanonicalPaths: projectHelpers.refreshCanonicalPaths,
      sanitizeSettingsUpdate: helpers.sanitizeSettingsUpdate,
      mergePersistedSettings: helpers.mergePersistedSettings,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => (Array.isArray(values) ? values : []),
      formatSettingsResponse: helpers.formatSettingsResponse,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => {},
      upsertManagedRemoteTunnelToken: async () => {},
      ...extra,
    });
  };

  it('removes a stored canonical project when a stale client sends a differently spelled path-derived id', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-project-path-remove-'));
    try {
      const canonical = new Map();
      const canonicalPathOf = (value) => (value.startsWith('/tmp/') ? `/private${value}` : value);
      const refreshCanonicalPaths = async (...documents) => {
        for (const document of documents) {
          const projects = Array.isArray(document?.projects) ? document.projects : [];
          for (const entry of projects) {
            if (!isRecord(entry) || !isString(entry.path)) continue;
            canonical.set(entry.path, canonical.get(entry.path) ?? canonicalPathOf(entry.path));
          }
        }
      };
      const sanitizeProjects = (projects) => {
        if (!Array.isArray(projects)) return undefined;
        return projects.map((entry) => {
          if (!isRecord(entry) || !isString(entry.path)) return entry;
          const resolved = canonical.get(entry.path) ?? entry.path;
          return resolved === entry.path ? entry : { ...entry, path: resolved };
        });
      };
      const settingsFilePath = path.join(tempRoot, 'settings.json');
      const runtime = await createRealSanitizerRuntime(settingsFilePath, {}, { sanitizeProjects, refreshCanonicalPaths });
      const alphaPath = '/private/tmp/work/alpha';
      const alphaId = createProjectIdFromPath(alphaPath);
      const betaPath = '/work/beta';
      const betaId = createProjectIdFromPath(betaPath);
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({
        projects: [{ id: alphaId, path: alphaPath }, { id: betaId, path: betaPath }],
        activeProjectId: alphaId,
      }));
      const saved = await runtime.persistSettings({ removedProjectIds: [createProjectIdFromPath('/tmp/work/alpha')] });
      expect(saved.projects.map((entry) => entry.id)).toEqual([betaId]);
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8')).projects.map((entry) => entry.id)).toEqual([betaId]);
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('keeps projects added elsewhere through stale fold, reorder, rename, active, concurrent, and explicit remove saves', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-project-merge-'));
    try {
      const makeProject = async (name) => {
        const dir = path.join(tempRoot, name);
        await fsPromises.mkdir(dir);
        return { id: createProjectIdFromPath(dir), path: dir, label: name };
      };
      const [alpha, beta, gamma, delta] = await Promise.all(['alpha', 'beta', 'gamma', 'delta'].map(makeProject));
      const settingsFilePath = path.join(tempRoot, 'settings.json');
      const runtime = await createRealSanitizerRuntime(settingsFilePath);

      await runtime.persistSettings({ projects: [alpha, beta], activeProjectId: alpha.id });
      await runtime.persistSettings({ projects: [alpha, beta, gamma], activeProjectId: gamma.id });

      // Stale client B still holds [alpha, beta] and folds alpha, reorders, renames, and switches activeProjectId.
      const afterFold = await runtime.persistSettings({
        projects: [{ ...alpha, sidebarCollapsed: true }, beta],
      });
      expect(afterFold.projects.map((entry) => entry.label)).toEqual(['alpha', 'beta', 'gamma']);
      expect(afterFold.projects[0].sidebarCollapsed).toBe(true);

      const afterReorderAndRename = await runtime.persistSettings({
        projects: [{ ...beta, label: 'Beta 2' }, { ...alpha, sidebarCollapsed: true }],
        activeProjectId: beta.id,
      });
      expect(afterReorderAndRename.projects.map((entry) => entry.id)).toEqual([beta.id, alpha.id, gamma.id]);
      expect(afterReorderAndRename.projects[0].label).toBe('Beta 2');
      expect(afterReorderAndRename.activeProjectId).toBe(beta.id);

      // Concurrent add (delta) and stale fold on alpha keep both.
      await Promise.all([
        runtime.persistSettings({ projects: [beta, alpha, gamma, delta] }),
        runtime.persistSettings({ projects: [{ ...alpha, sidebarCollapsed: false }, beta] }),
      ]);
      const afterConcurrent = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(afterConcurrent.projects.map((entry) => entry.id).sort()).toEqual([alpha.id, beta.id, gamma.id, delta.id].sort());
      expect(afterConcurrent.projects.find((entry) => entry.id === alpha.id)?.sidebarCollapsed).toBe(false);

      // Stale client explicitly removes alpha while unaware of gamma and delta.
      const afterStaleRemove = await runtime.persistSettings({
        projects: [beta],
        activeProjectId: beta.id,
        removedProjectIds: [alpha.id],
      });
      expect(afterStaleRemove.projects.map((entry) => entry.id)).toEqual([beta.id, gamma.id, delta.id]);
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).not.toHaveProperty('removedProjectIds');

      const staleSave = await runtime.persistSettings({ projects: [{ ...beta, label: 'Stale Beta edit' }, alpha] });
      expect(staleSave.projects.map((entry) => entry.id)).toEqual([beta.id, gamma.id, delta.id]);
      expect(staleSave.projects[0].label).toBe('Stale Beta edit');
      const version = staleSave.projectMembershipRevision;
      const readded = await runtime.persistSettings({
        projects: [alpha],
        projectAdditions: { [alpha.id]: version },
      });
      expect(readded.projects.find((entry) => entry.id === alpha.id)).toMatchObject({
        path: alpha.path, membershipVersion: version,
      });
      const delayedRemoval = await runtime.persistSettings({
        projects: [beta], removedProjectIds: [alpha.id], projectRemovals: { [alpha.id]: 0 },
      });
      expect(delayedRemoval.projects.some((entry) => entry.id === alpha.id)).toBe(true);
      const legacyRemoval = await runtime.persistSettings({ removedProjectIds: [alpha.id] });
      expect(legacyRemoval.projects.some((entry) => entry.id === alpha.id)).toBe(true);
      const currentRemoval = await runtime.persistSettings({
        removedProjectIds: [alpha.id], projectRemovals: { [alpha.id]: version },
      });
      expect(currentRemoval.projects.some((entry) => entry.id === alpha.id)).toBe(false);
      const replayedAdd = await runtime.persistSettings({
        projects: [alpha], projectAdditions: { [alpha.id]: version },
      });
      expect(replayedAdd.projects.some((entry) => entry.id === alpha.id)).toBe(false);
      const membershipState = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(membershipState.projectRemovalVersions[alpha.id]).toBe(version + 1);
      expect(membershipState).not.toHaveProperty('projectAdditions');
      expect(membershipState).not.toHaveProperty('projectRemovals');

      // Removal-only save without a projects array still deletes and moves activeProjectId.
      const afterRemoveOnly = await runtime.persistSettings({ removedProjectIds: [beta.id] });
      expect(afterRemoveOnly.projects.map((entry) => entry.id)).toEqual([gamma.id, delta.id]);
      expect(afterRemoveOnly.activeProjectId).toBe(gamma.id);

      // Removing the remaining projects clears activeProjectId.
      const afterRemoveLast = await runtime.persistSettings({
        projects: [],
        removedProjectIds: [gamma.id, delta.id],
        lastDirectory: '',
      });
      expect(afterRemoveLast.projects).toEqual([]);
      expect(afterRemoveLast.activeProjectId).toBeUndefined();

      // Removing a project whose on-disk settings.json still holds an unmigrated legacy ID deletes it on the first try.
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({
        projects: [{ id: 'legacy-alpha', path: alpha.path, label: 'alpha' }, beta],
        activeProjectId: 'legacy-alpha',
      }));
      const afterRemoveLegacy = await runtime.persistSettings({
        projects: [beta],
        activeProjectId: beta.id,
        removedProjectIds: [alpha.id],
      });
      expect(afterRemoveLegacy.projects.map((entry) => entry.id)).toEqual([beta.id]);
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8')).projects.map((entry) => entry.id)).toEqual([beta.id]);
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
