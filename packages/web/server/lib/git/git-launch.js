import os from 'node:os';
import path from 'node:path';

export const GIT_LAUNCH_DIRECTORY = os.tmpdir();

export const gitArgsIn = (directory, args) => ['-C', path.resolve(directory), ...args];
