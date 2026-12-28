// external: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/vite.node.config.ts
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveTargetArchitecture } from './target-architecture.mjs';
import { createOpenCodeMcpIdentityPlugin } from './opencode-mcp-identity.mjs';
import { bundledOpenCodeSourceFingerprint } from './opencode-server-staging.mjs';
import { pacoteGitFallbackPlugin } from './pacote-git-fallback-plugin.mjs';
import { wildcardMatchPlugin } from './wildcard-match-plugin.mjs';
import { windowsPowerShellPlugin } from './windows-powershell-plugin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const electronRoot = path.resolve(__dirname, '..');
const entry = path.join(electronRoot, 'opencode-server', 'serve.mjs');
const outputDir = path.join(electronRoot, 'resources', 'opencode-server');
const assetsDir = path.join(outputDir, 'assets');
const cacheRoot = path.join(electronRoot, '.cache', 'opencode-server');

const packageDir = (name, fromDir) => {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', ...name.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) throw new Error(`Cannot find installed package ${name} from ${fromDir}`);
  }
};

const readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

const electronManifest = readManifest(electronRoot);
const serverDir = packageDir('@opencode/server', electronRoot);
const coreDir = packageDir('@opencode/core', serverDir);
const pinnedVersion = electronManifest.devDependencies['@opencode/server'];
const appVersion = electronManifest.version;
const serverVersion = readManifest(serverDir).version;
if (serverVersion !== pinnedVersion) {
  throw new Error(`Installed @opencode/server ${serverVersion} does not match the pinned ${pinnedVersion}; run bun install.`);
}

const optionalVersion = (parentDir, name) => {
  const version = readManifest(parentDir).optionalDependencies?.[name];
  if (!version) throw new Error(`${readManifest(parentDir).name} has no optional dependency ${name}`);
  return version;
};

const sqliteStatementsPlugin = (rewritten) => ({
  name: 'opencode-sqlite-statements',
  setup(build) {
    build.onResolve({ filter: /^openchamber:sqlite-statements$/ }, () => ({
      path: path.join(electronRoot, 'opencode-server', 'sqlite-statements.mjs'),
    }));
    build.onResolve({ filter: /^openchamber:history-pack$/ }, () => ({
      path: path.join(electronRoot, 'opencode-server', 'history-pack.mjs'),
    }));
    build.onLoad({ filter: /[/\\]@effect[/\\]sql-sqlite-node[/\\]dist[/\\]SqliteClient\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      const cache = `const prepareCache = yield* Cache.makeWith(prepare, {
      capacity: options.prepareCacheSize ?? 200,
      timeToLive: exit => Exit.isSuccess(exit) ? prepareCacheTTL : Duration.zero
    });`;
      const lookup = 'Cache.get(prepareCache, sql)';
      const prepare = `const prepare = sql => Effect.try({
      try: () => db.prepare(sql),`;
      if (!code.includes(cache) || code.split(lookup).length !== 3 || !code.includes(prepare)) {
        throw new Error('SQLite preparation changed. Check whether cached queries still retain Effect fibers.');
      }
      const opened = 'setLoadExtensionEnabled(db, false);';
      const read = 'return statement.all(...params);';
      if (!code.includes(opened) || code.split(read).length !== 4) {
        throw new Error('SQLite reads changed. Every row must pass through the history unpacker.');
      }
      const next = code
        .replace(prepare, 'const prepare = (sql, source = db) => Effect.try({ try: () => source.prepare(sql),')
        .replace(cache, 'const cached = { prepare: cacheStatements(db, options.prepareCacheSize ?? 200, Duration.toMillis(prepareCacheTTL)) };')
        .replaceAll(lookup, 'prepare(sql, cached)')
        .replace(opened, `${opened}\n    const { unpackRows } = createUnpacker(db);`)
        .replaceAll(read, 'return unpackRows(statement.all(...params));');
      rewritten.add(args.path);
      return { loader: 'js', contents: `import { cacheStatements } from "openchamber:sqlite-statements";\nimport { createUnpacker } from "openchamber:history-pack";\n${next}` };
    });
  },
});

