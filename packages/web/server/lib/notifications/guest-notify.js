import {
  GUEST_NOTIFY_TITLE_MAX,
  isGuestApproved,
  requestedGuestCapabilities,
} from '@openchamber/sdk';

import { createPluginNotificationEmitter } from './emit-route.js';
import { resolvePluginPushTag } from './runtime.js';

export const GUEST_NOTIFY_WINDOW_MS = 60_000;
export const GUEST_NOTIFY_RATE_PER_MINUTE = 5;
export const GUEST_NOTIFY_POOL_PER_MINUTE = 20;

const clampTitle = (value) => (
  value.length <= GUEST_NOTIFY_TITLE_MAX
    ? value
    : `${value.slice(0, GUEST_NOTIFY_TITLE_MAX - 1).trimEnd()}…`
);

export const formatGuestNotificationTitle = (guestName, title) => {
  const cleanName = guestName.trim();
  const cleanTitle = title.trim();
  if (!cleanName) return clampTitle(cleanTitle);
  const prefixed = cleanTitle.toLowerCase().startsWith(`${cleanName.toLowerCase()}:`)
    ? cleanTitle
    : `${cleanName}: ${cleanTitle}`;
  return clampTitle(prefixed);
};

export const guestNotificationTag = (guestId, tag) => resolvePluginPushTag(tag, guestId);

const authorizeGuest = (guest) => {
  if (!guest) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Extension not found.' };
  if (guest.enabled === false) {
    return { ok: false, status: 403, code: 'DISABLED', message: `${guest.name} is disabled in Settings → Extensions.` };
  }
  const requested = requestedGuestCapabilities(guest);
  const granted = guest.capabilityGrants ?? [];
  if (!isGuestApproved({ requested, granted })) {
    return { ok: false, status: 403, code: 'DISABLED', message: `${guest.name} is waiting for approval in Settings → Extensions.` };
  }
  if (!requested.includes('notify') || !granted.includes('notify')) {
    return {
      ok: false,
      status: 403,
      code: 'NOT_GRANTED',
      message: `${guest.name} has not been allowed to send notifications. Review it in Settings → Extensions.`,
    };
  }
  return guest;
};

export const createGuestNotificationEmitter = ({
  listGuests,
  readSettingsFromDiskMigrated,
  emitDesktopNotification,
  broadcastUiNotification,
  pushPluginNotification,
  now = Date.now,
}) => {
  const guestWindows = new Map();
  let poolWindow = [];

  const checkAndRecordRate = (guestId) => {
    const current = now();
    const recentGuest = (guestWindows.get(guestId) ?? []).filter((at) => current - at < GUEST_NOTIFY_WINDOW_MS);
    poolWindow = poolWindow.filter((at) => current - at < GUEST_NOTIFY_WINDOW_MS);
    if (recentGuest.length >= GUEST_NOTIFY_RATE_PER_MINUTE) {
      guestWindows.set(guestId, recentGuest);
      const oldest = recentGuest[0] ?? current;
      return Math.max(1, Math.ceil((oldest + GUEST_NOTIFY_WINDOW_MS - current) / 1000));
    }
    if (poolWindow.length >= GUEST_NOTIFY_POOL_PER_MINUTE) {
      guestWindows.set(guestId, recentGuest);
      const oldest = poolWindow[0] ?? current;
      return Math.max(1, Math.ceil((oldest + GUEST_NOTIFY_WINDOW_MS - current) / 1000));
    }
    recentGuest.push(current);
    guestWindows.set(guestId, recentGuest);
    poolWindow.push(current);
    return 0;
  };

  const loadAuthorized = async (guestId) => {
    const guests = await listGuests();
    return authorizeGuest(guests.find((entry) => entry.id === guestId));
  };

  const send = async (guestId, input, options) => {
    const cleanTitle = input.title.trim();
    if (!cleanTitle || cleanTitle.length > GUEST_NOTIFY_TITLE_MAX) {
      return {
        ok: false,
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Invalid notification.',
      };
    }

    if (options?.verifyActive && !options.verifyActive()) {
      return { ok: false, status: 401, code: 'HANDLE_UNKNOWN', message: 'This service is no longer running.' };
    }

    const firstCheck = await loadAuthorized(guestId);
    if ('ok' in firstCheck) return firstCheck;
    if (firstCheck.notifyEnabled !== true) {
      return { ok: true, result: { delivered: false, reason: 'extension-disabled' } };
    }

    const settings = await readSettingsFromDiskMigrated();

    const verified = await loadAuthorized(guestId);
    if (options?.verifyActive && !options.verifyActive()) {
      return { ok: false, status: 401, code: 'HANDLE_UNKNOWN', message: 'This service is no longer running.' };
    }
    if ('ok' in verified) return verified;
    if (verified.notifyEnabled !== true) {
      return { ok: true, result: { delivered: false, reason: 'extension-disabled' } };
    }

    const retryAfter = checkAndRecordRate(verified.id);
    if (retryAfter > 0) {
      return {
        ok: false,
        status: 429,
        code: 'TOO_MANY_NOTIFICATIONS',
        message: `${verified.name} sends at most ${GUEST_NOTIFY_RATE_PER_MINUTE} notifications a minute.`,
        retryAfter,
      };
    }

    const title = formatGuestNotificationTitle(verified.name, cleanTitle);
    const body = input.body?.trim() || undefined;
    const tag = input.tag?.trim() || undefined;
    const resolvedTag = guestNotificationTag(verified.id, tag);
    const payload = {
      title,
      body,
      tag: resolvedTag,
      kind: 'plugin',
      requireHidden: true,
      showWhenFocused: input.showWhenFocused === true || settings.notificationMode === 'always',
    };

    pushPluginNotification({
      title,
      body,
      pushTag: resolvedTag,
    }).catch((error) => {
      console.warn('[Notification] extension push failed:', error instanceof Error ? error.message : error);
    });

    if (settings.nativeNotificationsEnabled !== false) {
      const desktopNotificationDelivered = emitDesktopNotification(payload) === true;
      broadcastUiNotification(payload, { desktopNotificationDelivered });
    }

    return { ok: true, result: { delivered: true } };
  };

  return { send };
};

export const createNotificationEmitters = (dependencies) => ({
  pluginNotificationEmitter: createPluginNotificationEmitter(dependencies),
  guestNotificationEmitter: createGuestNotificationEmitter(dependencies),
});
