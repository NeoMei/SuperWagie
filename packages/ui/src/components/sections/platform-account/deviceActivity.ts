import { z } from 'zod';
import { notifyPlatformAccountState, PlatformAccountError, requestPlatformAccount } from '@/lib/platformAccount';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';

const deviceKey = z.object({
  id: z.string(), accountId: z.string(), appId: z.string(), name: z.string(), keyPrefix: z.string(),
  status: z.enum(['active', 'revoked']), createdAt: z.string(), lastUsedAt: z.string().nullable(), revokedAt: z.string().nullable(),
});
export type DeviceKey = z.infer<typeof deviceKey>;
const issuedKey = z.object({ key: deviceKey, plaintextKey: z.string(), rotatedFromId: z.string().optional() });
export type DeviceIssuedKey = z.infer<typeof issuedKey>;
const list = z.object({ keys: z.array(deviceKey) });
const usageValue = z.unknown();
const usage = z.object({
  accountId: z.string(), appId: z.string(),
  provider: z.object({ id: z.string(), name: z.string() }).optional(),
  summary: z.object({ calls: z.number().int().nonnegative(), settled: z.number().int().nonnegative(), currency: z.string(), charged: z.string(), spent: z.string(), toppedUp: z.string() }),
  entries: z.array(z.object({
    id: z.string(), requestId: z.string(), status: z.string(), authorizedUnits: z.string(), settledUnits: z.string(),
    usage: z.record(z.string(), usageValue).nullable(), createdAt: z.string(), settledAt: z.string().nullable(),
    entries: z.array(z.object({ entryType: z.string(), deltaAvailable: z.string(), deltaSettled: z.string(), deltaHeld: z.string(), deltaExpired: z.string(), createdAt: z.string() })),
  })),
});
export type DeviceActivity = z.infer<typeof usage>;
export const readDeviceKeys = () => requestPlatformAccount('/api/platform-account/device/keys', list);
export const readDeviceActivity = () => requestPlatformAccount('/api/platform-account/device/activity', usage);
export const createDeviceKey = (name: string) => requestPlatformAccount('/api/platform-account/device/keys', issuedKey, 'POST', JSON.stringify({ name }));
export const rotateDeviceKey = (id: string) => requestPlatformAccount('/api/platform-account/device/keys/' + encodeURIComponent(id) + '/rotate', issuedKey, 'POST');
export const revokeDeviceKey = async (id: string): Promise<void> => {
  const runtimeKey = getRuntimeKey();
  const currentRuntime = captureRuntimeInstance();
  let response: Response;
  try { response = await runtimeFetch('/api/platform-account/device/keys/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'include' }); }
  catch { throw new PlatformAccountError('platform_unavailable'); }
  if (!response.ok) {
    const parsed = z.object({ error: z.string() }).safeParse(await response.json().catch(() => null));
    const code = parsed.success ? parsed.data.error : 'platform_unavailable';
    if (code === 'platform_session_expired' && currentRuntime()) {
      notifyPlatformAccountState({ status: 'expired' }, runtimeKey);
    }
    throw new PlatformAccountError(code, undefined, response.status);
  }
};