// external: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/src/node/target.ts
const nativeTargets = (platform, arch) => {
  const linux = platform === 'linux';
  const win = platform === 'win32';
  const nodePtyDir = packageDir('@lydell/node-pty', coreDir);
  const watcherDir = packageDir('@parcel/watcher', coreDir);
  const fffNodeDir = packageDir('@ff-labs/fff-node', coreDir);
  const ffiDir = packageDir('ffi-rs', fffNodeDir);
  const ptyDir = packageDir('@opencode/pty', coreDir);
  const pick = (parentDir, name) => ({ name, version: optionalVersion(parentDir, name) });
  return {
    nodePty: { ...pick(nodePtyDir, `@lydell/node-pty-${platform}-${arch}`), whole: true, entry: 'lib/index.js' },
    parcelWatcher: { ...pick(watcherDir, `@parcel/watcher-${platform}-${arch}${linux ? '-glibc' : ''}`), files: ['watcher.node'] },
    fff: {
      ...pick(fffNodeDir, `@ff-labs/fff-bin-${platform}-${arch}${linux ? '-gnu' : ''}`),
      files: [platform === 'darwin' ? 'libfff_c.dylib' : win ? 'fff_c.dll' : 'libfff_c.so'],
    },
    fffFfi: {
      ...pick(ffiDir, `@yuuang/ffi-rs-${platform}-${arch}${linux ? '-gnu' : win ? '-msvc' : ''}`),
      files: [`ffi-rs.${platform}-${arch}${linux ? '-gnu' : win ? '-msvc' : ''}.node`],
    },
    persistentPty: {
      ...pick(ptyDir, `@opencode/pty-${platform}-${arch}${linux ? '-gnu' : ''}`),
      files: [win ? 'bin/opencode-pty.exe' : 'bin/opencode-pty'],
      executable: true,
    },
  };
};

const tarballUrl = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;

