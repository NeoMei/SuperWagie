import { hasGuestCapability, isGuestApproved, type GuestCapability } from '@openchamber/sdk';

import type { InstalledGuest } from './types.ts';

// Sent to the guest, not shown by the host; the guest decides how to surface it.
export const NOT_GRANTED_MESSAGE = 'The user has not allowed this capability for the extension.';

/**
 * A guest takes part in the app only when the user has not paused it and has
 * approved everything its package asks for. Rail icons, attach rows,
 * integration cards, and the pane itself all use this one definition.
 */
export const isGuestActive = (guest: InstalledGuest): boolean => (
  guest.enabled !== false && isGuestApproved(guest.capabilities)
);

export const guestNeedsApproval = (guest: InstalledGuest): boolean => !isGuestApproved(guest.capabilities);

export const guestMay = (guest: InstalledGuest | null, capability: GuestCapability): boolean => (
  guest !== null && isGuestActive(guest) && hasGuestCapability(guest.capabilities, capability)
);

export const NOT_GRANTED_MESSAGE = 'The user has not allowed this capability for the extension.';

/** A hidden frame has no dialog to fill, so it never gets the native picker. */
export const canAdvertiseDirectoryPicker = (headless: boolean, canRequest: boolean): boolean => (
  !headless && canRequest
);
