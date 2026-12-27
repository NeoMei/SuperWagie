# Bundled OpenCode server

## Ownership

This folder is the OpenCode the desktop app ships: `opencode serve` assembled from OpenCode's npm packages (`@opencode/server` and the packages it imports), pinned by the exact `@opencode/server` version in `packages/electron/package.json`. `scripts/prepare-opencode-server.mjs` bundles it with Bun into `resources/opencode-server/` and stages beside the bundle, under `assets/`, the native files OpenCode loads from disk, taken from the npm packages for the target platform and architecture. `scripts/verify-opencode-server.mjs` checks a staged or packaged copy.

The web server owns starting and stopping it. `lib/opencode/env-runtime.js` resolves `resources/opencode-server/serve.mjs` (or `OPENCHAMBER_BUNDLED_OPENCODE_SERVER_DIR`) as the `bundled` OpenCode and runs it through `resolveManagedOpenCodeLaunchSpec` on the host's own Node: Electron's executable with `ELECTRON_RUN_AS_NODE=1` in the app, the dev machine's Node under HMR. From there `lib/opencode/lifecycle.js` treats it like any OpenCode binary.

- `serve.mjs`: the entry. Answers `--version` without loading OpenCode, refuses every command but `serve`, adds the operating system trust store using the same certificate policy as the web server, sets the native paths, then loads the server. It runs as a bundle; the bundler defines `__OPENCODE_SERVER_VERSION__` from the pinned `@opencode/server` version.
- `args.mjs`: the command line, `serve [--stdio] [--hostname] [--port] [--cors]...` and `--version`.
- `assets.mjs`: points OpenCode at the staged natives (`OPENCODE_NODE_PTY_PATH`, `OPENCODE_PARCEL_WATCHER_PATH`, `OPENCODE_PHOTON_WASM_PATH`, `FFF_BINARY_PATH`, `OPENCODE_FFF_FFI_PATH`, `OPENCODE_PTY_BIN`, `OPENCODE_RIPGREP_PATH`) from `assets/manifest.json`.
- `plugin-runtime.mjs`: publishes OpenCode's plugin SDK so plugins that import `@opencode/plugin` get the host's copy.
- `wildcard-match.mjs`: linear wildcard scanner replacing OpenCode's catastrophic-backtracking regex when checking shell permission patterns full of `*`.
- `history-pack.mjs`, `history-packer.mjs`, `history-compact.mjs`, `history-schedule.mjs`: optional inactive session SQLite history packing (`OPENCHAMBER_HISTORY_PACK=1`, off by default) and transparent row unpacking in the bundled SQLite client.
- `server.mjs`: `opencode serve` in `default` and `stdio` modes. Service mode, the upstream web UI and the remote tunnel remain outside the desktop's server contract.

## Invariants

- It behaves as `opencode serve` does for the managed lifecycle: `--version` prints the bare version, `serve` prints `server listening on <url>` (`{"url":"<url>"}` with `--stdio`) on stdout, takes its password from `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`, and with `--stdio` exits when stdin closes, which is how Windows stops it.
- `server.mjs` maps the environment to server options exactly as OpenCode's `packages/cli/src/server-process.ts` does for those two modes, and runs on the `latest` channel: the same `opencode.db`, `opencode.log` and data folders as the user's own release CLI. A bump of OpenCode diffs that file between the old and new tag (the `opencode-v2` skill, *Bumping the pinned OpenCode*).
- The embedded server offers the OpenCode CLI's Bun-compatible TLS ciphers for `opencode.ai` and its subdomains. Explicit TLS settings and all other endpoints retain their existing ciphers.
- It removes `ELECTRON_RUN_AS_NODE` from its environment before anything starts: tools, MCP servers and shells inherit it, and an Electron app they launch would otherwise start as plain Node.
- Its environment keeps the user's own `NODE_ENV`, or none, however many npm plugins it loads: `prepare-opencode-server.mjs` defines `process.env.NODE_ENV` as `process.env.NODE_ENV` so `Bun.build` does not inline `"production"` into `@npmcli/config`.
- In stdio mode the server removes both password environment variables after reading them so tools cannot inherit the lease credential.
- It is a server script, never a command. The web server never puts its folder on `PATH` or its path in `OPENCODE_BINARY`, so a terminal or an agent's shell runs the user's own `opencode` or none.
- The staged natives match the target platform and architecture, not the build host's: Windows arm64 builds on x64 and macOS x64 on arm64. `verify-opencode-server.mjs` reads every native file's header to prove it.
- Desktop staging carries `rg` from the ripgrep release `@opencode/core` pins in `dist/ripgrep/release.js` after verifying its SHA-256 checksum, so OpenCode's grep and glob tools and agent shell commands find `rg` without a runtime download.
- The bundle carries the JavaScript of the Claude Agent SDK, at the version `@opencode/core` names as its optional peer, so OpenCode's Claude Agent provider works. The SDK's platform package (a Claude Code binary) stays out: the provider runs the user's `claude`.
- `scripts/opencode-mcp-identity.mjs` rewrites upstream OpenCode MCP client identity during bundling so standard MCP `initialize` handshakes report `clientInfo: { name: "SuperWagie", version: "<app version>" }`, OAuth 2.1 Dynamic Client Registration sends `client_name: "SuperWagie"`, `client_uri: "https://www.superwagie.com"`, and `logo_uri: "https://www.superwagie.com/assets/brand-logo.png"`, and the local OAuth callback page displays `犇马 SuperWagie`. Re-authorization skips cached legacy `opencode` client registrations while keeping existing token refreshes working. CIMD stays gated behind `SUPERWAGIE_MCP_OAUTH_CIMD=1` until `https://www.superwagie.com/oauth/superwagie/client.json` is live in production, so OAuth servers fall back to branded DCR immediately.

