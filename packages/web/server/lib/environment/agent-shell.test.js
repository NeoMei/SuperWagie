import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  agentShellChanges,
  agentShellRequestSchema,
  materializeAgentShellPlugin,
  registerAgentShellEnvironmentRoute,
} from './agent-shell.js';

const PROJECT = path.resolve('/work/repo');
const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('agent shell environment', () => {
  it('answers only the names whose value changes, with a PATH-like value in front of the inherited one', async () => {
    const forAgentShell = vi.fn(async () => ({ API_KEY: 'k', SAME: 'x', PATH: '/repo/bin' }));
    const env = { PATH: `/usr/bin${path.delimiter}/repo/bin`, SAME: 'x', HOME: '/home/me' };

    expect(await agentShellChanges({ forAgentShell }, { directory: PROJECT, env })).toEqual({
      API_KEY: 'k',
      PATH: `/repo/bin${path.delimiter}/usr/bin`,
    });
    expect(forAgentShell).toHaveBeenCalledWith(PROJECT);
  });

  it('resolves a relative working directory against the location, and skips one it cannot place', async () => {
    const forAgentShell = vi.fn(async () => null);

    await agentShellChanges({ forAgentShell }, { directory: 'packages/web', base: PROJECT, env: { PATH: '/usr/bin' } });
    expect(forAgentShell).toHaveBeenCalledWith(path.join(PROJECT, 'packages', 'web'));

    expect(await agentShellChanges({ forAgentShell }, { directory: 'packages/web', env: { PATH: '/usr/bin' } })).toEqual({});
    expect(forAgentShell).toHaveBeenCalledTimes(1);
  });

  it('leaves a command for another machine alone, and places ~ in the home folder', async () => {
    const forAgentShell = vi.fn(async () => ({ API_KEY: 'k' }));

    expect(await agentShellChanges({ forAgentShell }, { directory: PROJECT, env: { TERM: 'xterm-256color', OPENCODE_TERMINAL: '1' } })).toEqual({});
    expect(forAgentShell).not.toHaveBeenCalled();

    await agentShellChanges({ forAgentShell }, { directory: '~/notes', base: PROJECT, env: { PATH: '/usr/bin' } });
    expect(forAgentShell).toHaveBeenCalledWith(path.join(os.homedir(), 'notes'));
  });

  it('refuses a request without the command environment', () => {
    expect(agentShellRequestSchema.safeParse({ directory: PROJECT }).success).toBe(false);
  });

  it('guards the callback route and updates invocation.env through the materialized plugin hook', async () => {
    const app = express();
    const forAgentShell = vi.fn(async (directory) => (
      directory === path.join(PROJECT, 'sub') ? { PROJECT_TOKEN: 'secret', PATH: '/repo/bin' } : null
    ));
    registerAgentShellEnvironmentRoute(app, express, {
      authorizeRequest: (req) => req.headers.authorization === 'Bearer test-token',
      runtime: { forAgentShell },
    });

    const unauthorized = await request(app).post('/api/openchamber/agent-shell-environment').send({ directory: PROJECT, env: { PATH: '/usr/bin' } });
    expect(unauthorized.status).toBe(401);

    const invalid = await request(app)
      .post('/api/openchamber/agent-shell-environment')
      .set('Authorization', 'Bearer test-token')
      .send({ directory: PROJECT });
    expect(invalid.status).toBe(400);

    const instanceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-agent-shell-plugin-'));
    temporaryDirectories.push(instanceDir);
    const pluginDirectory = await materializeAgentShellPlugin({ fsPromises: fs, path, instanceDir });
    const pluginModule = await import(pathToFileURL(path.join(pluginDirectory, 'index.js')).href);

    let registeredHook = null;
    await pluginModule.default.setup({
      location: { directory: PROJECT },
      shell: {
        hook: async (event, handler) => {
          expect(event).toBe('create.before');
          registeredHook = handler;
        },
      },
    });
    expect(registeredHook).toBeTypeOf('function');

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const prevUrl = process.env.OPENCHAMBER_AGENT_TOOL_URL;
    const prevToken = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
    process.env.OPENCHAMBER_AGENT_TOOL_URL = `http://127.0.0.1:${address.port}/api/openchamber/agent-tool`;
    process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = 'test-token';
    try {
      const invocation = { cwd: 'sub', env: { PATH: '/usr/bin', KEEP: '1' } };
      await registeredHook(invocation);
      expect(invocation.env).toEqual({
        PATH: `/repo/bin${path.delimiter}/usr/bin`,
        KEEP: '1',
        PROJECT_TOKEN: 'secret',
      });
    } finally {
      if (prevUrl === undefined) delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
      else process.env.OPENCHAMBER_AGENT_TOOL_URL = prevUrl;
      if (prevToken === undefined) delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
      else process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = prevToken;
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
