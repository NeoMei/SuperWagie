import { describe, expect, test } from 'bun:test';
import http from 'node:http';

import { serviceHostCallSchema, type ServiceHostCall } from './service-host-schemas.ts';
import { SERVICE_HOST_PATH, ServiceHostError, createServiceHost, isOpenChamberLocale } from './service-host.ts';

describe('isOpenChamberLocale', () => {
  test('takes language tags and refuses anything that could not be one', () => {
    for (const valid of ['en', 'es', 'pt-BR', 'zh-CN', 'zh-TW', 'uk']) expect(isOpenChamberLocale(valid), valid).toBe(true);
    for (const invalid of ['', ' en', 'en\r\nX-Injected: 1', '123', 'a', 'en_US', 'en-a', 'en-12', 'x-private', 'a'.repeat(40), 42, null, undefined]) {
      expect(isOpenChamberLocale(invalid), String(invalid)).toBe(false);
    }
  });
});

describe('createServiceHost', () => {
  test('asks the host for locale, settings, panel events, and configuration status', async () => {
    const received: Array<ServiceHostCall | 'invalid'> = [];
    const server = http.createServer(async (req, res) => {
      if (req.url !== SERVICE_HOST_PATH || req.headers.authorization !== 'Bearer tok-1') {
        res.writeHead(401).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const parsed = serviceHostCallSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      received.push(parsed.success ? parsed.data : 'invalid');
      if (!parsed.success) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Invalid call' } }));
        return;
      }
      const results = {
        'locale.read': { locale: 'zh-CN' },
        'settings.read': { settings: { region: 'cn' } },
        'panels.emit': { delivered: true },
        'status.set': { saved: true },
        'notifications.send': { delivered: true },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result: results[parsed.data.method] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || String(address) === address) throw new Error('Expected a TCP address');

    try {
      const host = createServiceHost({
        env: { OPENCHAMBER_HOST_CALLBACK_URL: `http://127.0.0.1:${address.port}`, OPENCHAMBER_SERVICE_TOKEN: 'tok-1' },
      });
      expect(await host.readLocale?.()).toBe('zh-CN');
      expect(await host.readSettings()).toEqual({ region: 'cn' });
      expect(await host.emit('sync', { count: 2 })).toEqual({ delivered: true });
      expect(await host.needsConfiguration('Connect a workspace')).toEqual({ saved: true });
      expect(await host.notify({ title: 'Reset in 24h', body: '12% left', tag: 'codex-reset' })).toEqual({ delivered: true });
      expect(received).toEqual([
        { method: 'locale.read', input: {} },
        { method: 'settings.read', input: {} },
        { method: 'panels.emit', input: { topic: 'sync', data: { count: 2 } } },
        { method: 'status.set', input: { needsConfiguration: 'Connect a workspace' } },
        { method: 'notifications.send', input: { title: 'Reset in 24h', body: '12% left', tag: 'codex-reset' } },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('fails with ServiceHostError when host callback env is missing or host refuses', async () => {
    const unconfigured = createServiceHost({ env: {} });
    await expect(unconfigured.readLocale?.()).rejects.toMatchObject({
      name: 'ServiceHostError',
      code: 'HOST_UNAVAILABLE',
      status: 0,
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        error: { code: 'DISABLED', message: 'Extension paused.' },
      }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || String(address) === address) throw new Error('Expected a TCP address');

    try {
      const host = createServiceHost({
        env: { OPENCHAMBER_HOST_CALLBACK_URL: `http://127.0.0.1:${address.port}`, OPENCHAMBER_SERVICE_TOKEN: 'tok-1' },
      });
      const caught = await host.readSettings().catch((error) => error);
      expect(caught).toBeInstanceOf(ServiceHostError);
      expect(caught).toMatchObject({ code: 'DISABLED', status: 403, message: 'Extension paused.' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
