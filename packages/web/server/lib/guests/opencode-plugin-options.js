import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import {
  GUEST_OPENCODE_PLUGIN_OPTIONS_BYTES_MAX,
  GUEST_OPENCODE_PLUGIN_OPTIONS_MAX,
  GUEST_OPENCODE_PLUGIN_OPTION_SUBSTITUTION,
  isGuestApproved,
  isOpenCodePluginOptionsObject,
  requestedGuestCapabilities,
  resolveOpenCodePluginDefaults,
  resolveOpenCodePluginEntry,
  resolveOpenCodePluginOptionFields,
} from '@openchamber/sdk';
import { openCodePluginOptionsObjectSchema, openCodePluginOptionsSetPayloadSchema } from '@openchamber/sdk/schemas';

import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { isString } from '../shared/guards.js';
import { resolveOpenCodePluginFolder } from './opencode-plugin.js';
import {
  acceptsSecretVersion,
  createPluginSecretMarker,
  serverPluginSecretVault,
  unreadableMountedFields,
  PluginSecretStorageError,
  readPluginSecretBindings,
  writePluginSecretBindings,
} from './plugin-secret-vault.js';

const PANEL_ID = /^[a-z][a-z0-9-]*$/;
const INSTALLATION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_VERSION = /^[A-Za-z0-9_-]{1,128}$/;

const isFiniteNumber = (value) => Number.isFinite(value);

const pendingSecretDeletionSchema = z.object({
  guestId: z.string().regex(PANEL_ID),
  installationId: z.string().regex(INSTALLATION_ID),
  fieldId: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/),
  version: z.string().regex(SECRET_VERSION),
});

const secretStateSchema = z.object({
  installationId: z.string().regex(INSTALLATION_ID),
  fields: z.record(z.string(), z.string().regex(SECRET_VERSION)),
});

const storeSchema = z.object({
  guests: z.record(z.string().regex(PANEL_ID), openCodePluginOptionsObjectSchema),
  secrets: z.record(z.string().regex(PANEL_ID), secretStateSchema).optional(),
  pendingSecretDeletions: z.array(pendingSecretDeletionSchema).optional(),
});

const dataDirSchema = z.string().min(1).refine((entry) => !entry.includes('\0') && path.isAbsolute(entry));

const emptyStore = () => ({ guests: {}, secrets: {}, pendingSecretDeletions: [] });

export const guestPluginOptionsPersistPath = (dataDir) => {
  const parsed = dataDirSchema.safeParse(dataDir);
  if (!parsed.success) {
    throw new Error('Guest plugin options need an absolute OpenChamber data dir');
  }
  return path.join(parsed.data, 'guest-plugin-options.json');
};

export const guestPluginOptionsPersistPathFromExtensions = (extensionsPath) => (
  path.join(path.dirname(extensionsPath), 'guest-plugin-options.json')
);

const dataDirOfPersistPath = (persistPath) => path.dirname(path.resolve(persistPath));

const vaultFor = (persistPath, vault) => (
  vault ?? serverPluginSecretVault(dataDirOfPersistPath(persistPath))
);

const providedInstallationId = (guest) => (
  isString(guest.storageId) && INSTALLATION_ID.test(guest.storageId) ? guest.storageId : null
);

const newInstallationId = () => `inst-${randomUUID()}`;

