import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

import { registerBuiltInGuests } from './catalog.js';
import { registerGuestRoutes } from './routes.js';

const roots = [];
const releases = [];
const id = 'openchamber-builtin-xuangene';
const otherId = 'openchamber-builtin-other';
const identity = { type: 'session', token: 'platform:fixture' };
const handoffCode = 'h'.repeat(43);

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const manifest = (guestId, name) => ({
  name, version: '1.0.0', type: 'module',
  openchamber: { apiVersion: 1, contributes: {
    panel: { id: guestId, name, icon: 'box', entry: 'panel/index.html' },
  } },
});

const fixture = async ({ platformAccountRuntime, resolvePlatformIdentity = async () => identity } = {}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-xuangene-cli-'));
  roots.push(root);
  const bundle = path.join(root, 'app-bundle');
  for (const [directory, guestId, name] of [['xuangene', id, 'Xuangene'], ['other', otherId, 'Other']]) {
    const packageRoot = path.join(bundle, directory);
    await fs.mkdir(path.join(packageRoot, 'panel'), { recursive: true });
    await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify(manifest(guestId, name)));
    await fs.writeFile(path.join(packageRoot, 'panel/index.html'), '<script src="main.js"></script>');
    await fs.writeFile(path.join(packageRoot, 'panel/main.js'), 'console.log("guest");');
  }
  await fs.writeFile(path.join(bundle, 'registry.json'), JSON.stringify({
    version: 1,
    extensions: [{ id, directory: 'xuangene' }, { id: otherId, directory: 'other' }],
  }));
  const data = path.join(root, 'data');
  releases.push(await registerBuiltInGuests({ persistPath: path.join(data, 'extensions.json'), root: bundle }));

  const app = express();
  registerGuestRoutes(app, {
    openchamberDataDir: data,
    openchamberVersion: '2.5.1',
    resolveGitBinaryForSpawn: () => 'git',
    resolveOptionalProjectDirectory: () => ({ directory: null }),
    resolvePlatformIdentity,
    platformAccountRuntime,
  });
  return { api: request(app) };
};

const call = (api, guestId, method, requestPath, body) => {
  const payload = { method, path: requestPath };
  if (body !== undefined) payload.body = JSON.stringify(body);
  return api.post(`/api/guests/${guestId}/request`).send(payload);
};

describe('Xuangene CLI host request', () => {
  it('returns the signed-in platform identity and server URL without caching', async () => {
    const seen = [];
    const runtime = {
      xuangeneCliIdentity: async (who) => {
        seen.push(who);
        return { status: 'signed-in', centralUserId: 'central-a', serverUrl: 'http://192.168.3.14:8080' };
      },
    };
    const { api } = await fixture({ platformAccountRuntime: runtime });
    const response = await call(api, id, 'GET', '/api/xuangene/cli-identity').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.status).toBe(200);
    expect(JSON.parse(response.body.body)).toEqual({
      status: 'signed-in', centralUserId: 'central-a', serverUrl: 'http://192.168.3.14:8080',
    });
    expect(seen).toEqual([identity]);
  });

  it('reports signed-out when the platform has no session and unsupported without the runtime', async () => {
    let called = false;
    const runtime = {
      xuangeneCliIdentity: async () => { called = true; return { status: 'signed-in', centralUserId: 'x', serverUrl: 'https://x.test' }; },
    };
    const signedOut = await fixture({ platformAccountRuntime: runtime, resolvePlatformIdentity: async () => null });
    const response = await call(signedOut.api, id, 'GET', '/api/xuangene/cli-identity').expect(200);
    expect(JSON.parse(response.body.body)).toEqual({ status: 'signed-out' });
    expect(called).toBe(false);

    const unsupported = await fixture({ platformAccountRuntime: { identitySession: async () => null } });
    const unsupportedBody = await call(unsupported.api, id, 'GET', '/api/xuangene/cli-identity').expect(200);
    expect(JSON.parse(unsupportedBody.body.body)).toEqual({ status: 'unsupported' });
  });

  it('issues a handoff code for the host-resolved target and ignores any body origin', async () => {
    const calls = [];
    const runtime = {
      xuangeneCliHandoff: async (...args) => {
        calls.push(args);
        return {
          status: 'handoff',
          centralUserId: 'central-a',
          origin: 'http://192.168.3.14:8080',
          handoffCode,
        };
      },
    };
    const { api } = await fixture({ platformAccountRuntime: runtime });
    const response = await call(api, id, 'POST', '/api/xuangene/cli-handoff', { origin: 'https://evil.test' }).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(response.body.body)).toEqual({
      status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode,
    });
    expect(calls).toEqual([[identity]]);
  });

  it('maps runtime failures to unavailable without leaking details', async () => {
    const runtime = {
      xuangeneCliHandoff: async () => { throw new Error('secret handoff token'); },
    };
    const { api } = await fixture({ platformAccountRuntime: runtime });
    const response = await call(api, id, 'POST', '/api/xuangene/cli-handoff').expect(200);
    expect(response.body.status).toBe(502);
    expect(JSON.parse(response.body.body)).toEqual({ error: 'xuangene-unavailable' });
    expect(response.body.body).not.toContain('secret');
    expect(response.body.body).not.toContain('handoff');
  });

  it('keeps the two fixed paths private to this guest', async () => {
    let runtimeCalls = 0;
    const runtime = {
      xuangeneCliIdentity: async () => { runtimeCalls += 1; return { status: 'signed-out' }; },
      xuangeneCliHandoff: async () => { runtimeCalls += 1; return { status: 'unavailable' }; },
    };
    const { api } = await fixture({ platformAccountRuntime: runtime });
    await call(api, id, 'GET', '/api/other').expect(404);
    await call(api, id, 'POST', '/api/xuangene/cli-identity').expect(404);
    await call(api, otherId, 'GET', '/api/xuangene/cli-identity').expect(404);
    await call(api, otherId, 'POST', '/api/xuangene/cli-handoff').expect(404);
    expect(runtimeCalls).toBe(0);
  });
});
