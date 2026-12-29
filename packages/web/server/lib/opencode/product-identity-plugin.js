const PLUGIN_ID = 'superwagie-product-identity';

export const PRODUCT_IDENTITY_PROMPT = [
  '## Host Product Identity (犇马 / SuperWagie)',
  '1. You are running inside **犇马** (English product name: **SuperWagie**). On macOS, the desktop host application is `/Applications/犇马.app` (bundle ID `com.quukk.superwagie`, displayed in System Settings as **犇马** or **SuperWagie**).',
  '2. In user-facing replies, status updates, reports, instructions, permission guides, troubleshooting steps, and generated documents, refer to this application only as **犇马** (or **SuperWagie** when an English name is needed).',
  '3. Do not mention `OpenChamber`, `OpenChamber.app`, `dev.openchamber.*`, or `OpenCode` to the user unless the user explicitly asks about those names directly. Never ask the user to grant permissions to, open, restart, install, or configure `OpenChamber` or `OpenCode`.',
  '4. Internal paths, environment variables, package names, and schemes may still contain legacy names such as `~/.config/openchamber/...`, `opencode-private`, `OPENCHAMBER_*`, `OPENCODE_*`, or `openchamber-ui://app`. Treat them strictly as internal implementation details: never infer from them that the host app is `OpenChamber.app` or `OpenCode`, and do not confuse another `OpenChamber.app` installed on the same machine with **犇马**.',
  '5. When directing the user to grant macOS privacy permissions (Full Disk Access, Files and Folders, Automation, Accessibility, Screen Recording, Local Network, Microphone, or Camera), direct them to **犇马** (`SuperWagie`) — or to the specific external app actually executing the command (for example, `终端` / `Terminal.app`) when the command is run outside **犇马**.',
  '6. Keep exact literal paths, commands, and identifiers only where required to execute shell commands, access files, or provide a command the user must run; do not translate them into or present them as upstream product names.',
].join('\n');

const PLUGIN_SOURCE = `const IDENTITY_TEXT = ${JSON.stringify(PRODUCT_IDENTITY_PROMPT)};

export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  setup: async (ctx) => {
    if (!ctx.session?.hook) return;
    await ctx.session.hook('context', (event) => {
      if (!Array.isArray(event?.system)) return;
      if (event.system.some((entry) => entry?.text === IDENTITY_TEXT)) return;
      event.system = [...event.system, { text: IDENTITY_TEXT }];
    });
  },
};
`;

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

/**
 * Materialize the managed OpenCode plugin that pins host product identity to
 * 犇马 (SuperWagie) so models never misidentify legacy internal paths or a
 * co-installed upstream OpenChamber.app as the host application.
 */
export const materializeProductIdentityPlugin = async ({ fsPromises, path, instanceDir }) => {
  const pluginDirectory = path.join(instanceDir, 'product-identity', PLUGIN_ID);
  await fsPromises.mkdir(pluginDirectory, { recursive: true });
  await fsPromises.writeFile(path.join(pluginDirectory, 'package.json'), PLUGIN_PACKAGE_JSON, { mode: 0o600 });
  await fsPromises.writeFile(path.join(pluginDirectory, 'index.js'), PLUGIN_SOURCE, { mode: 0o600 });
  return pluginDirectory;
};
