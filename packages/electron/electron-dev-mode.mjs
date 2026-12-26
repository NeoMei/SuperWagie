export const resolveElectronDevMode = (env = {}) => {
  const requestedBundledUi = env.OPENCHAMBER_ELECTRON_USE_BUNDLED_UI === '1';
  const requestedHmr = env.OPENCHAMBER_ELECTRON_AUTO_START_HMR === '1';
  const startHmr = requestedHmr && !requestedBundledUi;

  return {
    startHmr,
    useBundledUi: requestedBundledUi || !startHmr,
  };
};
import fs from 'node:fs';
import path from 'node:path';
import { prepareDesktopOpenCodeEnvironment } from '../web/server/lib/opencode/desktop-private-runtime.js';


export const resolveElectronDevEnvironment = ({ env, electronDir }) => {
  const directory = path.join(electronDir, 'resources', 'opencode-cli');
  const binary = path.join(directory, process.platform === 'win32' ? 'opencode.exe' : 'opencode');
  if (!fs.existsSync(binary)) {
    throw new Error(`[electron:dev] bundled OpenCode CLI missing at ${binary}. Run bun run --cwd packages/electron prepare:opencode-cli to stage it.`);
  }
  const cuaDir = path.join(electronDir, 'resources', 'cua-driver');
  const bskDir = path.join(electronDir, 'resources', 'browserskill');
  const superPilotDir = path.join(electronDir, 'resources', 'superpilot');
  const nextEnv = {
    ...env,
    OPENCHAMBER_BUNDLED_OPENCODE_CLI_DIR: directory,
  };
  if (fs.existsSync(path.join(cuaDir, 'manifest.json'))) {
    nextEnv.OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR = cuaDir;
  }
  if (fs.existsSync(path.join(bskDir, 'manifest.json'))) {
    nextEnv.OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR = bskDir;
  }
  if (fs.existsSync(path.join(superPilotDir, 'manifest.json'))) {
    nextEnv.OPENCHAMBER_BUNDLED_SUPERPILOT_DIR = superPilotDir;
  }
  return prepareDesktopOpenCodeEnvironment({ env: nextEnv });
};
