import http from 'node:http';
import { describe, expect, mock, test } from 'bun:test';
import { buildPairingConnectionPayload, encodePairingConnectionPayload } from '@/lib/connectionPayload';
import type { RelayTunnelStatus } from '@/lib/relay/tunnel-client';
import type { DesktopHost, DesktopHostRelay } from './desktopHosts';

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

type TunnelStub = {
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  getStatus: () => RelayTunnelStatus;
  close: () => void;
};

let nextTunnel: (() => TunnelStub) | null = null;
const tunnelModule = await import('@/lib/relay/tunnel-client');
mock.module('@/lib/relay/tunnel-client', () => ({
  ...tunnelModule,
  createRelayTunnelClient: () => {
    if (!nextTunnel) throw new Error('no tunnel stub registered');
    return nextTunnel();
  },
}));

const { desktopHostProbe, desktopHostsGet, desktopHostsSet, desktopHostUpdateServer, importDesktopHostPairing, probeRelayDesktopHost, redactSensitiveUrl, resolveDesktopHostUrl, tryOpenDesktopHost, upsertRedeemedHost, waitForDesktopHostUpdated } = await import('./desktopHosts');

const withDesktopBridge = async <T>(handler: (cmd: string, args: Record<string, unknown>) => unknown | Promise<unknown>, run: () => Promise<T>): Promise<T> => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __OPENCHAMBER_DESKTOP__: {
        invoke: handler,
      },
    },
  });
  try {
    return await run();
  } finally {
    if (previousWindow) {
      Object.defineProperty(globalThis, 'window', previousWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
};

describe('resolveDesktopHostUrl', () => {
  test('keeps regular host URLs unchanged', () => {
    expect(resolveDesktopHostUrl('https://example.com/app?x=1')).toEqual({
      persistedUrl: 'https://example.com/app?x=1',
      redeemUrl: null,
      kind: 'normal-host',
    });
  });

  test('detects tunnel connect links and stores only origin', () => {
    expect(resolveDesktopHostUrl('https://example.trycloudflare.com/connect?t=secret-token')).toEqual({
      persistedUrl: 'https://example.trycloudflare.com',
      redeemUrl: 'https://example.trycloudflare.com/connect?t=secret-token',
      kind: 'tunnel-connect-link',
    });
  });

  test('detects tunnel connect links with trailing slash', () => {
    expect(resolveDesktopHostUrl('https://example.trycloudflare.com/connect/?t=secret-token#section')).toEqual({
      persistedUrl: 'https://example.trycloudflare.com',
      redeemUrl: 'https://example.trycloudflare.com/connect/?t=secret-token',
      kind: 'tunnel-connect-link',
    });
  });

  test('redacts tunnel tokens from labels', () => {
    expect(redactSensitiveUrl('https://example.trycloudflare.com/connect?t=secret-token')).toBe(
      'https://example.trycloudflare.com/connect?t=%5BREDACTED%5D',
    );
  });
});

describe('importDesktopHostPairing', () => {
  test('rejects malformed pairing links before changing hosts', async () => {
    await expect(importDesktopHostPairing('not-a-connect-link', [])).rejects.toThrow('invalid-connect-link');
  });

  const installIdBridge = async (cmd: string) => cmd === 'desktop_install_id_get' ? 'install-1' : null;
  const pairingLinkFor = (url: string, relayServerId?: string) => encodePairingConnectionPayload(buildPairingConnectionPayload({
    pairingId: 'pair-1',
    secret: 'secret-1',
    label: 'Box',
    candidates: [
      { type: 'lan', url },
      ...(relayServerId ? [{ type: 'relay' as const, relayUrl: 'wss://relay.example/ws', serverId: relayServerId, hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } }] : []),
    ],
  }));

  const pairWith = async (saved: Partial<DesktopHost>[], answer: { serverId?: string }, health: { serverId?: string } = answer, linkServerId?: string) => {
    const server = await serveHttp((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(request.url === '/health' ? health : { clientToken: 'issued-token', ...answer }));
    });
    try {
      const url = server.url.toString();
      const hosts = saved.map((host) => ({ id: 'box', label: 'Box', url, apiUrl: url, clientToken: 'refused', ...host }));
      const imported = await withDesktopBridge(installIdBridge, () => importDesktopHostPairing(pairingLinkFor(url, linkServerId), hosts));
      return imported.hosts.map(({ id, clientToken, serverId }) => ({ saved: id === imported.hostId, clientToken, serverId }));
    } finally {
      await server.close();
    }
  };

  test('pairing again renews the machine saved for the same server or without an id', async () => {
    expect(await pairWith([{ serverId: 'box' }], { serverId: 'box' })).toEqual([{ saved: true, clientToken: 'issued-token', serverId: 'box' }]);
    expect(await pairWith([{ serverId: 'box' }], {}, { serverId: 'box' })).toEqual([{ saved: true, clientToken: 'issued-token', serverId: 'box' }]);
    expect(await pairWith([{}], { serverId: 'box' })).toEqual([{ saved: true, clientToken: 'issued-token', serverId: undefined }]);
  });

  test('another server at the address of a saved machine is added beside it', async () => {
    const added = [{ saved: true, clientToken: 'issued-token', serverId: undefined }, { saved: false, clientToken: 'refused', serverId: 'old' }];
    expect(await pairWith([{ serverId: 'old' }], { serverId: 'new' })).toEqual(added);
    expect(await pairWith([{ serverId: 'old' }], {})).toEqual(added);
    expect(await pairWith([{ serverId: 'old' }, { id: 'unnamed' }], {})).toEqual([...added, { saved: false, clientToken: 'refused', serverId: undefined }]);
  });

  test('pairing again finds a machine saved under a path with a slash at the end', async () => {
    const saved: DesktopHost = { id: 'box', label: 'Box', url: 'http://box.test/chamber/', clientToken: 'refused' };
    const pairAt = (directUrl: string) => upsertRedeemedHost([saved], { directUrl, token: 'issued-token' });
    expect((await pairAt('http://box.test/chamber')).hosts).toMatchObject([{ id: 'box', clientToken: 'issued-token' }]);
    expect((await pairAt('http://box.test/other')).hosts).toHaveLength(2);
  });

  test('the token is saved for the server that issued it, whoever answers at the address afterwards', async () => {
    const saved = [{ id: 'next', serverId: 'next' }, { serverId: 'issuer' }];
    expect(await pairWith(saved, { serverId: 'issuer' }, { serverId: 'next' })).toEqual([
      { saved: false, clientToken: 'refused', serverId: 'next' }, { saved: true, clientToken: 'issued-token', serverId: 'issuer' },
    ]);
    await expect(pairWith(saved, { serverId: 'issuer' }, { serverId: 'next' }, 'b'.repeat(43))).rejects.toThrow();
  });

  test('does not open the selected computer with a token another server issued', async () => {
    let issuer = 'other';
    const server = await serveHttp((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(request.url === '/health' ? { serverId: 'studio' } : { token: 'open-token', serverId: issuer }));
    });
    try {
      const choice = { id: 'node', serverId: 'studio', name: 'Studio', addresses: [server.url.toString()] };
      await withDesktopBridge(installIdBridge, async () => {
        expect(await tryOpenDesktopHost(choice, () => true)).toBeUndefined();
        issuer = 'studio';
        expect((await tryOpenDesktopHost(choice, () => true))?.clientToken).toBe('open-token');
      });
    } finally {
      await server.close();
    }
  });
});

