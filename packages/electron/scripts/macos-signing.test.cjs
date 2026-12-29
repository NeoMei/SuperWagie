const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const runPackage = (t, args, extraEnv = {}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-package-signing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bun = path.join(directory, 'bun');
  const output = path.join(directory, 'arguments.json');
  fs.writeFileSync(
    bun,
    `#!${process.execPath}
const fs = require('node:fs');
const apiKey = process.env.APPLE_API_KEY || '';
fs.writeFileSync(process.env.PACKAGE_ARGUMENTS, JSON.stringify({
  args: process.argv.slice(2),
  adhoc: process.env.SUPERWAGIE_MACOS_ADHOC,
  appleApiKey: apiKey,
  appleApiKeyExistsDuringBuild: apiKey ? fs.existsSync(apiKey) : false,
  appleApiKeyMode: apiKey && fs.existsSync(apiKey) ? (fs.statSync(apiKey).mode & 0o777) : null,
  appleApiKeyContent: apiKey && fs.existsSync(apiKey) ? fs.readFileSync(apiKey, 'utf8') : null,
  appleApiKeyId: process.env.APPLE_API_KEY_ID || '',
  appleApiIssuer: process.env.APPLE_API_ISSUER || '',
  appleAppSpecificPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD || '',
  appleKeychainProfile: process.env.APPLE_KEYCHAIN_PROFILE || '',
  pathFirstEntry: (process.env.PATH || '').split(require('node:path').delimiter)[0] || '',
}));
`,
    { mode: 0o755 },
  );
  const cleanEnv = { ...process.env };
  for (const key of [
    'APPLE_ID',
    'APPLE_PASSWORD',
    'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID',
    'APPLE_API_KEY',
    'APPLE_API_KEY_BASE64',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
    'APPLE_KEYCHAIN_PROFILE',
    'APP_STORE_CONNECT_KEY_ID',
    'APP_STORE_CONNECT_ISSUER_ID',
    'APP_STORE_CONNECT_PRIVATE_KEY_BASE64',
    'SUPERWAGIE_REQUIRE_NOTARIZE',
  ]) {
    delete cleanEnv[key];
  }
  const result = spawnSync(process.execPath, [path.join(__dirname, 'package.mjs'), ...args], {
    env: { ...cleanEnv, HOME: directory, npm_execpath: bun, PACKAGE_ARGUMENTS: output, ...extraEnv },
    encoding: 'utf8',
  });
  return { result, forwarded: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null };
};

