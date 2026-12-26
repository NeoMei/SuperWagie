// Checks what electron-builder put into app.asar against what the packaged
// runtime needs. The `files` exclusions in package.json keep unused files out;
// this check stops a pattern change from shipping the web build twice, or from
// cutting something the server loads at startup.
const fs = require('node:fs');
const path = require('node:path');

const WEB_PACKAGE = 'node_modules/@openchamber/web';

// Packaged builds serve the UI from Resources/web-dist (OPENCHAMBER_DIST_DIR),
// so the web package's own build output is dead weight inside the archive.
const FORBIDDEN_DIRECTORIES = [`${WEB_PACKAGE}/dist`];

// The app's own files, outside node_modules. Anything else there means the
// `files` patterns fell back to copying the whole package directory.
const APP_FILES = [
  'dist-bundle/entry.mjs',
  'dist-bundle/main.mjs',
  'dist-bundle/early-startup.mjs',
  'preload.mjs',
  // The browser panel session's preload, loaded from the app path.
  'browser-panel-preload.cjs',
  'package.json',
];

const builtinMarkdownFiles = (directory, archiveDirectory) => fs.readdirSync(directory, { withFileTypes: true })
  .filter((entry) => entry.name !== 'node_modules')
  .flatMap((entry) => {
    const archivePath = `${archiveDirectory}/${entry.name}`;
    if (entry.isDirectory()) return builtinMarkdownFiles(path.join(directory, entry.name), archivePath);
    return entry.isFile() && entry.name.endsWith('.md') ? [archivePath] : [];
  });

const REQUIRED_FILES = [
  ...APP_FILES,
  // server/index.js reads the version from the package manifest.
  `${WEB_PACKAGE}/package.json`,
  `${WEB_PACKAGE}/server/index.js`,
  // Skills load their instructions and references at runtime. Check the source
  // payload so a newly bundled Markdown file cannot be silently filtered out.
  ...builtinMarkdownFiles(
    path.resolve(__dirname, '../../web/server/builtin-skills'),
    `${WEB_PACKAGE}/server/builtin-skills`,
  ),
  ...['.superwagie-bundle.json', 'VENDOR-SNAPSHOT.json',
    ...require('../../web/server/builtin-skills/skills/obsidian-excalidraw/VENDOR-SNAPSHOT.json').files.map(file => file.path),
  ].map(file => `${WEB_PACKAGE}/server/builtin-skills/skills/obsidian-excalidraw/${file}`),
  // SuperVideo validates every pinned payload file before installing its engine.
  // Its dependency lock and TSX render inputs must survive dependency filters.
  ...['engine-manifest.json',
    ...require('../../web/server/builtin-skills/supervideo-engine/engine-manifest.json').files.map((file) => file.path),
  ].map((file) => `${WEB_PACKAGE}/server/builtin-skills/supervideo-engine/${file}`),
];

// ripgrep ships in Resources/ripgrep for the target architecture
// (prepare-ripgrep.mjs). The npm platform packages hold the build host's
// binary, so they stay out of the archive.
const RIPGREP_PLATFORM_PACKAGE = /(?:^|\/)node_modules\/@vscode\/ripgrep-[^/]+\//;
const RIPGREP_BINARY = process.platform === 'win32' ? 'rg.exe' : 'rg';
const LOCAL_RESOURCES = ['opencode-cli', 'opencode-server', 'embedded-knowledge', 'hy-memory', 'cua-driver', 'browserskill', 'superpilot', 'presentation-runtime', 'superweb', 'ripgrep', 'windows-diagnostics'];
const NATIVE_DEPENDENCY_FILE = /\.(?:node|dylib|dll|so|exe)$/i;
const LOCAL_NATIVE_PACKAGE = /(?:^|\/)node_modules\/(?:node-pty|bun-pty|sherpa-onnx[^/]*|@sherpa-onnx\/[^/]+)(?:\/|$)/;

// Run by git and ssh as separate processes, so they must exist on disk.
const REQUIRED_UNPACKED_FILES = [
  `${WEB_PACKAGE}/server/lib/git/credential-helper.js`,
  `${WEB_PACKAGE}/server/lib/git/ssh-wrapper.js`,
  `${WEB_PACKAGE}/server/lib/git/repository-credential-helper.js`,
];

/**
 * Lists the files recorded in an asar header.
 * Layout: a pickle holding the header size, then a pickle holding the header
 * JSON string (payload size at offset 8, string length at 12, string at 16).
 */
