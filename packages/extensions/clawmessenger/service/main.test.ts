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

test('pairing and browser open use host seamless handoff without assert-secret', async () => {
  const handoffCode = 'handoff_code_abcdefghijklmnopqrstuvwxyz0123456789';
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
  const observed = {
    handoff: 0,
    exchange: 0,
    pairInfoBearer: '',
    pairInfoAssertion: '',
    pairBindBearer: '',
    pairBindBody: '',
    badOrigin: '',
  };
  const mock = await listen(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString('utf8');
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && pathname === '/api/platform-account/session') {
      if (req.headers.authorization !== 'Bearer test-client-token') return json(401, { error: 'bad_token' });
      return json(200, { status: 'signed-in', user: { id: 'user-1', email: 'u@example.com', name: 'User' } });
    }
    if (req.method === 'POST' && pathname === '/api/platform-account/xiashuo/web-handoff') {
      observed.handoff += 1;
      if (req.headers.origin !== `http://127.0.0.1:${port}`) observed.badOrigin = String(req.headers.origin ?? '');
      return json(200, {
        status: 'handoff',
        centralUserId: 'user-1',
        url: `http://127.0.0.1:${port}/#/app/unihub?seamless_handoff=${handoffCode}&returnTo=%2Fapp`,
      });
    }
    if (req.method === 'POST' && pathname === '/api/auth/unihub/seamless/device-handoff/exchange') {
      observed.exchange += 1;
      if (JSON.parse(raw)?.handoffCode !== handoffCode) return json(400, { error: 'bad_code' });
      return json(200, { status: 'issued', access_token: 'xiashuo-bearer-token', user: { id: 'app_unihub_user_1' } });
    }
    if (req.method === 'GET' && pathname === '/api/claw/pairing/code/ABCDEFGH') {
      observed.pairInfoBearer = String(req.headers.authorization ?? '');
      observed.pairInfoAssertion = String(req.headers['x-benma-assertion'] ?? '');
      return json(200, { code: 200, message: 'ok', data: { status: 'claimed' } });
    }
    if (req.method === 'POST' && pathname === '/api/claw/pairing/code/ABCDEFGH/bind') {
      observed.pairBindBearer = String(req.headers.authorization ?? '');
      observed.pairBindBody = raw;
      return json(200, { code: 200, message: 'ok', data: { bound: [{ agent: 'superwagie', node_id: 'node-1' }] } });
    }
    return json(404, { error: 'not_found', path: pathname });
  });
  const port = mock.port;
  const base = `http://127.0.0.1:${port}`;
  const home = await mkdtemp(join(tmpdir(), 'claw-handoff-'));
  const dataDir = join(home, 'openchamber');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({
    desktopLocalClientToken: 'test-client-token',
    desktopLocalPort: port,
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
      HOME: home,
      USERPROFILE: home,
      OPENCHAMBER_DATA_DIR: dataDir,
      AGENTSBB_ASSERT_SECRET: '',
      AGENTSBB_ASSERT_SECRET_FILE: join(home, 'missing-assert-secret'),
      AGENTSBB_SECRET_FILE: join(home, 'missing-app-secret'),
      AGENTSBB_WEB_BASE_URL: base,
      OPENCHAMBER_HOST_API_PORT: String(port),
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
    const serviceBase = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };

    const infoRes = await fetch(`${serviceBase}/pair-info?code=ABCDEFGH&origin=${encodeURIComponent(base)}`, { headers });
    expect(await infoRes.json()).toMatchObject({ ok: true, data: { status: 'claimed' } });

    const bindRes = await fetch(`${serviceBase}/pair-bind`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: 'ABCDEFGH', agents: ['superwagie'], origin: base }),
    });
    expect(await bindRes.json()).toMatchObject({ ok: true, data: { bound: [{ agent: 'superwagie', node_id: 'node-1' }] } });

    const loginRes = await fetch(`${serviceBase}/login-url`, { headers });
    const loginBody = await loginRes.json() as { ok?: boolean; mode?: string; sub?: string; url?: string };
    expect(loginBody).toMatchObject({ ok: true, mode: 'handoff', sub: 'user-1' });
    expect(loginBody.url).toContain(`seamless_handoff=${handoffCode}`);

    expect(observed.badOrigin).toBe('');
    expect(observed.pairInfoBearer).toBe('Bearer xiashuo-bearer-token');
    expect(observed.pairInfoAssertion).toBe('');
    expect(observed.pairBindBearer).toBe('Bearer xiashuo-bearer-token');
    expect(JSON.parse(observed.pairBindBody)).toEqual({ agents: ['superwagie'], force: false });
    // pair-info mints the Bearer once; pair-bind reuses the cached one; login-url asks the host for a fresh handoff URL.
    expect(observed.handoff).toBe(2);
    expect(observed.exchange).toBe(1);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    if (service.kill()) await once(service, 'exit');
    await rm(home, { recursive: true, force: true });
  }
});

