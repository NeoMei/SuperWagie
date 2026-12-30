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

const listFiles = (dir) =>
  fs.readdirSync(dir)
    .filter((entry) => entry !== '.gitkeep' && entry !== 'manifest.json' && !entry.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((entry) => {
      const full = path.join(dir, entry);
      const stat = fs.statSync(full);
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
  const candidateSourceBin = process.env.SUPERPILOT_PREBUILT_BINARY
    || process.env.SUPERPILOT_SOURCE_BINARY
    || path.join(sourceDir, 'target', 'release', binaryName);
  const defaultToml = process.env.SUPERPILOT_SOURCE_CONFIG
    || path.join(sourceDir, 'config', 'superpilot.default.toml');
  const currentSourceSha = fs.existsSync(candidateSourceBin) ? sha256File(candidateSourceBin) : null;
  const currentConfigSha = fs.existsSync(defaultToml) ? sha256File(defaultToml) : null;

  if (fs.existsSync(existingManifestPath) && fs.existsSync(existingBinPath) && !process.env.SUPERPILOT_FORCE_RESTAGE) {
    try {
      const manifest = JSON.parse(fs.readFileSync(existingManifestPath, 'utf8'));
      const sourceUnchanged = !currentSourceSha || manifest.sourceBinarySha256 === currentSourceSha;
      const configUnchanged = !currentConfigSha || manifest.configSha256 === currentConfigSha;
      if (
        manifest.component === 'superpilot'
        && manifest.target === target
        && sha256File(existingBinPath) === manifest.binarySha256
        && models.every(({ enabled, files }) => files.every(([, name, sha]) => {
          const entry = manifest.files?.find((file) => file.path === name);
          return enabled
            ? entry?.sha256 === sha && validModelFile(path.join(destDir, name), sha)
            : !entry;
        }))
        && sourceUnchanged
        && configUnchanged
      ) {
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

  const destBin = path.join(destDir, binaryName);
  // Always unlink existing Mach-O binary before copying so macOS APFS does not retain a stale kernel cs_blob on the vnode.
  fs.rmSync(destBin, { force: true });
  fs.copyFileSync(builtBin, destBin);
  if (!isWin) fs.chmodSync(destBin, 0o755);
  if (process.platform === 'darwin') {
    const signIdentity = process.env.SUPERPILOT_CODESIGN_IDENTITY || 'Developer ID Application: QUUKK LLC. (UJ9QW86MZ3)';
    const signed = spawnSync(
      '/usr/bin/codesign',
      ['--force', '--options', 'runtime', '--identifier', 'com.quukk.superwagie.superpilot', '--sign', signIdentity, destBin],
      { stdio: 'ignore' },
    );
    if (signed.status !== 0) {
      // Leave Apple linker's ad-hoc signature untouched if Developer ID identity is absent on a contributor machine.
    }
  }

  if (fs.existsSync(defaultToml)) {
    fs.copyFileSync(defaultToml, path.join(destDir, 'superpilot.default.toml'));
  }

  for (const { dir, files, label } of models) {
    if (!dir) continue;
    for (const [source, name, sha] of files) {
      const dest = path.join(destDir, name);
      if (validModelFile(dest, sha)) continue;
      fs.rmSync(dest, { force: true });
      fs.copyFileSync(path.join(dir, source), dest);
      if (!validModelFile(dest, sha)) throw new Error(`Failed to stage ${label} file: ${name}`);
    }
  }

  const srcLicense = path.join(sourceDir, 'LICENSE');
  const destLicense = path.join(destDir, 'LICENSE');
  if (fs.existsSync(srcLicense)) {
    fs.copyFileSync(srcLicense, destLicense);
  } else if (!fs.existsSync(destLicense)) {
    fs.writeFileSync(destLicense, 'MIT License - QUUKK LLC. (SuperWagie Built-in SuperPilot)\n', 'utf8');
  }

  const cargoToml = fs.existsSync(path.join(sourceDir, 'Cargo.toml'))
    ? fs.readFileSync(path.join(sourceDir, 'Cargo.toml'), 'utf8')
    : '';
  const versionMatch = /version\s*=\s*"([^"]+)"/.exec(cargoToml);
  const version = versionMatch ? versionMatch[1] : '0.1.0';
  const binarySha256 = sha256File(destBin);
  const files = listFiles(destDir);

  const manifest = {
    schemaVersion: 1,
    component: 'superpilot',
    version,
    target,
    binary: binaryName,
    binarySha256,
    sourceBinarySha256: sha256File(builtBin),
    configSha256: fs.existsSync(defaultToml) ? sha256File(defaultToml) : null,
    files,
  };
  fs.writeFileSync(existingManifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { reused: false, manifest };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = stageSuperPilotResource();
  console.log(
    `[superpilot] ${result.reused ? 'verified cached' : 'staged'} ${result.manifest.target} v${result.manifest.version} (${result.manifest.binarySha256.slice(0, 12)})`,
  );
}