const readAsarFiles = (asarPath) => {
  const descriptor = fs.openSync(asarPath, 'r');
  try {
    const prefix = Buffer.alloc(16);
    fs.readSync(descriptor, prefix, 0, prefix.length, 0);
    const headerLength = prefix.readUInt32LE(12);
    const header = Buffer.alloc(headerLength);
    fs.readSync(descriptor, header, 0, headerLength, 16);
    const files = [];
    const visit = (node, prefixPath) => {
      for (const [name, entry] of Object.entries(node.files)) {
        const entryPath = prefixPath ? `${prefixPath}/${name}` : name;
        if (entry.files) {
          visit(entry, entryPath);
        } else {
          files.push({ path: entryPath, unpacked: entry.unpacked === true });
        }
      }
    };
    visit(JSON.parse(header.toString('utf8')), '');
    return files;
  } finally {
    fs.closeSync(descriptor);
  }
};

const findPackagedAppContentProblems = (files) => {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const problems = [];
  const strayAppFiles = files.filter((file) => !file.path.startsWith('node_modules/') && !APP_FILES.includes(file.path));
  if (strayAppFiles.length > 0) {
    const examples = strayAppFiles.slice(0, 5).map((file) => file.path).join(', ');
    problems.push(`${strayAppFiles.length} unexpected files outside node_modules (${examples})`);
  }
  for (const directory of FORBIDDEN_DIRECTORIES) {
    const count = files.filter((file) => file.path.startsWith(`${directory}/`)).length;
    if (count > 0) problems.push(`${directory} must not be packaged (${count} files found)`);
  }
  const platformPackageFiles = files.filter((file) => RIPGREP_PLATFORM_PACKAGE.test(file.path)).length;
  if (platformPackageFiles > 0) {
    problems.push(`@vscode/ripgrep platform packages must not be packaged (${platformPackageFiles} files found); the binary ships in Resources/ripgrep`);
  }
  for (const required of REQUIRED_FILES) {
    if (!byPath.has(required)) problems.push(`${required} is missing`);
  }
  for (const required of REQUIRED_UNPACKED_FILES) {
    const file = byPath.get(required);
    if (!file) problems.push(`${required} is missing`);
    else if (!file.unpacked) problems.push(`${required} must be unpacked from the asar`);
  }
  return problems;
};

const verifyPackagedAppContents = (resourcesPath, { remoteClient = false } = {}) => {
  const asarPath = path.join(resourcesPath, 'app.asar');
  const files = readAsarFiles(asarPath);
  const problems = findPackagedAppContentProblems(files);
  for (const required of REQUIRED_UNPACKED_FILES) {
    if (!fs.existsSync(path.join(`${asarPath}.unpacked`, required))) {
      problems.push(`${required} is missing from app.asar.unpacked`);
    }
  }
  if (remoteClient) {
    const modeFile = path.join(resourcesPath, 'desktop-mode.json');
    let mode;
    try { mode = JSON.parse(fs.readFileSync(modeFile, 'utf8')); } catch { /* Report the contract error below. */ }
    if (JSON.stringify(mode) !== JSON.stringify({ mode: 'remote-client' })) problems.push('Remote client requires its fixed desktop-mode.json');
    if (!fs.existsSync(path.join(resourcesPath, 'web-dist', 'index.html'))) problems.push('Remote client requires bundled web-dist/index.html');
    for (const resource of LOCAL_RESOURCES) {
      if (fs.existsSync(path.join(resourcesPath, resource))) problems.push(`Remote client must not bundle ${resource}`);
    }
    for (const file of files) {
      if (NATIVE_DEPENDENCY_FILE.test(file.path) || LOCAL_NATIVE_PACKAGE.test(file.path)) problems.push(`Remote client must not bundle local native dependency ${file.path}`);
    }
  } else {
    const ripgrep = path.join(resourcesPath, 'ripgrep', RIPGREP_BINARY);
    if (!fs.existsSync(ripgrep)) problems.push(`${ripgrep} is missing; run prepare:ripgrep before packaging`);
    // Excalidraw reuses this existing physical resource; it must not resolve a
    // global/user driver or a package hidden inside the application archive.
    try {
      let directory = resourcesPath;
      for (const segment of ['superweb', 'vendor', 'node_modules', 'playwright-core']) {
        directory = path.join(directory, segment);
        const stat = fs.lstatSync(directory);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Linked driver');
      }
      const physical = fs.realpathSync(directory);
      for (const file of ['package.json', 'index.mjs', 'LICENSE', 'NOTICE']) {
        const filename = path.join(directory, file);
        if (!fs.statSync(filename).isFile() || path.dirname(fs.realpathSync(filename)) !== physical) throw new Error('Missing driver file');
      }
      const identity = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
      if (identity.name !== 'playwright-core' || identity.version !== '1.64.1') throw new Error('Wrong driver');
    } catch { problems.push('Excalidraw requires physical SuperWeb Playwright 1.64.1, its entry and licenses'); }

  }
  if (problems.length > 0) {
    throw new Error(`Packaged app contents check failed for ${asarPath}:\n- ${problems.join('\n- ')}`);
  }
};

module.exports = { readAsarFiles, findPackagedAppContentProblems, verifyPackagedAppContents };
