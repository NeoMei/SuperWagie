import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listInstalledGuests } from './catalog.js';
import { extensionsPersistPath } from './persist.js';
import { registerGuestRoutes } from './routes.js';
import { createGuestNotificationEmitter } from '../notifications/guest-notify.js';

const roots = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const createFixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-notify-routes-'));
  roots.push(root);
  const packageRoot = path.join(root, 'package');
  await fs.mkdir(packageRoot);
  await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
    name: 'notify-test',
    version: '1.0.0',
    openchamber: {
      apiVersion: 1,
      contributes: {
        panel: { id: 'notify-test', name: 'Notify Test', icon: 'apps', entry: 'index.html' },
        capabilities: ['notify'],
      },
    },
  }));
  await fs.writeFile(path.join(packageRoot, 'index.html'), '<script src="main.js"></script>');
  await fs.writeFile(path.join(packageRoot, 'main.js'), 'void 0;');

  const emitDesktopNotification = vi.fn(() => true);
  const broadcastUiNotification = vi.fn();
  const pushPluginNotification = vi.fn(async () => {});
  const guestNotifier = createGuestNotificationEmitter({
    listGuests: () => listInstalledGuests({ persistPath: extensionsPersistPath(root) }),
    readSettingsFromDiskMigrated: async () => ({ nativeNotificationsEnabled: true, notificationMode: 'hidden-only' }),
    emitDesktopNotification,
    broadcastUiNotification,
    pushPluginNotification,
  });

  const app = express();
  registerGuestRoutes(app, {
    openchamberDataDir: root,
    resolveGitBinaryForSpawn: () => 'git',
    guestNotifier,
  });
  await request(app).post('/api/guests').send({ path: packageRoot }).expect(201);
  const row = async () => {
    const res = await request(app).get('/api/guests').expect(200);
    return res.body.guests.find((guest) => guest.id === 'notify-test');
  };
  return { app, row, emitDesktopNotification, broadcastUiNotification, pushPluginNotification };
};

describe('extension notification routes', () => {
  it('starts muted after approval, persists preference toggles, and dispatches via POST /notify', async () => {
    const { app, row, emitDesktopNotification, broadcastUiNotification, pushPluginNotification } = await createFixture();
    const extension = '/api/guests/notify-test';
    const setNotify = (enabled) => request(app).put(`${extension}/notify-enabled`).send({ enabled });

    await setNotify(true).expect(403);
    await request(app).put(`${extension}/capabilities`).send({ granted: ['notify'] }).expect(200);
    expect((await row()).notifyEnabled).toBeUndefined();

    const muted = await request(app).post(`${extension}/notify`).send({ title: 'Reset soon' }).expect(200);
    expect(muted.body).toEqual({ ok: true, result: { delivered: false, reason: 'extension-disabled' } });
    expect(emitDesktopNotification).not.toHaveBeenCalled();

    await setNotify(true).expect(200);
    expect((await row()).notifyEnabled).toBe(true);

    const sent = await request(app).post(`${extension}/notify`).send({ title: 'Reset in 24h', body: '12% left', tag: 'reset' }).expect(200);
    expect(sent.body).toEqual({ ok: true, result: { delivered: true } });
    expect(emitDesktopNotification).toHaveBeenCalledTimes(1);
    expect(broadcastUiNotification).toHaveBeenCalledTimes(1);
    expect(pushPluginNotification).toHaveBeenCalledTimes(1);

    await request(app).post(`${extension}/notify`).send({ title: '   ' }).expect(400);

    await setNotify(false).expect(200);
    expect((await row()).notifyEnabled).toBeUndefined();
  });
});
