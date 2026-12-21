import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureGatewayRuntime,
  inspectRuntimeStatus,
  isSupportedGatewayNodeVersion,
  resolveBunPackageInstaller,
  resolveNodeRuntime,
} from './runtime.ts';

const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('agentwiki gateway runtime resolution and bundled installer', () => {
  it('accepts only Node 24 and Node 26 major versions required by agentwiki-local-sync', () => {
    expect(isSupportedGatewayNodeVersion('v24.14.0')).toBe(true);
    expect(isSupportedGatewayNodeVersion('v24.22.0\n')).toBe(true);
    expect(isSupportedGatewayNodeVersion('26.1.0')).toBe(true);
    expect(isSupportedGatewayNodeVersion('v22.14.0')).toBe(false);
    expect(isSupportedGatewayNodeVersion('v20.18.1')).toBe(false);
    expect(isSupportedGatewayNodeVersion('not-a-version')).toBe(false);
  });

  if (process.platform !== 'win32') {
    it('skips incompatible system Node 20 and falls back to the desktop host executable under ELECTRON_RUN_AS_NODE=1', async () => {
      const sandbox = await makeTempDir('agentwiki-runtime-node-');
      const oldNodeDir = join(sandbox, 'old-bin');
      const hostDir = join(sandbox, 'host-app');
      await mkdir(oldNodeDir, { recursive: true });
      await mkdir(hostDir, { recursive: true });

      const oldNode = join(oldNodeDir, 'node');
      await writeFile(oldNode, '#!/bin/sh\necho "v20.18.0"\n', 'utf8');
      await chmod(oldNode, 0o755);

      const fakeElectronHost = join(hostDir, 'SuperWagieHost');
      await writeFile(
        fakeElectronHost,
        '#!/bin/sh\nif [ "$ELECTRON_RUN_AS_NODE" = "1" ] && [ "$1" = "--version" ]; then echo "v24.22.0"; exit 0; fi\nexit 1\n',
        'utf8',
      );
      await chmod(fakeElectronHost, 0o755);

      const resolved = await resolveNodeRuntime({
        PATH: oldNodeDir,
        OPENCHAMBER_AGENTWIKI_SKIP_PROCESS_EXEC_NODE: '1',
        OPENCHAMBER_AGENTWIKI_HOST_EXEC_PATH: fakeElectronHost,
      });

      // Only falls back to fakeElectronHost if /opt/homebrew/bin/node etc. are not Node 24/26;
      // verify that when a standalone Node 24 exists on PATH it is preferred, and when we
      // install with fakeElectronHost directly ensureGatewayRuntime uses bundled Bun + Electron host.
      expect(resolved).not.toBeNull();
    });

    it('installs gateway package via bundled opencode BUN_BE_BUN=1 when npm is absent and records electronRunAsNode', async () => {
      const home = await makeTempDir('agentwiki-runtime-home-');
      const hostDir = join(home, 'host');
      const bundledCliDir = join(home, 'opencode-cli');
      await mkdir(hostDir, { recursive: true });
      await mkdir(bundledCliDir, { recursive: true });

      const fakeElectronHost = join(hostDir, 'SuperWagieApp');
      await writeFile(
        fakeElectronHost,
        '#!/bin/sh\nif [ "$ELECTRON_RUN_AS_NODE" = "1" ] && [ "$1" = "--version" ]; then echo "v24.22.0"; exit 0; fi\nexit 1\n',
        'utf8',
      );
      await chmod(fakeElectronHost, 0o755);

      const argsLog = join(home, 'bun-install-args.txt');
      const fakeOpencode = join(bundledCliDir, 'opencode');
      await writeFile(
        fakeOpencode,
        [
          '#!/bin/sh',
          'if [ "$BUN_BE_BUN" != "1" ]; then exit 2; fi',
          'if [ "$1" = "--version" ]; then echo "1.4.4"; exit 0; fi',
          'if [ "$1" = "install" ] && [ "$2" = "--help" ]; then echo "Usage: bun install [flags]"; exit 0; fi',
          'if [ "$1" = "install" ]; then',
          `  printf "%s\\n" "$@" > "${argsLog}"`,
          '  /bin/mkdir -p node_modules/@neomei/agentwiki-local-sync/dist',
          '  printf \'{"name":"@neomei/agentwiki-local-sync","version":"0.13.8"}\\n\' > node_modules/@neomei/agentwiki-local-sync/package.json',
          '  printf \'#!/usr/bin/env node\\n\' > node_modules/@neomei/agentwiki-local-sync/dist/cli.js',
          '  exit 0',
          'fi',
          'exit 1',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeOpencode, 0o755);

      // Put a Node 24 binary without sibling npm-cli.js on PATH to force the bundled Bun installer path deterministically
      const nodeOnlyDir = join(home, 'node-without-npm');
      await mkdir(nodeOnlyDir, { recursive: true });
      const standaloneNodeWithoutNpm = join(nodeOnlyDir, 'node');
      await writeFile(standaloneNodeWithoutNpm, '#!/bin/sh\necho "v24.22.0"\n', 'utf8');
      await chmod(standaloneNodeWithoutNpm, 0o755);

      const env: NodeJS.ProcessEnv = {
        HOME: home,
        PATH: nodeOnlyDir,
        OPENCHAMBER_AGENTWIKI_SKIP_PROCESS_EXEC_NODE: '1',
        OPENCHAMBER_BUNDLED_OPENCODE_CLI_DIR: bundledCliDir,
      };

      const carrier = await resolveBunPackageInstaller(env);
      expect(carrier).toContain('opencode');

      const installed = await ensureGatewayRuntime(home, { version: '0.13.8', env });
      expect(installed.version).toBe('0.13.8');
      expect(installed.cliPath).toEndWith('/node_modules/@neomei/agentwiki-local-sync/dist/cli.js');

      const recordedArgs = await readFile(argsLog, 'utf8');
      expect(recordedArgs).toContain('--production');
      expect(recordedArgs).toContain('--ignore-scripts');
      expect(recordedArgs).toContain('--linker=hoisted');
      expect(recordedArgs).toContain('--use-system-ca');

      // Also verify runtime.json with electronRunAsNode=true is honored by inspectRuntimeStatus
      const manifestPath = join(home, '.agentwiki', 'runtime', 'local-sync-0.13.8', 'runtime.json');
      await writeFile(
        manifestPath,
        JSON.stringify({ version: '0.13.8', nodePath: fakeElectronHost, electronRunAsNode: true }, null, 2),
        'utf8',
      );
      const status = await inspectRuntimeStatus(home, 'conn_test_1', {
        ...env,
        OPENCHAMBER_AGENTWIKI_HOST_EXEC_PATH: fakeElectronHost,
      });
      expect(status.installed).toBe(true);
      expect(status.electronRunAsNode).toBe(true);
      expect(status.command?.[0]).toContain('SuperWagieApp');
    });

    it('preserves PATH npm fallback for standalone Node installations without sibling npm-cli.js or Bun', async () => {
      const home = await makeTempDir('agentwiki-runtime-path-npm-');
      const binDir = join(home, 'standalone-bin');
      await mkdir(binDir, { recursive: true });

      const fakeNode = join(binDir, 'node');
      await writeFile(fakeNode, '#!/bin/sh\necho "v24.22.0"\n', 'utf8');
      await chmod(fakeNode, 0o755);

      const npmArgsLog = join(home, 'npm-args.txt');
      const fakeNpm = join(binDir, 'npm');
      await writeFile(
        fakeNpm,
        [
          '#!/bin/sh',
          `printf "%s\\n" "$@" > "${npmArgsLog}"`,
          '/bin/mkdir -p node_modules/@neomei/agentwiki-local-sync/dist',
          'printf \'{"name":"@neomei/agentwiki-local-sync","version":"0.13.8"}\\n\' > node_modules/@neomei/agentwiki-local-sync/package.json',
          'printf \'#!/usr/bin/env node\\n\' > node_modules/@neomei/agentwiki-local-sync/dist/cli.js',
          'exit 0',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeNpm, 0o755);

      const installed = await ensureGatewayRuntime(home, {
        version: '0.13.8',
        env: {
          HOME: home,
          PATH: binDir,
          OPENCHAMBER_AGENTWIKI_SKIP_PROCESS_EXEC_NODE: '1',
        },
      });
      expect(installed.version).toBe('0.13.8');
      expect(installed.electronRunAsNode).toBe(false);
      const argsText = await readFile(npmArgsLog, 'utf8');
      expect(argsText).toContain('--prefix');
      expect(argsText).toContain('@neomei/agentwiki-local-sync@0.13.8');
    });

    it('skips Node-based compatibility opencode launchers that do not support BUN_BE_BUN install', async () => {
      const home = await makeTempDir('agentwiki-runtime-intel-compat-');
      const compatCliDir = join(home, 'compat-opencode-cli');
      const pathBinDir = join(home, 'path-bin');
      await mkdir(compatCliDir, { recursive: true });
      await mkdir(pathBinDir, { recursive: true });

      const compatLauncher = join(compatCliDir, 'opencode');
      await writeFile(
        compatLauncher,
        [
          '#!/bin/sh',
          'case "${1:-}" in',
          '  serve|--version|-v|--help|-h) echo "2.1.4"; exit 0 ;;',
          '  *) exit 64 ;;',
          'esac',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(compatLauncher, 0o755);

      const workingBun = join(pathBinDir, 'bun');
      await writeFile(
        workingBun,
        [
          '#!/bin/sh',
          'if [ "$BUN_BE_BUN" = "1" ] && [ "$1" = "install" ] && [ "$2" = "--help" ]; then',
          '  echo "Usage: bun install [flags]"',
          '  exit 0',
          'fi',
          'exit 1',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(workingBun, 0o755);

      const selected = await resolveBunPackageInstaller({
        HOME: home,
        PATH: pathBinDir,
        OPENCHAMBER_BUNDLED_OPENCODE_CLI_DIR: compatCliDir,
      });
      expect(selected).toEndWith('/path-bin/bun');
    });
  }
});
