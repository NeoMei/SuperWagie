import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSettingsRuntime } from '../../../web/server/lib/opencode/settings-runtime.js';
import { createSettingsHelpers } from '../../../web/server/lib/opencode/settings-helpers.js';
import { createProjectIdFromPath } from '@/lib/projectId';
import { useProjectsStore } from './useProjectsStore';
import { useDirectoryStore } from './useDirectoryStore';
import { opencodeClient } from '@/lib/opencode/client';
import { updateDesktopSettings } from '@/lib/persistence';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';

let previousWindow;
let originalFetch;
let originalProjects;
let originalDirectory;
let originalSDKDirectory;
let originalApiBaseUrl;
let originalRuntimeKey;
let root;
let settingsFilePath;
let firstDir;
let secondDir;

beforeEach(async () => {
  previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  originalFetch = globalThis.fetch;
  originalProjects = useProjectsStore.getState();
  originalDirectory = useDirectoryStore.getState();
  originalSDKDirectory = opencodeClient.getDirectory();
  originalApiBaseUrl = getRuntimeApiBaseUrl();
  originalRuntimeKey = getRuntimeKey();
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (timer) => clearTimeout(timer),
    },
  });
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-project-membership-'));
  settingsFilePath = path.join(root, 'settings.json');
  firstDir = path.join(root, 'A');
  secondDir = path.join(root, 'B');
  await fs.mkdir(firstDir);
  await fs.mkdir(secondDir);
  await fs.writeFile(settingsFilePath, '{"projects":[]}');
  switchRuntimeEndpoint({ apiBaseUrl: 'https://project-membership.test', runtimeKey: root });
  useProjectsStore.setState({ projects: [], activeProjectId: null, discoverProjectIcon: async () => ({ ok: true }) });
  jest.useFakeTimers();
});

afterEach(async () => {
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
  switchRuntimeEndpoint({ apiBaseUrl: originalApiBaseUrl, runtimeKey: originalRuntimeKey });
  useProjectsStore.setState(originalProjects, true);
  useDirectoryStore.setState(originalDirectory, true);
  opencodeClient.setDirectory(originalSDKDirectory);
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  await fs.rm(root, { recursive: true, force: true });
});