describe('desktop host runtime headers', () => {
  test('parses persisted request headers from desktop config', async () => {
    await withDesktopBridge(async (cmd) => {
      expect(cmd).toBe('desktop_hosts_get');
      return {
        hosts: [{
          id: 'remote-1',
          label: 'Remote',
          url: 'https://remote.example',
          requestHeaders: {
            ' CF-Access-Client-Id ': ' client-id ',
            Authorization: 'Bearer should-not-be-read',
            'Bad:Name': 'bad',
          },
        }],
        defaultHostId: 'remote-1',
        initialHostChoiceCompleted: true,
      };
    }, async () => {
      const config = await desktopHostsGet();
      expect(config.hosts[0]?.requestHeaders).toEqual({
        'CF-Access-Client-Id': 'client-id',
      });
    });
  });

  test('passes request headers through host save and probe IPC calls', async () => {
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    await withDesktopBridge(async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'desktop_host_probe') return { status: 'ok', latencyMs: 7 };
      return null;
    }, async () => {
      const requestHeaders = { 'CF-Access-Client-Id': 'client-id' };
      await desktopHostsSet({
        hosts: [{ id: 'remote-1', label: 'Remote', url: 'https://remote.example', requestHeaders }],
        defaultHostId: 'remote-1',
      });
      const probe = await desktopHostProbe('https://remote.example', { requestHeaders });
      expect(probe).toEqual({ status: 'ok', latencyMs: 7 });
    });

    expect(calls[0]).toEqual({
      cmd: 'desktop_hosts_set',
      args: {
        input: {
          hosts: [{ id: 'remote-1', label: 'Remote', url: 'https://remote.example', requestHeaders: { 'CF-Access-Client-Id': 'client-id' } }],
          defaultHostId: 'remote-1',
          initialHostChoiceCompleted: undefined,
        },
      },
    });
    expect(calls[1]).toEqual({
      cmd: 'desktop_host_probe',
      args: {
        url: 'https://remote.example',
        requestHeaders: { 'CF-Access-Client-Id': 'client-id' },
      },
    });
  });
});