const dedupePending = (entries) => {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    const key = `${entry.guestId}\0${entry.installationId}\0${entry.fieldId}\0${entry.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      guestId: entry.guestId,
      installationId: entry.installationId,
      fieldId: entry.fieldId,
      version: entry.version,
    });
  }
  return result;
};

const parseStore = (raw) => {
  try {
    const parsed = storeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    return {
      guests: parsed.data.guests,
      secrets: parsed.data.secrets ?? {},
      pendingSecretDeletions: dedupePending(parsed.data.pendingSecretDeletions ?? []),
    };
  } catch {
    return null;
  }
};

export const readGuestPluginOptionsStore = async (persistPath) => {
  try {
    const raw = await fs.readFile(persistPath, 'utf8');
    const text = raw.replace(/^\uFEFF/, '').trim();
    const parsed = parseStore(text);
    if (!parsed) {
      throw new Error('Invalid guest plugin options store');
    }
    return parsed;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return emptyStore();
    }
    throw error;
  }
};

const writeChains = new Map();
let writeSequence = 0;

const withOptionsStoreLock = (persistPath, run) => {
  const previous = writeChains.get(persistPath) ?? Promise.resolve();
  const next = previous.then(() => withSourceControlFileLock(`${persistPath}.lock`, run));
  const settled = next.then(() => undefined, () => undefined).finally(() => {
    if (writeChains.get(persistPath) === settled) writeChains.delete(persistPath);
  });
  writeChains.set(persistPath, settled);
  return next;
};

const storePayload = (store) => {
  const payload = { guests: store.guests };
  if (Object.keys(store.secrets).length > 0) payload.secrets = store.secrets;
  if (store.pendingSecretDeletions.length > 0) payload.pendingSecretDeletions = dedupePending(store.pendingSecretDeletions);
  return payload;
};

const writeGuestPluginOptionsStoreUnlocked = async (store, persistPath) => {
  const parsed = storeSchema.safeParse(storePayload(store));
  if (!parsed.success) {
    throw new Error('Invalid guest plugin options store');
  }
  await fs.mkdir(path.dirname(persistPath), { recursive: true });
  const tmp = `${persistPath}.tmp-${process.pid}-${Date.now()}-${(writeSequence += 1)}`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(parsed.data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(tmp, persistPath);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
};

export const getStoredGuestPluginOptions = async (guestId, persistPath) => {
  const store = await readGuestPluginOptionsStore(persistPath);
  return store.guests[guestId] ?? {};
};

const guestPluginSecretsDir = (persistPath, guestId) => (
  path.join(path.dirname(persistPath), 'guest-plugin-secrets', guestId)
);

const declaredSecretIds = (guest) => (
  resolveOpenCodePluginOptionFields(guest.opencodePlugin).filter((field) => field.secret === true).map((field) => field.id)
);

const activeStateFor = (store, guest) => {
  const state = store.secrets[guest.id];
  if (!state) return null;
  const provided = providedInstallationId(guest);
  if (provided && state.installationId !== provided) return null;
  return state;
};

const storedSecretFields = (store, guest) => {
  const state = activeStateFor(store, guest);
  if (!state) return new Map();
  const declared = new Set(declaredSecretIds(guest));
  const fields = new Map();
  for (const [fieldId, version] of Object.entries(state.fields)) {
    if (declared.has(fieldId)) fields.set(fieldId, version);
  }
  return fields;
};

const secretStorage = (vault, versions) => {
  if (vault.reason === 'invalid-credential') return 'locked';
  if (!vault.available) return 'unavailable';
  for (const version of versions.values()) if (!acceptsSecretVersion(vault, version)) return 'locked';
  return vault.versionPrefix ? 'mounted' : 'system';
};

const projectGuestPluginOptions = async (guest, store, vault, includeStorage) => {
  const versions = storedSecretFields(store, guest);
  const projected = {
    options: resolveEffectivePluginOptions(guest, store.guests[guest.id]),
    secretsSet: [...versions.keys()],
  };
  const state = activeStateFor(store, guest);
  if (includeStorage && declaredSecretIds(guest).length) projected.secretStorage = secretStorage(vault, versions);
  if (state && vault.versionPrefix) {
    const unreadable = await unreadableMountedFields(vault, guest.id, state.installationId, versions);
    if (unreadable.length) {
      projected.secretsSet = projected.secretsSet.filter((field) => !unreadable.includes(field));
      if (includeStorage) projected.unreadableSecrets = unreadable;
    }
  }
  return projected;
};

export const readGuestPluginSecretOptions = async (guest, pluginDirectory, persistPath, vault) => {
  if (declaredSecretIds(guest).length === 0) return { markers: {}, binding: null };
  const store = await readGuestPluginOptionsStore(persistPath);
  const state = activeStateFor(store, guest);
  if (!state) return { markers: {}, binding: null };
  const fields = storedSecretFields(store, guest);
  if (fields.size === 0) return { markers: {}, binding: null };
  const actualVault = vaultFor(persistPath, vault);
  const binding = {
    directory: path.resolve(pluginDirectory),
    guestId: guest.id,
    installationId: state.installationId,
    fields: Object.fromEntries(fields),
  };
  const markers = {};
  for (const [fieldId, version] of fields) {
    if (acceptsSecretVersion(actualVault, version)) markers[fieldId] = createPluginSecretMarker();
  }
  return { markers, binding };
};

const fieldValueError = (field, value) => {
  const key = field.id;
  if (field.type === 'string') {
    if (!isString(value)) return `Option "${key}" must be a string.`;
    return field.secret !== true && GUEST_OPENCODE_PLUGIN_OPTION_SUBSTITUTION.test(value)
      ? `Option "${key}" cannot contain {file:…} or {env:…}, which OpenCode replaces when it loads the config.`
      : null;
  }
  if (field.type === 'boolean') {
    return value === true || value === false ? null : `Option "${key}" must be a boolean.`;
  }
  if (field.type === 'number') {
    if (!isFiniteNumber(value)) return `Option "${key}" must be a finite number.`;
    if (field.min !== undefined && value < field.min) return `Option "${key}" must be at least ${field.min}.`;
    if (field.max !== undefined && value > field.max) return `Option "${key}" must be at most ${field.max}.`;
    return null;
  }
  if (field.type === 'select' && (!isString(value) || !field.choices?.some((choice) => choice.value === value))) {
    return `Option "${key}" must match one of the declared choices.`;
  }
  return null;
};

export const resolveEffectivePluginOptions = (guest, stored) => {
  const fields = resolveOpenCodePluginOptionFields(guest.opencodePlugin);
  const fieldById = new Map(fields.map((field) => [field.id, field]));
  const effective = resolveOpenCodePluginDefaults(fields);
  for (const [key, value] of Object.entries(stored ?? {})) {
    const field = fieldById.get(key);
    if (!field || field.secret === true || fieldValueError(field, value) !== null) continue;
    effective[key] = value;
  }
  return effective;
};

const pendingKey = (entry) => (
  `${entry.guestId}\0${entry.installationId}\0${entry.fieldId}\0${entry.version}`
);

const attemptPendingSecretDeletions = async (vault, pending) => {
  if (!vault.available) return { remaining: dedupePending(pending), failures: [] };
  const remaining = [];
  const failures = [];
  for (const entry of dedupePending(pending)) {
    if (!acceptsSecretVersion(vault, entry.version)) {
      remaining.push(entry);
      continue;
    }
    try {
      await vault.delete({
        guestId: entry.guestId,
        installationId: entry.installationId,
        fieldId: entry.fieldId,
        version: entry.version,
      });
    } catch (error) {
      const failure = error instanceof PluginSecretStorageError
        ? error
        : new PluginSecretStorageError(error instanceof Error ? error.message : String(error), { cause: error instanceof Error ? error : undefined });
      remaining.push(entry);
      failures.push({ entry, error: failure });
    }
  }
  return { remaining, failures };
};

const logPendingCleanupFailures = (failures) => {
  if (failures.length === 0) return;
  const details = failures.map(({ entry, error }) => `${entry.guestId}/${entry.fieldId}: ${error.message}`).join('; ');
  console.warn(`[guests] Could not clean up ${failures.length} pending OpenCode plugin secret(s): ${details}`);
};

const flushPendingSecretDeletionsLocked = async (store, persistPath, vault, logFailures) => {
  if (!vault.available || store.pendingSecretDeletions.length === 0) return store;
  const { remaining, failures } = await attemptPendingSecretDeletions(vault, store.pendingSecretDeletions);
  if (logFailures) logPendingCleanupFailures(failures);
  if (remaining.length === store.pendingSecretDeletions.length) return store;
  const next = { ...store, pendingSecretDeletions: remaining };
  await writeGuestPluginOptionsStoreUnlocked(next, persistPath);
  return next;
};

const cleanupAfterCommit = async (store, persistPath, vault) => {
  if (!vault.available || store.pendingSecretDeletions.length === 0) return store;
  try {
    return await flushPendingSecretDeletionsLocked(store, persistPath, vault, true);
  } catch (error) {
    console.warn('[guests] Could not finish OpenCode plugin secret cleanup:', error instanceof Error ? error.message : error);
    return store;
  }
};

const cleanupStagedIntents = async (store, persistPath, vault, staged) => {
  if (!vault.available || staged.length === 0) return store;
  try {
    const { remaining, failures } = await attemptPendingSecretDeletions(vault, staged);
    logPendingCleanupFailures(failures);
    const remainingKeys = new Set(remaining.map(pendingKey));
    const stagedKeys = new Set(staged.map(pendingKey));
    const nextPending = store.pendingSecretDeletions.filter((entry) => (
      !stagedKeys.has(pendingKey(entry)) || remainingKeys.has(pendingKey(entry))
    ));
    if (nextPending.length === store.pendingSecretDeletions.length) return store;
    const next = { ...store, pendingSecretDeletions: nextPending };
    await writeGuestPluginOptionsStoreUnlocked(next, persistPath);
    return next;
  } catch (error) {
    console.warn('[guests] Could not clean up staged OpenCode plugin secrets:', error instanceof Error ? error.message : error);
    return store;
  }
};

export const flushPendingGuestPluginSecretDeletions = async (persistPath, providedVault) => {
  const vault = vaultFor(persistPath, providedVault);
  if (!vault.available) return;
  const initial = await readGuestPluginOptionsStore(persistPath);
  if (initial.pendingSecretDeletions.length === 0) return;
  await withOptionsStoreLock(persistPath, async () => {
    const store = await readGuestPluginOptionsStore(persistPath);
    if (store.pendingSecretDeletions.length === 0) return;
    await flushPendingSecretDeletionsLocked(store, persistPath, vault, true);
  });
};

export const readGuestPluginOptions = async (guest, persistPath, providedVault, includeStorage = false) => {
  const vault = vaultFor(persistPath, providedVault);
  const store = await readGuestPluginOptionsStore(persistPath);
  return projectGuestPluginOptions(guest, store, vault, includeStorage);
};

const validateUpdateAgainstFields = (input, fieldById) => {
  for (const key of [...Object.keys(input.options ?? {}), ...(input.unset ?? [])]) {
    if (!fieldById.has(key)) return `Option "${key}" is not declared by this extension.`;
  }
  for (const [key, value] of Object.entries(input.options ?? {})) {
    const field = fieldById.get(key);
    const error = field ? fieldValueError(field, value) : null;
    if (error !== null) return error;
  }
  return null;
};

const secretActionsFromInput = (input, secretIdSet) => {
  const actions = new Map();
  for (const key of input.unset ?? []) {
    if (secretIdSet.has(key)) actions.set(key, { type: 'delete' });
  }
  for (const [key, value] of Object.entries(input.options ?? {})) {
    if (!secretIdSet.has(key) || !isString(value)) continue;
    actions.set(key, value === '' ? { type: 'delete' } : { type: 'set', value });
  }
  return actions;
};

const activeFieldsWithCleanup = (store, guest, installationId) => {
  const state = store.secrets[guest.id];
  if (!state) return { fields: new Map(), cleanup: [] };
  if (installationId && state.installationId !== installationId) {
    return {
      fields: new Map(),
      cleanup: Object.entries(state.fields).map(([fieldId, version]) => ({
        guestId: guest.id,
        installationId: state.installationId,
        fieldId,
        version,
      })),
    };
  }
  const declared = new Set(declaredSecretIds(guest));
  const fields = new Map();
  const cleanup = [];
  for (const [fieldId, version] of Object.entries(state.fields)) {
    if (declared.has(fieldId)) fields.set(fieldId, version);
    else cleanup.push({ guestId: guest.id, installationId: state.installationId, fieldId, version });
  }
  return { fields, cleanup };
};

export const updateGuestPluginOptions = async ({
  guest,
  update,
  persistPath,
  vault: providedVault,
  includeStorage = false,
  supportsSecrets = true,
}) => {
  const parsed = openCodePluginOptionsSetPayloadSchema.safeParse(update);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'invalid-options',
      message: parsed.error.issues[0]?.message ?? 'Invalid OpenCode plugin options update.',
    };
  }
  const fields = resolveOpenCodePluginOptionFields(guest.opencodePlugin);
  const input = parsed.data;
  const fieldById = new Map(fields.map((field) => [field.id, field]));
  const fieldError = validateUpdateAgainstFields(input, fieldById);
  if (fieldError) {
    return { ok: false, error: 'invalid-options', message: fieldError };
  }
  const secretIds = declaredSecretIds(guest);
  const secretIdSet = new Set(secretIds);
  const secretActions = secretActionsFromInput(input, secretIdSet);
  const secretWrites = [...secretActions].filter(([, action]) => action.type === 'set');
  const vault = vaultFor(persistPath, providedVault);
  if (secretWrites.length > 0 && !supportsSecrets) {
    return { ok: false, error: 'vault-unavailable', message: 'Plugin secrets require the bundled OpenCode server.' };
  }
  if (secretWrites.length > 0 && !vault.available) {
    return { ok: false, error: 'vault-unavailable', message: 'Protected secret storage is not available on this server.' };
  }

  try {
    return await withOptionsStoreLock(persistPath, async () => {
      const store = await readGuestPluginOptionsStore(persistPath);
      const current = store.guests[guest.id] ?? {};
      const nextOptions = {};
      for (const [key, value] of Object.entries(current)) {
        if (fieldById.has(key) && !secretIds.includes(key) && input.replace !== true) nextOptions[key] = value;
      }
      for (const key of input.unset ?? []) delete nextOptions[key];
      for (const [key, value] of Object.entries(input.options ?? {})) {
        if (!secretIdSet.has(key)) nextOptions[key] = value;
      }
      if (!isOpenCodePluginOptionsObject(nextOptions) || !isOpenCodePluginOptionsObject(resolveEffectivePluginOptions(guest, nextOptions))) {
        return {
          ok: false,
          error: 'invalid-options',
          message: `Plugin options exceed ${GUEST_OPENCODE_PLUGIN_OPTIONS_MAX} keys or ${GUEST_OPENCODE_PLUGIN_OPTIONS_BYTES_MAX} bytes.`,
        };
      }

      const providedInstallation = providedInstallationId(guest);
      const previousState = store.secrets[guest.id];
      const installationId = providedInstallation
        ?? previousState?.installationId
        ?? (secretWrites.length > 0 ? newInstallationId() : null);
      const active = activeFieldsWithCleanup(store, guest, installationId);
      if (secretWrites.length > 0 && secretStorage(vault, active.fields) === 'locked') {
        return { ok: false, error: 'vault-unavailable', message: 'Restore the original plugin secret storage before replacing secrets.' };
      }
      const nextFields = new Map(active.fields);
      let pending = dedupePending([...store.pendingSecretDeletions, ...active.cleanup]);
      const stagedWrites = [];
      for (const [fieldId, action] of secretActions) {
        const currentVersion = nextFields.get(fieldId);
        if (action.type === 'delete') {
          if (currentVersion !== undefined && installationId) {
            pending = dedupePending([
              ...pending,
              { guestId: guest.id, installationId, fieldId, version: currentVersion },
            ]);
          }
          nextFields.delete(fieldId);
        } else {
          const version = `${vault.versionPrefix ?? ''}${randomUUID()}`;
          stagedWrites.push({ fieldId, version, value: action.value });
          if (currentVersion !== undefined && installationId) {
            pending = dedupePending([
              ...pending,
              { guestId: guest.id, installationId, fieldId, version: currentVersion },
            ]);
          }
          nextFields.set(fieldId, version);
        }
      }

      if (stagedWrites.length > 0 && installationId) {
        const intentStore = {
          guests: store.guests,
          secrets: store.secrets,
          pendingSecretDeletions: dedupePending([
            ...store.pendingSecretDeletions,
            ...stagedWrites.map(({ fieldId, version }) => ({
              guestId: guest.id,
              installationId,
              fieldId,
              version,
            })),
          ]),
        };
        await writeGuestPluginOptionsStoreUnlocked(intentStore, persistPath);
        let failedWrite = null;
        for (const write of stagedWrites) {
          try {
            await vault.set({
              guestId: guest.id,
              installationId,
              fieldId: write.fieldId,
              version: write.version,
            }, write.value);
          } catch (error) {
            failedWrite = error instanceof Error ? error : new Error(String(error));
            break;
          }
        }
        if (failedWrite) {
          const stagedPending = stagedWrites.map(({ fieldId, version }) => ({
            guestId: guest.id,
            installationId,
            fieldId,
            version,
          }));
          await cleanupStagedIntents(intentStore, persistPath, vault, stagedPending);
          return { ok: false, error: 'vault-unavailable', message: failedWrite.message };
        }
      }

      const activeVersions = new Set([...nextFields].map(([fieldId, version]) => `${fieldId}\0${version}`));
      pending = dedupePending(pending.filter((entry) => {
        if (entry.guestId !== guest.id || entry.installationId !== installationId) return true;
        return !activeVersions.has(`${entry.fieldId}\0${entry.version}`);
      }));
      const nextSecrets = { ...store.secrets };
      if (installationId && nextFields.size > 0) {
        nextSecrets[guest.id] = { installationId, fields: Object.fromEntries(nextFields) };
      } else {
        delete nextSecrets[guest.id];
      }
      const nextStore = {
        guests: { ...store.guests },
        secrets: nextSecrets,
        pendingSecretDeletions: pending,
      };
      if (Object.keys(nextOptions).length === 0) delete nextStore.guests[guest.id];
      else nextStore.guests[guest.id] = nextOptions;
      await writeGuestPluginOptionsStoreUnlocked(nextStore, persistPath);
      const cleanedStore = await cleanupAfterCommit(nextStore, persistPath, vault);
      return { ok: true, projected: await projectGuestPluginOptions(guest, cleanedStore, vault, includeStorage) };
    });
  } catch (error) {
    if (error instanceof PluginSecretStorageError) {
      return { ok: false, error: 'vault-unavailable', message: error.message };
    }
    throw error;
  }
};

const removeGuestBindings = async (persistPath, guestId) => {
  const dataDir = dataDirOfPersistPath(persistPath);
  const bindings = await readPluginSecretBindings(dataDir);
  const remaining = bindings.filter((binding) => binding.guestId !== guestId);
  if (remaining.length === bindings.length) return;
  await writePluginSecretBindings(dataDir, remaining);
};

export const forgetGuestPluginOptions = (guestId, persistPath, providedVault) => (
  withOptionsStoreLock(persistPath, async () => {
    const vault = vaultFor(persistPath, providedVault);
    const store = await readGuestPluginOptionsStore(persistPath);
    const nextSecrets = { ...store.secrets };
    const state = nextSecrets[guestId];
    delete nextSecrets[guestId];
    let pending = dedupePending(store.pendingSecretDeletions);
    if (state) {
      pending = dedupePending([
        ...pending,
        ...Object.entries(state.fields).map(([fieldId, version]) => ({
          guestId,
          installationId: state.installationId,
          fieldId,
          version,
        })),
      ]);
    }
    await fs.rm(guestPluginSecretsDir(persistPath, guestId), { recursive: true, force: true });
    const guests = { ...store.guests };
    delete guests[guestId];
    const changed = guestId in store.guests || state !== undefined
      || pending.length !== store.pendingSecretDeletions.length
      || pending.some((entry, index) => pendingKey(entry) !== pendingKey(store.pendingSecretDeletions[index] ?? {
        guestId: '',
        installationId: '',
        fieldId: '',
        version: '',
      }));
    if (changed) {
      await writeGuestPluginOptionsStoreUnlocked({ guests, secrets: nextSecrets, pendingSecretDeletions: pending }, persistPath);
    }
    if (vault.available && pending.length > 0) {
      const current = changed
        ? await readGuestPluginOptionsStore(persistPath)
        : store;
      await cleanupAfterCommit({ ...current, guests, secrets: nextSecrets, pendingSecretDeletions: pending }, persistPath, vault);
    }
    await removeGuestBindings(persistPath, guestId);
  })
);

export const createGuestPluginOptionsAccess = (
  persistPath,
  refreshManagedConfig,
  onChanged,
  options = {},
) => ({
  get: (guest) => readGuestPluginOptions(guest, persistPath, options.vault),
  set: async (guest, update) => {
    const updated = await updateGuestPluginOptions({ guest, update, persistPath, vault: options.vault, supportsSecrets: options.supportsSecrets?.() ?? true });
    if (!updated.ok) return { ok: false, error: updated.error, message: updated.message };
    const { updated: applied } = await refreshManagedConfig();
    onChanged(guest.id);
    return { ok: true, ...updated.projected, applied };
  },
});

const isActivePluginGuest = (guest) => (
  guest.enabled !== false
  && !guest.enterpriseBlocked?.length
  && isGuestApproved({ requested: requestedGuestCapabilities(guest), granted: guest.capabilityGrants ?? [] })
  && Boolean(guest.opencodePlugin)
  && guest.capabilityGrants?.includes('opencodePlugin') === true
);

export const createGuestPluginEntriesReader = ({
  listGuests,
  optionsPath,
  pluginSecretVault,
  fsPromises = fs,
}) => {
  const readPluginOptions = async (read, fallback) => {
    if (!optionsPath) return fallback;
    try {
      return await read(optionsPath);
    } catch (error) {
      console.warn('[guests] Could not read OpenCode plugin options:', error instanceof Error ? error.message : error);
      return fallback;
    }
  };

  return async () => {
    let guests;
    try {
      guests = await listGuests();
    } catch (error) {
      console.warn('[guests] Could not list extension OpenCode plugins:', error instanceof Error ? error.message : error);
      return [];
    }
    const dataDir = optionsPath ? path.dirname(optionsPath) : null;
    const writeBindings = async (bindings) => {
      if (!dataDir) return bindings.length === 0;
      try {
        await writePluginSecretBindings(dataDir, bindings);
        return true;
      } catch (error) {
        console.warn('[guests] Could not write OpenCode plugin secret bindings:', error instanceof Error ? error.message : error);
        return false;
      }
    };
    if (optionsPath) {
      await flushPendingGuestPluginSecretDeletions(optionsPath, pluginSecretVault).catch((error) => {
        console.warn('[guests] Could not flush pending OpenCode plugin secret deletions:', error instanceof Error ? error.message : error);
      });
    }
    const activePlugins = guests.filter(isActivePluginGuest);
    if (activePlugins.length === 0) {
      await writeBindings([]);
      return [];
    }
    const storedByGuest = await readPluginOptions(async (file) => (await readGuestPluginOptionsStore(file)).guests, {});
    const bindings = [];
    const pendingEntries = [];
    for (const guest of activePlugins) {
      const entry = resolveOpenCodePluginEntry(guest.opencodePlugin);
      if (!entry) continue;
      const directory = await resolveOpenCodePluginFolder(fsPromises, guest.packageRoot, entry);
      if (!directory) continue;
      const secretOptions = GUEST_OPENCODE_PLUGIN_OPTION_SUBSTITUTION.test(directory) || !optionsPath
        ? { markers: {}, binding: null }
        : await readPluginOptions(
          (file) => readGuestPluginSecretOptions(guest, directory, file, pluginSecretVault),
          { markers: {}, binding: null },
        );
      if (secretOptions.binding) bindings.push(secretOptions.binding);
      pendingEntries.push({
        directory,
        options: resolveEffectivePluginOptions(guest, storedByGuest[guest.id]),
        markers: secretOptions.markers,
      });
    }
    const bindingsWritten = await writeBindings(bindings);
    return pendingEntries.map(({ directory, options, markers }) => {
      const effective = { ...options };
      if (bindingsWritten) Object.assign(effective, markers);
      return Object.keys(effective).length > 0 ? { package: directory, options: effective } : directory;
    });
  };
};
