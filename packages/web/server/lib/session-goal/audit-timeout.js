import fs from 'fs';
import os from 'os';
import path from 'path';

import { readMergedSettingsSync } from '../opencode/settings-files.js';

const OPENCHAMBER_SETTINGS_FILE = path.join(
  process.env.OPENCHAMBER_DATA_DIR
    ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'openchamber'),
  'settings.json',
);

export const readGoalSettingsFile = () => readMergedSettingsSync({ fs, path, settingsFilePath: OPENCHAMBER_SETTINGS_FILE });

export const readAuditTimeoutMs = (settings = readGoalSettingsFile()) => {
  const { sessionGoalAuditTimeout: mode, sessionGoalAuditTimeoutSeconds: seconds = 60 } = settings;
  if (mode === 'custom' && Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600) return seconds * 1000;
  return undefined;
};