test('legacy assertion fallback signs a fresh one-time nonce per pairing request', async () => {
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
  const assertions: string[] = [];
  const mock = await listen(async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && pathname === '/api/platform-account/session') {
      return json(200, { status: 'signed-in', user: { id: 'user-legacy', email: 'l@example.com', name: 'Legacy' } });
    }
    if (req.method === 'GET' && pathname === '/api/claw/pairing/code/ABCDEFGH') {
      assertions.push(String(req.headers['x-benma-assertion'] ?? ''));
      return json(200, { code: 200, message: 'ok', data: { status: 'claimed' } });
    }
    if (req.method === 'POST' && pathname === '/api/claw/pairing/code/ABCDEFGH/bind') {
      assertions.push(String(req.headers['x-benma-assertion'] ?? ''));
      return json(200, { code: 200, message: 'ok', data: { bound: [{ agent: 'superwagie', node_id: 'node-2' }] } });
    }
    // Older host: no seamless handoff route.
    return json(404, { error: 'not_found', path: pathname });
  });
  const port = mock.port;
  const base = `http://127.0.0.1:${port}`;
  const home = await mkdtemp(join(tmpdir(), 'claw-legacy-assert-'));
  const dataDir = join(home, 'openchamber');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({
    desktopLocalClientToken: 'legacy-client-token',
    desktopLocalPort: port,
  }));
  const secretPath = join(home, 'assert-secret');
  await writeFile(secretPath, 'test-assert-secret');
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
      OPENCHAMBER_DATA_DIR: dataDir,
      AGENTSBB_ASSERT_SECRET: '',
      AGENTSBB_ASSERT_SECRET_FILE: secretPath,
      AGENTSBB_WEB_BASE_URL: base,
      OPENCHAMBER_HOST_API_PORT: String(port),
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
    const serviceBase = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const info = await fetch(`${serviceBase}/pair-info?code=ABCDEFGH&origin=${encodeURIComponent(base)}`, { headers });
    expect(await info.json()).toMatchObject({ ok: true, data: { status: 'claimed' } });
    const bind = await fetch(`${serviceBase}/pair-bind`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: 'ABCDEFGH', agents: ['superwagie'], origin: base }),
    });
    expect(await bind.json()).toMatchObject({ ok: true, data: { bound: [{ agent: 'superwagie', node_id: 'node-2' }] } });
    expect(assertions).toHaveLength(2);
    const nonceOf = (assertion: string) => {
      const payload = assertion.split('.')[0] ?? '';
      return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).nonce as string;
    };
    expect(assertions[0]).toContain('.');
    expect(assertions[1]).toContain('.');
    expect(nonceOf(assertions[0])).not.toBe(nonceOf(assertions[1]));
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    if (service.kill()) await once(service, 'exit');
    await rm(home, { recursive: true, force: true });
  }
});

test('login-url prefers host handoff over stale assert-secret and pair auth aborts on user mismatch', async () => {
  const handoffCode = 'handoff_code_preferred_1234567890abcdef12345678';
  let handoffUserId = 'user-1';
  let pairInfoHits = 0;
  const server = createHttpServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && pathname === '/api/platform-account/session') {
      return json(200, { status: 'signed-in', user: { id: 'user-1', email: 'u1@example.com', name: 'User 1' } });
    }
    if (req.method === 'POST' && pathname === '/api/platform-account/xiashuo/web-handoff') {
      return json(200, {
        status: 'handoff',
        centralUserId: handoffUserId,
        url: `http://127.0.0.1:${port}/#/app/unihub?seamless_handoff=${handoffCode}&returnTo=%2Fapp`,
      });
    }
    if (req.method === 'GET' && pathname === '/api/claw/pairing/code/ABCDEFGH') {
      pairInfoHits += 1;
      return json(200, { code: 200, message: 'ok', data: { status: 'claimed' } });
    }
    return json(404, { error: 'not_found', path: pathname });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const serverAddress = server.address();
  if (!serverAddress || typeof serverAddress === 'string') throw new Error('missing loopback address');
  const port = serverAddress.port;
  const base = `http://127.0.0.1:${port}`;
  const home = await mkdtemp(join(tmpdir(), 'claw-handoff-priority-'));
  const dataDir = join(home, 'openchamber');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({
    desktopLocalClientToken: 'test-client-token',
    desktopLocalPort: port,
  }));
  const secretPath = join(home, 'assert-secret');
  await writeFile(secretPath, 'stale-legacy-assert-secret');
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
      OPENCHAMBER_DATA_DIR: dataDir,
      AGENTSBB_ASSERT_SECRET: '',
      AGENTSBB_ASSERT_SECRET_FILE: secretPath,
      AGENTSBB_WEB_BASE_URL: base,
      OPENCHAMBER_HOST_API_PORT: String(port),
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
    const serviceBase = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: 'Bearer ' + token };

    // Even with a legacy assert-secret present, /login-url must prefer host handoff.
    const loginRes = await fetch(`${serviceBase}/login-url`, { headers });
    expect(await loginRes.json()).toMatchObject({ ok: true, mode: 'handoff', sub: 'user-1' });

    // If the host account changed mid-request, abort instead of falling back to the legacy assertion.
    handoffUserId = 'user-2';
    const pairRes = await fetch(`${serviceBase}/pair-info?code=ABCDEFGH&origin=${encodeURIComponent(base)}`, { headers });
    expect(await pairRes.json()).toMatchObject({ ok: false, code: 'platform-user-mismatch' });
    expect(pairInfoHits).toBe(0);

    const mismatchedLogin = await fetch(`${serviceBase}/login-url`, { headers });
    expect(await mismatchedLogin.json()).toMatchObject({ ok: false, code: 'platform-user-mismatch' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (service.kill()) await once(service, 'exit');
    await rm(home, { recursive: true, force: true });
  }
});
