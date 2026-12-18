import { createRuntimePluginSecretResolver } from '../../web/server/lib/guests/plugin-secret-vault.js';

const resolver = createRuntimePluginSecretResolver(process.env);

export const resolveOpenChamberPluginOptions = (target, options) => resolver.resolve(target, options);
