import fs from 'node:fs/promises';
import path from 'node:path';
import { parseManifestJson } from '@openchamber/sdk/schemas';
import { updateExtensionStore } from './persist.js';

export const isMissingOwner = async (root) => {
  try {
    await fs.lstat(root);
    return false;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
};

export const pinLegacyInstallations = (persistPath) => updateExtensionStore(persistPath, async (store) => {
  const installedIds = { ...store.installedIds };
  const claims = new Map();
  for (const root of store.paths) {
    if (installedIds[root]) continue;
    const raw = await fs.readFile(path.join(root, 'package.json'), 'utf8').catch(() => null);
    if (!raw) continue;
    const parsed = parseManifestJson(raw);
    if (!parsed.ok) continue;
    const id = parsed.manifest.contributes.panel.id;
    claims.set(id, [...(claims.get(id) ?? []), root]);
  }
  const reserved = new Set(Object.values(installedIds));
  for (const [id, roots] of claims) {
    const [root] = roots;
    if (root && roots.length === 1 && !reserved.has(id)) installedIds[root] = id;
  }
  return Object.keys(installedIds).length > Object.keys(store.installedIds ?? {}).length
    ? { ...store, installedIds }
    : store;
});
