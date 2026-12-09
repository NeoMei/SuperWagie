// The auto-update switch, shared by the panel and the background entry. Device
// scope keeps it across panel reloads and app restarts, like task failures.
import type { GuestStorageOptions, JsonValue } from '@openchamber/sdk';

import { jsonRow } from './json.ts';

export const AUTO_UPDATE_KEY = 'settings:auto-update';
const DEVICE = { scope: 'device' } as const;

export type AutoUpdateStorage = {
  get: (key: string, options?: GuestStorageOptions) => Promise<JsonValue | undefined>;
  set: (key: string, value: JsonValue, options?: GuestStorageOptions) => Promise<void>;
};

/** null = the setting could not be read (storage unavailable); callers decide. */
export const readAutoUpdate = async (storage: AutoUpdateStorage): Promise<boolean | null> => {
  try {
    const value = await storage.get(AUTO_UPDATE_KEY, DEVICE);
    // No stored value is the default: on.
    if (value === undefined) return true;
    const row = jsonRow(value);
    return row === null ? true : row.enabled !== false;
  } catch {
    return null;
  }
};

export const writeAutoUpdate = async (storage: AutoUpdateStorage, enabled: boolean): Promise<void> => {
  await storage.set(AUTO_UPDATE_KEY, { enabled }, DEVICE);
};