On Windows, deleting a watched project can make Node send its absolute folder name in a continuous stream of change events. Before OpenCode loads, the bundled server wraps `fs.watch` to close that handle on its first absolute-name event. Relative names still reach the listener, and watches using other encodings retain their original behavior. This wrapper runs only in the bundled Node server.

## Decisions

### Why the Windows launcher selects UTF-8

The shell reader decodes UTF-8. A local PowerShell writing to code page 437
can replace Chinese characters before the reader sees any bytes. The Windows
bundle initializes BOM-free console output for noninteractive PowerShell at
the local launch site, after permission checks. The command recorded in
history stays unchanged. For commands with leading declarations such as
`using namespace` or `param`, PowerShell parses the original text as a
separate script block so those declarations can still come first. The
launcher runs the block in the command scope after initializing UTF-8.
Remote commands, interactive PTYs and other shells
keep their existing arguments. This does not transcode native programs that
write their own legacy byte streams.

### Why a script on Electron's Node and not OpenCode's CLI binary

The CLI binary OpenCode publishes is a Bun executable that also carries its terminal UI, its web app and Bun itself: 213 MB in the app, against 33 to 40 MB, depending on the platform, for this server and its natives, which run on the Node every Electron build already contains. The managed lifecycle stays the same because the script answers the same command line.

### Why a child process and not the server inside the app's own process

OpenCode in the main process would share its fate: a hung or crashing agent would take the OpenChamber server and every window with it, and the server could no longer restart OpenCode on its own. A child keeps the restart, health and orphan machinery the lifecycle already has for every OpenCode, at the cost of the memory of a second Node process.

### Why `serve.mjs` sets the native paths and not a module imported first

The bundle splits into chunks, and an entry's statically imported chunks run before the entry's own code. OpenCode resolves its PTY binding while its modules evaluate, so the paths are set in the entry before it imports the server dynamically; a statically imported setup module would run after OpenCode already looked. The entry passes its own assets URL because `assets.mjs` runs from a chunk folder after bundling.

### Why the natives come from the registry and not from `node_modules`

`bun install` installs the platform packages of the build host only. Fetching the target's packages by the versions their parent packages name gives a cross-architecture build the right binaries and a host build the same files a release gets.

### Why some loaders are rewritten during bundling

`ffi-rs`, FFF's binary finder, photon's wasm loader and Turndown look for files next to their own package at run time, which a bundle no longer has; `jsonc-parser`'s `main` is a UMD build that requires its parts at run time. The plugin in `prepare-opencode-server.mjs` makes the same rewrites as OpenCode's Node build (`packages/cli/vite.node.config.ts`) and takes `jsonc-parser`'s ESM entry, so each loader reads the staged file or bundled module instead.

### Why a missing FFF binding allows startup

FFF reports itself unavailable without its native binding, and OpenCode falls back to plain file search. Failure to load that binding therefore leaves the server usable.

### Why plugins resolve the host's SDK

User-installed plugins can import `@opencode/plugin` without a copy installed beside them. Following OpenCode's Node build, the server publishes its Promise and Effect SDKs on `globalThis` and resolves plugin SDK specifiers to modules that re-export those copies.

### Why both Claude Code flags gate the same roots

The server reads `.claude` directories only for skills, so either `OPENCODE_DISABLE_CLAUDE_CODE` or `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS` disables those roots.

### Why MCP identity is rewritten during bundling and not through bun patches

`bun-patches` pins exact upstream package versions and breaks `bun install` on every OpenCode bump. A `Bun.build` plugin in `prepare-opencode-server.mjs` matches upstream source markers structurally and fails the build loudly if any expected target disappears on a new OpenCode release.

TypeScript plugin entries can import sibling files and directory indexes using Bun's resolution order. The bundled loader and the folder trust assessment share the ordered file candidates. The fallback applies to unresolved relative ESM imports from installed TypeScript or an OpenCode-marked local plugin. Node keeps its normal behavior for CommonJS and other modules.

### Why prepared SQLite statements bypass Effect Cache

Effect SQL's `Cache.makeWith` keeps completed lookup entries that retain request fibers and spans, holding full session transcripts in memory during long conversations. `prepare-opencode-server.mjs` replaces it in `@effect/sql-sqlite-node`'s `SqliteClient` with `sqlite-statements.mjs`, which caches only the prepared statement per connection with the same capacity, TTL and LRU eviction.

### Why wildcard matching does not use OpenCode's regex

Before a shell command runs, OpenCode checks it against a permission pattern containing the command's own text. `Wildcard.match` turns every `*` into `.*`, so a command with dozens of asterisks backtracks without end and freezes the server (#9437). `wildcardMatchPlugin` in `scripts/wildcard-match-plugin.mjs` replaces that function with `wildcard-match.mjs`, preserving trailing ` *` prefix matching and non-Unicode `RegExp` case folding in linear time.

### Why old history can be packed instead of left as raw JSON

When `OPENCHAMBER_HISTORY_PACK=1` is enabled (off by default), `history-packer.mjs` compresses JSON string literals of 160 characters or more from sessions idle for 3 hours into zstd blocks in `openchamber_pack` (and stores base64 media once by hash), while keeping SQL-indexed status and search fields inline. Every `SqliteClient` read passes through `createUnpacker(db).unpackRows(...)`, restoring exact bytes transparently, and `history-compact.mjs unpack` restores raw rows cleanly.

New references include a random database identifier so that marker examples in ordinary text stay literal. The first upgrade records the highest legacy pack ID. Earlier references remain readable, and new IDs cannot be claimed by legacy markers. Cancellation takes effect between committed batches and leaves the session checkpoint unchanged so the next run can finish it.
