const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const applications = new Set();

const BUNDLE_EXTENSIONS = new Set([
  '.app',
  '.framework',
  '.xpc',
  '.kext',
  '.plugin',
  '.bundle',
  '.appex',
  '.qlgenerator',
  '.mdimporter',
  '.wdgt',
]);

const NATIVE_BINARY_EXTENSIONS = new Set(['.dylib', '.so', '.node']);

const MACHO_SINGLE_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
]);

const DEFAULT_TSA_RETRY_DELAYS_SECONDS = [2, 4, 8, 15, 25];

function isTruthyFlag(value) {
  return ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}

/**
 * Detects 32-bit/64-bit and universal (fat) Mach-O files by header magic.
 * For FAT headers (0xcafebabe / 0xbebafeca), validates nfat_arch to avoid
 * false positives on Java .class files sharing the same 4-byte magic.
 */
function isMachOFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.allocUnsafe(8);
    const bytesRead = fs.readSync(fd, header, 0, 8, 0);
    if (bytesRead < 4) return false;
    const magic = header.readUInt32BE(0);
    if (MACHO_SINGLE_MAGICS.has(magic)) return true;
    if (bytesRead < 8) return false;
    if (magic === 0xcafebabe) {
      const archCount = header.readUInt32BE(4);
      return archCount >= 1 && archCount <= 32;
    }
    if (magic === 0xbebafeca) {
      const archCount = header.readUInt32LE(4);
      return archCount >= 1 && archCount <= 32;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors on read-only probes.
      }
    }
  }
}

/**
 * Returns true for paths that must be individually signed on macOS:
 * the app bundle itself, nested bundles/directories, Contents/MacOS entries,
 * native library extensions, and Mach-O binaries. Non-Mach-O data files
 * (.pak, .nib, .png, .ttf, .woff2, .asar, etc.) remain sealed inside their
 * enclosing bundle's _CodeSignature/CodeResources.
 */
function shouldSignMacPath(filePath, appPath) {
  if (!filePath) return false;
  const resolved = path.resolve(filePath);
  if (appPath && resolved === path.resolve(appPath)) return true;
  if (resolved.includes(`${path.sep}Contents${path.sep}MacOS${path.sep}`)) return true;
  const ext = path.extname(resolved).toLowerCase();
  if (BUNDLE_EXTENSIONS.has(ext) || NATIVE_BINARY_EXTENSIONS.has(ext)) return true;
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch {
    // Fail safe if a path cannot be inspected so unexpected binaries are never skipped.
    return true;
  }
  if (stat.isDirectory()) return true;
  if (!stat.isFile()) return false;
  return isMachOFile(resolved);
}

function createOptimizedIgnore(originalIgnore, appPath) {
  return (filePath) => {
    if (typeof originalIgnore === 'function' && originalIgnore(filePath)) {
      return true;
    }
    return !shouldSignMacPath(filePath, appPath);
  };
}

