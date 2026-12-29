const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ESIGNER_REQUIRED_VARS = [
  'ESIGNER_USERNAME',
  'ESIGNER_PASSWORD',
  'ESIGNER_CREDENTIAL_ID',
  'ESIGNER_TOTP_SECRET',
];

const ESIGNER_SIGNAL_VARS = [
  ...ESIGNER_REQUIRED_VARS,
  'ESIGNER_PUBLISHER_NAME',
  'CODE_SIGN_TOOL_PATH',
];

const CERTUM_REQUIRED_VARS = [
  'CERTUM_EMAIL',
  'CERTUM_OTP',
];

const CERTUM_SIGNAL_VARS = [
  ...CERTUM_REQUIRED_VARS,
  'CERTUM_PUBLISHER_NAME',
  'CERTUM_THUMBPRINT',
  'CERTUM_CERT_SERIAL',
  'CERTUM_CARD',
  'CERTUM_SSIGN_PATH',
];

const DEFAULT_CERTUM_TIMESTAMP_URL = 'http://time.certum.pl/';

const CODE_SIGN_TOOL_ERROR_PATTERNS = [
  /\bError signing\b/i,
  /\bMissing required option\b/i,
  /\bUnmatched arguments?\b/i,
  /\bException\b/,
  /\bError\s*:/i,
  /\bInvalid\s+(?:credentials|TOTP|OTP|username|password)\b/i,
  /\bUnauthorized\b/i,
];

