const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const {
  resolveWindowsSigningConfig,
  buildElectronBuilderWindowsSigningArgs,
  resolveCodeSignToolInvocation,
  resolveSsignInvocation,
  isBundledResourceBinary,
  extractOtpSecretsForRedaction,
  redactSecrets,
  assertCodeSignToolOutputClean,
  sign,
} = require('./windows-signing.cjs');

const fullCertumEnv = (overrides = {}) => ({
  CERTUM_EMAIL: 'release@quukk.com',
  CERTUM_OTP: 'otpauth://totp/Certum%3Arelease%40quukk.com?secret=JBSWY3DPEHPK3PXP&issuer=Certum&algorithm=SHA256&digits=6&period=30',
  CERTUM_PUBLISHER_NAME: 'Quukk Llc.',
  CERTUM_THUMBPRINT: 'B815BEF4CFB439CB45E5DFFEACAAC3C848BD8FEB',
  ...overrides,
});

const fullEsignerEnv = (overrides = {}) => ({
  ESIGNER_USERNAME: 'release@quukk.com',
  ESIGNER_PASSWORD: 'super-secret-password',
  ESIGNER_CREDENTIAL_ID: '12345678-1234-1234-1234-1234567890ab',
  ESIGNER_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
  ESIGNER_PUBLISHER_NAME: 'Quukk Llc.',
  ...overrides,
});

