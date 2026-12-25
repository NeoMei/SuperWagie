import path from 'node:path';
import { z } from 'zod';

import { createDesktopWindows, readDesktopWindowsSync } from '@openchamber/web/server/lib/nodes/windows.js';

import { buildStoredHostEntry } from './desktop-hosts-storage.mjs';

const identitySchema = z.object({
  nodeId: z.string().min(1).optional(),
  serverId: z.string().min(1).optional(),
});

const withIdentity = (entry, built) => {
  if (!built) return null;
  const parsed = identitySchema.safeParse(entry);
  if (parsed.success) {
    if (parsed.data.nodeId) built.nodeId = parsed.data.nodeId;
    if (parsed.data.serverId) built.serverId = parsed.data.serverId;
  }
  return built;
};

const storedHosts = (entries) => (Array.isArray(entries) ? entries : []).map((entry) => withIdentity(entry, buildStoredHostEntry(entry))).filter(Boolean);

const machinesDirectory = (settingsFilePath) => path.join(path.dirname(settingsFilePath), 'nodes');

export const createDesktopMachines = ({ settingsFilePath, sanitizeSshInstance, onWindowsChanged = () => {}, onMachinesRemoved = () => {}, log = console }) => {
  const directory = machinesDirectory(settingsFilePath);
  const windows = createDesktopWindows({ directory });
  const read = () => {
    try {
      return readDesktopWindowsSync(directory);
    } catch (error) {
      log.warn?.(`[machines] the saved machines could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return { hosts: [], sshInstances: [] };
    }
  };

  const importFromSettings = async (root) => {
    const hosts = storedHosts(root?.desktopHosts);
    const sshInstances = (Array.isArray(root?.desktopSshInstances) ? root.desktopSshInstances : []).flatMap((instance) => {
      try {
        return [sanitizeSshInstance(instance)];
      } catch {
        return [];
      }
    });
    if (hosts.length === 0 && sshInstances.length === 0) return;
    await windows.importDesktopSettings({ hosts, sshInstances });
    onWindowsChanged();
  };

  const changed = (write) => async (...args) => {
    const removed = await write(...args);
    if (Array.isArray(removed) && removed.length > 0) onMachinesRemoved(removed);
    onWindowsChanged();
  };

  return {
    readHosts: () => storedHosts(read().hosts),
    writeHosts: changed((hosts) => windows.writeHosts(storedHosts(hosts))),
    importFromSettings,
    sshStore: {
      readInstances: () => read().sshInstances,
      setInstances: changed((instances) => windows.setSshInstances(instances)),
      updateHostRuntime: changed((id, label, url, clientToken) => windows.updateSshHostRuntime(id, label, url, clientToken)),
      persistLocalPort: (id, port) => windows.persistSshLocalPort(id, port),
    },
  };
};