function trimEnv(env, key) {
  const value = env?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

function isTruthyFlag(value) {
  return ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}

function hasWindowsTarget(platform, builderArgs = []) {
  if (platform === 'win32') return true;
  return builderArgs.some((argument) => {
    const flag = String(argument).split('=')[0];
    return flag === '--win' || flag === '--windows' || flag === '-w';
  });
}

function extractOtpSecretsForRedaction(otpValue) {
  const value = String(otpValue ?? '').trim();
  if (!value) return [];
  const secrets = [value];
  if (/^otpauth:\/\//i.test(value)) {
    const match = value.match(/[?&]secret=([^&]+)/i);
    if (match?.[1]) {
      try {
        secrets.push(decodeURIComponent(match[1]));
      } catch {
        secrets.push(match[1]);
      }
    }
  }
  return secrets;
}

function resolveWindowsSigningConfig(env = process.env) {
  const requireSigning = isTruthyFlag(env?.SUPERWAGIE_WINDOWS_REQUIRE_SIGNING);
  const presentCertumVars = CERTUM_SIGNAL_VARS.filter((key) => trimEnv(env, key).length > 0);
  const missingCertumVars = CERTUM_REQUIRED_VARS.filter((key) => trimEnv(env, key).length === 0);
  const presentEsignerVars = ESIGNER_SIGNAL_VARS.filter((key) => trimEnv(env, key).length > 0);
  const missingEsignerVars = ESIGNER_REQUIRED_VARS.filter((key) => trimEnv(env, key).length === 0);

  if (presentCertumVars.length > 0 && presentEsignerVars.length > 0) {
    throw new Error(
      `Conflicting Windows signing configurations detected (both Certum SimplySign and SSL.com eSigner variables are set: ${[...presentCertumVars, ...presentEsignerVars].join(', ')}). Configure only one provider.`,
    );
  }

  if (presentCertumVars.length > 0) {
    if (missingCertumVars.length > 0) {
      throw new Error(
        `Incomplete Certum SimplySign configuration. Missing required environment variables: ${missingCertumVars.join(', ')}.`,
      );
    }
    const publisherName = trimEnv(env, 'CERTUM_PUBLISHER_NAME') || trimEnv(env, 'WINDOWS_SIGNING_PUBLISHER');
    if (requireSigning && !publisherName) {
      throw new Error(
        'SUPERWAGIE_WINDOWS_REQUIRE_SIGNING is enabled, so CERTUM_PUBLISHER_NAME must be set to match the certificate Subject CN for updater signature verification.',
      );
    }
    return {
      mode: 'certum-ssign',
      requireSigning,
      email: trimEnv(env, 'CERTUM_EMAIL'),
      otp: trimEnv(env, 'CERTUM_OTP'),
      publisherName,
      thumbprint: trimEnv(env, 'CERTUM_THUMBPRINT'),
      certSerial: trimEnv(env, 'CERTUM_CERT_SERIAL'),
      card: trimEnv(env, 'CERTUM_CARD'),
      timestampUrl: trimEnv(env, 'CERTUM_TIMESTAMP_URL') || DEFAULT_CERTUM_TIMESTAMP_URL,
      programName: trimEnv(env, 'CERTUM_PROGRAM_NAME') || 'SuperWagie',
      ssignPath: trimEnv(env, 'CERTUM_SSIGN_PATH'),
    };
  }

  if (presentEsignerVars.length > 0) {
    if (missingEsignerVars.length > 0) {
      throw new Error(
        `Incomplete SSL.com eSigner configuration. Missing required environment variables: ${missingEsignerVars.join(', ')}.`,
      );
    }
    const publisherName = trimEnv(env, 'ESIGNER_PUBLISHER_NAME');
    if (requireSigning && !publisherName) {
      throw new Error(
        'SUPERWAGIE_WINDOWS_REQUIRE_SIGNING is enabled, so ESIGNER_PUBLISHER_NAME must be set to match the certificate Subject CN for updater signature verification.',
      );
    }
    return {
      mode: 'esigner',
      requireSigning,
      username: trimEnv(env, 'ESIGNER_USERNAME'),
      password: trimEnv(env, 'ESIGNER_PASSWORD'),
      credentialId: trimEnv(env, 'ESIGNER_CREDENTIAL_ID'),
      totpSecret: trimEnv(env, 'ESIGNER_TOTP_SECRET'),
      publisherName,
      programName: trimEnv(env, 'ESIGNER_PROGRAM_NAME') || 'SuperWagie',
      jvmMaxMemory: trimEnv(env, 'ESIGNER_JVM_MAX_MEMORY') || '2048M',
      codeSignToolPath: trimEnv(env, 'CODE_SIGN_TOOL_PATH'),
    };
  }

  const hasLegacyCsc = Boolean(
    trimEnv(env, 'WIN_CSC_LINK') || trimEnv(env, 'CSC_LINK') || trimEnv(env, 'WINDOWS_CSC_LINK'),
  );
  if (hasLegacyCsc) {
    return { mode: 'csc', requireSigning };
  }

  if (requireSigning) {
    throw new Error(
      `Windows code signing is required (SUPERWAGIE_WINDOWS_REQUIRE_SIGNING=1), but no signing credentials were provided. Configure Certum SimplySign (${CERTUM_REQUIRED_VARS.join(', ')}, CERTUM_PUBLISHER_NAME, CERTUM_SSIGN_PATH) or SSL.com eSigner (${ESIGNER_REQUIRED_VARS.join(', ')}, ESIGNER_PUBLISHER_NAME, CODE_SIGN_TOOL_PATH).`,
    );
  }

  return { mode: 'none', requireSigning: false };
}

function buildElectronBuilderWindowsSigningArgs(env = process.env, signingScriptPath = __filename) {
  const config = resolveWindowsSigningConfig(env);
  if (config.mode !== 'esigner' && config.mode !== 'certum-ssign') {
    return { config, builderArgs: [] };
  }

  const builderArgs = [
    `--config.win.signtoolOptions.sign=${signingScriptPath}`,
    '--config.forceCodeSigning=true',
  ];
  if (config.publisherName) {
    builderArgs.push(
      `--config.win.signtoolOptions.publisherName=${config.publisherName}`,
      '--config.win.verifyUpdateCodeSignature=true',
    );
  }
  return { config, builderArgs };
}

function resolveJavaExecutable(toolRoot, env = process.env, platform = process.platform) {
  const javaName = platform === 'win32' ? 'java.exe' : 'java';
  const candidates = [];

  if (toolRoot && fs.existsSync(toolRoot)) {
    for (const entry of fs.readdirSync(toolRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && /^(jdk|jre)/i.test(entry.name)) {
        candidates.push(path.join(toolRoot, entry.name, 'bin', javaName));
      }
    }
  }

  const javaHome = trimEnv(env, 'JAVA_HOME');
  if (javaHome) {
    candidates.push(path.join(javaHome, 'bin', javaName));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return javaName;
}

function resolveCodeSignToolJar(toolRoot) {
  if (!toolRoot) {
    throw new Error('CODE_SIGN_TOOL_PATH must point to the extracted SSL.com CodeSignTool directory.');
  }
  const jarDir = path.join(toolRoot, 'jar');
  if (!fs.existsSync(jarDir)) {
    throw new Error(`CodeSignTool jar directory not found at ${jarDir}.`);
  }
  const jars = fs
    .readdirSync(jarDir)
    .filter((name) => /^code_sign_tool-.*\.jar$/i.test(name))
    .sort();
  if (jars.length === 0) {
    throw new Error(`No code_sign_tool-*.jar found in ${jarDir}.`);
  }
  return path.join(jarDir, jars[jars.length - 1]);
}

function isBundledResourceBinary(filePath) {
  const normalized = String(filePath ?? '').replace(/\\/g, '/');
  return /\/win(?:-[a-z0-9]+)?-unpacked\/resources\//i.test(normalized);
}

function resolveSsignExecutable(ssignPath, platform = process.platform) {
  if (!ssignPath) {
    throw new Error('CERTUM_SSIGN_PATH must point to the ssign executable or extracted directory.');
  }
  const resolved = path.resolve(ssignPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Certum ssign path does not exist: ${resolved}.`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    return resolved;
  }
  const binaryName = platform === 'win32' ? 'ssign.exe' : 'ssign';
  const candidate = path.join(resolved, binaryName);
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    throw new Error(`Certum ssign binary (${binaryName}) not found in ${resolved}.`);
  }
  return candidate;
}

function resolveSsignInvocation(filePath, env = process.env, platform = process.platform) {
  const config = resolveWindowsSigningConfig(env);
  if (config.mode !== 'certum-ssign') {
    throw new Error(`Expected Certum SimplySign (ssign) signing mode, got "${config.mode}".`);
  }
  if (!filePath || !String(filePath).trim()) {
    throw new Error('Windows signing target file path is empty.');
  }

  const executable = resolveSsignExecutable(config.ssignPath, platform);
  const normalizedTarget = path.resolve(filePath);
  const childEnv = {
    ...env,
    CERTUM_EMAIL: config.email,
    CERTUM_OTP: config.otp,
  };
  if (config.card) {
    childEnv.CERTUM_CARD = config.card;
  } else {
    delete childEnv.CERTUM_CARD;
  }
  if (config.certSerial) {
    childEnv.CERTUM_CERT_SERIAL = config.certSerial;
  } else {
    delete childEnv.CERTUM_CERT_SERIAL;
  }

  return {
    executable,
    args: [
      '--timestamp-url',
      config.timestampUrl,
      '--name',
      config.programName,
      normalizedTarget,
    ],
    env: childEnv,
    cwd: path.dirname(executable),
    secrets: extractOtpSecretsForRedaction(config.otp),
  };
}

function resolveCodeSignToolInvocation(filePath, env = process.env, platform = process.platform) {
  const config = resolveWindowsSigningConfig(env);
  if (config.mode !== 'esigner') {
    throw new Error(`Expected SSL.com eSigner signing mode, got "${config.mode}".`);
  }
  if (!filePath || !String(filePath).trim()) {
    throw new Error('Windows signing target file path is empty.');
  }

  const toolRoot = path.resolve(config.codeSignToolPath);
  const jarPath = resolveCodeSignToolJar(toolRoot);
  const javaExecutable = resolveJavaExecutable(toolRoot, env, platform);
  const normalizedTarget = path.resolve(filePath);

  return {
    executable: javaExecutable,
    args: [
      `-Xmx${config.jvmMaxMemory}`,
      '-jar',
      jarPath,
      'sign',
      `-username=${config.username}`,
      `-password=${config.password}`,
      `-credential_id=${config.credentialId}`,
      `-totp_secret=${config.totpSecret}`,
      `-program_name=${config.programName}`,
      `-input_file_path=${normalizedTarget}`,
      '-override=true',
    ],
    env: {
      ...env,
      CODE_SIGN_TOOL_PATH: toolRoot,
    },
    toolRoot,
    jarPath,
    secrets: [config.password, config.totpSecret],
  };
}

function redactSecrets(text, secrets = []) {
  let output = String(text ?? '');
  for (const secret of secrets) {
    if (secret) {
      output = output.split(secret).join('***');
    }
  }
  return output;
}

function assertCodeSignToolOutputClean(stdout, stderr, filePath, secrets = []) {
  const combined = `${stdout ?? ''}\n${stderr ?? ''}`;
  for (const pattern of CODE_SIGN_TOOL_ERROR_PATTERNS) {
    if (pattern.test(combined)) {
      const sanitized = redactSecrets(combined.trim(), secrets);
      throw new Error(`SSL.com CodeSignTool reported an error while signing ${filePath}:\n${sanitized}`);
    }
  }
}

async function sign(configuration) {
  const filePath = configuration?.path;
  if (isBundledResourceBinary(filePath)) {
    console.log(`[electron] Skipping bundled resource binary (preserving vendor signature / staged hash): ${filePath}`);
    return;
  }
  const config = resolveWindowsSigningConfig(process.env);

  if (config.mode === 'certum-ssign') {
    const invocation = resolveSsignInvocation(filePath, process.env, process.platform);
    console.log(`[electron] Signing Windows artifact with Certum SimplySign (ssign): ${path.basename(filePath)}`);

    let stdout = '';
    try {
      stdout = execFileSync(invocation.executable, invocation.args, {
        env: invocation.env,
        cwd: invocation.cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 300_000,
      });
    } catch (error) {
      const details = redactSecrets(
        [error.stdout, error.stderr, error.message].filter(Boolean).join('\n'),
        invocation.secrets,
      );
      throw new Error(`Certum SimplySign (ssign) failed while signing ${filePath}:\n${details}`);
    }

    if (stdout.trim()) {
      console.log(redactSecrets(stdout.trim(), invocation.secrets));
    }
    return;
  }

  const invocation = resolveCodeSignToolInvocation(filePath, process.env, process.platform);
  console.log(`[electron] Signing Windows artifact with SSL.com eSigner: ${path.basename(filePath)}`);

  let stdout = '';
  try {
    stdout = execFileSync(invocation.executable, invocation.args, {
      env: invocation.env,
      cwd: invocation.toolRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 300_000,
    });
  } catch (error) {
    const details = redactSecrets(
      [error.stdout, error.stderr, error.message].filter(Boolean).join('\n'),
      invocation.secrets,
    );
    throw new Error(`SSL.com CodeSignTool failed while signing ${filePath}:\n${details}`);
  }

  assertCodeSignToolOutputClean(stdout, '', filePath, invocation.secrets);
  if (stdout.trim()) {
    console.log(redactSecrets(stdout.trim(), invocation.secrets));
  }
}

module.exports = {
  CERTUM_REQUIRED_VARS,
  ESIGNER_REQUIRED_VARS,
  DEFAULT_CERTUM_TIMESTAMP_URL,
  hasWindowsTarget,
  isBundledResourceBinary,
  extractOtpSecretsForRedaction,
  resolveWindowsSigningConfig,
  buildElectronBuilderWindowsSigningArgs,
  resolveJavaExecutable,
  resolveCodeSignToolJar,
  resolveCodeSignToolInvocation,
  resolveSsignExecutable,
  resolveSsignInvocation,
  redactSecrets,
  assertCodeSignToolOutputClean,
  sign,
};