describe('stale client project registry writes', () => {
  test('stale rename, reorder, and explicit removal preserve projects added by another client and reconcile the store', async () => {
    const thirdPath = path.join(root, 'C');
    await fs.mkdir(thirdPath);
    const first = { id: createProjectIdFromPath(firstDir), path: firstDir, label: 'A' };
    const second = { id: createProjectIdFromPath(secondDir), path: secondDir, label: 'B' };
    const third = { id: createProjectIdFromPath(thirdPath), path: thirdPath, label: 'C' };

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
      sanitizeProjects: (projects) => (Array.isArray(projects) ? projects : undefined),
    });
    const realRuntime = createSettingsRuntime({
      fsPromises: fs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => (Array.isArray(projects) ? projects : undefined),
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
    });

    const sentBodies = [];
    const synced = [];
    const onSynced = (event) => {
      const detail = event.detail;
      if (detail?.settings) {
        synced.push(detail.settings);
        useProjectsStore.getState().synchronizeFromSettings(detail.settings, { adoptActiveProject: detail.bootstrap });
      }
    };
    window.addEventListener('openchamber:settings-synced', onSynced);
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/api/config/settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        sentBodies.push(body);
        return Response.json(await realRuntime.persistSettings(body));
      }
      if (url.pathname === '/api/config/settings' && init?.method === 'GET') {
        return Response.json(await realRuntime.persistSettings({}));
      }
      return new Response(null, { status: 503 });
    };

    try {
      // Another client added `third` on the server while this client still holds only [first, second].
      await realRuntime.persistSettings({ projects: [first, second, third], activeProjectId: first.id });
      useProjectsStore.setState({ projects: [first, second], activeProjectId: first.id, manualProjectOrder: [first.id, second.id] });

      // Ordinary write from the stale client sends no removedProjectIds and keeps `third`.
      useProjectsStore.getState().renameProject(first.id, 'Alpha');
      useProjectsStore.getState().reorderProjects(0, 1);
      const renameFlush = updateDesktopSettings({ lightThemeId: 'flush-1' });
      jest.advanceTimersByTime(200);
      expect(await renameFlush).toEqual({ ok: true });

      expect(sentBodies.at(-1)).not.toHaveProperty('removedProjectIds');
      const diskAfterReorder = JSON.parse(await fs.readFile(settingsFilePath, 'utf8'));
      expect(diskAfterReorder.projects.map((entry) => entry.id)).toEqual([second.id, first.id, third.id]);
      expect(diskAfterReorder.projects.find((entry) => entry.id === first.id)?.label).toBe('Alpha');
      // The stale client receives `third` back from the server's merged response.
      expect(synced.at(-1)?.projects?.map((entry) => entry.id)).toEqual([second.id, first.id, third.id]);
      expect(useProjectsStore.getState().projects.map((entry) => entry.id)).toEqual([second.id, first.id, third.id]);

      // Now simulate the client going stale again before explicitly removing `first`.
      useProjectsStore.setState({ projects: [second, first], activeProjectId: first.id, manualProjectOrder: [second.id, first.id] });
      useProjectsStore.getState().removeProject(first.id);
      const removeFlush = updateDesktopSettings({ lightThemeId: 'flush-2' });
      jest.advanceTimersByTime(200);
      expect(await removeFlush).toEqual({ ok: true });

      expect(sentBodies.at(-1)?.removedProjectIds).toEqual([first.id]);
      const diskAfterRemove = JSON.parse(await fs.readFile(settingsFilePath, 'utf8'));
      expect(diskAfterRemove.projects.map((entry) => entry.id)).toEqual([second.id, third.id]);
      expect(diskAfterRemove).not.toHaveProperty('removedProjectIds');
      expect(useProjectsStore.getState().projects.map((entry) => entry.id)).toEqual([second.id, third.id]);

      const delayedRemoval = sentBodies.at(-1);
      await useProjectsStore.getState().addProject(first.path);
      const reopenFlush = updateDesktopSettings({ lightThemeId: 'flush-reopen' });
      jest.advanceTimersByTime(200);
      expect(await reopenFlush).toEqual({ ok: true });
      const version = synced.at(-1).projects.find((project) => project.id === first.id).membershipVersion;
      expect(version).toBeGreaterThan(0);
      const stale = await realRuntime.persistSettings(delayedRemoval);
      expect(stale.projects.find((project) => project.id === first.id)?.membershipVersion).toBe(version);
      useProjectsStore.getState().synchronizeFromSettings(stale);
      expect(useProjectsStore.getState().projects.find((project) => project.id === first.id)?.membershipVersion).toBe(version);

      useProjectsStore.getState().removeProject(first.id);
      const closeAgain = updateDesktopSettings({ lightThemeId: 'flush-close-again' });
      jest.advanceTimersByTime(200);
      expect(await closeAgain).toEqual({ ok: true });
      expect(sentBodies.at(-1).projectRemovals[first.id]).toBe(version);
      expect(synced.at(-1).projects.some((project) => project.id === first.id)).toBe(false);

      // A canonical-id stored project removed by a legacy id from the client stays absent after flush and on disk.
      const fourthPath = path.join(root, 'D');
      await fs.mkdir(fourthPath);
      const fourthCanonicalId = createProjectIdFromPath(fourthPath);
      await realRuntime.persistSettings({
        projects: [second, third, { id: fourthCanonicalId, path: fourthPath, label: 'D' }],
        activeProjectId: second.id,
      });
      useProjectsStore.setState({
        projects: [second, third, { id: 'legacy-fourth', path: fourthPath, label: 'D' }],
        activeProjectId: second.id,
        manualProjectOrder: [second.id, third.id, 'legacy-fourth'],
      });
      useProjectsStore.getState().removeProject('legacy-fourth');
      const legacyRemoveFlush = updateDesktopSettings({ lightThemeId: 'flush-3' });
      jest.advanceTimersByTime(200);
      expect(await legacyRemoveFlush).toEqual({ ok: true });

      expect(sentBodies.at(-1)?.removedProjectIds).toEqual(['legacy-fourth', fourthCanonicalId]);
      const diskAfterLegacyRemove = JSON.parse(await fs.readFile(settingsFilePath, 'utf8'));
      expect(diskAfterLegacyRemove.projects.map((entry) => entry.id)).toEqual([second.id, third.id]);
      expect(diskAfterLegacyRemove).not.toHaveProperty('removedProjectIds');
      expect(useProjectsStore.getState().projects.map((entry) => entry.id)).toEqual([second.id, third.id]);
    } finally {
      window.removeEventListener('openchamber:settings-synced', onSynced);
    }
  });
});
