import fs from 'fs';
import os from 'os';
import path from 'path';
import { readMergedSettingsSync } from '../opencode/settings-files.js';
import { parseModelSelection } from '../opencode/config-v2.js';

const settingsFile = () => path.join(
  process.env.OPENCHAMBER_DATA_DIR
    ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'openchamber'),
  'settings.json',
);

export const titleModelOf = (settings) =>
  parseModelSelection(settings?.titleModelOverride, settings?.titleModelVariant);

export const readTitleModel = () =>
  titleModelOf(readMergedSettingsSync({ fs, path, settingsFilePath: settingsFile() }));
