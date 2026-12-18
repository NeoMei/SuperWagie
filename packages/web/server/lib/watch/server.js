import { OpenChamberControlError } from '../openchamber-control/error.js';
import { isString } from '../shared/guards.js';
import { createWatchRuntime } from './runtime.js';

export const createWatchServer = ({ readSettings, client, broadcast, ...options }) => {
  const readUsage = async (providerId) => {
    const settings = await readSettings().catch(() => null);
    if (settings?.agentUsageToolEnabled !== true) {
      throw new OpenChamberControlError('The usage tool is turned off in SuperWagie settings', 403);
    }
    const quota = await import('../quota/index.js');
    const result = await quota.fetchQuotaForProvider(providerId);
    if (!result) return undefined;
    const { accountLabel: _accountLabel, ...reading } = result;
    return reading;
  };
  const runtime = createWatchRuntime({
    ...options,
    onDeferred: (sessionId) => broadcast({ type: 'openchamber:watch-changed', properties: { sessionId } }),
    send: async (batch) => {
      await client().session.synthetic({ ...batch, delivery: 'steer', resume: true }, { signal: AbortSignal.timeout(15_000) });
    },
    readUsage,
  });
  const processPayload = (event) => {
    if ((event.type === 'session.deleted' || event.type === 'session.archived') && isString(event.properties?.sessionID)) {
      runtime.remove(event.properties.sessionID, event.type === 'session.deleted');
    }
  };
  return { ...runtime, processPayload };
};
