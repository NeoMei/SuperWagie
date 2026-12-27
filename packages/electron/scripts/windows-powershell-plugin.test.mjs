import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { findPackageJSON } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { rewriteWindowsShell } from './windows-powershell-plugin.mjs';

const server = fs.realpathSync(findPackageJSON('@opencode/server', import.meta.url));
const core = path.dirname(findPackageJSON('@opencode/core', server));
const { args: shellArgs } = await import(pathToFileURL(path.join(core, 'dist/shell/select.js')).href);
const argsLine = 'const args = args2(invocation.shell, invocation.command);';
const template = `// src/shell.ts
${argsLine}
args`;

const launch = (invocation, local = true) =>
  vm.runInNewContext(rewriteWindowsShell(template), { args2: shellArgs, invocation, target: { local } });

test('the installed core has one matching shell launch site', () => {
  const chunks = path.join(core, 'dist/chunks');
  const matched = fs.readdirSync(chunks).filter((name) => name.endsWith('.js')
    && rewriteWindowsShell(fs.readFileSync(path.join(chunks, name), 'utf8')) !== undefined);
  assert.equal(matched.length, 1);
});

test('only local PowerShell launch arguments change, leaving the approved command intact', () => {
  const command = "Write-Output '犇马✓'\r\nWrite-Output \"$env:COMPUTERNAME\" # trailing comment";
  const input = Object.freeze({ command, shell: 'pwsh.exe' });
  const args = launch(input);
  assert.deepEqual(Array.from(args.slice(0, -1)), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.ok(args.at(-1).startsWith('[Console]::OutputEncoding'));
  assert.ok(args.at(-1).endsWith('\r\n' + command));
  assert.equal(launch(input, false).at(-1), command);
  assert.equal(launch({ command, shell: 'cmd' }).at(-1), command);
  assert.equal(launch({ command, shell: 'bash' }).at(-1), command);
});

test('rejects source drift and ignores unrelated chunks', () => {
  assert.equal(rewriteWindowsShell(argsLine), undefined);
  assert.throws(() => rewriteWindowsShell('// src/shell.ts\nconst args = build(input);'), /Shell.create/);
  assert.throws(() => rewriteWindowsShell(template + argsLine), /Shell.create/);
});

for (const shell of ['powershell.exe', 'pwsh.exe']) {
  test(`${shell} preserves default pipeline and console output with no BOM and retains the exit code`,
    { skip: process.platform !== 'win32' }, () => {
      const command = "Write-Output '首行 犇马✓'\r\n[Console]::WriteLine('第二行')\r\nexit 17";
      const result = spawnSync(shell, Array.from(launch({ shell, command })), { windowsHide: true, timeout: 20000 });
      assert.ifError(result.error);
      assert.equal(result.status, 17, result.stderr.toString());
      assert.deepEqual(result.stdout, Buffer.from('首行 犇马✓\r\n第二行\r\n'));
    });
}
