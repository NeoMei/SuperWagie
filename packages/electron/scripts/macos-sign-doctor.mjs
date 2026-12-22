#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const electronRoot = path.resolve(__dirname, '..');
const cacheDir = path.join(electronRoot, '.cache', 'apple-signing');

const parseArg = (prefix, fallback = '') => {
  const hit = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return hit ? hit.slice(prefix.length + 1).trim() : fallback;
};

if (process.platform !== 'darwin') {
  console.error('macos-sign-doctor requires macOS.');
  process.exit(1);
}

if (process.argv.includes('--generate-csr')) {
  const email = parseArg('--email', 'xuefeng.mei@quukk.com');
  const commonName = parseArg('--cn', 'SuperWagie Developer ID');
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(cacheDir, 'developer-id-private.key');
  const csrPath = path.join(cacheDir, 'SuperWagie-DeveloperID.certSigningRequest');
  if (!fs.existsSync(keyPath)) {
    execFileSync('openssl', ['genrsa', '-out', keyPath, '2048'], { stdio: 'ignore' });
    fs.chmodSync(keyPath, 0o600);
  }
  execFileSync('openssl', [
    'req', '-new', '-key', keyPath, '-out', csrPath,
    '-subj', `/emailAddress=${email}/CN=${commonName}/C=CN`,
  ], { stdio: 'inherit' });
  const loginKeychain = path.join(process.env.HOME || '', 'Library/Keychains/login.keychain-db');
  if (fs.existsSync(loginKeychain)) {
    const imported = spawnSync('security', ['import', keyPath, '-k', loginKeychain, '-A'], { encoding: 'utf8' });
    if (imported.status === 0) {
      console.log('[doctor] Imported RSA-2048 private key into login.keychain-db.');
    }
  }
  console.log(`[doctor] CSR ready: ${csrPath}`);
  console.log('[doctor] Upload this CSR at https://developer.apple.com/account/resources/certificates/add -> "Developer ID Application"');
  process.exit(0);
}

const rawIdentities = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
const developerIdMatches = [...rawIdentities.matchAll(/"(Developer ID Application: [^"]+\(([A-Z0-9]{10})\))"/g)];

console.log('=== SuperWagie macOS Signing & Notarization Doctor ===\n');
if (developerIdMatches.length > 0) {
  console.log('[OK] Found Developer ID Application signing certificate(s):');
  for (const [, fullName, teamId] of developerIdMatches) {
    console.log(`  - ${fullName}  [Team ID: ${teamId}]`);
  }
} else {
  console.log('[MISSING] No "Developer ID Application" certificate found in Keychain.');
  const csrPath = path.join(cacheDir, 'SuperWagie-DeveloperID.certSigningRequest');
  if (fs.existsSync(csrPath)) {
    console.log(`  1. Upload existing CSR: ${csrPath}`);
  } else {
    console.log('  1. Run: bun run --cwd packages/electron doctor:macos-signing -- --generate-csr --email=xuefeng.mei@quukk.com');
  }
  console.log('  2. Go to https://developer.apple.com/account/resources/certificates/add');
  console.log('  3. Choose "Developer ID Application", upload the CSR, download developerID_application.cer, and double-click it.');
}

const localMetaPath = path.join(os.homedir(), '.config', 'superwagie-apple-signing', 'metadata.json');
let defaultKeychainProfile = '';
if (fs.existsSync(localMetaPath)) {
  try {
    const meta = JSON.parse(fs.readFileSync(localMetaPath, 'utf8'));
    if (typeof meta?.notaryKeychainProfile === 'string') {
      defaultKeychainProfile = meta.notaryKeychainProfile.trim();
    }
  } catch {
    // Ignore malformed metadata.
  }
}

const env = process.env;
const hasApiKey = Boolean((env.APPLE_API_KEY || env.APPLE_API_KEY_BASE64 || env.APP_STORE_CONNECT_PRIVATE_KEY_BASE64) && (env.APPLE_API_KEY_ID || env.APP_STORE_CONNECT_KEY_ID) && (env.APPLE_API_ISSUER || env.APP_STORE_CONNECT_ISSUER_ID));
const hasAppleId = Boolean(env.APPLE_ID && (env.APPLE_APP_SPECIFIC_PASSWORD || env.APPLE_PASSWORD) && env.APPLE_TEAM_ID);
const activeKeychainProfile = env.APPLE_KEYCHAIN_PROFILE || defaultKeychainProfile;
const hasKeychainProfile = Boolean(activeKeychainProfile);

console.log('');
if (hasApiKey || hasAppleId || hasKeychainProfile) {
  const mode = hasKeychainProfile ? `Keychain Profile (${activeKeychainProfile})` : hasApiKey ? 'App Store Connect API Key (.p8)' : `Apple ID (${env.APPLE_ID})`;
  console.log(`[OK] Notarization credentials detected in environment: ${mode}`);
} else {
  console.log('[INFO] No notarization environment variables set in current shell.');
  console.log('  Recommended local setup (one-time Keychain storage using App Store Connect API Key):');
  console.log('    xcrun notarytool store-credentials "SuperWagieNotary" --key /path/to/AuthKey_XXXXXX.p8 --key-id XXXXXX --issuer <ISSUER_UUID>');
  console.log('  Or using Apple ID + App-Specific Password:');
  console.log('    xcrun notarytool store-credentials "SuperWagieNotary" --apple-id xuefeng.mei@quukk.com --team-id <TEAM_ID> --password <APP_SPECIFIC_PASSWORD>');
  console.log('  Then build signed + notarized DMG:');
  console.log('    APPLE_KEYCHAIN_PROFILE=SuperWagieNotary SUPERWAGIE_REQUIRE_NOTARIZE=1 bun run --cwd packages/electron package -- --mac --arm64 --publish=never');
}
