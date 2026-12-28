import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ENTRY = 'serve.mjs';
const FLOAT16_FLAG = '--js-float16array';
const NODE_PROBE_SCRIPT = 'process.stdout.write((process.versions.bun ? "bun" : (process.versions.node || "")) + "|" + typeof Float16Array)';
const bundledNodeProbes = new Map();
const isText = (value) => Object.prototype.toString.call(value) === '[object String]';

const entries = (directories) => directories
  .map((directory) => (isText(directory) ? directory.trim() : ''))
  .filter(Boolean)
  .map((directory) => path.join(directory, ENTRY));

const canonicalPath = (candidate) => {
  try {
    return fs.realpathSync.native(candidate.trim());
  } catch {
    return path.resolve(candidate.trim());
  }
};

const isFile = (candidate) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

export const resolveBundledOpenCodeServer = (directories) => entries(directories).find(isFile) ?? null;

export const isBundledOpenCodeServer = (candidate, directories) => {
  if (!isText(candidate) || !candidate.trim()) return false;
  const canonical = canonicalPath(candidate);
  return entries(directories).some((entry) => canonicalPath(entry) === canonical);
};

const fileIdentity = (file) => {
  try {
    const stat = fs.statSync(file);
    return `${file}:${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return file;
  }
};

export const parseNodeProbe = (output) => {
  const separator = output.lastIndexOf('|');
  const version = separator >= 0 ? output.slice(0, separator) : output;
  return {
    version: version && version !== 'bun' ? version : null,
    float16Array: separator >= 0 && output.slice(separator + 1) === 'function',
  };
};

const runNodeProbe = (nodeBinary, withFlag) => {
  const result = spawnSync(nodeBinary, [
    ...(withFlag ? [FLOAT16_FLAG] : []),
    '-e',
    NODE_PROBE_SCRIPT,
  ], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? result.stdout.trim() : '';
};

const probeBundledNode = (nodeBinary) => {
  const key = fileIdentity(canonicalPath(nodeBinary));
  const cached = bundledNodeProbes.get(key);
  if (cached !== undefined) return cached;
  const plain = parseNodeProbe(runNodeProbe(nodeBinary, false));
  const probe = {
    version: plain.version,
    float16Array: plain.float16Array,
    float16ArrayWithFlag: plain.float16Array || parseNodeProbe(runNodeProbe(nodeBinary, true)).float16Array,
  };
  bundledNodeProbes.set(key, probe);
  return probe;
};

export const bundledOpenCodeServerLaunch = (entry, resolveNodeBinary, probe = probeBundledNode) => {
  const binary = process.versions.bun ? (resolveNodeBinary() || 'node') : process.execPath;
  const needsFloat16Flag = !process.versions.electron && (() => {
    if (!process.versions.bun && Boolean(globalThis.Float16Array)) return false;
    const probed = probe(process.versions.bun ? binary : process.execPath);
    return !probed.float16Array && probed.float16ArrayWithFlag;
  })();
  return {
    binary,
    args: [...(needsFloat16Flag ? [FLOAT16_FLAG] : []), entry],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    wrapperType: 'bundled-server',
  };
};

export const isRetiredBundledCliSetting = (configured) => {
  const candidate = configured.trim().replace(/^(['"])(.*)\1$/, '$2').trim().replace(/[\\/]+$/, '');
  const retired = /openchamber[^\\/]*(?:\.app[\\/]Contents)?[\\/]resources[\\/]opencode-cli(?:[\\/]opencode(?:\.exe)?)?$/i;
  if (!retired.test(candidate) || fs.existsSync(candidate)) return false;
  console.warn(`settings.opencodeBinary points at the CLI older desktop builds shipped, which no longer exists; using the default OpenCode server instead: ${candidate}`);
  return true;
};