test('explicit ad-hoc packaging consumes its flag and requires full signing without automatic publishing', { skip: process.platform !== 'darwin' }, async (t) => {
  const { result, forwarded } = runPackage(t, ['--mac', '--arm64', '--adhoc']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(forwarded.args.includes('--adhoc'), false);
  assert(forwarded.args.includes('--config.mac.identity=-'));
  assert(forwarded.args.includes('--config.mac.notarize=false'));
  assert(forwarded.args.includes('--config.forceCodeSigning=true'));
  assert(forwarded.args.includes('--config.mac.strictVerify=true'));
  assert(forwarded.args.includes('--publish=never'));
  assert(forwarded.args.some(argument => argument.startsWith('--config.afterPack=')));
  assert(forwarded.args.some(argument => argument.startsWith('--config.mac.sign=')));
  assert(forwarded.args.some(argument => argument.startsWith('--config.afterAllArtifactBuild=')));
  assert.equal(forwarded.adhoc, '1');
  const projectRequire = createRequire(path.join(__dirname, '..', 'package.json'));
  const { createYargs, configureBuildCommand, normalizeOptions } = projectRequire('electron-builder/out/builder');
  const options = normalizeOptions(configureBuildCommand(createYargs()).parse(forwarded.args.slice(2)));
  const builderRequire = createRequire(projectRequire.resolve('electron-builder/package.json'));
  const { validateConfiguration } = builderRequire('app-builder-lib/out/util/config/config');
  await validateConfiguration(options.config, { isEnabled: false });
  assert.equal(options.config.mac.identity, '-');
  assert.equal(options.config.mac.notarize, false);
  assert.equal(options.config.mac.strictVerify, true);
  assert.equal(options.config.forceCodeSigning, true);
  assert.equal(options.publish, 'never');
  const { resolveFunction } = builderRequire('app-builder-lib/out/util/resolve');
  const hooks = require('./macos-signing.cjs');
  assert.equal(await resolveFunction('module', options.config.afterPack, 'afterPack', path.resolve(__dirname, '../../..')), hooks.afterPack);
  assert.equal(await resolveFunction('module', options.config.mac.sign, 'sign', path.resolve(__dirname, '../../..')), hooks.sign);
  assert.equal(await resolveFunction('module', options.config.afterAllArtifactBuild, 'afterAllArtifactBuild', path.resolve(__dirname, '../../..')), hooks.afterAllArtifactBuild);
});

test('normal macOS packaging retains certificate selection, notarization config, and cleans up ephemeral .p8 keys', { skip: process.platform !== 'darwin' }, (t) => {
  const sampleP8 = '-----BEGIN PRIVATE KEY-----\nFIXTURE\n-----END PRIVATE KEY-----\n';
  const { result, forwarded } = runPackage(
    t,
    ['--mac', '--arm64', '--config.mac.identity=Developer ID Application: Fixture'],
    {
      APP_STORE_CONNECT_KEY_ID: 'ABC1234567',
      APP_STORE_CONNECT_ISSUER_ID: '00000000-0000-0000-0000-000000000000',
      APP_STORE_CONNECT_PRIVATE_KEY_BASE64: Buffer.from(sampleP8, 'utf8').toString('base64'),
      APPLE_PASSWORD: 'xxxx-xxxx-xxxx-xxxx',
      SUPERWAGIE_REQUIRE_NOTARIZE: '1',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert(forwarded.args.includes('--config.mac.identity=Developer ID Application: Fixture'));
  assert.equal(forwarded.args.includes('--config.mac.identity=-'), false);
  assert.equal(forwarded.args.includes('--config.mac.notarize=false'), false);
  assert.equal(forwarded.args.includes('--publish=never'), false);
  assert(forwarded.args.some(argument => argument.startsWith('--config.mac.sign=')));
  assert(forwarded.args.some(argument => argument.startsWith('--config.afterAllArtifactBuild=')));
  assert.equal(path.basename(forwarded.pathFirstEntry).startsWith('superwagie-codesign-'), true);
  assert.equal(fs.existsSync(forwarded.pathFirstEntry), false, 'ephemeral codesign wrapper dir must be deleted on exit');
  assert.equal(forwarded.adhoc, '0');
  assert.equal(forwarded.appleApiKeyId, 'ABC1234567');
  assert.equal(forwarded.appleApiIssuer, '00000000-0000-0000-0000-000000000000');
  assert.equal(forwarded.appleAppSpecificPassword, 'xxxx-xxxx-xxxx-xxxx');
  assert.equal(forwarded.appleApiKeyExistsDuringBuild, true);
  assert.equal(forwarded.appleApiKeyMode, 0o600);
  assert.equal(forwarded.appleApiKeyContent, sampleP8);
  assert.equal(fs.existsSync(forwarded.appleApiKey), false, 'ephemeral .p8 file must be deleted on exit');
});

test('SUPERWAGIE_REQUIRE_NOTARIZE=1 fails fast on --adhoc or missing notarization credentials', { skip: process.platform !== 'darwin' }, (t) => {
  const adhocRun = runPackage(t, ['--mac', '--arm64', '--adhoc'], { SUPERWAGIE_REQUIRE_NOTARIZE: '1' });
  assert.notEqual(adhocRun.result.status, 0);
  assert.match(adhocRun.result.stderr, /SUPERWAGIE_REQUIRE_NOTARIZE=1 cannot be combined with --adhoc/);
  assert.equal(adhocRun.forwarded, null);

  const missingCredsRun = runPackage(t, ['--mac', '--arm64'], { SUPERWAGIE_REQUIRE_NOTARIZE: '1' });
  assert.notEqual(missingCredsRun.result.status, 0);
  assert.match(missingCredsRun.result.stderr, /SUPERWAGIE_REQUIRE_NOTARIZE=1 requires Apple notarization credentials/);
  assert.equal(missingCredsRun.forwarded, null);

  const keychainProfileRun = runPackage(t, ['--mac', '--arm64'], {
    SUPERWAGIE_REQUIRE_NOTARIZE: '1',
    APPLE_KEYCHAIN_PROFILE: 'SuperWagieNotary',
  });
  assert.equal(keychainProfileRun.result.status, 0, keychainProfileRun.result.stderr);
  assert.equal(keychainProfileRun.forwarded.appleKeychainProfile, 'SuperWagieNotary');

  const homeWithMetadata = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-home-signing-'));
  t.after(() => fs.rmSync(homeWithMetadata, { recursive: true, force: true }));
  const metaDir = path.join(homeWithMetadata, '.config', 'superwagie-apple-signing');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'metadata.json'), JSON.stringify({ notaryKeychainProfile: 'SuperWagieNotary' }));
  const autoDiscoveredRun = runPackage(t, ['--mac', '--arm64'], {
    HOME: homeWithMetadata,
    SUPERWAGIE_REQUIRE_NOTARIZE: '1',
  });
  assert.equal(autoDiscoveredRun.result.status, 0, autoDiscoveredRun.result.stderr);
  assert.equal(autoDiscoveredRun.forwarded.appleKeychainProfile, 'SuperWagieNotary');
});

test('macOS entitlements, TCC usage descriptions, and DMG notarization settings follow Developer ID rules', { skip: process.platform !== 'darwin' }, () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.build.mac.hardenedRuntime, true);
  assert.equal(pkg.build.mac.notarize, true);
  assert.equal(pkg.build.dmg.sign, false);
  for (const key of [
    'NSLocalNetworkUsageDescription',
    'NSAppleEventsUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSCameraUsageDescription',
  ]) {
    assert.ok(typeof pkg.build.mac.extendInfo[key] === 'string' && pkg.build.mac.extendInfo[key].length > 0, `missing ${key}`);
  }
  const entitlementsPath = path.join(__dirname, '..', pkg.build.mac.entitlements);
  execFileSync('plutil', ['-lint', entitlementsPath], { stdio: 'pipe' });
  const entitlements = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', entitlementsPath], { encoding: 'utf8' }));
  assert.equal('com.apple.security.app-sandbox' in entitlements, false);
  assert.equal('com.apple.security.inherit' in entitlements, false);
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
    'com.apple.security.device.audio-input',
    'com.apple.security.device.camera',
    'com.apple.security.automation.apple-events',
  ]) {
    assert.equal(entitlements[key], true, `missing entitlement ${key}`);
  }
});

