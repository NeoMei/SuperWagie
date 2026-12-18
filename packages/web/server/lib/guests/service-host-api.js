import {
  SERVICE_EVENT_DATA_MAX,
  SERVICE_EVENT_RATE_MAX,
  SERVICE_HOST_PATH,
  isGuestApproved,
  requestedGuestCapabilities,
} from '@openchamber/sdk';
import { serviceHostCallSchema } from '@openchamber/sdk/schemas';

import { getGuestAuth, guestAuthPersistPath } from './auth-store.js';
import { listInstalledGuests, setGuestConfigurationNote } from './catalog.js';
import { SERVICE_EVENT_CHARS_PER_SECOND, createEventRate } from './event-rate.js';
import { setHostCallbackRoute } from './host-callback.js';
import { createGuestPluginOptionsAccess, guestPluginOptionsPersistPath } from './opencode-plugin-options.js';
import { extensionsPersistPath } from './persist.js';
import { guestIdOfServiceToken, readGuestServiceLocale } from './service.js';

const fail = (status, code, message) => ({ status, body: { error: { message, code } } });
const ok = (result) => ({ status: 200, body: { result } });

const SERVICE_STATUS_CHANGES_PER_MINUTE = 30;
const SERVICE_PLUGIN_OPTIONS_CHANGES_PER_MINUTE = 30;

