import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerConfigEntityRoutes } from './config-entity-routes.js';

const createApp = () => {
  const calls = [];
  const record = (action) => (name) => {
    calls.push({ action, name });
    return {};
  };
  const app = express();
  app.use(express.json());
  registerConfigEntityRoutes(app, {
    resolveProjectDirectory: async () => ({ directory: '/work/project' }),
    resolveOptionalProjectDirectory: async () => ({ directory: '/work/project' }),
    getAgentSources: () => ({ md: { exists: false }, json: { exists: false } }),
    createAgent: record('createAgent'),
    deleteAgent: record('deleteAgent'),
    createCommand: record('createCommand'),
    deleteCommand: record('deleteCommand'),
  });
  return { app, calls };
};

describe('config entity names', () => {
  it.each([
    ['post', '/api/config/agents/..%2F..%2Fescape'],
    ['delete', '/api/config/agents/%2Ftmp%2Fescape'],
    ['post', '/api/config/commands/group%2F..%2F..%2Fescape'],
    ['delete', '/api/config/commands/..%5Cescape'],
  ])('refuses %s %s before it reaches the filesystem', async (method, url) => {
    const { app, calls } = createApp();
    const response = await request(app)[method](url).send({});
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('accepts plain and nested names', async () => {
    const { app, calls } = createApp();
    expect((await request(app).post('/api/config/agents/reviewer').send({})).status).toBe(200);
    expect((await request(app).post('/api/config/commands/git%2Fcommit').send({})).status).toBe(200);
    expect(calls).toEqual([
      { action: 'createAgent', name: 'reviewer' },
      { action: 'createCommand', name: 'git/commit' },
    ]);
  });

  it('opts into the no-project directory fallback for agent and command config reads only', async () => {
    const seen = [];
    const app = express();
    app.use(express.json());
    registerConfigEntityRoutes(app, {
      resolveProjectDirectory: async (req, options) => {
        seen.push({ method: req.method, path: req.path, options: options ?? null });
        if (options?.orNoProjectDirectory) {
          return { directory: '/data/chats', error: null };
        }
        return { directory: null, error: 'Directory parameter or active project is required' };
      },
      resolveOptionalProjectDirectory: async () => ({ directory: null, error: null }),
      listDisabledAgents: () => [],
      getAgentSources: () => ({ md: { exists: false }, json: { exists: false } }),
      getAgentConfig: () => ({}),
      getAgentPermissions: () => ({}),
      getCommandSources: () => ({ md: { exists: false }, json: { exists: false } }),
      getCommandConfig: () => ({}),
      createAgent: () => ({}),
      updateAgent: () => ({}),
      deleteAgent: () => ({}),
      createCommand: () => ({}),
      updateCommand: () => ({}),
      deleteCommand: () => ({}),
    });

    for (const url of [
      '/api/config/disabled-agents',
      '/api/config/agents/reviewer',
      '/api/config/agents/reviewer/config',
      '/api/config/agents/reviewer/permissions',
      '/api/config/commands/deploy',
      '/api/config/commands/deploy/config',
    ]) {
      expect((await request(app).get(url)).status).toBe(200);
    }

    expect((await request(app).post('/api/config/agents/reviewer').send({})).status).toBe(400);
    expect((await request(app).patch('/api/config/agents/reviewer').send({})).status).toBe(400);
    expect((await request(app).delete('/api/config/agents/reviewer')).status).toBe(400);
    expect((await request(app).post('/api/config/commands/deploy').send({})).status).toBe(400);
    expect((await request(app).patch('/api/config/commands/deploy').send({})).status).toBe(400);
    expect((await request(app).delete('/api/config/commands/deploy')).status).toBe(400);

    expect(seen.filter((entry) => entry.method === 'GET').every((entry) => entry.options?.orNoProjectDirectory === true)).toBe(true);
    expect(seen.filter((entry) => entry.method !== 'GET').every((entry) => entry.options === null)).toBe(true);
  });
});