test('ad-hoc packaging rejects non-Mac targets before invoking the builder', (t) => {
  const { result, forwarded } = runPackage(t, ['--win', '--x64', '--adhoc']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--adhoc requires a macOS build on macOS/);
  assert.equal(forwarded, null);
});

test('final macOS verification rejects a missing afterPack receipt', () => {
  const { afterAllArtifactBuild } = require('./macos-signing.cjs');
  assert.throws(() => afterAllArtifactBuild({ platformToTargets: new Map([[{ nodeName: 'darwin' }, new Map()]]) }), /No macOS application was recorded/);
  assert.deepEqual(afterAllArtifactBuild({ platformToTargets: new Map([[{ nodeName: 'win32' }, new Map()]]) }), []);
});

const makeApp = (directory, name, binary) => {
  const app = path.join(directory, `${name}.app`);
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'));
  fs.copyFileSync(binary, path.join(contents, 'MacOS', name));
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.quukk.signing-fixture.${name.startsWith('Helper') ? 'helper' : 'main'}</string><key>CFBundleName</key><string>${name}</string><key>CFBundleExecutable</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1.0.0</string></dict></plist>`);
  return app;
};

test('builder signing seals nested code and preserves resource bytes; the final gate rejects skipped signing and tampering', { skip: process.platform !== 'darwin' }, async (t) => {
  const { prepareMacSigning, afterAllArtifactBuild } = require('./macos-signing.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie.v2 [arm64] (test)+ {seal}$^|?*-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binary = path.join(directory, 'fixture');
  execFileSync('xcrun', ['clang', '-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }\n', stdio: ['pipe', 'pipe', 'pipe'] });
  const app = makeApp(directory, 'Fixture [arm64]+', binary);
  const helper = makeApp(path.join(app, 'Contents', 'Frameworks'), 'Helper', binary);
  const helperResource = path.join(helper, 'Contents', 'Resources', 'nested.txt');
  fs.writeFileSync(helperResource, 'nested code resources');
  const payload = path.join(app, 'Contents', 'Resources', 'immutable-native');
  fs.copyFileSync(binary, payload);
  execFileSync('codesign', ['--force', '--sign', '-', payload], { stdio: 'pipe' });
  const before = fs.readFileSync(payload);
  const digest = crypto.createHash('sha256').update(before).digest('hex');
  const manifest = path.join(app, 'Contents', 'Resources', 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ sha256: digest }));
  const manifestBefore = fs.readFileSync(manifest);

  const projectRequire = createRequire(path.join(__dirname, '..', 'package.json'));
  const builderRequire = createRequire(projectRequire.resolve('electron-builder/package.json'));
  const { MacPackager, Platform, Arch } = builderRequire('app-builder-lib');
  const { MacTargetHelper } = builderRequire('app-builder-lib/out/mac/MacTargetHelper');
  const result = { platformToTargets: new Map([[Platform.MAC, new Map()]]) };
  const resources = path.resolve(__dirname, '..', 'resources');
  const mac = { identity: '-', hardenedRuntime: true, strictVerify: true, gatekeeperAssess: false, signIgnore: ['existing-filter'], entitlements: path.join(resources, 'entitlements.mac.plist'), entitlementsInherit: path.join(resources, 'entitlements.mac.plist') };
  const packager = {
    appInfo: { type: 'module', productFilename: 'Fixture [arm64]+' },
    config: { electronVersion: projectRequire('electron/package.json').version },
    info: { buildResourcesDir: resources, getWorkspaceRoot: async () => path.resolve(__dirname, '../../..') },
    platformSpecificBuildOptions: mac, resourceList: Promise.resolve(fs.readdirSync(resources)), forceCodeSigning: true,
  };
  const context = { appOutDir: directory, electronPlatformName: 'darwin', packager };
  prepareMacSigning(context, true);
  assert.throws(() => afterAllArtifactBuild(result), /macOS signature verification failed/);
  const signing = new MacTargetHelper(packager);
  const identity = await signing.findSigningIdentity(false, false, '-', undefined, mac);
  const options = await signing.buildSignOptions(app, identity, 'distribution', false, mac, undefined, Arch[process.arch]);
  assert(options.ignore(payload));
  for (const adjacent of [
    payload.replace('superwagie.v2', 'superwagieXv2'),
    payload.replace('[arm64]', 'arm64'),
    payload.replace('(test)+', 'testtt'),
    payload.replace(' {seal}$^|?*', ' other'),
    payload.replace('.app/Contents', 'Xapp/Contents'),
    payload.replace('/Resources/', '/Resources-other/'),
  ]) assert.equal(options.ignore(adjacent), false, `Adjacent path must remain signable: ${adjacent}`);
  assert(options.ignore(path.dirname(payload)), 'The exact top-level Resources directory is excluded');
  assert.equal(options.ignore(helperResource), false);
  assert(options.ignore('existing-filter'));
  await MacPackager.prototype.doSign.call(packager, options, mac, identity);
  assert.deepEqual(fs.readFileSync(payload), before);
  assert.deepEqual(fs.readFileSync(manifest), manifestBefore);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(payload)).digest('hex'), JSON.parse(fs.readFileSync(manifest, 'utf8')).sha256);
  assert.deepEqual(afterAllArtifactBuild(result), []);
  assert.equal(spawnSync('codesign', ['--verify', '--deep', '--strict', helper]).status, 0);

  // Notarized release gate must reject ad-hoc signed bundles even when codesign --verify passes.
  prepareMacSigning(context, true);
  const previousRequireNotarize = process.env.SUPERWAGIE_REQUIRE_NOTARIZE;
  process.env.SUPERWAGIE_REQUIRE_NOTARIZE = '1';
  try {
    assert.throws(() => afterAllArtifactBuild(result), /Developer ID signature required for notarized release/);
  } finally {
    if (previousRequireNotarize === undefined) delete process.env.SUPERWAGIE_REQUIRE_NOTARIZE;
    else process.env.SUPERWAGIE_REQUIRE_NOTARIZE = previousRequireNotarize;
  }
  assert.deepEqual(afterAllArtifactBuild(result), []);

  // Ordinary certificate selection does not inherit the ad-hoc resource exclusion.
  mac.identity = 'Developer ID Application: Fixture';
  mac.signIgnore = ['existing-filter'];
  prepareMacSigning(context, false);
  assert.deepEqual(mac.signIgnore, ['existing-filter']);
  fs.writeFileSync(helperResource, 'changed after signing');
  assert.throws(() => afterAllArtifactBuild(result), /macOS signature verification failed/);
});

test('shouldSignMacPath signs only Mach-O binaries, native libraries, bundles, and MacOS entries while skipping data assets', { skip: process.platform !== 'darwin' }, (t) => {
  const { isMachOFile, shouldSignMacPath, createOptimizedIgnore } = require('./macos-signing.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-macho-filter-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const app = path.join(directory, 'Demo.app');
  const resources = path.join(app, 'Contents', 'Resources');
  const macos = path.join(app, 'Contents', 'MacOS');
  const framework = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
  fs.mkdirSync(resources, { recursive: true });
  fs.mkdirSync(macos, { recursive: true });
  fs.mkdirSync(path.join(framework, 'Versions', 'A', 'Resources'), { recursive: true });

  const macho64 = path.join(resources, 'tool');
  const machoBuf = Buffer.alloc(16);
  machoBuf.writeUInt32BE(0xcffaedfe, 0);
  fs.writeFileSync(macho64, machoBuf);

  const fatMacho = path.join(resources, 'universal-tool');
  const fatBuf = Buffer.alloc(16);
  fatBuf.writeUInt32BE(0xcafebabe, 0);
  fatBuf.writeUInt32BE(2, 4);
  fs.writeFileSync(fatMacho, fatBuf);

  const javaClass = path.join(resources, 'Demo.class');
  const classBuf = Buffer.alloc(16);
  classBuf.writeUInt32BE(0xcafebabe, 0);
  classBuf.writeUInt32BE(61, 4);
  fs.writeFileSync(javaClass, classBuf);

  const pakFile = path.join(framework, 'Versions', 'A', 'Resources', 'en.pak');
  fs.writeFileSync(pakFile, Buffer.from([0x05, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04]));

  const pngFile = path.join(resources, 'icon.png');
  fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const asarFile = path.join(resources, 'app.asar');
  fs.writeFileSync(asarFile, Buffer.from([0x04, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00]));

  const nativeNode = path.join(resources, 'addon.node');
  fs.writeFileSync(nativeNode, Buffer.from('stub'));

  const launcher = path.join(macos, 'Demo');
  fs.writeFileSync(launcher, '#!/bin/sh\nexit 0\n');

  assert.equal(isMachOFile(macho64), true);
  assert.equal(isMachOFile(fatMacho), true);
  assert.equal(isMachOFile(javaClass), false);
  assert.equal(isMachOFile(pakFile), false);

  assert.equal(shouldSignMacPath(app, app), true);
  assert.equal(shouldSignMacPath(framework, app), true);
  assert.equal(shouldSignMacPath(launcher, app), true);
  assert.equal(shouldSignMacPath(macho64, app), true);
  assert.equal(shouldSignMacPath(fatMacho, app), true);
  assert.equal(shouldSignMacPath(nativeNode, app), true);
  assert.equal(shouldSignMacPath(pakFile, app), false);
  assert.equal(shouldSignMacPath(pngFile, app), false);
  assert.equal(shouldSignMacPath(asarFile, app), false);
  assert.equal(shouldSignMacPath(javaClass, app), false);

  const missingPath = path.join(resources, 'does-not-exist-yet');
  assert.equal(shouldSignMacPath(missingPath, app), true, 'unreadable/missing paths must fail safe');

  const ignore = createOptimizedIgnore((file) => file.endsWith('ignored-tool'), app);
  assert.equal(ignore(macho64), false);
  assert.equal(ignore(pakFile), true);
  assert.equal(ignore(path.join(resources, 'ignored-tool')), true);
});

test('createCodesignRetryWrapper retries transient Apple TSA errors only and preserves other failures', { skip: process.platform !== 'darwin' }, (t) => {
  const { createCodesignRetryWrapper } = require('./macos-signing.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-tsa-wrapper-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const counterFile = path.join(directory, 'attempts.txt');
  const fakeCodesign = path.join(directory, 'fake-codesign');
  fs.writeFileSync(
    fakeCodesign,
    `#!/usr/bin/env bash
count=0
if [ -f "${counterFile}" ]; then count="$(cat "${counterFile}")"; fi
count=$((count + 1))
echo "$count" > "${counterFile}"
if [ "$1" = "--fail-hard" ]; then
  echo "invalid signature" >&2
  exit 2
fi
if [ "$count" -lt 3 ]; then
  echo "$1: The timestamp service is not available." >&2
  exit 1
fi
echo "signed:$1"
exit 0
`,
    { mode: 0o755 },
  );

  const { wrapperDir, wrapperPath } = createCodesignRetryWrapper({
    realCodesign: fakeCodesign,
    delaysSeconds: [0, 0, 0],
  });
  t.after(() => fs.rmSync(wrapperDir, { recursive: true, force: true }));

  const ok = spawnSync(wrapperPath, ['target-binary'], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), 'signed:target-binary');
  assert.match(ok.stderr, /\[codesign-retry\] attempt=1/);
  assert.match(ok.stderr, /\[codesign-retry\] attempt=2/);
  assert.equal(fs.readFileSync(counterFile, 'utf8').trim(), '3');

  fs.writeFileSync(counterFile, '0');
  const hardFail = spawnSync(wrapperPath, ['--fail-hard'], { encoding: 'utf8' });
  assert.equal(hardFail.status, 2);
  assert.match(hardFail.stderr, /invalid signature/);
  assert.equal(fs.readFileSync(counterFile, 'utf8').trim(), '1', 'non-TSA failures must not be retried');
});
