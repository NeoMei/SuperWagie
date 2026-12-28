import http from 'node:http';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { DesktopHost } from './desktopHosts';
import { editSavedDesktopHost, probeSavedDesktopHost } from './savedHostProbe';

const serveHttp = async (handler: http.RequestListener) => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || !(address instanceof Object)) throw new Error('expected bound port');
  return {
    url: new URL(`http://127.0.0.1:${address.port}/`),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const probes: string[] = [];
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const invoke = async (command: string, { clientToken }: { clientToken?: string }) => {
  probes.push(`${command} ${clientToken}`);
  return { status: 'ok', latencyMs: 1 };
};

beforeAll(() => void Object.defineProperty(globalThis, 'window', { configurable: true, value: { __OPENCHAMBER_DESKTOP__: { invoke } } }));
afterAll(() => {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

const RELAY = { relayUrl: 'wss://relay.test/ws', serverId: 'relayed', hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } };
const statusOf = async (saved: Partial<DesktopHost>, answer: { serverId?: string }, status = 200) => {
  const asked: string[] = [];
  const server = await serveHttp((request, response) => {
    asked.push(`${request.url} ${request.headers.authorization ?? ''}${request.headers['x-door'] ?? ''}`.trim());
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(answer));
  });
  try {
    const url = `${server.url}?x=1`;
    const host: DesktopHost = { id: 'box', label: 'Box', url, clientToken: 'token', requestHeaders: { 'X-Door': 'door' }, ...saved };
    return { status: (await probeSavedDesktopHost(host, url)).status, asked };
  } finally {
    await server.close();
  }
};

afterEach(() => void probes.splice(0));

test('a machine whose address answers as another server needs a sign-in and gets no token or headers', async () => {
  expect(await statusOf({ serverId: 'box' }, { serverId: 'other' })).toEqual({ status: 'auth', asked: ['/health'] });
  expect(probes).toEqual([]);
});

test('its own server, one that names none and one behind a proxy are probed as before', async () => {
  for (const [answer, status] of [[{ serverId: 'box' }, 200], [{}, 200], [{ serverId: 'other' }, 403]] as const) {
    expect((await statusOf({ serverId: 'box' }, answer, status)).status).toBe('ok');
  }
  expect(probes).toEqual(Array(3).fill('desktop_host_probe token'));
});

test('a machine without a saved id, with a relay, or with nothing to send asks nothing more than before', async () => {
  expect((await statusOf({}, { serverId: 'other' })).asked).toEqual([]);
  expect((await statusOf({ serverId: 'box', relay: RELAY }, { serverId: 'other' })).asked).toEqual([]);
  expect((await statusOf({ serverId: 'box', clientToken: undefined, requestHeaders: undefined }, { serverId: 'other' })).asked).toEqual([]);
  expect(probes).toEqual(['desktop_host_probe token', 'desktop_host_probe token', 'desktop_host_probe undefined']);
});

test('editing a machine token updates serverId when a new server answers at the address', async () => {
  const server = await serveHttp((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url === '/health' ? { serverId: 'new-server' } : {}));
  });
  try {
    const url = server.url.toString();
    const saved: DesktopHost = { id: 'box', label: 'Box', url, clientToken: 'saved-token', serverId: 'old-server' };
    const updated = await editSavedDesktopHost(saved, { label: 'Box', url, clientToken: 'new-token', requestHeaders: undefined });
    expect(updated.serverId).toBe('new-server');
    const unchanged = await editSavedDesktopHost(saved, { label: 'Box', url, clientToken: 'saved-token', requestHeaders: undefined });
    expect(unchanged.serverId).toBe('old-server');
  } finally {
    await server.close();
  }
});
