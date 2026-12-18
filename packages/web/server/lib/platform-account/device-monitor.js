import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { PlatformAccountError } from './runtime.js';

const application = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
// Public, write-only key shared with the product site. No read or device permission.
const publicKey = 'uaw_g_t9EWZQqSsdGvv3wFsGa_7AJ-I-txSdrv5rPjuXlYQ';
const identity = z.strictObject({
  consent: z.literal(true),
  installationId: z.uuidv4(),
  version: z.string().regex(/^\d{1,5}(?:\.\d{1,5}){1,3}(?:[-+][a-zA-Z0-9.-]{1,16})?$/),
  platform: z.enum(['macos', 'windows', 'linux', 'ios', 'android', 'web']),
});
const report = z.union([
  identity.extend({ event: z.enum(['workspace_opened', 'app_resumed', 'app_error']) }),
  identity.extend({ events: z.array(z.union([z.strictObject({
    name: z.enum(['session_created', 'message_sent', 'model_switched']),
    at: z.number().int().positive(),
  }), z.strictObject({
    name: z.literal('app_foreground'), at: z.number().int().positive(), seconds: z.number().int().min(1).max(86400),
  })])).min(1).max(20) }),
]);
const lease = z.object({ appId: z.literal(application), token: z.string().min(1), expiresAt: z.iso.datetime() });

export function createDeviceMonitor({ origin, appId, fetchImpl, now, env }) {
  const grants = new WeakMap();
  return async function send(session, input, current, signal) {
    const parsed = report.safeParse(input);
    if (!parsed.success) throw new PlatformAccountError('invalid_monitoring_report', 400);
    if (origin.origin !== 'https://unihub.quukk.com' || appId !== application) {
      throw new PlatformAccountError('monitoring_unavailable', 403);
    }
    const { platform, version, installationId } = parsed.data;
    const event = 'event' in parsed.data ? parsed.data.event : null;
    const post = (path, data, token) => {
      if (isEnterpriseMode({ env })) throw new PlatformAccountError('enterprise_mode', 403);
      if (!current() || signal.aborted) throw new PlatformAccountError('monitoring_unavailable', 403);
      return fetchImpl(new URL(path, origin), {
        method: 'POST', credentials: 'omit', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(data && { 'Content-Type': 'application/json' }) },
        body: data ? JSON.stringify(data) : undefined,
      });
    };
    const activity = async () => {
      const received = now();
      const events = 'events' in parsed.data ? parsed.data.events : [{ name: parsed.data.event, at: received }];
      // The first visible signed-in workspace starts a session. A resume never starts another.
      if (event === 'workspace_opened') events.push({ name: 'app_started', at: received });
      const result = await post('/api/monitoring/events', {
        appId, platform: platform === 'web' ? 'webapp' : platform, version, anonymousId: installationId, key: publicKey,
        events: events.map(({ name, at, seconds }) => ({
          id: randomUUID(), name, at: Math.abs(received - at) <= 3600000 ? at : received,
          ...(name === 'app_foreground' && { seconds }),
        })),
      });
      await result.body?.cancel();
      return result.status === 204;
    };
    const status = async () => {
      let grant = grants.get(session);
      if (!grant || grant.renew <= now()) {
        const response = await post('/api/device/monitoring/token', undefined, session.grant.accessToken);
        if (!response.ok) { await response.body?.cancel(); return false; }
        const issued = lease.parse(await response.json());
        if (Date.parse(issued.expiresAt) <= now()) return false;
        grant = { token: issued.token, renew: Date.parse(issued.expiresAt) - 45000 };
        grants.set(session, grant);
      }
      const result = await post('/api/device/monitoring/report', {
        installationId, platform, version, fault: event === 'app_error' ? 'CLIENT_ERROR' : null,
      }, grant.token);
      await result.body?.cancel();
      if (result.status === 401) grants.delete(session);
      return result.status === 204;
    };
    if (isEnterpriseMode({ env })) throw new PlatformAccountError('enterprise_mode', 403);
    // Feature use does not prove recovery or require another device lease.
    const results = await Promise.allSettled(event ? [activity(), status()] : [activity()]);
    return results.some(result => result.status === 'fulfilled' && result.value);
  };
}
