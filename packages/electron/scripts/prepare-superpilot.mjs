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
} = {}) => {
  fs.mkdirSync(destDir, { recursive: true });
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
