import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const electronDir = path.resolve(__dirname, '..');
const outputDir = path.join(electronDir, 'resources', 'superpilot');
const isWin = process.platform === 'win32';
const binaryName = isWin ? 'superpilot.exe' : 'superpilot';

const sha256File = (filePath) =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

// sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20, chunk 8. Keep these
// pins in sync with superpilot-audio's stop_words.rs. No runtime downloads.
const stopModelFiles = [
  ['tokens.txt', 'stop-tokens.txt', '2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0'],
  ['encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx', 'stop-encoder.onnx', '2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5'],
  ['decoder-epoch-13-avg-2-chunk-8-left-64.onnx', 'stop-decoder.onnx', '63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21'],
  ['joiner-epoch-13-avg-2-chunk-8-left-64.int8.onnx', 'stop-joiner.onnx', '190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1'],
];

// Silero VAD 5.1.2 (MIT). Retain the upstream license beside the model.
const speechFiles = [
  ['silero_vad.onnx', 'silero_vad.onnx', '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f'],
  ['SILERO_LICENSE', 'SILERO_LICENSE', '2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b'],
];

// TinyASR zh-Hans INT4 Zipformer + Silero VAD (Apache-2.0 / MIT, WP-09 pure-Rust on-device ASR).
const tinyAsrModelFiles = [
  ['zh.tzf.gz', 'zh.tzf.gz', '5c381dab6ed388ac485c957835e3fe0d67edaebf00c98163b0666dabab478eea'],
  ['silero_vad.onnx.gz', 'silero_vad.onnx.gz', '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'],
];

const validModelFile = (file, sha) =>
  fs.existsSync(file) && fs.lstatSync(file).isFile() && sha256File(file) === sha;

const identity = 'Developer ID Application: QUUKK LLC. (UJ9QW86MZ3)';
const identifier = 'com.quukk.superwagie.superpilot';
const requirement = `identifier "${identifier}" and anchor apple generic and certificate leaf[subject.OU] = "UJ9QW86MZ3" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;

const codesign = (args) => {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0) {
    throw new Error(`SuperPilot Developer ID signing or verification failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
  }
};
const verifySignature = (file) => {
  if (process.platform === 'darwin') codesign(['--verify', '--strict', '-R=' + requirement, file]);
};

const listFiles = (dir) =>
  fs.readdirSync(dir)
    .filter((entry) => entry !== '.gitkeep' && entry !== 'manifest.json')
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((entry) => {
      const full = path.join(dir, entry);
      const stat = fs.lstatSync(full);
      if (!stat.isFile()) throw new Error(`Unsupported SuperPilot resource: ${entry}`);
      return {
        path: entry,
        sha256: sha256File(full),
        size: stat.size,
      };
    });

