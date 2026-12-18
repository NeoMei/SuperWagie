import { describe, expect, it } from 'vitest';
import { createDeviceMonitor } from './device-monitor.js';

const appId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
const origin = new URL('https://unihub.quukk.com');
const input = {
  consent: true, platform: 'android', version: '2.7.194', event: 'workspace_opened',
  installationId: '6e701bce-642f-4653-a0cb-c27f68f12d62',
};
const owner = { grant: { accessToken: 'private-session' } };
const signal = new AbortController().signal;

function fixture(issuedFor = appId) {
  const calls = [];
  const env = {};
  const fetchImpl = async (url, init) => {
    const path = url.pathname;
    calls.push({ path, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : undefined });
    if (path.endsWith('/token')) {
      return Response.json({ appId: issuedFor, token: 'report-only', expiresAt: new Date(Date.now() + 120000).toISOString() });
    }
    return new Response(null, { status: 204 });
  };
  return { env, calls, monitor: createDeviceMonitor({ env, appId, origin, now: Date.now, fetchImpl }) };
}

describe('SuperWagie monitoring', () => {
  it('uses separate credentials and a cached lease, with no content or login token in events', async () => {
    const { calls, monitor } = fixture();
    await monitor(owner, input, () => true, signal);
    await monitor(owner, { ...input, event: 'app_error' }, () => true, signal);
    expect(calls.filter(c => c.path.endsWith('/token')).map(c => c.auth)).toEqual(['Bearer private-session']);
    const reports = calls.filter(c => c.path.endsWith('/report'));
    expect(reports.map(c => c.body.fault)).toEqual([null, 'CLIENT_ERROR']);
    expect(reports.every(c => c.auth === 'Bearer report-only')).toBe(true);
    const event = calls.find(c => c.path.endsWith('/events'));
    expect(event.auth).toBeUndefined();
    expect(event.body.appId).toBe(appId);
    expect(event.body.events.map(item => item.name)).toEqual(['workspace_opened', 'app_started']);
    expect(Object.keys(event.body.events[0]).sort()).toEqual(['at', 'id', 'name']);
    expect(JSON.stringify(event.body)).not.toContain('private-session');
  });
  it('batches feature timestamps without clearing the last device fault or sending the lease', async () => {
    const { calls, monitor } = fixture();
    await monitor(owner, { ...input, event: 'app_error' }, () => true, signal);
    const { event, ...identity } = input;
    const at = Date.now() - 35000;
    const events = ['session_created', 'message_sent', 'model_switched'].map(name => ({ name, at }));
    expect(await monitor(owner, { ...identity, events }, () => true, signal)).toBe(true);
    expect(calls.filter(c => c.path.endsWith('/report')).map(c => c.body.fault)).toEqual(['CLIENT_ERROR']);
    const batch = calls.filter(c => c.path.endsWith('/events'));
    expect(batch).toHaveLength(2);
    expect(batch[0].body.events[0].name).not.toBe(event);
    expect(batch[1].auth).toBeUndefined();
    expect(batch[1].body.events).toEqual(events.map(item => ({ ...item, id: expect.any(String) })));
    expect(new Set(batch[1].body.events.map(item => item.id)).size).toBe(3);
  });
  it('keeps hosted app use separate from website visits and limits foreground seconds', async () => {
    const { calls, monitor } = fixture();
    const { consent, installationId, version } = input;
    const item = { name: 'app_foreground', at: Date.now(), seconds: 67 };
    const batch = { consent, installationId, version, platform: 'web', events: [item] };
    for (const invalid of [{ seconds: 0 }, { seconds: 86401 }, { seconds: 1.5 }, { name: 'model_switched' }]) {
      await expect(monitor(owner, { ...batch, events: [{ ...item, ...invalid }] }, () => true, signal))
        .rejects.toMatchObject({ status: 400 });
    }
    await monitor(owner, batch, () => true, signal);
    await monitor(owner, { ...input, event: 'app_resumed' }, () => true, signal);
    const [usage, resume] = calls.filter(c => c.path.endsWith('/events'));
    expect(usage.body.platform).toBe('webapp');
    expect(usage.body.events).toEqual([{ ...item, id: expect.any(String) }]);
    expect(resume.body.events.map(e => e.name)).toEqual(['app_resumed']);
  });
  it('rejects mixed or oversized batches, arbitrary fields and requests outside an active device scope', async () => {
    const { calls, monitor, env } = fixture();
    const { event, ...identity } = input;
    const item = { name: 'message_sent', at: Date.now() };
    const valid = { ...identity, events: [item] };
    for (const invalid of [
      { event }, { consent: false }, { events: [] }, { events: Array(21).fill(item) },
      { events: [{ ...item, prompt: 'private' }] }, { events: [item, { ...item, name: 'app_error' }] },
    ]) {
      await expect(monitor(owner, { ...valid, ...invalid }, () => true, signal)).rejects.toMatchObject({ status: 400 });
    }
    expect(await monitor(owner, valid, () => false, signal)).toBe(false);
    expect(await monitor(owner, valid, () => true, AbortSignal.abort())).toBe(false);
    env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    await expect(monitor(owner, valid, () => true, signal)).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(0);
  });
  it('rejects another application and never forwards a lease issued to that application', async () => {
    const otherId = '12345678-1234-4567-89ab-123456789abc';
    const { calls, monitor } = fixture(otherId);
    const other = createDeviceMonitor({ env: {}, appId: otherId, origin, now: Date.now, fetchImpl: () => { throw new Error('Unexpected network access'); } });
    await expect(other(owner, input, () => true, signal)).rejects.toMatchObject({ status: 403 });
    await monitor(owner, input, () => true, signal);
    expect(calls.filter(c => c.path.endsWith('/report'))).toHaveLength(0);
    expect(calls.find(c => c.path.endsWith('/events')).body.appId).toBe(appId);
  });
  it('refuses arbitrary content, missing consent, enterprise mode, revoked and aborted sessions', async () => {
    const { calls, env, monitor } = fixture();
    for (const invalid of [{ consent: false }, { event: 'user_input' }, { url: 'private' }, { platform: 'server' }]) {
      await expect(monitor(owner, { ...input, ...invalid }, () => true, signal)).rejects.toMatchObject({ status: 400 });
    }
    expect(await monitor(owner, input, () => false, signal)).toBe(false);
    expect(await monitor(owner, input, () => true, AbortSignal.abort())).toBe(false);
    env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    await expect(monitor(owner, input, () => true, signal)).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(0);
  });
});
