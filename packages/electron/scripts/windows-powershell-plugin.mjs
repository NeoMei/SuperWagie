import fs from 'node:fs/promises';

// Shell.create has already run the hooks and permission checks here. Change only
// the local -Command argument, so history and remote jobs keep the user's text.
const launch = /const args = args\d*\(invocation\.shell, invocation\.command\);/g;
const utf8 = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\r\n';

// Declarations must come first. Let PowerShell parse the original script in a
// separate block, then dot-source it in the command scope. A successful call
// can hide a failed last pipeline, so preserve -Command's implicit exit 1
// inside the block. Named blocks cannot have statements appended to them.
const declaration = /(?:^|[\s>\]])(?:using|param|dynamicparam|begin|process|end|clean)(?=[\s({<#])/i;
const open = ". (& {\r\n  $source = '";
const close = `'
  $block = [scriptblock]::Create($source)
  if ($block.Ast.EndBlock.Unnamed) {
    return [scriptblock]::Create($source + '
if (-not $?) { exit 1 }')
  }
  return $block
})`.replaceAll('\n', '\r\n');

export const rewriteWindowsShell = (source) => {
  if (!source.includes('// src/shell.ts\n')) return undefined;
  if (source.match(launch)?.length !== 1) throw new Error('Cannot identify the OpenCode Shell.create launch');
  return source.replace(launch, (line) => `${line}
    if (target.local && args.length === 5 && args[3] === "-Command") {
      const command = args[4];
      // PowerShell recognizes both straight and typographic single quotes.
      args[4] = ${JSON.stringify(utf8)} + (${declaration}.test(command)
        ? ${JSON.stringify(open)} + command.replace(/['\u2018-\u201b]/g, "$&$&") + ${JSON.stringify(close)}
        : command);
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