export const stageSuperPilotResource = ({
  sourceDir = process.env.SUPERPILOT_SOURCE_DIR
    || path.resolve(electronDir, '..', '..', '..', 'SuperPilot'),
  target = `${process.platform}-${process.arch}`,
  destDir = outputDir,
  kwsDir = process.env.SUPERPILOT_KWS_DIR,
  vadDir = process.env.SUPERPILOT_VAD_DIR,
  tinyAsrDir = process.env.SUPERPILOT_TINYASR_DIR,
  sourceBinary = process.env.SUPERPILOT_PREBUILT_BINARY || process.env.SUPERPILOT_SOURCE_BINARY || process.env.SUPERPILOT_SOURCE_BIN,
} = {}) => {
  fs.mkdirSync(destDir, { recursive: true });
  const models = [
    { label: 'stop model', dir: kwsDir, files: stopModelFiles },
    { label: 'speech detector', dir: vadDir, files: speechFiles },
    { label: 'tinyasr model', dir: tinyAsrDir, files: tinyAsrModelFiles },
  ].map((model) => ({
    ...model,
    enabled: Boolean(model.dir) || model.files.some(([, name]) => fs.existsSync(path.join(destDir, name))),
  }));
  for (const { enabled, dir, files, label } of models) {
    if (!enabled) continue;
    for (const [source, name, sha] of files) {
      const file = dir ? path.join(dir, source) : path.join(destDir, name);
      if (!validModelFile(file, sha)) throw new Error(`Missing or invalid ${label} file: ${file}`);
    }
  }
  const existingManifestPath = path.join(destDir, 'manifest.json');
  const existingBinPath = path.join(destDir, binaryName);
  const candidateSourceBin = sourceBinary || path.join(sourceDir, 'target', 'release', binaryName);
  if (sourceBinary && !fs.existsSync(sourceBinary)) {
    throw new Error(`Missing explicit SuperPilot binary: ${sourceBinary}`);
  }
  if (process.platform === 'darwin' && process.env.SUPERPILOT_CODESIGN_IDENTITY === '-') {
    throw new Error('SuperPilot requires a Developer ID Application signature');
  }
  const defaultToml = process.env.SUPERPILOT_SOURCE_CONFIG
    || path.join(sourceDir, 'config', 'superpilot.default.toml');
  const currentSourceSha = fs.existsSync(candidateSourceBin) ? sha256File(candidateSourceBin) : null;
  const currentConfigSha = fs.existsSync(defaultToml) ? sha256File(defaultToml) : null;

  if (fs.existsSync(existingManifestPath) && fs.existsSync(existingBinPath) && !process.env.SUPERPILOT_FORCE_RESTAGE) {
    try {
      const manifest = JSON.parse(fs.readFileSync(existingManifestPath, 'utf8'));
      const sourceUnchanged = !currentSourceSha || manifest.sourceBinarySha256 === currentSourceSha;
      const config = path.join(destDir, 'superpilot.default.toml');
      const configUnchanged = (!currentConfigSha || manifest.configSha256 === currentConfigSha)
        && (manifest.configSha256 ? validModelFile(config, manifest.configSha256) : !fs.existsSync(config));
      if (
        manifest.schemaVersion === 1 && manifest.component === 'superpilot'
        && manifest.binary === binaryName && fs.existsSync(path.join(destDir, 'LICENSE'))
        && manifest.target === target
        && JSON.stringify(listFiles(destDir)) === JSON.stringify(manifest.files)
        && manifest.files.some(file => file.path === binaryName && file.sha256 === manifest.binarySha256)
        && models.every(({ enabled, files }) => files.every(([, name, sha]) => {
          const entry = manifest.files?.find((file) => file.path === name);
          return enabled
            ? entry?.sha256 === sha
            : !entry;
        }))
        && sourceUnchanged
        && configUnchanged
      ) {
        verifySignature(existingBinPath);
        return { reused: true, manifest };
      }
    } catch {}
  }

  let builtBin = candidateSourceBin;
  if (!fs.existsSync(builtBin) && fs.existsSync(path.join(sourceDir, 'Cargo.toml'))) {
    const build = spawnSync('cargo', ['build', '--release', '-p', 'superpilot-daemon'], {
      cwd: sourceDir,
      stdio: 'inherit',
    });
    if (build.status !== 0) {
      throw new Error(`Failed to build superpilot-daemon from ${sourceDir}`);
    }
    builtBin = path.join(sourceDir, 'target', 'release', binaryName);
  }

  if (!fs.existsSync(builtBin)) {
    throw new Error(
      `SuperPilot binary not found at ${builtBin}. Set SUPERPILOT_SOURCE_DIR or SUPERPILOT_PREBUILT_BINARY.`,
    );
  }

  // Keep the complete previous installation until the replacement is signed
  // and all files, including cached models, have been verified.
  const scratch = fs.mkdtempSync(path.join(path.dirname(destDir), '.superpilot-stage-'));
  const staged = path.join(scratch, 'next');
  const previous = path.join(scratch, 'previous');
  try {
    fs.mkdirSync(staged);
    const destBin = path.join(staged, binaryName);
    fs.copyFileSync(builtBin, destBin);
    if (!isWin) fs.chmodSync(destBin, 0o755);
    if (process.platform === 'darwin') {
      codesign(['--force', '--options', 'runtime', '--identifier', identifier,
        '--sign', process.env.SUPERPILOT_CODESIGN_IDENTITY || identity, destBin]);
      verifySignature(destBin);
    }
    const config = path.join(staged, 'superpilot.default.toml');
    if (currentConfigSha) fs.copyFileSync(defaultToml, config);
    for (const { enabled, dir, files, label } of models) {
      if (!enabled) continue;
      for (const [source, name, sha] of files) {
        const dest = path.join(staged, name);
        fs.copyFileSync(dir ? path.join(dir, source) : path.join(destDir, name), dest);
        if (!validModelFile(dest, sha)) throw new Error(`Failed to stage ${label} file: ${name}`);
      }
    }
    const license = path.join(sourceDir, 'LICENSE');
    const cachedLicense = path.join(destDir, 'LICENSE');
    const destLicense = path.join(staged, 'LICENSE');
    if (fs.existsSync(license)) fs.copyFileSync(license, destLicense);
    else if (fs.existsSync(cachedLicense)) fs.copyFileSync(cachedLicense, destLicense);
    else fs.writeFileSync(destLicense, 'MIT License - QUUKK LLC. (SuperWagie Built-in SuperPilot)\n');
    if (fs.existsSync(path.join(destDir, '.gitkeep'))) fs.writeFileSync(path.join(staged, '.gitkeep'), '');

    const cargoToml = fs.existsSync(path.join(sourceDir, 'Cargo.toml'))
      ? fs.readFileSync(path.join(sourceDir, 'Cargo.toml'), 'utf8')
      : '';
    const versionMatch = /version\s*=\s*"([^"]+)"/.exec(cargoToml);
    const version = versionMatch ? versionMatch[1] : '0.1.0';
    const binarySha256 = sha256File(destBin);
    const files = listFiles(staged);

    const manifest = {
      schemaVersion: 1,
      component: 'superpilot',
      version,
      target,
      binary: binaryName,
      binarySha256,
      sourceBinarySha256: sha256File(builtBin),
      configSha256: currentConfigSha,
      files,
    };
    fs.writeFileSync(path.join(staged, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    fs.renameSync(destDir, previous);
    try {
      fs.renameSync(staged, destDir);
    } catch (error) {
      fs.renameSync(previous, destDir);
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
    return { reused: false, manifest };
  } finally {
    // Preserve the backup for recovery if even the rollback rename failed.
    if (!fs.existsSync(previous)) fs.rmSync(scratch, { recursive: true, force: true });
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = stageSuperPilotResource();
  console.log(
    `[superpilot] ${result.reused ? 'verified cached' : 'staged'} ${result.manifest.target} v${result.manifest.version} (${result.manifest.binarySha256.slice(0, 12)})`,
  );
}
