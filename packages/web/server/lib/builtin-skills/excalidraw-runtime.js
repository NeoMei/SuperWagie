import { execFile as execFileCallback } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const execFile = promisify(execFileCallback);

export const EXCALIDRAW_ENV_KEYS = ['SUPERWAGIE_EXCALIDRAW_NODE', 'SUPERWAGIE_EXCALIDRAW_NODE_MODE', 'SUPERWAGIE_EXCALIDRAW_PLAYWRIGHT', 'SUPERWAGIE_EXCALIDRAW_PYTHON'];
const driverIdentity = z.object({ name: z.literal('playwright-core'), version: z.literal('1.64.1') });
const unavailable = () => Object.fromEntries(EXCALIDRAW_ENV_KEYS.map((key) => [key, key.endsWith('_NODE_MODE') ? 'unavailable' : '']));

async function ownedFile(root, relative, executable = false) {
  const filename = path.join(root, relative);
  const resolvedRoot = await fs.realpath(root);
  const resolved = await fs.realpath(filename);
  const inside = path.relative(resolvedRoot, resolved);
  if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside) || resolved.split(path.sep).includes('app.asar')) throw new Error('Excalidraw runtime escapes its physical owner');
  if (!(await fs.stat(resolved)).isFile()) throw new Error('Excalidraw runtime file is missing');
  if (executable && process.platform !== 'win32') await fs.access(resolved, fs.constants.X_OK);
  return filename;
}

async function physicalExecutable(candidate, platform = process.platform) {
  const parsed = z.string().min(1).safeParse(candidate);
  if (!parsed.success || !path.isAbsolute(parsed.data)) throw new Error('Python unavailable');
  const resolved = await fs.realpath(parsed.data);
  if (resolved.split(path.sep).includes('app.asar') || !(await fs.stat(resolved)).isFile()) throw new Error('Python unavailable');
  if (platform !== 'win32') await fs.access(resolved, fs.constants.X_OK);
  return parsed.data;
}

async function probeHostPython({ platform = process.platform, searchPath } = {}) {
  if (searchPath === '') return null;
  const candidates = platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  const env = searchPath !== undefined ? { ...process.env, PATH: searchPath } : process.env;
  for (const command of candidates) {
    try {
      const { stdout } = await execFile(
        command,
        ['-c', 'import sys; sys.stdout.write(sys.executable) if sys.version_info >= (3, 11) else sys.exit(1)'],
        { env, timeout: 2000, windowsHide: true },
      );
      const discovered = stdout.trim();
      if (discovered) return await physicalExecutable(discovered, platform);
    } catch {
      // Try next candidate; fall back to standalone uv route when no host Python 3.11+ exists.
    }
  }
  return null;
}

export async function excalidrawChildEnvironment({ serverDirectory, resourcesPath, executable = process.execPath, electron = Boolean(process.versions.electron), platform = process.platform, pythonExecutable, searchPath } = {}) {
  let owner = resourcesPath;
  // A source checkout can reuse its already prepared desktop resources.
  if (electron && serverDirectory && !serverDirectory.split(path.sep).includes('app.asar') && !await fs.stat(path.join(owner || '', 'superweb')).catch(() => null)) {
    owner = path.resolve(serverDirectory, '../../electron/resources');
  }
  if (!electron && !pythonExecutable) return {};
  try {
    if (!path.isAbsolute(executable) || !(await fs.stat(executable)).isFile()) throw new Error('Application executable unavailable');
    const driverOwner = electron ? owner : path.join(serverDirectory, 'builtin-skills/skills/superweb');
    if (!driverOwner || !(await fs.lstat(driverOwner)).isDirectory()) throw new Error('Owned runtime unavailable');
    let relative = electron ? 'superweb/vendor/node_modules/playwright-core' : 'vendor/node_modules/playwright-core';
    if (!electron && !await fs.stat(path.join(driverOwner, relative)).catch(() => null)) relative = 'node_modules/playwright-core';
    let current = driverOwner;
    for (const segment of relative.split('/')) {
      current = path.join(current, segment);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Driver must be a physical owned directory');
    }
    const driver = path.join(driverOwner, relative);
    driverIdentity.parse(JSON.parse(await fs.readFile(await ownedFile(driverOwner, `${relative}/package.json`), 'utf8')));
    for (const file of ['index.mjs', 'LICENSE', 'NOTICE']) await ownedFile(driver, file);
    if (pythonExecutable !== undefined) {
      const python = await physicalExecutable(pythonExecutable, platform);
      return { SUPERWAGIE_EXCALIDRAW_NODE: executable, SUPERWAGIE_EXCALIDRAW_NODE_MODE: electron ? 'electron' : 'node', SUPERWAGIE_EXCALIDRAW_PLAYWRIGHT: driver, SUPERWAGIE_EXCALIDRAW_PYTHON: python };
    }
    const hostPython = await probeHostPython({ platform, searchPath });
    if (!hostPython) return {};
    return { SUPERWAGIE_EXCALIDRAW_NODE: executable, SUPERWAGIE_EXCALIDRAW_NODE_MODE: 'electron', SUPERWAGIE_EXCALIDRAW_PLAYWRIGHT: driver, SUPERWAGIE_EXCALIDRAW_PYTHON: hostPython };
  } catch { return unavailable(); }
}