const runPackage = (t, args, extraEnv = {}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-win-signing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bun = path.join(directory, 'bun');
  const output = path.join(directory, 'arguments.json');
  fs.writeFileSync(
    bun,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.PACKAGE_ARGUMENTS, JSON.stringify({ args: process.argv.slice(2), autoDiscovery: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? null }));\n`,
    { mode: 0o755 },
  );
  const cleanEnv = { ...process.env };
  for (const key of [
    'CSC_LINK',
    'WIN_CSC_LINK',
    'WINDOWS_CSC_LINK',
    'CSC_IDENTITY_AUTO_DISCOVERY',
    'CERTUM_EMAIL',
    'CERTUM_OTP',
    'CERTUM_PUBLISHER_NAME',
    'CERTUM_THUMBPRINT',
    'CERTUM_CERT_SERIAL',
    'CERTUM_CARD',
    'CERTUM_SSIGN_PATH',
    'WINDOWS_SIGNING_PUBLISHER',
    'ESIGNER_USERNAME',
    'ESIGNER_PASSWORD',
    'ESIGNER_CREDENTIAL_ID',
    'ESIGNER_TOTP_SECRET',
    'ESIGNER_PUBLISHER_NAME',
    'CODE_SIGN_TOOL_PATH',
    'SUPERWAGIE_WINDOWS_REQUIRE_SIGNING',
  ]) {
    delete cleanEnv[key];
  }
  const result = spawnSync(process.execPath, [path.join(__dirname, 'package.mjs'), ...args], {
    env: { ...cleanEnv, ...extraEnv, npm_execpath: bun, PACKAGE_ARGUMENTS: output },
    encoding: 'utf8',
  });
  return { result, forwarded: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null };
};

test('unsigned Windows packaging disables identity auto-discovery when no signing env is present', (t) => {
  const { result, forwarded } = runPackage(t, ['--win', '--x64', '--publish=never']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(forwarded.autoDiscovery, 'false');
  assert.equal(forwarded.args.some(arg => arg.includes('signtoolOptions.sign')), false);
});

test('SSL.com eSigner env enables custom sign hook, forceCodeSigning and updater verification, and passes electron-builder schema validation', async (t) => {
  const { result, forwarded } = runPackage(t, ['--win', '--x64', '--publish=never'], fullEsignerEnv());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(forwarded.autoDiscovery, null);
  assert(forwarded.args.includes('--config.forceCodeSigning=true'));
  assert(forwarded.args.includes('--config.win.verifyUpdateCodeSignature=true'));
  assert(forwarded.args.includes('--config.win.signtoolOptions.publisherName=Quukk Llc.'));
  assert(forwarded.args.some(arg => arg.startsWith('--config.win.signtoolOptions.sign=')));

  const projectRequire = createRequire(path.join(__dirname, '..', 'package.json'));
  const { createYargs, configureBuildCommand, normalizeOptions } = projectRequire('electron-builder/out/builder');
  const options = normalizeOptions(configureBuildCommand(createYargs()).parse(forwarded.args.slice(2)));
  const builderRequire = createRequire(projectRequire.resolve('electron-builder/package.json'));
  const { validateConfiguration } = builderRequire('app-builder-lib/out/util/config/config');
  await validateConfiguration(options.config, { isEnabled: false });
  assert.equal(options.config.forceCodeSigning, true);
  assert.equal(options.config.win.verifyUpdateCodeSignature, true);
  assert.equal(options.config.win.signtoolOptions.publisherName, 'Quukk Llc.');

  const { resolveFunction } = builderRequire('app-builder-lib/out/util/resolve');
  assert.equal(
    await resolveFunction('module', options.config.win.signtoolOptions.sign, 'sign', path.resolve(__dirname, '../../..')),
    sign,
  );
});

test('partial eSigner configuration fails fast with missing variable names', () => {
  assert.throws(
    () => resolveWindowsSigningConfig({ ESIGNER_USERNAME: 'release@quukk.com' }),
    /ESIGNER_PASSWORD, ESIGNER_CREDENTIAL_ID, ESIGNER_TOTP_SECRET/,
  );
  assert.throws(
    () => resolveWindowsSigningConfig({ SUPERWAGIE_WINDOWS_REQUIRE_SIGNING: '1' }),
    /Windows code signing is required/,
  );
  assert.throws(
    () => resolveWindowsSigningConfig(fullEsignerEnv({ ESIGNER_PUBLISHER_NAME: '', SUPERWAGIE_WINDOWS_REQUIRE_SIGNING: '1' })),
    /ESIGNER_PUBLISHER_NAME/,
  );
});

test('legacy WIN_CSC_LINK and CSC_LINK remain supported without forcing eSigner', () => {
  assert.equal(resolveWindowsSigningConfig({ WIN_CSC_LINK: 'file://cert.p12' }).mode, 'csc');
  assert.equal(resolveWindowsSigningConfig({ CSC_LINK: 'file://cert.p12' }).mode, 'csc');
  assert.deepEqual(buildElectronBuilderWindowsSigningArgs({ WIN_CSC_LINK: 'file://cert.p12' }).builderArgs, []);
});

test('CodeSignTool invocation resolves jar, prefers bundled jdk or JAVA_HOME, and passes override=true without shell quoting', (t) => {
  const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-codesigntool-'));
  t.after(() => fs.rmSync(toolRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(toolRoot, 'jar'), { recursive: true });
  fs.writeFileSync(path.join(toolRoot, 'jar', 'code_sign_tool-1.3.2.jar'), 'fixture');
  const fakeJavaHome = path.join(toolRoot, 'system-jdk');
  fs.mkdirSync(path.join(fakeJavaHome, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(fakeJavaHome, 'bin', 'java.exe'), 'fixture');

  const invocation = resolveCodeSignToolInvocation(
    path.join(toolRoot, 'SuperWagie-2.7.172-win-x64.exe'),
    fullEsignerEnv({ CODE_SIGN_TOOL_PATH: toolRoot, JAVA_HOME: fakeJavaHome }),
    'win32',
  );
  assert.equal(invocation.executable, path.join(fakeJavaHome, 'bin', 'java.exe'));
  assert.equal(invocation.jarPath, path.join(toolRoot, 'jar', 'code_sign_tool-1.3.2.jar'));
  assert.equal(invocation.env.CODE_SIGN_TOOL_PATH, toolRoot);
  assert(invocation.args.includes('sign'));
  assert(invocation.args.includes('-override=true'));
  assert(invocation.args.includes('-program_name=SuperWagie'));
  assert(invocation.args.includes(`-input_file_path=${path.join(toolRoot, 'SuperWagie-2.7.172-win-x64.exe')}`));

  // If bundled jdk-11.0.2 exists inside toolRoot, it takes precedence over JAVA_HOME.
  fs.mkdirSync(path.join(toolRoot, 'jdk-11.0.2', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(toolRoot, 'jdk-11.0.2', 'bin', 'java.exe'), 'fixture');
  const bundled = resolveCodeSignToolInvocation(
    path.join(toolRoot, 'SuperWagie-2.7.172-win-x64.exe'),
    fullEsignerEnv({ CODE_SIGN_TOOL_PATH: toolRoot, JAVA_HOME: fakeJavaHome }),
    'win32',
  );
  assert.equal(bundled.executable, path.join(toolRoot, 'jdk-11.0.2', 'bin', 'java.exe'));
});

test('CodeSignTool exit-0 error output detection catches failures and redacts secrets', () => {
  assert.doesNotThrow(() =>
    assertCodeSignToolOutputClean('Code signed successfully for SuperWagie.exe', '', 'SuperWagie.exe', ['secret-pw']),
  );
  assert.throws(
    () =>
      assertCodeSignToolOutputClean(
        'Error signing file with password=secret-pw and totp=SECRET_TOTP',
        '',
        'SuperWagie.exe',
        ['secret-pw', 'SECRET_TOTP'],
      ),
    (error) => {
      assert.match(error.message, /CodeSignTool reported an error/);
      assert.doesNotMatch(error.message, /secret-pw/);
      assert.doesNotMatch(error.message, /SECRET_TOTP/);
      assert.match(error.message, /\*\*\*/);
      return true;
    },
  );
});

test('Certum SimplySign (ssign) env enables custom sign hook, forceCodeSigning and updater verification, and passes electron-builder schema validation', async (t) => {
  const { result, forwarded } = runPackage(t, ['--win', '--x64', '--publish=never'], fullCertumEnv());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(forwarded.autoDiscovery, null);
  assert(forwarded.args.includes('--config.forceCodeSigning=true'));
  assert(forwarded.args.includes('--config.win.verifyUpdateCodeSignature=true'));
  assert(forwarded.args.includes('--config.win.signtoolOptions.publisherName=Quukk Llc.'));
  assert(forwarded.args.some(arg => arg.startsWith('--config.win.signtoolOptions.sign=')));

  const projectRequire = createRequire(path.join(__dirname, '..', 'package.json'));
  const { createYargs, configureBuildCommand, normalizeOptions } = projectRequire('electron-builder/out/builder');
  const options = normalizeOptions(configureBuildCommand(createYargs()).parse(forwarded.args.slice(2)));
  const builderRequire = createRequire(projectRequire.resolve('electron-builder/package.json'));
  const { validateConfiguration } = builderRequire('app-builder-lib/out/util/config/config');
  await validateConfiguration(options.config, { isEnabled: false });
  assert.equal(options.config.forceCodeSigning, true);
  assert.equal(options.config.win.verifyUpdateCodeSignature, true);
  assert.equal(options.config.win.signtoolOptions.publisherName, 'Quukk Llc.');

  const { resolveFunction } = builderRequire('app-builder-lib/out/util/resolve');
  assert.equal(
    await resolveFunction('module', options.config.win.signtoolOptions.sign, 'sign', path.resolve(__dirname, '../../..')),
    sign,
  );
});

test('Certum SimplySign (ssign) rejects partial or conflicting configurations', () => {
  assert.throws(
    () => resolveWindowsSigningConfig({ CERTUM_EMAIL: 'release@quukk.com' }),
    /CERTUM_OTP/,
  );
  assert.throws(
    () => resolveWindowsSigningConfig(fullCertumEnv({ CERTUM_PUBLISHER_NAME: '', SUPERWAGIE_WINDOWS_REQUIRE_SIGNING: '1' })),
    /CERTUM_PUBLISHER_NAME/,
  );
  assert.throws(
    () => resolveWindowsSigningConfig({ ...fullCertumEnv(), ...fullEsignerEnv() }),
    /Conflicting Windows signing configurations/,
  );
});

test('ssign invocation passes secrets only via env, never argv, and redacts both otpauth URI and base32 secret', (t) => {
  const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'superwagie-ssign-'));
  t.after(() => fs.rmSync(toolRoot, { recursive: true, force: true }));
  const ssignExe = path.join(toolRoot, 'ssign.exe');
  fs.writeFileSync(ssignExe, 'fixture');
  const target = path.join(toolRoot, 'SuperWagie-2.8.23-win-x64.exe');
  const env = fullCertumEnv({ CERTUM_SSIGN_PATH: toolRoot, CERTUM_CERT_SERIAL: '01ABCDEF' });

  const invocation = resolveSsignInvocation(target, env, 'win32');
  assert.equal(invocation.executable, ssignExe);
  assert.deepEqual(invocation.args, [
    '--timestamp-url',
    'http://time.certum.pl/',
    '--name',
    'SuperWagie',
    target,
  ]);
  assert.equal(invocation.env.CERTUM_EMAIL, env.CERTUM_EMAIL);
  assert.equal(invocation.env.CERTUM_OTP, env.CERTUM_OTP);
  assert.equal(invocation.env.CERTUM_CERT_SERIAL, '01ABCDEF');
  assert.equal(invocation.args.some(arg => arg.includes('JBSWY3DPEHPK3PXP') || arg.includes('otpauth://')), false);

  const secrets = extractOtpSecretsForRedaction(env.CERTUM_OTP);
  assert(secrets.includes(env.CERTUM_OTP));
  assert(secrets.includes('JBSWY3DPEHPK3PXP'));
  const redacted = redactSecrets(`failed with ${env.CERTUM_OTP} and seed=JBSWY3DPEHPK3PXP`, secrets);
  assert.doesNotMatch(redacted, /otpauth:\/\//);
  assert.doesNotMatch(redacted, /JBSWY3DPEHPK3PXP/);
});

test('isBundledResourceBinary skips win-unpacked/resources payloads while signing app, uninstaller and installer executables', async () => {
  assert.equal(isBundledResourceBinary('D:\\repo\\packages\\electron\\dist\\win-unpacked\\resources\\cua-driver\\cua-driver.exe'), true);
  assert.equal(isBundledResourceBinary('D:\\repo\\packages\\electron\\dist\\win-unpacked\\resources\\embedded-knowledge\\embedded-knowledge-server.exe'), true);
  assert.equal(isBundledResourceBinary('/repo/packages/electron/dist/win-x64-unpacked/resources/opencode-cli/opencode.exe'), true);
  assert.equal(isBundledResourceBinary('D:\\repo\\packages\\electron\\dist\\win-unpacked\\犇马.exe'), false);
  assert.equal(isBundledResourceBinary('D:\\repo\\packages\\electron\\dist\\__uninstaller-nsis-com.quukk.superwagie.exe'), false);
  assert.equal(isBundledResourceBinary('D:\\repo\\packages\\electron\\dist\\SuperWagie-2.8.23-win-x64.exe'), false);

  // Should return cleanly without requiring signing credentials.
  await assert.doesNotReject(() => sign({ path: 'D:\\repo\\packages\\electron\\dist\\win-unpacked\\resources\\opencode-cli\\opencode.exe' }));
});
