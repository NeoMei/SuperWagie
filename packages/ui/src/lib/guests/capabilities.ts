import { hasGuestCapability, isGuestApproved, type GuestCapability } from '@openchamber/sdk';

import type { InstalledGuest } from './types.ts';

export const isGuestActive = (guest: InstalledGuest): boolean => (
  guest.enabled !== false && isGuestApproved(guest.capabilities)
);

export const guestNeedsApproval = (guest: InstalledGuest): boolean => !isGuestApproved(guest.capabilities);

export const guestMay = (guest: InstalledGuest | null, capability: GuestCapability): boolean => (
  guest !== null && isGuestActive(guest) && hasGuestCapability(guest.capabilities, capability)
);

/** A hidden frame has no dialog to fill, so it never gets the native picker. */
export const canAdvertiseDirectoryPicker = (headless: boolean, canRequest: boolean): boolean => (
  !headless && canRequest
);
