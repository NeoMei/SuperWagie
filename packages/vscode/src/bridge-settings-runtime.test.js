import { afterAll, afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import * as os from 'os';
import path from 'node:path';

mock.module('vscode', () => ({
  ColorThemeKind: { Light: 1, HighContrastLight: 4 },
  window: { activeColorTheme: { kind: 1 } },
  workspace: {
    workspaceFolders: [],
    getConfiguration: () => ({ get: () => undefined }),
  },
}));

// Keep any import-time config materialisation out of the real OpenChamber
// config, mirroring bridge-config-runtime.test.js.
const scratchConfigRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-vscode-settings-'));
process.env.XDG_CONFIG_HOME = path.join(scratchConfigRoot, 'xdg');
process.env.OPENCODE_CONFIG_DIR = '';

const home = spyOn(os, 'homedir').mockReturnValue(scratchConfigRoot);
const { fetchOpenCodeSkillsFromApi, persistSettings, readSettings } = await import('./bridge-settings-runtime.ts');
home.mockRestore();
afterAll(() => fs.rmSync(scratchConfigRoot, { recursive: true, force: true }));

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const createCtx = (workingDirectory) => ({
  manager: {
    getApiUrl: () => 'http://opencode.test',
    getWorkingDirectory: () => workingDirectory,
    getOpenCodeAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
  },
});

const stubSkillListResponse = (data) => {
  const fetchMock = mock(async () =>
    new Response(JSON.stringify({ location: { directory: 'scratch' }, data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  globalThis.fetch = fetchMock;
  return fetchMock;
};

test('settings reads retain projects while the shared file is unreadable and writes wait for recovery', async () => {
  const directory = path.join(scratchConfigRoot, '.config', 'openchamber');
  const file = path.join(directory, 'settings.json');
  const profile = path.join(directory, 'preferences.json');
  const saved = { projects: [{ id: 'project', path: '/one' }], activeProjectId: 'project' };
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, '{');
  const globalState = { get: () => ({ fontSize: 112 }), update: mock(async () => {}) };
  const ctx = { context: { globalState } };
  expect(() => readSettings()).toThrow();
  expect(readSettings(ctx).fontSize).toBe(112);
  expect(fs.existsSync(profile)).toBe(false);
  await expect(persistSettings({ fontSize: 130 }, ctx)).rejects.toThrow();
  expect(globalState.update).not.toHaveBeenCalled();
  fs.writeFileSync(file, JSON.stringify({ ...saved, fontSize: 115 }));
  expect(readSettings(ctx)).toMatchObject({ ...saved, fontSize: 115 });
  const profileBefore = fs.readFileSync(profile, 'utf8');
  fs.writeFileSync(file, '[]');
  const cached = readSettings(ctx);
  expect(cached).toMatchObject(saved);
  cached.projects.length = 0;
  expect(readSettings(ctx).projects).toEqual(saved.projects);
  await expect(persistSettings({ fontSize: 130 }, ctx)).rejects.toThrow();
  expect(fs.readFileSync(file, 'utf8')).toBe('[]');
  expect(fs.readFileSync(profile, 'utf8')).toBe(profileBefore);
  fs.writeFileSync(file, JSON.stringify({ ...saved, customInstanceKey: 'recovered' }));
  await persistSettings({ fontSize: 130 }, ctx);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ ...saved, customInstanceKey: 'recovered' });
  expect(readSettings(ctx).fontSize).toBe(130);
  expect(globalState.update).toHaveBeenCalledTimes(1);
  fs.unlinkSync(file);
  expect(readSettings().projects).toEqual(saved.projects);
  expect(fs.existsSync(file)).toBe(false);
  await persistSettings({ fontSize: 135 }, ctx);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ ...saved, customInstanceKey: 'recovered' });
});

