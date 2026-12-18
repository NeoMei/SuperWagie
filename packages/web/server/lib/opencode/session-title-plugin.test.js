import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { materializeSessionTitlePlugin } from './session-title-plugin.js';

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

/** Load the written plugin and run its agent transform over the given agents. */
const runTransform = async (agents) => {
  const instanceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-session-title-'));
  temporaryDirectories.push(instanceDir);
  const directory = await materializeSessionTitlePlugin({ fsPromises: fs, path, instanceDir });
  const { default: plugin } = await import(pathToFileURL(path.join(directory, 'index.js')).href);
  const transforms = [];
  const hooks = new Map();
  await plugin.setup({
    tool: { transform: async () => {} },
    agent: { transform: async (callback) => { transforms.push(callback); } },
    session: { hook: async (name, callback) => { hooks.set(name, callback); } },
  });
  const editor = {
    get: (id) => agents.get(id),
    update: (id, update) => {
      if (!agents.has(id)) agents.set(id, { id });
      update(agents.get(id));
    },
  };
  for (const transform of transforms) transform(editor);
  return { directory, plugin, hooks };
};

describe('session title plugin', () => {
  it('is a loadable plugin directory', async () => {
    const { directory, plugin } = await runTransform(new Map());

    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    expect(manifest.exports).toEqual({ '.': './index.js' });
    expect(plugin.id).toBe('openchamber-session-title');
  });

  it('replaces the title agent prompt and leaves other agents alone', async () => {
    const title = { id: 'title', system: 'OpenCode title prompt' };
    const build = { id: 'build', system: 'Build prompt' };

    await runTransform(new Map([['title', title], ['build', build]]));

    expect(title.system).toContain('labels a folder');
    expect(build.system).toBe('Build prompt');
  });

  it('can register the private reviewer without a title agent', async () => {
    const agents = new Map();

    await runTransform(agents);

    expect(agents.has('title')).toBe(false);
    expect(agents.get('openchamber-private-review')).toMatchObject({ hidden: true, mode: 'primary' });
  });

  it('exposes only private read and submission tools and strips unrelated instructions from reviews', async () => {
    const { hooks } = await runTransform(new Map());
    const tools = { execute: {}, shell: {}, other_mcp: {}, review_read: {}, review_submit: {} };
    const draft = {
      agent: 'openchamber-private-review',
      tools: { ...tools },
      system: [{ text: 'project notes' }],
      options: {},
      messages: ['foreign', 'PRIVATE_REVIEW\nGoal'].map((text) => ({ role: 'user', content: [{ type: 'text', text }] })),
    };
    await hooks.get('context')(draft);
    expect(Object.keys(draft.tools)).toEqual(['review_read', 'review_submit']);
    expect(draft.messages).toHaveLength(1);
    expect(JSON.stringify(draft)).not.toMatch(/foreign|project notes/);
    const ordinary = { agent: 'build', tools };
    await hooks.get('context')(ordinary);
    expect(Object.keys(ordinary.tools)).toEqual(['execute', 'shell', 'other_mcp']);
  });
});
