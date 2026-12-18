import { isRecord } from '../shared/guards.js';
import { createPoolRuntime } from './runtime.js';

export function createPoolServer(dataDir, local, workflows, client, settings, changed) {
  const enabled = async () => (await settings()).agentControlToolEnabled !== false;
  const pools = createPoolRuntime({
    dataDir,
    local,
    postSynthetic: local.postSynthetic,
    changed,
    enabled,
    ownerDirectory: async (sessionID) => {
      const owner = await client().session.get({ sessionID });
      const link = owner.metadata?.openchamber;
      if (owner.parentID || (isRecord(link) && link.kind === 'workflow-agent')) throw new Error('Only a primary session can own a pool');
      return owner.location.directory;
    },
  });
  return {
    ...pools,
    shutdown() {
      pools.shutdown();
      return workflows?.shutdown?.();
    },
  };
}
