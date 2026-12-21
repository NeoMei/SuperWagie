import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import {
  AGENTWIKI_GUEST_ID,
  AGENTWIKI_MCP_NAME,
  createAgentWikiMcpBridge,
  isOwnedAgentWikiMcpEntry,
  isValidAgentWikiGatewayCommand,
} from './agentwiki-mcp.js';
import { registerBuiltInGuests } from './catalog.js';
import { registerGuestRoutes } from './routes.js';
import { stopAllGuestServices } from './service.js';

const roots = [];
const releases = [];

afterEach(async () => {
  await stopAllGuestServices();
  for (const release of releases.splice(0)) release();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const VALID_CMD = [
  '/usr/local/bin/node',
  '/Users/test/.agentwiki/runtime/local-sync-0.13.8/node_modules/@neomei/agentwiki-local-sync/dist/cli.js',
  'gateway',
  '--connection',
  'conn_abcdef123456',
];

describe('agentwiki-mcp host bridge', () => {
  it('validates only genuine local-sync gateway commands', () => {
    expect(isValidAgentWikiGatewayCommand(VALID_CMD)).toBe(true);
    expect(isValidAgentWikiGatewayCommand(['/bin/sh', '-c', 'echo hi', '--connection', 'conn_1'])).toBe(false);
    expect(isValidAgentWikiGatewayCommand(['node', VALID_CMD[1], 'gateway', '--connection', 'conn_1'])).toBe(false);
    expect(isValidAgentWikiGatewayCommand([VALID_CMD[0], VALID_CMD[1], 'uninstall', '--connection', 'conn_1'])).toBe(false);
    expect(isValidAgentWikiGatewayCommand([VALID_CMD[0], VALID_CMD[1], 'gateway', '--connection', '../escape'])).toBe(false);
  });

  it('creates, updates, and removes owned agentwiki MCP entries and refreshes OpenCode', async () => {
    const store = new Map();
    const refresh = vi.fn(async () => ({ external: false }));
    const bridge = createAgentWikiMcpBridge({
      getMcpConfig: (name) => store.get(name) ?? null,
      createMcpConfig: (name, entry) => { store.set(name, entry); },
      updateMcpConfig: (name, entry) => { store.set(name, entry); },
      deleteMcpConfig: (name) => { store.delete(name); },
      refreshOpenCodeAfterConfigChange: refresh,
      opencodeConfigDir: '/tmp/opencode-config',
      resolveAgentWikiHome: () => '/Users/test',
    });

    expect(bridge.status()).toMatchObject({
      registered: false,
      ownedByAgentWiki: false,
      conflict: false,
      opencodeConfigDir: '/tmp/opencode-config',
    });

    const created = await bridge.sync({ command: VALID_CMD, agentWikiHome: '/Users/test' });
    expect(created.ok).toBe(true);
    expect(created.requiresManualRestart).toBe(false);
    expect(store.get(AGENTWIKI_MCP_NAME)).toMatchObject({
      type: 'local',
      command: VALID_CMD,
      environment: { AGENTWIKI_HOME: '/Users/test' },
      disabled: false,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(isOwnedAgentWikiMcpEntry(store.get(AGENTWIKI_MCP_NAME))).toBe(true);

    const updated = await bridge.sync({ command: VALID_CMD });
    expect(updated.status.registered).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(2);

    const removed = await bridge.remove();
    expect(removed.removed).toBe(true);
    expect(store.has(AGENTWIKI_MCP_NAME)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('injects ELECTRON_RUN_AS_NODE=1 when gateway command uses the desktop host executable', async () => {
    const store = new Map();
    const bridge = createAgentWikiMcpBridge({
      getMcpConfig: (name) => store.get(name) ?? null,
      createMcpConfig: (name, entry) => { store.set(name, entry); },
      updateMcpConfig: (name, entry) => { store.set(name, entry); },
      deleteMcpConfig: (name) => { store.delete(name); },
      refreshOpenCodeAfterConfigChange: async () => ({ external: false }),
      resolveAgentWikiHome: () => '/Users/test',
    });

    const macHostCmd = [
      '/Applications/犇马.app/Contents/MacOS/犇马',
      VALID_CMD[1],
      'gateway',
      '--connection',
      'conn_abcdef123456',
    ];
    await bridge.sync({ command: macHostCmd, agentWikiHome: '/Users/test' });
    expect(store.get(AGENTWIKI_MCP_NAME)?.environment).toEqual({
      AGENTWIKI_HOME: '/Users/test',
      ELECTRON_RUN_AS_NODE: '1',
    });

    // Switching back to a standalone node executable omits ELECTRON_RUN_AS_NODE
    await bridge.sync({ command: VALID_CMD, agentWikiHome: '/Users/test' });
    expect(store.get(AGENTWIKI_MCP_NAME)?.environment).toEqual({
      AGENTWIKI_HOME: '/Users/test',
    });
  });

  it('refuses to overwrite or delete an unrelated agentwiki MCP entry', async () => {
    const store = new Map([
      [AGENTWIKI_MCP_NAME, { type: 'local', command: ['/usr/bin/custom-wiki-mcp'], disabled: false }],
    ]);
    const bridge = createAgentWikiMcpBridge({
      getMcpConfig: (name) => store.get(name) ?? null,
      createMcpConfig: (name, entry) => { store.set(name, entry); },
      updateMcpConfig: (name, entry) => { store.set(name, entry); },
      deleteMcpConfig: (name) => { store.delete(name); },
      refreshOpenCodeAfterConfigChange: async () => ({ external: false }),
    });

    expect(bridge.status().conflict).toBe(true);
    await expect(bridge.sync({ command: VALID_CMD })).rejects.toMatchObject({ statusCode: 409 });
    await expect(bridge.remove()).rejects.toMatchObject({ statusCode: 409 });
    expect(store.get(AGENTWIKI_MCP_NAME)?.command).toEqual(['/usr/bin/custom-wiki-mcp']);
  });

  it('exposes /api/agentwiki/mcp-* only to openchamber-builtin-agentwiki via registerGuestRoutes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-agentwiki-mcp-route-'));
    roots.push(root);
    const bundle = path.join(root, 'bundle');
    const awRoot = path.join(bundle, 'agentwiki');
    const otherRoot = path.join(bundle, 'other');
    const data = path.join(root, 'data');

    await fs.mkdir(path.join(awRoot, 'panel'), { recursive: true });
    await fs.writeFile(path.join(awRoot, 'package.json'), JSON.stringify({
      name: 'agentwiki',
      version: '1.0.0',
      type: 'module',
      openchamber: {
        apiVersion: 1,
        contributes: {
          panel: { id: AGENTWIKI_GUEST_ID, name: 'AgentWiki', icon: 'book-open', entry: 'panel/index.html' },
        },
      },
    }));
    await fs.writeFile(path.join(awRoot, 'panel/index.html'), '<script src="main.js"></script>');
    await fs.writeFile(path.join(awRoot, 'panel/main.js'), 'console.log("aw");');

    await fs.mkdir(path.join(otherRoot, 'panel'), { recursive: true });
    await fs.writeFile(path.join(otherRoot, 'package.json'), JSON.stringify({
      name: 'other',
      version: '1.0.0',
      type: 'module',
      openchamber: {
        apiVersion: 1,
        contributes: {
          panel: { id: 'openchamber-builtin-other', name: 'Other', icon: 'box', entry: 'panel/index.html' },
        },
      },
    }));
    await fs.writeFile(path.join(otherRoot, 'panel/index.html'), '<script src="main.js"></script>');
    await fs.writeFile(path.join(otherRoot, 'panel/main.js'), 'console.log("other");');

    await fs.writeFile(path.join(bundle, 'registry.json'), JSON.stringify({
      version: 1,
      extensions: [
        { id: AGENTWIKI_GUEST_ID, directory: 'agentwiki' },
        { id: 'openchamber-builtin-other', directory: 'other' },
      ],
    }));
    releases.push(await registerBuiltInGuests({ persistPath: path.join(data, 'extensions.json'), root: bundle }));

    const store = new Map();
    const bridge = createAgentWikiMcpBridge({
      getMcpConfig: (name) => store.get(name) ?? null,
      createMcpConfig: (name, entry) => { store.set(name, entry); },
      updateMcpConfig: (name, entry) => { store.set(name, entry); },
      deleteMcpConfig: (name) => { store.delete(name); },
      refreshOpenCodeAfterConfigChange: async () => ({ external: false }),
    });

    const app = express();
    registerGuestRoutes(app, {
      openchamberDataDir: data,
      openchamberVersion: '2.7.173',
      resolveGitBinaryForSpawn: () => 'git',
      resolveOptionalProjectDirectory: () => ({ directory: null }),
      agentWikiMcpBridge: bridge,
    });
    const api = request(app);

    const statusResp = await api.post(`/api/guests/${AGENTWIKI_GUEST_ID}/request`).send({
      method: 'GET',
      path: '/api/agentwiki/mcp-status',
    }).expect(200);
    expect(JSON.parse(statusResp.body.body).registered).toBe(false);

    const syncResp = await api.post(`/api/guests/${AGENTWIKI_GUEST_ID}/request`).send({
      method: 'POST',
      path: '/api/agentwiki/mcp-sync',
      body: JSON.stringify({ command: VALID_CMD, agentWikiHome: '/Users/test' }),
    }).expect(200);
    expect(syncResp.body.status).toBe(200);
    expect(JSON.parse(syncResp.body.body).ok).toBe(true);

    // Other guests and unrelated routes stay 404.
    await api.post('/api/guests/openchamber-builtin-other/request').send({
      method: 'GET',
      path: '/api/agentwiki/mcp-status',
    }).expect(404);
    await api.post(`/api/guests/${AGENTWIKI_GUEST_ID}/request`).send({
      method: 'POST',
      path: '/api/other',
      body: '{}',
    }).expect(404);

    const deleteResp = await api.post(`/api/guests/${AGENTWIKI_GUEST_ID}/request`).send({
      method: 'DELETE',
      path: '/api/agentwiki/mcp-sync',
    }).expect(200);
    expect(JSON.parse(deleteResp.body.body).removed).toBe(true);
  });
});