export const createServiceHostApi = ({
  listGuests,
  readSettings,
  readLocale = () => readGuestServiceLocale(),
  opencodePluginOptions,
  emitToFrames,
  setConfigurationNote,
  notify,
  guestIdOfToken = guestIdOfServiceToken,
  now = Date.now,
}) => {
  const underRateLimit = createEventRate({ events: SERVICE_EVENT_RATE_MAX, chars: SERVICE_EVENT_CHARS_PER_SECOND }, now);

  const needs = (guest, capability) => (
    guest.capabilityGrants?.includes(capability) === true
      ? null
      : fail(403, 'NOT_GRANTED', `This call needs the ${capability} capability.`)
  );

  const budget = (limit, windowMs) => {
    const spent = new Map();
    return (guestId) => {
      const at = now();
      const recent = (spent.get(guestId) ?? []).filter((spentAt) => at - spentAt < windowMs);
      const allowed = recent.length < limit;
      spent.set(guestId, allowed ? [...recent, at] : recent);
      return allowed;
    };
  };

  const mayChangeStatus = budget(SERVICE_STATUS_CHANGES_PER_MINUTE, 60 * 1000);
  const mayChangePluginOptions = budget(SERVICE_PLUGIN_OPTIONS_CHANGES_PER_MINUTE, 60 * 1000);
  const serviceEnded = () => fail(401, 'HANDLE_UNKNOWN', 'This service is no longer running.');
  const disabled = () => fail(403, 'DISABLED', 'The extension is paused or not approved.');
  const needs = (guest, capability) => (guest.capabilityGrants?.includes(capability) === true
    ? null
    : fail(403, 'NOT_GRANTED', `The extension is not allowed to use ${capability}.`));

  const approvedGuest = async (id) => {
    const guest = (await listGuests()).find((row) => row.id === id);
    return guest && guest.enabled !== false && isGuestApproved({ requested: requestedGuestCapabilities(guest), granted: guest.capabilityGrants ?? [] }) ? guest : null;
  };

  const run = async (guest, bearer, { method, input }) => {
    switch (method) {
      case 'panels.emit': {
        const chars = JSON.stringify(input.data ?? null).length;
        if (chars > SERVICE_EVENT_DATA_MAX) {
          return fail(413, 'EVENT_TOO_LARGE', `An event carries at most ${SERVICE_EVENT_DATA_MAX} characters of JSON.`);
        }
        if (!underRateLimit(guest.id, chars)) {
          return fail(429, 'TOO_MANY_EVENTS', `A service sends at most ${SERVICE_EVENT_RATE_MAX} events or ${SERVICE_EVENT_CHARS_PER_SECOND} characters a second.`);
        }
        emitToFrames(guest.id, input.topic, input.data ?? null);
        return ok({ delivered: true });
      }
      case 'settings.read':
        return ok({ settings: await readSettings(guest) });
      case 'locale.read':
        return ok({ locale: await readLocale() });
      case 'opencodePlugin.getOptions': {
        const refused = needs(guest, 'opencodePlugin');
        if (refused) return refused;
        if (!guest.opencodePlugin) return fail(403, 'NOT_GRANTED', 'This call needs contributes.opencodePlugin in the manifest.');
        if (!opencodePluginOptions) return fail(501, 'UNSUPPORTED', 'OpenCode plugin options are unavailable on this host.');
        return ok(await opencodePluginOptions.get(guest));
      }
      case 'opencodePlugin.setOptions': {
        const refused = needs(guest, 'opencodePlugin');
        if (refused) return refused;
        if (!guest.opencodePlugin) return fail(403, 'NOT_GRANTED', 'This call needs contributes.opencodePlugin in the manifest.');
        if (!opencodePluginOptions) return fail(501, 'UNSUPPORTED', 'OpenCode plugin options are unavailable on this host.');
        if (!mayChangePluginOptions(guest.id)) {
          return fail(429, 'TOO_MANY_EVENTS', `A service updates its OpenCode plugin options at most ${SERVICE_PLUGIN_OPTIONS_CHANGES_PER_MINUTE} times a minute.`);
        }
        const updated = await opencodePluginOptions.set(guest, input);
        if (!updated.ok) {
          return updated.error === 'vault-unavailable'
            ? fail(503, 'VAULT_UNAVAILABLE', updated.message)
            : fail(400, 'INVALID_OPTIONS', updated.message);
        }
        return ok({ options: updated.options, secretsSet: updated.secretsSet, applied: updated.applied });
      }
      case 'status.set':
        if (!mayChangeStatus(guest.id)) {
          return fail(429, 'TOO_MANY_EVENTS', `A service sets its status at most ${SERVICE_STATUS_CHANGES_PER_MINUTE} times a minute.`);
        }
        setConfigurationNote(guest.id, input.needsConfiguration);
        return ok({ saved: true });
      case 'notifications.send': {
        const refused = needs(guest, 'notify');
        if (refused) return refused;
        if (!requestedGuestCapabilities(guest).includes('notify')) {
          return fail(403, 'NOT_GRANTED', 'Sending notifications needs notify in contributes.capabilities.');
        }
        if (!notify) return fail(503, 'HOST_UNAVAILABLE', 'Extension notifications are unavailable.');
        const outcome = await notify.send(guest.id, input, {
          verifyActive: () => guestIdOfToken(bearer) === guest.id,
        });
        if (!outcome.ok) return fail(outcome.status, outcome.code, outcome.message);
        return ok(outcome.result);
      }
    }
    return fail(400, 'BAD_REQUEST', 'Unknown call.');
  };

  const serve = async ({ bearer, body }) => {
    const parsed = serviceHostCallSchema.safeParse(body);
    if (!parsed.success) return fail(400, 'BAD_REQUEST', parsed.error.issues[0]?.message ?? 'The call does not parse.');
    const guestId = guestIdOfToken(bearer);
    if (!guestId) return serviceEnded();
    const guest = await approvedGuest(guestId);
    if (!guest) return disabled();
    try {
      return await run(guest, bearer, parsed.data);
    } catch (error) {
      console.warn('[service-host] a service host call failed:', error instanceof Error ? error.message : error);
      return fail(500, 'HOST_FAILED', 'The host could not complete the call.');
    }
  };

  const refusal = (bearer) => (guestIdOfToken(bearer) ? null : serviceEnded());

  const register = () => setHostCallbackRoute(SERVICE_HOST_PATH, { refusal, serve });

  return { register, serve, refusal };
};

export const registerServiceHostApi = ({
  dataDir,
  broadcast,
  notify,
  refreshManagedConfig = async () => ({ updated: false }),
  supportsSecrets,
  pluginSecretVault,
}) => {
  return createServiceHostApi({
    listGuests: () => listInstalledGuests({ persistPath: extensionsPersistPath(dataDir) }),
    readSettings: async (guest) => (await getGuestAuth(guest.id, guestAuthPersistPath(dataDir)))?.settings ?? {},
    opencodePluginOptions: createGuestPluginOptionsAccess(
      guestPluginOptionsPersistPath(dataDir),
      refreshManagedConfig,
      (guestId) => broadcast({ type: 'openchamber:guest-plugin-options-changed', properties: { guestId } }),
      { vault: pluginSecretVault, supportsSecrets },
    ),
    emitToFrames: (guestId, topic, data) => broadcast({ type: 'openchamber:guest-service-event', properties: { guestId, topic, data } }),
    setConfigurationNote: (guestId, message) => {
      if (setGuestConfigurationNote(guestId, message)) broadcast({ type: 'openchamber:guests-changed', properties: {} });
    },
    notify,
  }).register();
};
