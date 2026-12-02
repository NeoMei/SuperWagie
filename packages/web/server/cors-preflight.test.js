import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { expect, it } from 'vitest';

it.each(['on', 'off', 'desktop-default'])('permits packaged preflight and protects runtime writes with platform mode %s', async (platformMode) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-cors-preflight-'));
  const data = path.join(root, 'data');
  for (const name of ['projects', 'themes', 'speech-models']) {
    await fs.mkdir(path.join(data, name), { recursive: true });
  }
  await fs.writeFile(path.join(data, 'settings.json'), JSON.stringify({
    knowledgeLibraryEnabled: false, isolatedSpacesEnabled: false, agentMemoryToolEnabled: false,
  }));
  const reservation = net.createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('./index.js', import.meta.url)), '--port', String(port), '--api-only',
  ], {
    env: {
      PATH: process.env.PATH, HOME: root, USER: process.env.USER, LOGNAME: process.env.LOGNAME,
      SHELL: '/usr/bin/false', OPENCHAMBER_DATA_DIR: data,
      XDG_CONFIG_HOME: path.join(root, 'config'), XDG_DATA_HOME: data,
      XDG_CACHE_HOME: path.join(root, 'cache'), OPENCODE_SKIP_START: 'true',
      OPENCHAMBER_RELAY_HOST: 'off',
      ...(platformMode === 'desktop-default' ? { OPENCHAMBER_RUNTIME: 'desktop' } : { OPENCHAMBER_UNIHUB_MODE: platformMode }),
      OPENCHAMBER_UNIHUB_API_URL: 'http://127.0.0.1:9',
      OPENCHAMBER_UNIHUB_ISSUER: 'http://127.0.0.1:9',
      OPENCHAMBER_UNIHUB_GATEWAY_URL: 'http://127.0.0.1:9/platform/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  try {
    const url = `http://127.0.0.1:${port}/api/knowledge-library/libraries/preview`;
    let response;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Own server exited: ${output.slice(-1500)}`);
      try {
        response = await fetch(url, {
          method: 'OPTIONS',
          headers: {
            Origin: 'openchamber-ui://app', 'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type,idempotency-key',
          },
          signal: AbortSignal.timeout(1000),
        });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    expect(response, output.slice(-1500)).toBeDefined();
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('openchamber-ui://app');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-max-age')).toBe('7200');
    expect(response.headers.get('access-control-allow-headers').toLowerCase().split(',')).toContain('authorization');
    expect(response.headers.get('access-control-expose-headers')).toContain('x-next-cursor');
    expect(response.headers.get('access-control-expose-headers')).toContain('x-openchamber-error');
    expect(response.headers.get('access-control-allow-headers').toLowerCase().split(','))
      .toContain('idempotency-key');
    const denied = await fetch(url, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.invalid', 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'idempotency-key',
      },
    });
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    // The existing fallback has its own max-age but grants no origin access.
    expect(denied.headers.get('access-control-max-age')).not.toBe('7200');
    const unauthenticated = await fetch(url, {
      method: 'POST',
      headers: {
        Origin: 'openchamber-ui://app', 'Content-Type': 'application/json',
        'Idempotency-Key': 'synthetic-no-dispatch',
      },
      body: '{}',
    });
    expect([401, 403, 409]).toContain(unauthenticated.status);
    if (platformMode === 'desktop-default') {
      const origin = new URL(url).origin;
      // The packaged renderer uses its desktop client token. An anonymous caller
      // cannot obtain a desktop device's UniHub identity or open a purchase.
      const store = await fetch(new URL('/api/platform-account/device/store', origin));
      expect(store.status).toBe(401);
      const wrongHost = await request(origin).get('/api/platform-account/session').set('Host', 'invalid.example.test');
      expect(wrongHost.status).toBe(403);
      const poll = await fetch(new URL('/api/platform-account/device/poll', origin), {
        method: 'POST', headers: { Origin: 'https://untrusted.invalid' },
      });
      expect(poll.status).toBe(403);
    }
    if (platformMode === 'off') {
      const origin = new URL(url).origin;
      const settings = new URL('/api/config/settings', origin);
      for (const route of ['/auth/session', '/api/platform-account/session']) {
        const wrongHost = await request(origin).get(route).set('Host', 'unconfigured.example.test').expect(403);
        expect(wrongHost.headers['set-cookie']).toBeUndefined();
        expect(wrongHost.body.error).toBe('platform_host_forbidden');
      }
      const write = (headers = {}) => fetch(settings, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}',
      });
      const anonymous = await write({ Origin: origin });
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get('set-cookie')).toBeNull();

      const bootstrap = await fetch(new URL('/api/platform-account/session', origin));
      expect(await bootstrap.json()).toEqual({ status: 'disabled' });
      const cookie = bootstrap.headers.getSetCookie().find((value) => value.startsWith('oc_platform_runtime_'))?.split(';')[0];
      expect(cookie).toBeDefined();
      for (const headers of [{ Origin: 'null' }, { Origin: 'https://untrusted.invalid' }, { 'Sec-Fetch-Site': 'same-site' }]) {
        const forbidden = await write({ Cookie: cookie, ...headers });
        expect(forbidden.status).toBe(403);
        expect((await forbidden.json()).error).toBe('platform_origin_forbidden');
      }
      expect((await write({ Cookie: cookie, Origin: origin })).status).toBe(200);
    }
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(deadline);
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}, 30_000);
