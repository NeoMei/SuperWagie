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
  const command = "Write-Output '犇马✓'\r\nGet-Process -Id $PID\r\nWrite-Output \"$env:COMPUTERNAME\" # trailing comment";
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

const hosts = process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh'];
for (const shell of hosts) {
  const skip = process.platform !== 'win32' && !process.env.SUPERWAGIE_TEST_POWERSHELL;
  const run = (command) => {
    const executable = process.platform === 'win32' ? shell : process.env.SUPERWAGIE_TEST_POWERSHELL;
    const result = spawnSync(executable, Array.from(launch({ shell, command })), { windowsHide: true, timeout: 20000 });
    assert.ifError(result.error);
    return result;
  };
  const newline = process.platform === 'win32' ? '\r\n' : '\n';
  test(`${shell} preserves default pipeline and console output with no BOM and retains the exit code`,
    { skip }, () => {
      const result = run("Write-Output '首行 犇马✓'\r\n[Console]::WriteLine('第二行')\r\nexit 17");
      assert.equal(result.status, 17, result.stderr.toString());
      assert.deepEqual(result.stdout, Buffer.from(`首行 犇马✓${newline}第二行${newline}`));
    });
  test(`${shell} preserves leading using and param declarations and quoting`, { skip }, () => {
    const result = run([
      '# leading comment',
      'using namespace System.IO',
      '[CmdletBinding()]',
      "param([string] $name = '犇马''s✓')",
      '[Path]::GetFileName("dir/$name")',
      'Write-Output "‘中文’"',
      '# trailing comment',
    ].join('\r\n'));
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.from(`犇马's✓${newline}‘中文’${newline}`));
  });
  test(`${shell} preserves a top-level parameter block and an implicit failure`, { skip }, () => {
    const result = run("param($value = '犇马✓')\r\nWrite-Output $value\r\nWrite-Error 'expected'");
    assert.deepEqual(result.stdout, Buffer.from(`犇马✓${newline}`));
    assert.equal(result.status, 1);
    assert.match(result.stderr.toString(), /expected/);
    assert.doesNotMatch(result.stderr.toString(), /CommandNotFoundException|param:/);
  });
  test(`${shell} accepts named script blocks`, { skip }, () => {
    const result = run("param($word = '犇马✓')\r\nend { Write-Output $word }");
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.from(`犇马✓${newline}`));
  });
}