test('a VS Code read migrates the old attachment preference and an unrelated save preserves it', async () => {
  const directory = path.join(scratchConfigRoot, '.config', 'openchamber');
  const file = path.join(directory, 'settings.json');
  const preferences = path.join(directory, 'preferences.json');
  fs.mkdirSync(directory, { recursive: true });
  for (const [legacy, mode] of [[true, 'pasted-images'], [false, 'none']]) {
    fs.writeFileSync(file, '{}');
    fs.writeFileSync(preferences, JSON.stringify({
      version: 1, fields: { savePastedImagesAsFiles: { value: legacy, updatedAt: 42 } },
    }));
    expect(readSettings().attachmentSaveMode).toBe(mode);
    await persistSettings({ fontSize: 123 });
    expect(readSettings().attachmentSaveMode).toBe(mode);
    const saved = JSON.parse(fs.readFileSync(preferences, 'utf8'));
    expect(saved.fields.attachmentSaveMode).toEqual({ value: mode, updatedAt: 42 });
    expect(saved.fields.savePastedImagesAsFiles).toEqual({ value: legacy, updatedAt: 42 });
    const instance = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(instance).not.toHaveProperty('attachmentSaveMode');
    expect(instance.savePastedImagesAsFiles).toBe(legacy);
    await persistSettings({ attachmentSaveMode: 'all' });
    expect(readSettings().attachmentSaveMode).toBe('all');
    const rollback = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(rollback.savePastedImagesAsFiles).toBe(true);
    expect(rollback).not.toHaveProperty('saveAllAttachmentsAsFiles');
  }
});

describe('fetchOpenCodeSkillsFromApi payload mapping', () => {
  test('reads the v2 `path` field, keeps the v1 `location` fallback, and drops unlocated items', async () => {
    const projectRoot = path.join(os.tmpdir(), `oc-vscode-skills-${Date.now()}`);
    const workspaces = [
      { id: 'v2-path-skill', name: 'v2-path-skill', path: path.join(projectRoot, '.agents', 'skills', 'v2-path-skill'), description: 'v2 path', content: 'content-v2' },
      { id: 'v1-location-skill', name: 'v1-location-skill', location: path.join(projectRoot, '.agents', 'skills', 'v1-location-skill'), description: 'v1 location', content: 'content-v1' },
      { id: 'builtin-skill', name: 'builtin-skill', path: '<built-in>', description: 'built-in' },
      { id: 'opencode', name: 'OpenCode', path: '/builtin/opencode.md', description: 'v2 built-in', content: 'builtin-content' },
      { id: 'unlocated-skill', name: 'unlocated-skill', description: 'no location at all' },
    ];
    const fetchMock = stubSkillListResponse(workspaces);

    const skills = await fetchOpenCodeSkillsFromApi(createCtx(projectRoot), projectRoot);

    expect(fetchMock).toHaveBeenCalled();
    expect(skills).not.toBeNull();
    const byName = new Map(skills.map((skill) => [skill.name, skill]));

    // OpenCode v2 payload: the item carries `path` instead of `location`.
    expect(byName.get('v2-path-skill')).toEqual({
      name: 'v2-path-skill',
      path: path.join(projectRoot, '.agents', 'skills', 'v2-path-skill'),
      scope: 'project',
      source: 'agents',
      description: 'v2 path',
      content: 'content-v2',
    });

    // OpenCode v1 payload: `location` is still accepted as the fallback.
    expect(byName.get('v1-location-skill')).toEqual({
      name: 'v1-location-skill',
      path: path.join(projectRoot, '.agents', 'skills', 'v1-location-skill'),
      scope: 'project',
      source: 'agents',
      description: 'v1 location',
      content: 'content-v1',
    });

    // Built-in skills keep the opencode source and user scope.
    expect(byName.get('builtin-skill')).toEqual({
      id: 'builtin-skill',
      name: 'builtin-skill',
      path: '<built-in>',
      scope: 'user',
      source: 'opencode',
      description: 'built-in',
      content: '',
    });

    // OpenCode v2 built-ins carry a synthetic `/builtin/` path; normalize to the read-only marker.
    expect(byName.get('OpenCode')).toEqual({
      id: 'opencode',
      name: 'OpenCode',
      path: '<built-in>',
      scope: 'user',
      source: 'opencode',
      description: 'v2 built-in',
      content: 'builtin-content',
    });

    // Items with neither field are dropped, unchanged.
    expect(byName.has('unlocated-skill')).toBe(false);
  });

  test('returns null when the API responds with an error or a non-list payload', async () => {
    globalThis.fetch = mock(async () => new Response('boom', { status: 500 }));
    expect(await fetchOpenCodeSkillsFromApi(createCtx('dir'), 'dir')).toBeNull();

    stubSkillListResponse({ not: 'an array' });
    expect(await fetchOpenCodeSkillsFromApi(createCtx('dir'), 'dir')).toBeNull();
  });

  test('returns null when the context exposes no API url', async () => {
    expect(await fetchOpenCodeSkillsFromApi({ manager: { getApiUrl: () => null } }, 'dir')).toBeNull();
  });
});