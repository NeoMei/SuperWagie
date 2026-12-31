import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const onPath of [false, true]) {
  test.skipIf(process.platform === 'win32')('uses the installed CLI once per action with PATH lookup ' + onPath, async () => {
    const home = await mkdtemp(join(tmpdir(), 'guest profile '));
    const bin = join(home, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'agentsbb'), `#!/bin/sh
case "$1" in
  --version) echo agentsbb 1.2.3 ;;
  status) echo "exe: $0"; echo "daemon: stopped" ;;
  daemon) echo "$2" >> "$HOME/actions" ;;
  update) echo "$2" >> "$HOME/actions"; echo "lookup unavailable" >&2; exit 2 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('missing loopback address');
    socket.close();
    await once(socket, 'close');
    const token = randomUUID();
    const service = spawn(process.execPath, [join(import.meta.dir, 'main.ts')], {
      env: {
        HOME: home,
        PATH: onPath ? bin + ':/usr/bin:/bin' : '/usr/bin:/bin',
        OPENCHAMBER_SERVICE_PORT: String(address.port),
        OPENCHAMBER_SERVICE_TOKEN: token,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const request = async (route: string, method = 'GET') => {
      const res = await fetch('http://127.0.0.1:' + address.port + route, { method, headers: { authorization: 'Bearer ' + token } });
      expect(res.ok).toBe(true);
      return res.json();
    };
    try {
      await once(service.stdout, 'data', { signal: AbortSignal.timeout(3000) });
      expect(await request('/status')).toMatchObject({ cli: { agentsbb: { installed: true, version: '1.2.3', path: join(bin, 'agentsbb') } } });
      expect(await request('/daemon/start', 'POST')).toMatchObject({ ok: true });
      await request('/install', 'POST');
      const deadline = Date.now() + 1500;
      let job = await request('/install-state');
      while (job.running && Date.now() < deadline) {
        await Bun.sleep(10);
        job = await request('/install-state');
      }
      expect(job.result).toMatchObject({ ok: true, code: 'already-installed' });
      expect(await request('/update-check')).toMatchObject({ error: 'lookup unavailable' });
      expect(await readFile(join(home, 'actions'), 'utf8')).toBe('start\n--check\n');
    } finally {
      if (service.kill()) await once(service, 'exit');
      await rm(home, { recursive: true, force: true });
    }
  });
}

test('login-url prefers the owner host port over a stale settings.json port', async () => {
  const listen = async (handler: Parameters<typeof createHttpServer>[0]) => {
    const server = createHttpServer(handler);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing loopback address');
    return { server, port: address.port };
  };
  const home = await mkdtemp(join(tmpdir(), 'claw-login-url-'));
  const dataDir = join(home, 'openchamber');
  await mkdir(dataDir, { recursive: true });
  const secretPath = join(home, 'assert-secret');
  await writeFile(secretPath, 'test-assert-secret');
  let staleHits = 0;
  let ownerSignedIn = true;
  const stale = await listen((_req, res) => {
    staleHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'signed-out' }));
  });
  const owner = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ownerSignedIn
      ? { status: 'signed-in', user: { id: 'user-1', email: 'user@example.com', name: 'User' } }
      : { status: 'signed-out' }));
  });
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({
    desktopLocalClientToken: 'test-client-token',
    desktopLocalPort: stale.port,
  }));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback address');
  socket.close();
  await once(socket, 'close');
  const token = randomUUID();
  const service = spawn(process.execPath, [join(import.meta.dir, 'main.ts')], {
    env: {
      ...process.env,
      OPENCHAMBER_DATA_DIR: dataDir,
      AGENTSBB_ASSERT_SECRET_FILE: secretPath,
      OPENCHAMBER_SERVICE_PORT: String(address.port),
      OPENCHAMBER_SERVICE_TOKEN: token,
      OPENCHAMBER_HOST_API_PORT: String(owner.port),
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      NO_PROXY: '*',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await once(service.stdout, 'data', { signal: AbortSignal.timeout(3000) });
    const res = await fetch(`http://127.0.0.1:${address.port}/login-url`, {
      headers: { authorization: 'Bearer ' + token },
    });
    expect(res.ok).toBe(true);
    const body = await res.json() as { ok?: boolean; mode?: string; sub?: string; url?: string };
    expect(body).toMatchObject({ ok: true, mode: 'assertion', sub: 'user-1' });
    const login = new URL(body.url ?? '');
    expect(login.pathname).toBe('/api/auth/benma/assert');
    expect(login.searchParams.get('assertion')).toBeTruthy();
    expect(staleHits).toBe(0);
    // A signed-out owner host must not fall back to another instance's port:
    // that instance could be signed into a different account.
    ownerSignedIn = false;
    const signedOut = await fetch(`http://127.0.0.1:${address.port}/login-url`, {
      headers: { authorization: 'Bearer ' + token },
    });
    expect(await signedOut.json()).toMatchObject({ ok: false, code: 'no-platform-user' });
    expect(staleHits).toBe(0);
  } finally {
    await new Promise<void>((resolve) => stale.server.close(() => resolve()));
    await new Promise<void>((resolve) => owner.server.close(() => resolve()));
    if (service.kill()) await once(service, 'exit');
    await rm(home, { recursive: true, force: true });
  }
});

test('login-url never redirects the embedded panel to UniHub login', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claw-login-required-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback address');
  socket.close();
  await once(socket, 'close');
  const token = randomUUID();
  const service = spawn(process.execPath, [join(import.meta.dir, 'main.ts')], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      OPENCHAMBER_DATA_DIR: join(home, 'openchamber'),
      AGENTSBB_ASSERT_SECRET_FILE: join(home, 'missing-assert-secret'),
      AGENTSBB_SECRET_FILE: join(home, 'missing-app-secret'),
      OPENCHAMBER_SERVICE_PORT: String(address.port),
      OPENCHAMBER_SERVICE_TOKEN: token,
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      NO_PROXY: '*',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await once(service.stdout, 'data', { signal: AbortSignal.timeout(3000) });
    const res = await fetch(`http://127.0.0.1:${address.port}/login-url`, {
      headers: { authorization: 'Bearer ' + token },
    });
    expect(res.ok).toBe(true);
    const body = await res.json() as { ok?: boolean; code?: string; url?: string };
    expect(body).toMatchObject({ ok: false, code: 'login-required' });
    expect(body.url ?? '').not.toContain('unihub');
  } finally {
    if (service.kill()) await once(service, 'exit');
    await rm(home, { recursive: true, force: true });
  }
});
