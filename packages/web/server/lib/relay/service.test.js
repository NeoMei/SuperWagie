import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import { WebSocketServer } from 'ws';

import { createRelayService } from './service.js';

const startRelayFixture = async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const connections = [];
  server.on('connection', (socket, request) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const connection = { path: url.pathname, role: url.searchParams.get('role') };
    connections.push(connection);
    if (connection.path === '/ws' && connection.role === 'host-control') {
      socket.send(JSON.stringify({ type: 'sync', connectionIds: [] }));
    } else {
      socket.terminate();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return {
    url: `ws://127.0.0.1:${server.address().port}/ws`,
    connections,
    stop: () => new Promise((resolve, reject) => {
      for (const socket of server.clients) socket.terminate();
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
};

let storedRelay;
let pinnedRelay;

beforeEach(async () => {
  storedRelay = await startRelayFixture();
  try {
    pinnedRelay = await startRelayFixture();
  } catch (error) {
    await storedRelay.stop();
    storedRelay = null;
    throw error;
  }
});

afterEach(async () => {
  try {
    for (const relay of [storedRelay, pinnedRelay]) {
      for (const connection of relay?.connections ?? []) {
        expect(connection).toEqual({ path: '/ws', role: 'host-control' });
      }
    }
  } finally {
    await Promise.all([storedRelay?.stop(), pinnedRelay?.stop()]);
    storedRelay = null;
    pinnedRelay = null;
  }
});

const makeService = (options = {}) => {
  // In-memory key store with a pre-seeded signing key so the service never
  // regenerates the serverId during the test.
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keySlots = {
    signing: {
      privateJwk: privateKey.export({ format: 'jwk' }),
      publicJwk: publicKey.export({ format: 'jwk' }),
    },
  };
  let keyGeneration = 0;
  const relayKeyStore = {
    getOrCreate: async (slot, generate) => (keySlots[slot] ??= await generate()),
    reset: async () => {
      delete keySlots.signing;
      delete keySlots.encryption;
      keyGeneration += 1;
    },
    generation: () => keyGeneration,
  };
  let settings = {
    privateRelay: { enabled: true, relayUrl: storedRelay.url },
    ...options.settings,
  };
  const hostLock = {
    tryClaim: vi.fn(() => true),
    forceClaim: vi.fn(() => true),
    otherLiveClaimant: vi.fn(() => null),
    release: vi.fn(),
  };
  const service = createRelayService({
    crypto,
    readSettingsFromDiskMigrated: async () => settings,
    writeSettingsToDisk: async (next) => { settings = next; },
    relayKeyStore,
    getLocalPort: () => 0,
    hasRelayDemand: options.hasRelayDemand ?? (async () => true),
    hostLock,
    allowPassiveHost: options.allowPassiveHost,
    logger: { warn: () => {} },
  });
  return { service, hostLock, getSettings: () => settings };
};

describe('relay service identity reset', () => {
  it('gives this copy a new server id', async () => {
    const { service } = makeService();
    try {
      const before = await service.getServerId();
      await service.resetIdentity();
      const after = await service.getServerId();
      expect(after).not.toBe(before);
      expect((await service.getStatus()).serverId).toBe(after);
    } finally {
      service.stop();
    }
  });
});

describe('relay service passive hosting', () => {
  it('rejects a different relay before writing settings or claiming the host', async () => {
    const { service, hostLock, getSettings } = makeService();
    const before = getSettings();
    const app = express();
    const server = app.listen(0, '127.0.0.1');
    service.registerRoutes(app, server);
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const enable = () => fetch(`http://127.0.0.1:${server.address().port}/api/openchamber/relay/enable`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ relayUrl: storedRelay.url }),
      });
      vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
      vi.stubEnv('OPENCHAMBER_RELAY_URL', pinnedRelay.url);
      const denied = await enable();
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: 'enterprise_mode' });
      expect(getSettings()).toBe(before);
      expect(hostLock.forceClaim).not.toHaveBeenCalled();
      vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '0');
      vi.stubEnv('OPENCHAMBER_RELAY_URL', '');
      expect((await enable()).status).toBe(200);
      expect(getSettings().privateRelay.relayUrl).toBe(storedRelay.url);
    } finally {
      vi.unstubAllEnvs();
      service.stop();
      server.close();
    }
  });

  it('never claims or starts the host passively when passive hosting is disabled', async () => {
    const { service, hostLock } = makeService({ allowPassiveHost: false });
    try {
      await service.startIfEnabled();
      let status = await service.getStatus();
      expect(status.state).toBe('standby');
      expect(hostLock.tryClaim).not.toHaveBeenCalled();
      expect(hostLock.forceClaim).not.toHaveBeenCalled();

      await service.reconcile();
      status = await service.getStatus();
      expect(status.state).toBe('standby');
      expect(status.lastError).toContain('passive relay hosting is disabled');
      expect(hostLock.tryClaim).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it('in enterprise mode runs only on a relay pinned by OPENCHAMBER_RELAY_URL', async () => {
    process.env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    delete process.env.OPENCHAMBER_RELAY_URL;
    const blocked = makeService();
    try {
      await blocked.service.startIfEnabled();
      await blocked.service.reconcile();
      const status = await blocked.service.getStatus();
      expect(status).toMatchObject({ state: 'disabled', blockedByEnterprise: true });
      expect(blocked.hostLock.tryClaim).not.toHaveBeenCalled();
      expect(await blocked.service.getPairingCandidate()).toBeNull();
      await expect(blocked.service.ensureEnabledForPairing()).rejects.toMatchObject({ statusCode: 403 });
      expect(blocked.hostLock.forceClaim).not.toHaveBeenCalled();

      process.env.OPENCHAMBER_RELAY_URL = pinnedRelay.url;
      const own = makeService();
      try {
        const candidate = await own.service.ensureEnabledForPairing();
        expect(candidate).toMatchObject({ type: 'relay', relayUrl: pinnedRelay.url });
        expect((await own.service.getStatus()).blockedByEnterprise).toBe(false);
        await expect.poll(() => pinnedRelay.connections, { timeout: 2000 }).toEqual([{ path: '/ws', role: 'host-control' }]);
        expect(storedRelay.connections).toEqual([]);
      } finally {
        own.service.stop();
      }
    } finally {
      blocked.service.stop();
      delete process.env.OPENCHAMBER_ENTERPRISE_MODE;
      delete process.env.OPENCHAMBER_RELAY_URL;
    }
  });

  it('force-claims for an explicit pairing even when passive hosting is disabled', async () => {
    const { service, hostLock } = makeService({ allowPassiveHost: false });
    try {
      const candidate = await service.ensureEnabledForPairing();
      expect(candidate?.type).toBe('relay');
      expect(hostLock.forceClaim).toHaveBeenCalled();
      expect(candidate.relayUrl).toBe(storedRelay.url);
      await expect.poll(() => storedRelay.connections, { timeout: 2000 }).toEqual([{ path: '/ws', role: 'host-control' }]);
      expect(pinnedRelay.connections).toEqual([]);
    } finally {
      service.stop();
    }
  });
});
