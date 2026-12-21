const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const applications = new Set();

function isTruthyFlag(value) {
  return ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());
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

module.exports = { prepareMacSigning, afterPack, afterAllArtifactBuild };
