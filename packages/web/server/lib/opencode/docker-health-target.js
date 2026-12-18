import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { isString } from '../shared/guards.js';

export function publishDockerHealthTarget(server, targetPath) {
  if (!targetPath) return undefined;

  const instanceId = randomUUID();
  server.once('listening', () => {
    const bound = server.address();
    if (bound === null || isString(bound)) return;
    try {
      writeFileSync(targetPath, JSON.stringify({
        address: bound.address,
        port: bound.port,
        instanceId,
      }), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      console.warn('Could not publish the Docker health target:', error);
    }
  });
  return instanceId;
}
