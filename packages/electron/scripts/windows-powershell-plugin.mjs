import fs from 'node:fs/promises';

// Shell.create has already run the hooks and permission checks here. Change only
// the local -Command argument, so history and remote jobs keep the user's text.
const launch = /const args = args\d*\(invocation\.shell, invocation\.command\);/g;
const utf8 = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\r\n';

export const rewriteWindowsShell = (source) => {
  if (!source.includes('// src/shell.ts\n')) return undefined;
  if (source.match(launch)?.length !== 1) throw new Error('Cannot identify the OpenCode Shell.create launch');
  return source.replace(launch, (line) => `${line}
    if (target.local && args.length === 5 && args[3] === "-Command") {
      args[4] = ${JSON.stringify(utf8)} + args[4];
    }`);
};

export const windowsPowerShellPlugin = (rewritten) => ({
  name: 'opencode-windows-powershell',
  setup(build) {
    build.onLoad({ filter: /[/\\]@opencode[/\\]core[/\\]dist[/\\]chunks[/\\][^/\\]+\.js$/ }, async ({ path }) => {
      const contents = rewriteWindowsShell(await fs.readFile(path, 'utf8'));
      if (contents === undefined) return undefined;
      rewritten.add(path);
      return { loader: 'js', contents };
    });
  },
});