describe('desktop SSH forwarding metadata', () => {
  test('reads the active SSH forward without treating ordinary hosts as forwarded', async () => {
    await withDesktopBridge(async () => ({
      hosts: [
        { id: 'ssh-1', label: 'SSH', url: 'http://127.0.0.1:54000', sshForwarded: true },
        { id: 'local-2', label: 'Local server', url: 'http://127.0.0.1:54001' },
      ],
      defaultHostId: 'ssh-1',
    }), async () => {
      const { hosts } = await desktopHostsGet();
      expect(hosts[0]?.sshForwarded).toBe(true);
      expect(hosts[1]?.sshForwarded).toBeUndefined();
    });
  });
});

describe('remote host update', () => {
  test('asks the shell to update a saved host by id only', async () => {
    const calls: Array<{ cmd: string; args: unknown }> = [];
    const result = await withDesktopBridge(async (cmd, args) => {
      calls.push({ cmd, args });
      return { status: 'failed', error: 'Run openchamber update on the server.' };
    }, () => desktopHostUpdateServer('remote-1'));

    expect(calls).toEqual([{ cmd: 'desktop_host_update_server', args: { hostId: 'remote-1' } }]);
    expect(result).toEqual({ status: 'failed', error: 'Run openchamber update on the server.' });
  });

  test('reads an unexpected or failed shell answer as a failure without a reason', async () => {
    expect(await withDesktopBridge(async () => ({ status: 'done' }), () => desktopHostUpdateServer('remote-1')))
      .toEqual({ status: 'failed', error: null });
    expect(await withDesktopBridge(async () => { throw new Error('ipc'); }, () => desktopHostUpdateServer('remote-1')))
      .toEqual({ status: 'failed', error: null });
  });

  const host = { id: 'remote-1', label: 'Remote', url: 'https://remote.example', clientToken: 'token' };
  const readHosts = async () => ({ hosts: [host], defaultHostId: 'remote-1', initialHostChoiceCompleted: true });

  test('waits through the old version and the restart until the host answers compatible', async () => {
    const answers = ['incompatible', 'unreachable', 'ok'] as const;
    const probed: Array<{ url: string; clientToken?: string | null }> = [];
    const outcome = await waitForDesktopHostUpdated('remote-1', {
      intervalMs: 0,
      readHosts,
      probe: async (url, options) => {
        probed.push({ url, clientToken: options?.clientToken });
        return { status: answers[probed.length - 1] ?? 'ok', latencyMs: 1 };
      },
    });

    expect(outcome).toBe('updated');
    expect(probed).toHaveLength(3);
    expect(probed[0]).toEqual({ url: 'https://remote.example', clientToken: 'token' });
  });

  test('gives up when the host never comes back compatible', async () => {
    const outcome = await waitForDesktopHostUpdated('remote-1', {
      maxWaitMs: 20,
      intervalMs: 5,
      readHosts,
      probe: async () => ({ status: 'incompatible', latencyMs: 1 }),
    });
    expect(outcome).toBe('timeout');
  });
});

