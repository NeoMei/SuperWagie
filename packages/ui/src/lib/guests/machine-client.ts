import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';

const route = (nodeId: string): string => `/api/openchamber/nodes/${nodeId}/guests`;

export const machineGuestChatPermissions = async (nodeId: string) => {
  const response = await runtimeFetch(`${route(nodeId)}/chat-permissions`);
  if (!response.ok) throw new Error('Chat permissions are unavailable.');
  return z.record(z.string(), z.object({ storageId: z.string().min(1), allowed: z.boolean() })).parse(await response.json());
};

export const setMachineGuestChatPermission = async (nodeId: string, guestId: string, decision: { storageId: string; allowed: boolean } | null): Promise<boolean> => (
  await runtimeFetch(`${route(nodeId)}/${guestId}/chat-permission`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision ?? { allowed: null }),
  })
).ok;
