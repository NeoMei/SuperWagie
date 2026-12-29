import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTargetArchitecture } from './target-architecture.mjs';

const require = createRequire(import.meta.url);
const {
  hasWindowsTarget,
  buildElectronBuilderWindowsSigningArgs,
} = require('./windows-signing.cjs');
const { createCodesignRetryWrapper } = require('./macos-signing.cjs');

const env = { ...process.env };
const adhoc = process.argv.includes('--adhoc');
const builderArgs = process.argv.slice(2).filter(argument => argument !== '--adhoc');
const targetArchitecture = resolveTargetArchitecture({ environment: env, builderArgs });

if (adhoc && (process.platform !== 'darwin' || builderArgs.some(argument => (
  ['--win', '--windows', '-w', '--linux', '-l'].includes(argument.split('=')[0])
)))) {
  throw new Error('--adhoc requires a macOS build on macOS.');
}

const temporaryDirs = [];
const cleanupTemporaryDirs = () => {
  while (temporaryDirs.length > 0) {
    const dir = temporaryDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of ephemeral signing helper directories.
    }
  }
};
process.on('exit', cleanupTemporaryDirs);

if (process.platform === 'darwin') {
  const signingHooks = fileURLToPath(new URL('./macos-signing.cjs', import.meta.url));
  const requireNotarize = ['1', 'true', 'yes'].includes(String(env.SUPERWAGIE_REQUIRE_NOTARIZE ?? '').trim().toLowerCase());
  env.SUPERWAGIE_MACOS_ADHOC = adhoc ? '1' : '0';
  builderArgs.push(
    `--config.afterPack=${signingHooks}`,
    `--config.mac.sign=${signingHooks}`,
    `--config.afterAllArtifactBuild=${signingHooks}`,
  );

  if (!env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_PASSWORD) {
    env.APPLE_APP_SPECIFIC_PASSWORD = env.APPLE_PASSWORD;
  }
  if (!env.APPLE_API_KEY_ID && env.APP_STORE_CONNECT_KEY_ID) {
    env.APPLE_API_KEY_ID = env.APP_STORE_CONNECT_KEY_ID;
  }
  if (!env.APPLE_API_ISSUER && env.APP_STORE_CONNECT_ISSUER_ID) {
    env.APPLE_API_ISSUER = env.APP_STORE_CONNECT_ISSUER_ID;
  }
  const apiKeyBase64 = (env.APPLE_API_KEY_BASE64 || env.APP_STORE_CONNECT_PRIVATE_KEY_BASE64 || '').trim();
  if (!adhoc && !env.APPLE_API_KEY && apiKeyBase64 && env.APPLE_API_KEY_ID) {
    const temporaryAppleApiKeyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-asc-key-'));
    temporaryDirs.push(temporaryAppleApiKeyDir);
    const keyPath = path.join(temporaryAppleApiKeyDir, `AuthKey_${env.APPLE_API_KEY_ID.trim()}.p8`);
    fs.writeFileSync(keyPath, Buffer.from(apiKeyBase64, 'base64'), { mode: 0o600 });
    env.APPLE_API_KEY = keyPath;
  }

  if (!adhoc && !env.APPLE_KEYCHAIN_PROFILE && !env.APPLE_API_KEY && !apiKeyBase64 && !env.APPLE_ID) {
    const homeDir = env.HOME || os.homedir();
    const localMetaPath = env.SUPERWAGIE_APPLE_SIGNING_METADATA_FILE
      ?? path.join(homeDir, '.config', 'superwagie-apple-signing', 'metadata.json');
    if (localMetaPath && fs.existsSync(localMetaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(localMetaPath, 'utf8'));
        if (typeof meta?.notaryKeychainProfile === 'string' && meta.notaryKeychainProfile.trim()) {
          env.APPLE_KEYCHAIN_PROFILE = meta.notaryKeychainProfile.trim();
        }
      } catch {
        // Ignore malformed local metadata and fall back to explicit env vars.
      }
    }
  }

  const hasApiKeyNotary = Boolean(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);
  const hasAppleIdNotary = Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID);
  const hasKeychainNotary = Boolean(env.APPLE_KEYCHAIN_PROFILE);
  const hasNotaryCredentials = hasApiKeyNotary || hasAppleIdNotary || hasKeychainNotary;

  if (adhoc) {
    if (requireNotarize) {
      throw new Error('SUPERWAGIE_REQUIRE_NOTARIZE=1 cannot be combined with --adhoc.');
    }
    builderArgs.push(
      '--config.mac.identity=-',
      '--config.mac.notarize=false',
      '--config.forceCodeSigning=true',
      '--config.mac.strictVerify=true',
      '--publish=never',
    );
    console.log('[electron] Ad-hoc signing enabled. This build is not notarized; macOS may still block downloaded copies.');
  } else if (requireNotarize && !hasNotaryCredentials) {
    throw new Error(
      'SUPERWAGIE_REQUIRE_NOTARIZE=1 requires Apple notarization credentials: set APPLE_KEYCHAIN_PROFILE, '
      + 'or (APPLE_API_KEY / APPLE_API_KEY_BASE64 + APPLE_API_KEY_ID + APPLE_API_ISSUER), '
      + 'or (APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID).',
    );
  } else if (hasNotaryCredentials) {
    const mode = hasKeychainNotary
      ? `keychain profile (${env.APPLE_KEYCHAIN_PROFILE})`
      : hasApiKeyNotary
        ? 'App Store Connect API key'
        : 'Apple ID app-specific password';
    console.log(`[electron] macOS Apple notarization enabled via ${mode}.`);
  }

  if (!adhoc) {
    const { wrapperDir } = createCodesignRetryWrapper();
    temporaryDirs.push(wrapperDir);
    env.PATH = `${wrapperDir}${path.delimiter}${env.PATH || ''}`;
  }
}