describe('probeRelayDesktopHost', () => {
  const relay: DesktopHostRelay = {
    relayUrl: 'wss://relay.example',
    serverId: 'server-a',
    hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
  };

  const withTimerWindow = async <T>(run: () => Promise<T>): Promise<T> => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { setTimeout: setTimeout.bind(globalThis), clearTimeout: clearTimeout.bind(globalThis) },
    });
    try {
      return await run();
    } finally {
      if (previousWindow) {
        Object.defineProperty(globalThis, 'window', previousWindow);
      } else {
        Reflect.deleteProperty(globalThis, 'window');
      }
    }
  };

  const stubTunnel = (
    responses: Array<Response | Error>,
    status: RelayTunnelStatus = { state: 'reconnecting' },
  ) => {
    const calls: string[] = [];
    let closed = false;
    nextTunnel = () => ({
      fetch: async (path) => {
        calls.push(path);
        const next = responses.shift();
        if (!next) throw new Error('relay tunnel reset');
        if (next instanceof Error) throw next;
        return next;
      },
      getStatus: () => status,
      close: () => { closed = true; },
    });
    return { calls, isClosed: () => closed };
  };

  test('a cold first attempt is retried instead of reported unreachable', async () => {
    // The tunnel rejects waiters on its first failed connect and then
    // reconnects; the probe must span that, not read it as an unreachable host.
    const tunnel = stubTunnel([
      new Error('relay tunnel reset: connection failed'),
      new Response('{}', { status: 200 }),
      new Response('{}', { status: 200 }),
    ]);

    const result = await withTimerWindow(() => probeRelayDesktopHost(relay, { clientToken: 'token' }));

    expect(result.status).toBe('ok');
    expect(tunnel.calls).toEqual(['/health', '/health', '/auth/session']);
    expect(tunnel.isClosed()).toBe(true);
  });

  test('a terminal tunnel state ends the probe without retrying', async () => {
    // Auth failed / duplicate client / limit reached will not resolve by waiting.
    const tunnel = stubTunnel(
      [new Error('relay connection replaced by another client')],
      { state: 'error', terminal: true, closeCode: 4002 },
    );

    const result = await withTimerWindow(() => probeRelayDesktopHost(relay, { clientToken: 'token' }));

    expect(result.status).toBe('unreachable');
    expect(tunnel.calls).toEqual(['/health']);
  });

  test('a relay refusal over its limits is reported as relay-limit', async () => {
    const tunnel = stubTunnel(
      [new Error('relay connection limit reached')],
      { state: 'error', lastError: 'relay connection limit reached', terminal: true, closeCode: 4029 },
    );

    const result = await withTimerWindow(() => probeRelayDesktopHost(relay, { clientToken: 'token' }));

    expect(result).toEqual({ status: 'relay-limit', latencyMs: 0 });
    expect(tunnel.calls).toEqual(['/health']);
    expect(tunnel.isClosed()).toBe(true);
  });

  test('a rejected client token is reported as auth, not unreachable', async () => {
    const tunnel = stubTunnel([
      new Response('{}', { status: 200 }),
      new Response('{}', { status: 401 }),
    ]);

    const result = await withTimerWindow(() => probeRelayDesktopHost(relay, { clientToken: 'stale' }));

    expect(result.status).toBe('auth');
    expect(tunnel.calls).toEqual(['/health', '/auth/session']);
  });
});