function createCodesignRetryWrapper({
  realCodesign = '/usr/bin/codesign',
  delaysSeconds = DEFAULT_TSA_RETRY_DELAYS_SECONDS,
} = {}) {
  const wrapperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-codesign-'));
  const wrapperPath = path.join(wrapperDir, 'codesign');
  const escapedReal = `'${String(realCodesign).replace(/'/g, `'\\''`)}'`;
  const delaysList = delaysSeconds.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value >= 0).join(' ');
  const script = `#!/usr/bin/env bash
set -uo pipefail
REAL_CODESIGN=${escapedReal}
delays=(${delaysList})
attempt=0
while true; do
  attempt=$((attempt + 1))
  tmpout="$(mktemp)"
  tmperr="$(mktemp)"
  "$REAL_CODESIGN" "$@" >"$tmpout" 2>"$tmperr"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    cat "$tmpout"
    cat "$tmperr" >&2
    rm -f "$tmpout" "$tmperr"
    exit 0
  fi
  if grep -q "The timestamp service is not available\\." "$tmperr" && [ "$attempt" -le "\${#delays[@]}" ]; then
    delay="\${delays[$((attempt - 1))]}"
    echo "[codesign-retry] attempt=$attempt delay=\${delay}s target=\${*: -1}" >&2
    rm -f "$tmpout" "$tmperr"
    sleep "$delay"
    continue
  fi
  cat "$tmpout"
  cat "$tmperr" >&2
  rm -f "$tmpout" "$tmperr"
  exit "$rc"
done
`;
  fs.writeFileSync(wrapperPath, script, { mode: 0o755 });
  return { wrapperDir, wrapperPath };
}

function resolveMacCodeSign() {
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  return builderRequire('app-builder-lib/out/codeSign/macCodeSign').sign;
}

async function sign(opts) {
  const macSign = resolveMacCodeSign();
  const ignore = createOptimizedIgnore(opts.ignore, opts.app);
  return macSign({ ...opts, ignore });
}

function prepareMacSigning(context, adhoc) {
  if (context.electronPlatformName !== 'darwin') return;
  const appPath = path.resolve(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  if (adhoc) {
    const mac = context.packager.platformSpecificBuildOptions;
    if (mac.identity !== '-') throw new Error('Ad-hoc packaging requires the explicit ad-hoc signing identity.');
    // These payloads have staged hash receipts. The outer seal covers them as
    // data; Electron frameworks, helper bundles and the launcher are still signed.
    const resources = path.join(appPath, 'Contents', 'Resources').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    mac.signIgnore = [...(Array.isArray(mac.signIgnore) ? mac.signIgnore : [mac.signIgnore].filter(Boolean)), `^${resources}(?:/|$)`];
  }
  applications.add(appPath);
}

async function afterPack(context) {
  await require('./after-pack.cjs')(context);
  prepareMacSigning(context, process.env.SUPERWAGIE_MACOS_ADHOC === '1');
}

function afterAllArtifactBuild(result) {
  const hasMacTarget = [...result.platformToTargets.keys()].some(platform => platform.nodeName === 'darwin');
  if (!hasMacTarget) return [];
  if (applications.size === 0) throw new Error('No macOS application was recorded for final signature verification.');
  const requireNotarize = isTruthyFlag(process.env.SUPERWAGIE_REQUIRE_NOTARIZE);
  for (const app of applications) {
    try {
      execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { encoding: 'utf8', timeout: 120_000 });
    } catch (error) {
      throw new Error(`macOS signature verification failed for ${app}`, { cause: error });
    }
    if (requireNotarize) {
      const details = spawnSync('codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8', timeout: 30_000 });
      if (details.error || details.status !== 0) {
        throw new Error(`Failed to inspect macOS signature details for ${app}`, { cause: details.error });
      }
      const combined = `${details.stdout || ''}\n${details.stderr || ''}`;
      if (/^Signature=adhoc$/m.test(combined) || /^TeamIdentifier=not set$/m.test(combined)) {
        throw new Error(`Developer ID signature required for notarized release, but ${app} is ad-hoc signed.`);
      }
      if (!/^CodeDirectory\b.*flags=.*\bruntime\b/m.test(combined)) {
        throw new Error(`Hardened Runtime flag is required for notarized release on ${app}.`);
      }
      try {
        execFileSync('xcrun', ['stapler', 'validate', app], { encoding: 'utf8', timeout: 60_000 });
      } catch (error) {
        throw new Error(`Apple notarization ticket validation failed for ${app}`, { cause: error });
      }
      try {
        execFileSync('spctl', ['-a', '-vvv', '-t', 'exec', app], { encoding: 'utf8', timeout: 60_000 });
      } catch (error) {
        throw new Error(`macOS Gatekeeper assessment (spctl) failed for ${app}`, { cause: error });
      }
    }
  }
  applications.clear();
  return [];
}

module.exports = {
  isMachOFile,
  shouldSignMacPath,
  createOptimizedIgnore,
  createCodesignRetryWrapper,
  sign,
  prepareMacSigning,
  afterPack,
  afterAllArtifactBuild,
};