const fetchPackage = async ({ name, version }) => {
  const dir = path.join(cacheRoot, `${name.replace('/', '+')}@${version}`);
  const packageRoot = path.join(dir, 'package');
  if (fs.existsSync(path.join(packageRoot, 'package.json'))) return packageRoot;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const url = tarballUrl(name, version);
  console.log(`[electron] downloading ${name}@${version}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
  const archive = path.join(dir, 'package.tgz');
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  const result = spawnSync('tar', ['-xzf', 'package.tgz'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`Failed to extract ${archive}: ${result.stderr || result.error?.message}`);
  fs.rmSync(archive, { force: true });
  return packageRoot;
};

const copy = (from, to, executable = false) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, filter: (source) => !source.endsWith('.pdb') });
  if (executable && process.platform !== 'win32') fs.chmodSync(to, 0o755);
};

const PLUGIN_OPTIONS_REVISION_EXPR = 'JSON.stringify([operation, server ? server.version : installed?.revision])';
const PLUGIN_OPTIONS_REVISION_ANCHOR = `const revision = ${PLUGIN_OPTIONS_REVISION_EXPR};`;
const PLUGIN_OPTIONS_EFFECT_ANCHOR = 'effect: (host) => plugin.effect({ ...host, options: operation.options })';

const pluginOptionsPlugin = (rewritten, pluginSecretsEntry) => ({
  name: 'opencode-plugin-options',
  setup(build) {
    build.onResolve({ filter: /^openchamber:plugin-secrets$/ }, () => ({ path: pluginSecretsEntry }));
    build.onLoad({ filter: /[/\\]@opencode[/\\]core[/\\]dist[/\\]chunks[/\\][^/\\]+\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      if (!code.includes(PLUGIN_OPTIONS_REVISION_ANCHOR) || !code.includes(PLUGIN_OPTIONS_EFFECT_ANCHOR)) return undefined;
      const resolved = `const __ocPluginOptionsResolved = yield* Effect.promise(() => __ocResolvePluginOptions(operation.target, operation.options));\n  const __ocPluginOptions = __ocPluginOptionsResolved && __ocPluginOptionsResolved.options !== undefined ? __ocPluginOptionsResolved.options : operation.options;\n  const revision = __ocPluginOptionsResolved && __ocPluginOptionsResolved.revision !== undefined ? JSON.stringify([operation, server ? server.version : installed?.revision, __ocPluginOptionsResolved.revision]) : ${PLUGIN_OPTIONS_REVISION_EXPR};`;
      const next = `import { resolveOpenChamberPluginOptions as __ocResolvePluginOptions } from "openchamber:plugin-secrets";\n${code}`
        .replace(PLUGIN_OPTIONS_REVISION_ANCHOR, resolved)
        .replace(PLUGIN_OPTIONS_EFFECT_ANCHOR, 'effect: (host) => plugin.effect({ ...host, options: __ocPluginOptions })');
      if (next === code) throw new Error('Failed to rewrite OpenCode plugin option resolution');
      rewritten.add(args.path);
      return { loader: 'js', contents: next };
    });
  },
});

// external: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/vite.node.config.ts
const claudeAgentSdkPlugin = (sdkEntry) => ({
  name: 'claude-agent-sdk',
  setup(build) {
    build.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: sdkEntry }));
  },
});

const GENERATE_SERVICES_ANCHOR = 'const services = locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }));';
const GENERATE_TEXT_ANCHOR = 'Effect.fn("server.generate.text")';
const GENERATE_HANDLERS_RETURN_ANCHOR = 'return handlers.handle("generate.text", text)';

const generateLocationPlugin = (rewritten) => ({
  name: 'opencode-generate-location',
  setup(build) {
    build.onLoad({ filter: /[/\\]@opencode[/\\]server[/\\]dist[/\\]chunks[/\\][^/\\]+\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      if (!code.includes(GENERATE_SERVICES_ANCHOR) || !code.includes(GENERATE_TEXT_ANCHOR)) return undefined;
      const start = code.indexOf(GENERATE_SERVICES_ANCHOR);
      const end = code.indexOf(GENERATE_HANDLERS_RETURN_ANCHOR, start);
      if (end === -1) throw new Error('Cannot find GenerateHandler return statement');
      const body = code.slice(start + GENERATE_SERVICES_ANCHOR.length, end);
      if (!body.includes('Effect.provide(services)')) {
        throw new Error('Cannot find Effect.provide(services) inside GenerateHandler');
      }
      const locationHelper = `${GENERATE_SERVICES_ANCHOR}
  const __ocProvideGenerateLocation = (effect) => Effect.gen(function* () {
    const req = yield* __ocGenerateHttpServerRequest.HttpServerRequest;
    const queryDir = new URL(req.url, "http://localhost").searchParams.get("location[directory]");
    const rawHeader = req.headers["x-opencode-directory"];
    let headerDir = "";
    if (typeof rawHeader === "string" && rawHeader) {
      try { headerDir = decodeURIComponent(rawHeader); } catch { headerDir = rawHeader; }
    }
    const dir = (queryDir || headerDir).trim();
    const target = dir ? locations.get(Location.Ref.make({ directory: AbsolutePath.make(dir) })) : services;
    return yield* effect.pipe(Effect.provide(target));
  });`;
      rewritten.add(args.path);
      return {
        loader: 'js',
        contents: `import { HttpServerRequest as __ocGenerateHttpServerRequest } from "effect/http";\n${code.slice(0, start)}${locationHelper}${body.replaceAll('Effect.provide(services)', '__ocProvideGenerateLocation')}${code.slice(end)}`,
      };
    });
  },
});

const nativeLoaderPlugin = {
  name: 'opencode-native-loaders',
  setup(build) {
    build.onResolve({ filter: /^jsonc-parser$/ }, (args) => {
      const umd = Bun.resolveSync(args.path, path.dirname(args.importer));
      const esm = umd.replace(/([/\\])umd([/\\])main\.js$/, '$1esm$2main.js');
      if (esm === umd || !fs.existsSync(esm)) throw new Error(`Unexpected jsonc-parser entry: ${umd}`);
      return { path: esm };
    });
    build.onLoad({ filter: /[/\\]ffi-rs[/\\]index\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      const start = code.indexOf('if (!nativeBinding) {');
      if (start === -1) throw new Error('Failed to rewrite the ffi-rs native binding loader');
      return {
        loader: 'js',
        contents: `const unavailable = () => { throw new Error("ffi-rs native binding unavailable") }
const nativeBinding = globalThis.__OPENCODE_FFF_FFI ?? {
  DataType: new Proxy({}, { get: (target, key) => target[key] ?? key }),
  PointerType: {}, FFITypeTag: {},
  open: unavailable, close: unavailable, load: unavailable, isNullPointer: unavailable, createPointer: unavailable,
  restorePointer: unavailable, unwrapPointer: unavailable, wrapPointer: unavailable, freePointer: unavailable,
}
const loadError = undefined
${code.slice(start)}`,
      };
    });
    build.onLoad({ filter: /[/\\]fff-node[/\\]dist[/\\]src[/\\]binary\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      const contents = code.replace('export function findBinary() {', 'export function findBinary() { if (process.env.FFF_BINARY_PATH) return process.env.FFF_BINARY_PATH;');
      if (contents === code) throw new Error('Failed to rewrite the FFF binary loader');
      return { loader: 'js', contents };
    });
    build.onLoad({ filter: /[/\\]photon-node[/\\]photon_rs\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      const original = "const path = require('path').join(__dirname, 'photon_rs_bg.wasm');";
      if (!code.includes(original)) throw new Error('Failed to rewrite the photon wasm loader');
      return { loader: 'js', contents: code.replace(original, `const path = globalThis.__OPENCODE_PHOTON_WASM_PATH || require('path').join(__dirname, 'photon_rs_bg.wasm');`) };
    });
    build.onLoad({ filter: /[/\\]turndown[/\\]lib[/\\]turndown\.es\.js$/ }, async (args) => {
      const code = await Bun.file(args.path).text();
      const contents = code.replace("    var domino = require('@mixmark-io/domino');", '');
      if (contents === code) throw new Error("Failed to rewrite Turndown's Domino require");
      return { loader: 'js', contents: `import domino from "@mixmark-io/domino"\n${contents}` };
    });
  },
};

const CONVERSATION_REVERT_MARKER = 'openchamber:conversation-revert:v1';
const STAGED_FILE_REVERT = 'openchamber:staged-file-revert';
const STAGED_FILE_REVERT_DEFECT = `Symbol.for(${JSON.stringify(STAGED_FILE_REVERT)})`;
const preserveRevertFilesPlugin = (rewritten) => ({
  name: 'opencode-preserve-revert-files',
  setup(build) {
    build.onLoad({ filter: /[/\\]@opencode[/\\]protocol[/\\]dist[/\\]groups[/\\]session\.js$/ }, async ({ path }) => {
      const code = await Bun.file(path).text();
      const endpoint = /\.add\(HttpApiEndpoint\.post\("session\.revert\.stage",[\s\S]+?\n\s*\}\)\)\)/;
      const match = endpoint.exec(code);
      if (!match) throw new Error('Cannot find the OpenCode revert stage endpoint');
      const conversation = match[0]
        .replaceAll('session.revert.stage', 'session.revert.conversation')
        .replace('/revert/stage', '/revert/conversation-only')
        .replace(', files: Schema.Boolean.pipe(Schema.optional)', ', clear: Schema.Boolean.pipe(Schema.optional), expectedMessageID: SessionMessage.ID.pipe(Schema.optional)')
        .replace('SessionBusyError, UnknownError]', `SessionBusyError, UnknownError, Schema.Struct({ code: Schema.Literal(${JSON.stringify(STAGED_FILE_REVERT)}) }).annotate({ httpApiStatus: 409 })]`)
        .replace('Stage session revert', 'Stage conversation rewind')
        .replace('Stage or move a reversible session boundary and optionally apply its file changes.', 'Stage a reversible session boundary without touching workspace files.');
      rewritten.add('endpoint');
      return { loader: 'js', contents: code.replace(endpoint, `${match[0]}\n    ${conversation}`) };
    });
    build.onLoad({ filter: /[/\\]@opencode[/\\]server[/\\]dist[/\\]chunks[/\\][^/\\]+\.js$/ }, async ({ path }) => {
      const code = await Bun.file(path).text();
      const handler = /\.handle\("session\.revert\.stage",[\s\S]+?\n\s*\}\)\)(?=\.handle\("session\.revert\.clear")/;
      const match = handler.exec(code);
      if (!match) return undefined;
      const call = 'session.revert.stage({ ...ctx.params, ...ctx.payload })';
      const invocation = `${call}.pipe(`;
      if (!match[0].includes(invocation)) throw new Error('Cannot find the OpenCode revert stage invocation');
      const conversation = match[0].replaceAll('"session.revert.stage"', '"session.revert.conversation"')
        .replace('files: ctx.payload.files', 'clear: ctx.payload.clear')
        .replace(invocation, `session.revert.stage({ ...ctx.params, ...ctx.payload, files: ctx.payload.clear ? "clear-conversation" : "preserve" }).pipe(
          Effect.catchCause((cause) => cause.reasons.length === 1 && __ocCause.isDieReason(cause.reasons[0]) && cause.reasons[0].defect === ${STAGED_FILE_REVERT_DEFECT}
            ? Effect.fail({ code: ${JSON.stringify(STAGED_FILE_REVERT)} })
            : Effect.failCause(cause)), `);
      rewritten.add('handler');
      return { loader: 'js', contents: `import { Cause as __ocCause } from "effect";\n${code.replace(handler, `${match[0]}${conversation}`)}` };
    });
    build.onLoad({ filter: /[/\\]@opencode[/\\]core[/\\]dist[/\\]chunks[/\\][^/\\]+\.js$/ }, async ({ path }) => {
      const code = await Bun.file(path).text();
      const adapter = /(sessions\.operations\.revert\.stage\(input\.sessionID, \{\s*messageID: input\.messageID,\s*files: input\.files,)/;
      if (adapter.test(code)) {
        rewritten.add('adapter');
        return { loader: 'js', contents: code.replace(adapter, '$1 expectedMessageID: input.expectedMessageID,') };
      }
      const service = /(Effect\.fn\("Session\.revert\.stage"\)[\s\S]+?files: input\.files,)/;
      if (service.test(code)) {
        rewritten.add('service');
        return { loader: 'js', contents: code.replace(service, '$1 expectedMessageID: input.expectedMessageID,') };
      }
      const projector = /(case \w+\.RevertEvent\.(?:Staged|Cleared)\.type:)\s*repl\.forget\(event.data.sessionID\);\s*return setSession\(db, event.data.sessionID, (\{ revert: (?:event.data.revert|null), time_updated: event.created \})\);/g;
      if (code.includes('.RevertEvent.Staged.type:')) {
        const table = /return db.update\((\w+)\).set\(values\).where\(eq\(\1.id, sessionID\)\)/.exec(code)?.[1];
        if (!table || [...code.matchAll(projector)].length !== 2) throw new Error('Cannot guard the conversation revert projection');
        rewritten.add('projector');
        return { loader: 'js', contents: code.replace(projector, (_original, label, update) => `${label}
      return Effect.gen(function* () {
        const expected = event.metadata?.openchamberConversationRevert;
        if (expected !== undefined) {
          const row = yield* db.select({ revert: ${table}.revert }).from(${table}).where(eq(${table}.id, event.data.sessionID)).get().pipe(Effect.orDie);
          const current = row?.revert;
          const allowed = expected === null
            ? row && !(current?.snapshot && current.files?.length)
            : current?.partID === ${JSON.stringify(CONVERSATION_REVERT_MARKER)} && current.messageID === expected;
          if (!allowed) {
            if (current?.snapshot && current.files?.length) return yield* Effect.die(${STAGED_FILE_REVERT_DEFECT});
            return yield* Effect.die(new Error("The staged rewind changed"));
          }
        }
        repl.forget(event.data.sessionID);
        yield* setSession(db, event.data.sessionID, ${update});
      });`) };
      }
      if (!code.includes('Effect.fn("SessionRevert.stage")')) return undefined;
      const plan = 'const revertFiles = input.files !== false;';
      const stage = /const snapshot = yield\* \w+;\s*const original = revertFiles \? input\.session\.revert\?\.snapshot[\s\S]+?yield\* bus\.publish\((\w+\.RevertEvent)\.Staged,/;
      if (!code.includes(plan) || !stage.test(code)) throw new Error('Cannot find the OpenCode revert snapshot restore');
      const planned = code.replace(plan, 'const revertFiles = input.files === undefined || input.files === true;');
      rewritten.add('stage');
      return { loader: 'js', contents: planned.replace(stage, (original, event) => `
    if (input.files === "preserve" || input.files === "clear-conversation") {
      const clear = input.files === "clear-conversation";
      const revert = { messageID: input.messageID, partID: ${JSON.stringify(CONVERSATION_REVERT_MARKER)}, files: [] };
      const options = { metadata: { openchamberConversationRevert: clear ? input.messageID : (input.expectedMessageID ?? null) } };
      if (clear) yield* bus.publish(${event}.Cleared, { sessionID: input.session.id }, options);
      else yield* bus.publish(${event}.Staged, { sessionID: input.session.id, revert }, options);
      return revert;
    }
    ${original}`) };
    });
  },
});

// external: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/script/ripgrep.ts
const stageRipgrep = async (platform, arch) => {
  const { PLATFORM, VERSION, extraction } = await import(pathToFileURL(path.join(coreDir, 'dist', 'ripgrep', 'release.js')).href);
  const config = PLATFORM[`${arch}-${platform}`];
  if (!config) throw new Error(`OpenCode pins no ripgrep build for ${platform}-${arch}`);
  const executable = platform === 'win32' ? 'rg.exe' : 'rg';
  const dir = path.join(cacheRoot, `ripgrep@${VERSION}-${config.platform}`);
  const extracted = path.join(dir, `ripgrep-${VERSION}-${config.platform}`, executable);
  if (!fs.existsSync(extracted)) {
    const filename = `ripgrep-${VERSION}-${config.platform}.${config.extension}`;
    console.log(`[electron] downloading ${filename}`);
    const response = await fetch(`https://github.com/BurntSushi/ripgrep/releases/download/${VERSION}/${filename}`);
    if (!response.ok) throw new Error(`Failed to download ${filename}: ${response.status} ${response.statusText}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== config.sha256) throw new Error(`Checksum mismatch for ${filename}`);
    const partial = `${dir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    const archive = path.join(partial, filename);
    fs.writeFileSync(archive, bytes);
    const command = extraction(archive, partial, config.extension);
    const result = spawnSync(command.command, command.args, { cwd: partial, encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error(`Failed to extract ${filename}: ${result.stderr || result.error?.message}`);
    fs.rmSync(archive, { force: true });
    if (!fs.existsSync(path.join(partial, path.relative(dir, extracted)))) throw new Error(`${filename} did not contain ${executable}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(partial, dir);
  }
  copy(extracted, path.join(assetsDir, 'ripgrep', executable), true);
  return path.posix.join('ripgrep', executable);
};

const main = async () => {
  const platform = process.env.OPENCHAMBER_OPENCODE_SERVER_PLATFORM || process.platform;
  const { node: arch } = resolveTargetArchitecture();
  const sourceFingerprint = bundledOpenCodeSourceFingerprint(electronRoot);

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const claudeAgentSdk = { name: '@anthropic-ai/claude-agent-sdk', version: readManifest(coreDir).peerDependencies?.['@anthropic-ai/claude-agent-sdk'] };
  if (!claudeAgentSdk.version) throw new Error('@opencode/core no longer names its Claude Agent SDK version');
  const claudeAgentSdkDir = await fetchPackage(claudeAgentSdk);
  const claudeAgentSdkEntry = path.join(claudeAgentSdkDir, readManifest(claudeAgentSdkDir).exports['.'].default);

  const mcpIdentity = createOpenCodeMcpIdentityPlugin({ clientVersion: appVersion });
  const generateLocations = new Set();
  const preserveRevertFiles = new Set();
  const sqliteClients = new Set();
  const rewrittenPluginOptions = new Set();
  const pacoteGitFallbacks = new Set();
  const wildcardMatches = new Set();
  const windowsShells = new Set();
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: outputDir,
    target: 'node',
    format: 'esm',
    splitting: true,
    minify: true,
    sourcemap: 'none',
    naming: { entry: '[name].mjs', chunk: 'chunks/[name]-[hash].mjs', asset: 'chunks/[name]-[hash].[ext]' },
    conditions: ['node'],
    define: {
      __OPENCODE_SERVER_VERSION__: JSON.stringify(serverVersion),
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.NODE_ENV': 'process.env.NODE_ENV',
    },
    plugins: [
      claudeAgentSdkPlugin(claudeAgentSdkEntry),
      generateLocationPlugin(generateLocations),
      pluginOptionsPlugin(rewrittenPluginOptions, path.join(electronRoot, 'opencode-server', 'plugin-secrets.mjs')),
      nativeLoaderPlugin,
      sqliteStatementsPlugin(sqliteClients),
      pacoteGitFallbackPlugin(pacoteGitFallbacks),
      wildcardMatchPlugin(wildcardMatches),
      ...(platform === 'win32' ? [windowsPowerShellPlugin(windowsShells)] : []),
      preserveRevertFilesPlugin(preserveRevertFiles),
      mcpIdentity.plugin,
    ],
  });
  if (!result.success) {
    for (const message of result.logs) console.error(message);
    throw new Error('Bundling the OpenCode server failed');
  }
  mcpIdentity.assertAllApplied();
  if (platform === 'win32' && windowsShells.size !== 1) throw new Error('Expected one OpenCode Windows shell launcher');
  if (generateLocations.size === 0) throw new Error('Failed to rewrite GenerateHandler location resolution');
  if (preserveRevertFiles.size !== 6) throw new Error('Failed to bundle conversation-only revert staging');
  if (!sqliteClients.size) throw new Error('Failed to isolate SQLite statements from request contexts');
  if (rewrittenPluginOptions.size === 0) {
    throw new Error('Failed to rewrite OpenCode plugin option resolution');
  }
  if (pacoteGitFallbacks.size === 0) throw new Error("Failed to rewrite pacote's git clone fallback");
  if (wildcardMatches.size === 0) throw new Error('Failed to replace the OpenCode wildcard regex');

  const historyCompactEntry = path.join(electronRoot, 'opencode-server', 'history-compact.mjs');
  const historyCompactResult = await Bun.build({
    entrypoints: [historyCompactEntry],
    outdir: path.join(outputDir, 'chunks'),
    target: 'node',
    format: 'esm',
    splitting: false,
    minify: true,
    sourcemap: 'none',
    naming: { entry: '[name].mjs' },
    conditions: ['node'],
    define: {
      __OPENCODE_SERVER_VERSION__: JSON.stringify(serverVersion),
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.NODE_ENV': 'process.env.NODE_ENV',
    },
  });
  if (!historyCompactResult.success) {
    for (const message of historyCompactResult.logs) console.error(message);
    throw new Error('Bundling the OpenCode history compaction worker failed');
  }

  const manifest = { sourceFingerprint };
  for (const [key, target] of Object.entries(nativeTargets(platform, arch))) {
    const source = await fetchPackage(target);
    const destination = path.join(assetsDir, ...target.name.split('/'));
    if (target.whole) {
      copy(source, destination);
      manifest[key] = path.posix.join(target.name, target.entry);
    } else {
      for (const file of target.files) copy(path.join(source, file), path.join(destination, file), target.executable);
      manifest[key] = path.posix.join(target.name, target.files[0]);
    }
  }
  manifest.ripgrep = await stageRipgrep(platform, arch);
  const spawnHelper = path.join(assetsDir, '@lydell', `node-pty-${platform}-${arch}`, 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
  if (fs.existsSync(spawnHelper)) fs.chmodSync(spawnHelper, 0o755);

  const photonDir = packageDir('@silvia-odwyer/photon-node', coreDir);
  copy(path.join(photonDir, 'photon_rs_bg.wasm'), path.join(assetsDir, 'photon_rs_bg.wasm'));
  manifest.photonWasm = 'photon_rs_bg.wasm';

  fs.writeFileSync(path.join(assetsDir, 'manifest.json'), `${JSON.stringify({ version: serverVersion, platform, arch, ...manifest }, null, 2)}\n`);
  console.log(`[electron] prepared OpenCode server ${serverVersion} for ${platform}-${arch}: ${path.relative(electronRoot, outputDir)}`);
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  if (Array.isArray(error?.errors)) {
    for (const item of error.errors) console.error(item);
  }
  process.exit(1);
});