if (hasWindowsTarget(process.platform, builderArgs)) {
  const windowsSigningHook = fileURLToPath(new URL('./windows-signing.cjs', import.meta.url));
  const { config: windowsSigning, builderArgs: windowsSigningArgs } = buildElectronBuilderWindowsSigningArgs(env, windowsSigningHook);
  if (windowsSigning.mode === 'certum-ssign') {
    builderArgs.push(...windowsSigningArgs);
    console.log('[electron] Windows code signing enabled (Certum SimplySign via ssign).');
  } else if (windowsSigning.mode === 'esigner') {
    builderArgs.push(...windowsSigningArgs);
    console.log('[electron] Windows code signing enabled (SSL.com eSigner).');
  } else if (windowsSigning.mode === 'csc') {
    console.log('[electron] Windows code signing enabled (certificate link).');
  } else {
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    console.log('[electron] Windows code signing disabled; building unsigned installer.');
  }
}

const bunBinaryCandidates = [
  process.env.npm_execpath,
  process.env.BUN_INSTALL ? path.join(process.env.BUN_INSTALL, 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun') : null,
  process.platform === 'win32' ? 'bun.exe' : 'bun',
].filter(Boolean);

const bunBinary = bunBinaryCandidates.find((candidate) => {
  if (path.basename(candidate).toLowerCase().startsWith('bun')) {
    return candidate === 'bun' || candidate === 'bun.exe' || fs.existsSync(candidate);
  }
  return false;
}) || (process.platform === 'win32' ? 'bun.exe' : 'bun');

if (process.platform === 'linux' && !builderArgs.some((argument) => (
  argument === '--x64' || argument === '--arm64' || argument === '--arch' || argument.startsWith('--arch=')
))) {
  builderArgs.push(`--${targetArchitecture.electronBuilder}`);
}

const child = spawn(bunBinary, ['x', 'electron-builder', ...builderArgs], {
  env,
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on('error', (error) => {
  console.error('[electron] failed to start electron-builder:', error);
  process.exit(1);
});
