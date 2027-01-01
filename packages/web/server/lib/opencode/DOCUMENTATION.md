# OpenCode Module Documentation

Unified model routes register after UI auth and before the OpenCode proxy.
Product help routes share that feature-registration boundary. They serve bundled
help without model access, and resolve the Small Model lazily only for a submitted
question scoped to the UI's active directory. Requests without a directory keep
using local help. Its content and selection contract belong to
`../product-help/DOCUMENTATION.md`.
`model-configuration-env.js` scopes bundled skill resolution to the active
server's data directory. Managed OpenCode receives the private resolver path
and executable, without provider keys. Packaged desktop uses the standalone
resolver produced by the web build; development uses the source CLI.

## Purpose
This module provides OpenCode server integration utilities for the web server runtime, including configuration management and provider authentication.

## Standard engine API contract

The standard runtime pins the official client, schema and packaged CLI to
2.6.7. External and standalone engines must be 2.2.4 or newer within 2.x;
`compatibility.js` owns this minimum and the VS Code CLI preflight uses the
same predicate. The frozen Intel local source retains its separate 2.1.4
engine and compatibility guard until it is ported independently.

Existing stateless text generation uses the SDK's
`experimental.generate.text` and `/api/experimental/generate/text`. Shared UI
MCP connect/disconnect and binary temporary-file writes also use their
`experimental` SDK namespaces. Directory/auth headers, request bodies and
cancellation remain with the existing transports. No media-URI opt-in is sent.
The shared UI restores `ModelNotFoundError` to HTTP 404 only for stateless
`generate.text`. Permission/form refresh and ancestor-message lookup must never
interpret a missing catalog model as a settled request or missing message.
`LocationNotFoundError` keeps its existing unmapped status.

Cold catalog recovery and deleted-directory archive recovery remain available.
A slow plugin can still return a 503 `ServiceUnavailableError` with service
`plugin` before provider dispatch. Generation retries only that error or a
`ModelNotFoundError` naming the exact selected provider and model, using the
SDK error guards and the existing bounded deadline. Provider failures are
never replayed by catalog recovery.

### Why engine pins move together

The client defines the request routes and typed error bodies, so the bundled
engine and minimum external version must support those same requests. A
version-only dependency bump can leave legacy SDK aliases in use and miss
catalog errors that changed shape.

## Engine ownership

Desktop managed launches explicitly allow `openchamber-ui://app` through the
OpenCode `--cors` option. The authenticated proxy preserves the renderer's
Origin and browser fetch metadata, which OpenCode 2.2.6 checks before API
dispatch. Other origins still follow OpenCode's existing allowlist. Standalone
web and VS Code launches keep their existing arguments.

### Why the packaged origin is explicit

The packaged UI uses its own scheme, so it is cross-site to the loopback engine.
An explicit origin allows its authenticated requests without removing browser
fetch metadata or allowing arbitrary origins at the proxy.

Packaged Desktop resolves its engine in this order: administrator policy, the
user's explicit `settings.opencodeBinary` binding, then the bundled OpenCode
server entry in `resources/opencode-server/serve.mjs`. The server is launched
through the host runtime with the same private data root, authenticated loopback
port and health checks as the previous CLI path. Shell-level OpenCode variables,
PATH, package-manager locations and login-shell discovery are ignored in Desktop.
If a package was staged without the server, a verified managed CLI release newer
than the packaged CLI and then the bundled CLI remain bounded compatibility
fallbacks. A missing server and CLI fails managed startup with
`OPENCODE_BINARY_MISSING`; it never falls through to a system installation.

The bundled server is staged from the pinned `@opencode/server@2.6.7` package
and its platform-native assets. Its launch entry owns the server-only contract
and carries SuperWagie's MCP client identity rewrites, so Desktop keeps using
the bundled server and skips automatic downloads of unbranded official
`@opencode/cli` binaries while `resources/opencode-server/serve.mjs` is present.
SuperWagie releases advance the bundled OpenCode version together with the app.
The existing CLI staging and managed CLI updater remain active only for legacy
CLI-only packages without `resources/opencode-server`. Administrator and
explicit Settings bindings keep their existing priority.

For legacy CLI-only packages, the desktop updater compares against the packaged
version and launches the verified platform executable in server mode when it is
newer. It confirms both the selected executable and the running server's version
before reporting success. A cache entry marked by the former launcher's
selection mismatch gets one retry during the update check. Other startup
failures remain quarantined.

### Why compatibility engines stay with their package

The macOS 12 package runs OpenCode through Electron's compatible Node runtime.
Official Bun executables require a newer macOS, so a verified official download
can still be unusable on that machine. The package declares its runtime policy
to keep engine selection compatible with the host OS. The policy carries no
executable path or arguments; the launcher stays at the fixed packaged location.

Web and VS Code have no packaged Desktop resource and continue through
environment overrides and system discovery after the settings value. The
upgrade capability module treats a bundled binary as owned by SuperWagie and a
policy-pinned binary as owned by the administrator; neither is upgraded by the
OpenCode CLI command.

Diagnostic logging for the timeline export (`proxy.js` error lines, the lifecycle journal, the local diagnostics route in `core-routes.js`) is described in `../diagnostics/DOCUMENTATION.md`.

## Entrypoints and structure
- `packages/web/server/lib/opencode/index.js`: public entrypoint (currently baseline placeholder).
- `packages/web/server/lib/opencode/auth.js`: provider authentication file operations.
- `packages/web/server/lib/opencode/project-start-command.js`: the project's start command (`commands.start`) that the web server and the VS Code extension host run in every worktree they create. OpenCode 2.x keeps it on its project record, so the reader asks the running OpenCode in the directory the worktree is requested from (the contributor trust prompt asks in the primary checkout, never inside the fork's checkout): `GET /api/location` names the project, whose ID 2.x derives from the origin remote and so differs from OpenChamber's root-commit worktree ID, and `GET /api/project` holds the record. A failed read runs no command and logs a warning; the worktree is still created. Wired once per runtime with `configureProjectStartCommandSource`, the way `auth.js` is.
- `packages/web/server/lib/opencode/auth-state-runtime.js`: managed OpenCode server auth password/header runtime.
- `packages/web/server/lib/opencode/cli-options.js`: CLI/environment option parsing for server startup arguments.
- `packages/web/server/lib/opencode/cli-entry-runtime.js`: CLI entrypoint runtime that detects direct execution, parses CLI options, and starts server bootstrap.
- `packages/web/server/lib/opencode/routes.js`: OpenCode/provider settings and auth-related route registration.
- `packages/web/server/lib/opencode/v1-migration-topup.js`: re-arms OpenCode's own V1 -> V2 session import for V1 sessions changed by 1.x after the last completed import; runs only before a managed spawn. See "v1-migration-topup.js" below.
- `packages/web/server/lib/opencode/lifecycle.js`: OpenCode process lifecycle runtime (startup, restart, readiness, health monitoring). It records each lifecycle transition (launch, ready, exit, restart, health failure and recovery, external connect) as a fixed action in the process-local diagnostic journal (`../diagnostics/server-journal.js`), which the diagnostic timeline exports; the journal never holds stderr, paths or error text. After readiness it warms the last-used directory only (first entry of the `getWarmupDirectories` dep, best-effort) because OpenCode initializes each directory lazily on first request and that cost would otherwise be paid by the user's first interactive session open. It warms no other projects: on OpenCode 2 the first directory-scoped read boots that location's whole MCP fleet. The warmed directory is also `getDefaultOpenCodeDirectory()`, the scope for server-side reads that have no directory of their own (integrations in `auth.js`, the small model's model and provider lists, the agent check after a restart): v2 answers a location read without one for its own working directory, the user's home for a managed OpenCode, and would start an MCP fleet there. While no warmed directory is usable (no project open), the getter answers the `noProjectDirectory` dep instead, the managed chats root, which the UI also works in then. Once the UI saves the directory it moved to (`lastDirectory`, reported by the settings runtime's `onLastDirectoryChanged`), `noteCurrentDirectory` makes that directory the default: the UI runs it anyway, and the one used last at startup may be a chat the user left, whose location the UI stops; a read there, such as the quota's integration list every 3 minutes, started it again. The getter revalidates that directory on every read: once it is no longer a readable directory (deleted, moved, replaced by a file, or stripped of read/execute permission) it is never sent, and the lifecycle advances to another directory the warm pass validated or re-reads `getWarmupDirectories` (coalesced, with a short cooldown) so a currently-valid `lastDirectory` replaces the stale one. A stale cached path would otherwise make every directory-scoped read answer `500 FileSystem.realPath ... ENOENT` — the failure that took the quota credential read down with it.
- The managed OpenCode's environment also carries the user's variables from Settings and from `opencode service set env` (`getUserEnvironment`, see `../environment`), over the inherited environment and under everything OpenChamber sets for OpenCode itself; enterprise mode passes none. `getManagedOpenCodeProcessEnv()` therefore includes them, so a provider key given this way is visible to the credential reader like any other variable OpenCode reports.
- The managed model proxy URL and token are reserved for the current server
  instance. They are removed from inherited and user environments before the
  host optionally injects its own values, so suspending managed dispatch does
  not accidentally pass a previous instance's capability to a new child.
  This does not isolate a child from credentials deliberately injected by an
  active host, and does not revoke an older server process.
- `packages/web/server/lib/opencode/provider-env-aliases.js`: mirrors known provider credential env aliases into the managed OpenCode process environment (for example `GEMINI_API_KEY` → `GOOGLE_GENERATIVE_AI_API_KEY`) so OpenCode connection detection and the upstream AI SDK agree on the same key names. Canonical implementation shared by web lifecycle and the VS Code managed spawn path (`packages/vscode/src/provider-env-aliases.ts` re-exports this module).
- `packages/web/server/lib/opencode/env-runtime.js`: OpenCode bundled-server/CLI resolution and shell environment runtime.
- `packages/web/server/lib/opencode/bundled-opencode-server.js`: resolves the packaged `serve.mjs` entry and builds the host-runtime launch spec.
- `packages/web/server/lib/opencode/bundled-runtime.js`: official npm release discovery, managed OpenCode runtime download, integrity/version verification, atomic installation under the app data directory, and the six-hour Desktop updater. It activates a verified runtime only while the managed engine has no running turns or pending prompts.
- `packages/web/server/lib/opencode/env-config.js`: OpenCode-related environment variable parsing and validation (host/port/hostname).
- `packages/web/server/lib/opencode/hmr-state-runtime.js`: HMR-persistent runtime state initialization, auth-state bootstrap, and HMR sync helpers.
- `packages/web/server/lib/opencode/bootstrap-runtime.js`: base app bootstrap runtime for status/auth/tts/notification/OpenChamber route wiring.
- `packages/web/server/lib/opencode/network-runtime.js`: OpenCode URL construction, health-probe readiness checks, and API prefix runtime.
- `packages/web/server/lib/opencode/project-directory-runtime.js`: request-scoped and settings-backed project directory resolution/validation runtime.
- `packages/web/server/lib/opencode/config-entity-routes.js`: route registration for agent/command/MCP config orchestration. OpenCode 2 watches these files, so a write is live as soon as it lands and the route answers plain success.
- `packages/web/server/lib/opencode/websearch-config.js`: writes OpenCode's `websearch` choice (`PUT /api/config/websearch` in `routes.js`; body `{ selection: false | null | "random" | "<provider id>" }`, `null` removes the key, so OpenCode falls back to the answer given in its chat consent form, which it keeps in its own store) to `OPENCODE_CONFIG` when set, else the user config. `GET /api/config/websearch` returns `{ projectPath }`: the project config whose `websearch` overrides that write (OpenCode merges user < project < `OPENCODE_CONFIG`), so Settings disables the choice and names the file instead of letting it snap back; `findWebSearchProjectOverride` in `config-v2.js` holds the rule. The pure transform is `writeWebSearchSelection` in `config-v2.js`, shared with the VS Code bridge (`api:config/websearch`).
- `packages/web/server/lib/opencode/config-mutation-response.js`: shared response builders for applied config mutations and external manual-restart guidance.
- `packages/web/server/lib/opencode/snippets.js`: opencode-snippets-compatible snippet file CRUD, discovery, and hashtag expansion.
- `packages/web/server/lib/opencode/cli-options.js`: CLI/environment option parsing for server startup arguments.
- `packages/web/server/lib/opencode/core-routes.js`: server status/system routes, auth/access guard routes, and settings utility route registration.
- `packages/web/server/lib/opencode/managed-process-stop.js`: how the lifecycle stops its managed OpenCode on Windows: closes the `serve --stdio` lease, waits a bounded grace period, then force-kills the tree (see the teardown paragraph below). Also owns `hasChildProcessExited` and `waitForChildProcessClose`.
- `packages/web/server/lib/opencode/shutdown-runtime.js`: graceful shutdown orchestration runtime for watcher/session/guest-services/terminal/process/server teardown.
- `packages/web/server/lib/opencode/npm-registry-config.js`: resolves npm package metadata requests from inherited npm registry settings or the user's `.npmrc`, including scoped registries and matching bearer/basic HTTP authentication.
- `packages/web/server/lib/opencode/server-startup-runtime.js`: server listen/startup tunnel flow and process/signal handler orchestration runtime.
- `packages/web/server/lib/opencode/static-routes-runtime.js`: static asset/SPA fallback route registration and manifest route wiring.
- `packages/web/server/lib/opencode/feature-routes-runtime.js`: feature route composition runtime for dynamic import-backed config/skill/provider route registration. Source-control provider registration is delegated to `lib/source-control/routes.js`. One exact persisted-credential resolver, including optional revision pinning, is shared by transport binding, clone planning, contributor transfer, execution, and safe HTTPS binding-read presentation. The managed SSH inventory supplies the matching verified-fingerprint projection without exposing its key record or path. Server composition supplies one durable worktree-bootstrap store to both Git and OpenChamber-session routes; the runtime exposes a lazy bound-checkout hydration adapter so session-created worktrees use the same local inspection and exact parent authority rules as Git-route worktrees.
- `packages/web/server/lib/opencode/opencode-resolution-runtime.js`: OpenCode binary resolution snapshot runtime for settings routes and diagnostics.
- `packages/web/server/lib/opencode/upgrade-capability.js`: authoritative upgrade ownership policy for the active OpenCode runtime. Bundled, external, and unresolved runtimes fail closed; only managed non-bundled runtimes delegate upgrades to OpenCode.
- `packages/web/server/lib/opencode/tunnel-wiring-runtime.js`: tunnel service/routes composition runtime and active-port wiring for main server startup.
- `packages/web/server/lib/opencode/startup-pipeline-runtime.js`: server startup tail orchestration runtime for terminal/proxy/static/start-listen flow.
- `packages/web/server/lib/opencode/startup-performance.js`: opt-in startup phase diagnostics with fixed labels and numeric metadata allowlists.
- `packages/web/server/lib/agent-tool/runtime.js`: managed OpenCode custom-tool materialization, environment injection, same-machine authentication (loopback, or the bound address for a concrete bind), and fixed CLI action dispatch.
- `packages/web/server/lib/opencode/managed-plugin-config.js`: the `OPENCODE_CONFIG_CONTENT` merge used only on the fallback path, when the user's own environment owns `OPENCODE_CONFIG`.
- `packages/web/server/lib/opencode/managed-config-file.js`: the managed OpenCode config layer — materializes the enabled OpenChamber plugins (agent tools, system prompt optimizer, and the limit failover reporter from `../limit-failover/` while a fallback model or an account switch is set) and publishes them in a file OpenCode watches.
- `packages/web/server/lib/opencode/default-behavior.js`: seeds the global `AGENTS.md` on a fresh install with the Chinese language rule (answers, reasoning, subagent reports; code and paths stay as written). It writes only when the file is absent, never rewrites an existing or empty file, and the Behavior page owns every later edit. The file is the shared OpenCode global, so the seed also reaches other OpenCode clients on the same machine.
- `packages/web/server/lib/opencode/managed-config-file.js`: the managed OpenCode config layer — materializes the enabled OpenChamber plugins (agent tools, the limit failover reporter from `../limit-failover/` while a fallback model or an account switch is set, and the session title prompt, always) and publishes them in a file OpenCode watches.
- `packages/web/server/lib/opencode/session-title-plugin.js`: the plugin that gives OpenCode's hidden `title` agent OpenChamber's title style. See "Session title prompt" below.
- `packages/web/server/lib/opencode/product-identity-plugin.js`: always-on managed plugin that pins host product identity to 犇马 (`SuperWagie`, `/Applications/犇马.app`, `com.quukk.superwagie`) so models never direct users to upstream `OpenChamber` or `OpenCode` names inferred from legacy internal paths or co-installed apps.
- `packages/web/server/lib/opencode/instance-dir.js`: this server's own folder under `<data-dir>/run/instances/<pid>/` for the files its managed OpenCode reads, and removal of folders left by servers that are gone.

### Managed plugins on OpenCode 2.x
A managed skill-guidance plugin uses the official `session.compaction` and
`session.context` hooks to remove skills denied by the current agent and session
permissions from persisted `core/skill-guidance` request metadata. It changes
only the rendered request. The original instruction blobs, user messages,
transcript and epoch remain owned by OpenCode; a successful native compaction
advances the epoch normally. All other instructions and every allowed skill
remain intact. The renderer recognizes the native guidance format against the
current skill registry and verifies the session, model, location and permission
snapshot twice. Unknown formats or missing authority remain unchanged; a
snapshot that changes during preparation rejects the request. The hooks and
SDK response envelopes are verified against 2.1.4 and 2.2.4.
OpenCode 2.1.4 omits the source metadata, so the plugin leaves its requests
unchanged. Guidance recovery requires a runtime that supplies that metadata,
verified with the bundled 2.2.4 runtime. It never guesses source boundaries from raw system text.

A configured plugin must be a DIRECTORY holding a `package.json` that resolves an
entrypoint; a path to a `.js` file is skipped with "configured plugin path must
be a directory". The config key is `plugins` (an array of absolute directory
paths), not `plugin`.

The generated entrypoint has no imports. OpenCode loads it with a plain dynamic
`import()`, and resolution happens from the plugin's own directory, where nothing
is installed — `import { Plugin } from "@opencode/plugin"` fails there. None of
it is needed: a plugin only has to default-export `{ id, setup }`, and a tool's
`input` accepts plain JSON Schema.

Two v1 affordances are gone and the generated tools work around them: a tool
result has no `title` (it travels in `metadata`) and must not carry `output`
unless an output schema is declared; and a tool call no longer receives
`context.directory` or `context.abort`, so the callback sends `context.sessionID`
and OpenChamber resolves the directory itself.

The managed config file also carries `permissions` a managed tool needs
(`managedPermissionRules` in `../agent-tool/runtime.js`). OpenCode appends the
`permissions` of every config layer to each agent and reads a session's own
rules after the agent's, so a rule here adds to the user's rules and replaces
none, and a session can allow what this layer denies. A user rule after ours
(such as a project-wide allow-all) wins, which only puts the declaration back
in that user's sessions. On the fallback path the same rules are merged into
`OPENCODE_CONFIG_CONTENT` (`appendManagedPermissions`).
- `packages/web/server/lib/opencode/server-utils-runtime.js`: shared server runtime utilities for OpenCode proxy wiring, OpenCode port/readiness helpers, and snapshot fetchers.
- `packages/web/server/lib/opencode/openchamber-routes.js`: OpenChamber update and models metadata route registration.
- `packages/web/server/lib/opencode/model-discovery.js`: bounded custom-provider `/models` discovery and optional models.dev enrichment. It accepts only http(s), does not follow redirects, filters transport headers, never returns credentials, and treats models.dev failure as unenriched success. Edit requests may name the provider so the host can fall back to a stored credential when the form leaves the key blank — the key from OpenCode's credential store or, failing that, the provider's stored config entry (`settings.apiKey`, else the first `env` variable name that is set in the server environment) — but only while the form's base URL still matches the saved one, so a changed URL never receives the stored credential; an explicitly entered replacement key wins.
- `packages/web/server/lib/opencode/pwa-manifest-routes.js`: PWA manifest route registration with recent-session shortcut resolution and short-lived caching.
- `packages/web/server/lib/opencode/project-icon-routes.js`: project icon upload/read/discovery route registration and icon storage orchestration.
- `packages/web/server/lib/opencode/skill-routes.js`: route registration for skill config CRUD, supporting files, and skills catalog scan/install flows.
- `packages/web/server/lib/opencode/settings-runtime.js`: Settings persistence runtime (disk IO, migrations, normalization, project validation, and persisted update serialization). With no project stored, the legacy migration turns a stored `lastDirectory` into the first project, except a folder inside the chats roots (`chatRoots` dep, compared lexically and by realpath): with no project open the UI's last directory is usually a chat's, and a chat belongs to no project.
- `packages/web/server/lib/opencode/settings-helpers.js`: Settings payload sanitization/format helpers runtime for response shaping and persisted merge prep. `lastDirectory: ''` is kept as written: the UI sends it when the last project is removed, and every reader (the warm-up, the legacy last-directory-to-project migration, request directory resolution) treats it as unset.
- `packages/web/server/lib/opencode/settings-normalization-runtime.js`: path/settings/tunnel normalization and sanitization helpers runtime used by settings/routes/config wiring.
- `packages/web/server/lib/opencode/theme-runtime.js`: custom theme JSON validation and theme directory loading runtime for settings utility routes.

  `POST /api/config/themes` saves a converted VS Code palette. The runtime validates
  literal colors and required authored roles, assigns a content-derived filename,
  and publishes through a same-directory hard link so partial files and overwrites
  are impossible. Identical retries reuse the existing file; a manually edited
  collision returns 409. Temporary files are ignored by the loader and removed
  after publication or failure. Non-missing-directory read failures propagate to
  the route instead of returning an authoritative empty library.

  The common request middleware parses theme POST bodies before these routes;
  integration tests must use that middleware rather than an unrestricted test parser.
  `DELETE /api/config/themes/:id` finds a valid regular JSON file by its metadata ID
  inside the custom themes directory. IDs are never used as filenames. Hand-added
  themes are supported; symlinks and bundled themes are outside deletion ownership.
  Duplicate matching IDs fail explicitly. Missing themes are an idempotent success;
  filesystem failures remain errors.
  `theme-catalog.js` owns POST catalog search/package routes under
  `/api/config/themes/catalog/`. It fetches only Open VSX and its Eclipse CDN over
  HTTPS, validates redirects and checksums, and verifies packaged identity.
  `theme-archive.js` reads selected JSON entries in memory with bounded decompression.
  JSON includes and token references stay inside the package. Each failed variant
  is reported separately so valid siblings remain available. No extension code runs.
- `packages/web/server/lib/opencode/proxy.js`: OpenCode API/SSE forwarding and readiness-gate route registration.
  Its exported `applyOwnedArchiveState` applies the same archive-store overlay
  to served records and the message search index. Explicit null restores;
  missing entries preserve the upstream lifecycle.
- `request-readiness.js` owns the bounded wait shared by the OpenCode proxy and
  the platform prompt's prerequisite session read. It checks live lifecycle
  state every 75 ms for up to six seconds, preserving the configured readiness
  grace and the `proxy.readiness-hold` performance event. It performs no health
  probe, state mutation or request replay. Closed or aborted requests stop
  before upstream IO, including when readiness arrives during the same poll.
  The proxy retains its route exclusions and its position after space
  dispatch; the platform route waits only after owner authorization and an
  exact session-action match. This prevents a prerequisite read from failing
  before the proxy's existing startup wait can run.
- `packages/web/server/lib/opencode/session-runtime.js`: session status/activity runtime for OpenCode SSE events.
- `packages/web/server/lib/opencode/watcher.js`: global SSE watcher runtime for push/session event fanout.
- `packages/web/server/lib/opencode/shared.js`: shared utilities for config, markdown, skills, and git helpers.
- `packages/web/server/lib/opencode/atomic-write.js`: `writeFileAtomic(filePath, content)`, the one atomic file replace for files OpenCode watches (same-directory temp file, fsync, rename; mode of an existing file kept; a symlink, dangling or not, is followed to its file; a read-only file is refused like an in-place write; on Windows a rename refused with EPERM/EACCES/EBUSY falls back to a direct write). Used by `shared.js` and the VS Code extension host's `opencodeConfig.ts`.
- `packages/web/server/lib/opencode/config-v2.js`: the canonical OpenCode 2 shape layer — section-key resolution (v2 first, v1 fallback), permission map -> rule array translation, model `provider/model#variant` split/join, and the agent/command/MCP/provider/plugin entity conversions. Pure functions with no filesystem access; `packages/vscode/src/opencode-config-v2.ts` re-exports it so the web server and the extension host cannot write different files. See "Entity routes (v2 shapes)" below.
- `packages/web/server/lib/opencode/worktree-directory.js`: resolves OpenCode's `worktree.directory` into the absolute parent directory for new worktrees — relative paths start at the canonical checkout, absolute paths are used as-is, and a leading `~` means home. Pure; `shared.js` reads the merged config on the canonical checkout and the VS Code extension host re-exports the module through `packages/vscode/src/worktree-directory.ts`, so both runtimes put worktrees in the same place. Null when unset, so `packages/web/server/lib/git/service.js` keeps the data-dir default.
- `packages/web/server/lib/ui-auth/ui-auth.js`: UI session authentication runtime (outside OpenCode module).
- `packages/web/server/lib/ui-auth/ui-passkeys.js`: UI passkey storage and WebAuthn registration/authentication helpers (outside OpenCode module).

## Public exports (auth.js)
`auth.js` is read-only. OpenCode 2.x owns every credential and, since 2.0.20,
hands them back over `GET /api/credential`, secrets included. OpenChamber needs
the raw credential for provider quota lookups, voice keys and routing, so
`readOpenCodeCredentials()` asks the running OpenCode, through the connection
`server/index.js` wires with `configureOpenCodeCredentials()`. Concurrent
callers share one request; nothing is cached between calls. A failed read
throws, so an unreachable OpenCode never reads as "no keys".

Clients never get that list. `GET /api/credential` (any spelling OpenCode
routes the same way, matched by `isCredentialListRequest` in
`../enterprise-mode.js`) answers 403 `credential_list_refused` before the
generic proxy, in and out of enterprise mode: anyone signed in to the UI,
over a tunnel or a paired phone too, would otherwise read every key. Renaming,
switching and removing an account still reach OpenCode.

`POST /api/vcs/init` (OpenCode 2.0.23, runs `git init`) answers 400 with an
`InvalidRequestError` body when it would create a repository in the home
directory, at a disk root, or in OpenCode's own working directory because no
directory was named (`vcsInitRefusal` in `../git/repository-root.js`). Git
surfaces ignore a repository there, so the user would get a repository that
covers every file and a Git tab that still says "not a repository". The UI
hides its Initialize Git button in the same places.

Keys OpenCode takes from environment variables (`ZAI_API_KEY`, ...) are never
stored and `/api/credential` does not list them; `GET /api/integration` names
the variable behind each such connection, but not its value. For a managed
OpenCode the lifecycle keeps the exact environment it launched the process
with (`getManagedOpenCodeProcessEnv()`), and the reader takes the value from
there, only for variables OpenCode itself reports. A stored credential wins
over a variable, as in OpenCode. An external OpenCode runs with its own
environment, so its variable keys stay unknown and are left out.
`getProviderAuth()` answers stored credentials only: it asks whether a login
exists in OpenCode's store.

- `configureOpenCodeCredentials(source | null)`: wires the reader to a `{ list }` credential source; reads throw until it is wired.
- `openCodeCredentialSource({ buildOpenCodeUrl, getOpenCodeAuthHeaders, getLaunchEnvironment? })`: the running OpenCode as that source, URL and headers read per call; `getLaunchEnvironment` returns the managed launch environment or null.
- `readOpenCodeCredentials()`: each integration's active credential, keyed by
  integration id (the provider id for providers), in the legacy `auth.json`
  entry shape (`{ type: 'api', key }` /
  `{ type: 'oauth', access, refresh, expires, accountId?, enterpriseUrl?, server?, orgID? }`).
  The OAuth projection keeps only `server` and `orgID` from OpenCode Console
  credential metadata, so quota providers can identify a Console sign-in
  without carrying account names or emails.
- `getProviderAuth(providerId)`: that map's entry for one provider, or null.
- `projectCredentialEntries(entries)`: the wire-to-legacy projection.
- `projectEnvironmentKeys(integrations, environment)`: variable values for the env connections OpenCode reports, by integration id.

The VS Code extension host uses this same module through
`packages/vscode/src/opencodeAuth.ts`, which only builds the source from its
OpenCode manager (`getManagedLaunchEnvironment()` there).

### v1-migration-topup.js

OpenCode 2.x imports the legacy `session`/`message`/`part` tables into
`session_v2`/`session_message` once and then records `{"phase":"completed"}`
under `migration.v1-v2` in the `kv` table. Anyone who kept using a bundled
OpenCode 1.x beside a v2 install created V1 sessions after that point, and
OpenCode never looks at them again — they are simply missing from the session
list. `topUpV1Migration()` hands OpenCode a resume cursor so its own migration
picks them up. OpenChamber never writes session rows itself.

It runs from `lifecycle.js` immediately before the MANAGED OpenCode is spawned:
never for an external, user-started OpenCode, and never while a managed one is
running, because the write would race OpenCode's own loop. Failure is never
fatal to startup. It opens `<data>/opencode.db` (or `OPENCODE_DB`) read-write
through `node:sqlite` on Node or `bun:sqlite` on Bun, and skips silently on
neither. It returns
`{ status: 'skipped' | 'scheduled' | 'unsafe' | 'unavailable', missing, revisited, reason? }`
and logs one line; there is no HTTP route and no UI.

What it does: when the migration row says `completed` and some `session` rows
have no `session_v2` twin AND were changed by 1.x after the last completed
import (`session.time_updated` past the row's `time_updated`, which OpenCode
stamps on completion), it sets the row to `{"phase":"sessions","cursor":…}`.
The time test matters because a v2 delete leaves the legacy row behind
(`Session.remove` publishes `session.deleted`, `bus.remove` then wipes that
session's durable events, `session_v2` cascades), and only OpenCode 1.x writes
the legacy table: when nobody ran 1.x since the last import, nothing qualifies
and the top-up skips, so sessions deleted in v2 stay deleted.
The cursor is the largest missing id plus `U+FFFF`, because OpenCode's loop
walks `id < cursor` in descending id order and ids are fixed width, so nothing
real can fall between an id and that cursor. Ids are compared the way SQLite
does (BINARY/memcmp; neither id column declares a collation). Session ids
encode time descending in a field that wraps, so id order is **not** time
order — an August session can sort far below a newer one, and the code never
assumes otherwise.

Hard rules, verified against v2.0.8 (the completion stamp against v2.0.16)
`packages/core/src/database/v1-migration.bun.ts`:

- **Never clear or delete the `migration.v1-v2` row.** With no row at all
  OpenCode treats the database as pre-migration and DELETEs the whole `event`
  table, v2's durable event log.
- **Never make OpenCode revisit a session that has v2 activity.** Every session
  the loop visits gets its `session_message` rows deleted and replaced by the
  V1 transform. Before writing a cursor, the top-up lists the already-migrated
  sessions below it and looks for a message created after the migration
  completed, a `session_v2.time_updated` after it, or a message `type` the V1
  transform never emits (it only produces `user`, `assistant`, `synthetic`,
  `compaction`). Any hit and nothing is written: the outcome is `unsafe`
  (`revisited-sessions-have-v2-activity`) and a single warning names how many
  sessions stay missing.
- **Only 1.x activity triggers an import** (maintainer, 2026-09-24). When 1.x
  was used again, OpenCode's loop still walks every legacy row under the
  cursor, so a deleted session sorting below a fresh one comes back with it;
  avoiding that needs an upstream import route that takes explicit ids.

## Public exports (providers.js)
- `getProviderSources(providerId, workingDirectory)`: Resolves which OpenCode config layers define a provider.
- `listProviderConfigs(workingDirectory)`: Every provider a config layer defines, projected into the canonical v2 `ProviderEntity` shape, with `legacy` marking entries still stored under the v1 `provider` key.
- `upsertProviderConfig(providerId, config, workingDirectory, scope?, options?)`: Validates and writes a custom provider block into the user/project/custom config layer. The payload may use the v2 spelling (`package`, `settings.baseURL`, `headers`) or the v1 spelling (`npm`, `options.baseURL`); what lands on disk is always a v2 `providers` entry with `package: "aisdk:<npm>"` and `settings.baseURL`. The adapter may be OpenAI Chat Completions, OpenAI Responses, or Anthropic Messages. Existing provider, option, and retained-model fields not managed by the form are preserved; omitted models, headers, and env credentials remain explicit removals. A model's `variants` (reasoning levels) are replaced when the payload carries the array, cleared when it carries an empty one, and kept when the key is absent. Updating an entry still stored under the legacy `provider` key rewrites it under `providers` in the same file, dropping the fields v2 accepts but ignores; unrelated legacy siblings are untouched. Does not store API keys. Requires `config.env` or `options.hasStoredAuth`. OpenCode 2 keeps credentials in its own store, so `PUT /api/provider` sets `hasStoredAuth` from the request's `hasCredential` (the form is about to store a key, or the edited provider keeps its credential) as well as a credential OpenCode already stores for the provider. The key itself goes through `integration.connect.key` after this write, because OpenCode registers a custom provider's key method only once the provider is in config. Edit flows must pass the provider's effective existing layer (`custom` > `project` > `user`) so updates do not create a global user override.
- `validateCustomProviderConfig(providerId, config, options?)`: Structural validation for custom provider payloads (id format, adapter allowlist `@ai-sdk/openai-compatible`/`@ai-sdk/openai`/`@ai-sdk/anthropic`, http(s) base URL, models, credentials via `env` or `hasStoredAuth`). Accepts both spellings and returns the normalized v2 value.
- `removeProviderConfig(providerId, workingDirectory, scope?)`: Removes a provider block from the selected config layer.

The account provider uses per-model `package` to register Chat Completions,
Responses, Anthropic Messages and Gemini under one stored credential. Model
adapters are allowlisted; Gemini adds `@ai-sdk/google` at model level. A model's
`settings.baseURL` must share the configured provider origin and contain no
credentials, query or fragment. Gemini uses the same origin's `/v1beta` root.
OpenCode 2.2.5 selects the model adapter and inherits its provider credential.

The internal `replaceModelCatalog` writer option replaces retained-model fields
as well as membership. Account activation uses it only after comparing the
complete provider with its saved or intended snapshot and checking the Key.
This clears obsolete adapter settings on a protocol change. Ordinary provider
edits keep their existing merge behavior and preserve unmanaged model settings.

## Public exports (shared.js)
- `OPENCODE_CONFIG_DIR`, `AGENT_DIR`, `COMMAND_DIR`, `SKILL_DIR`, `CONFIG_FILE`: Path constants rooted at `$XDG_CONFIG_HOME/opencode` when `XDG_CONFIG_HOME` is non-empty, otherwise `~/.config/opencode`. These constants are evaluated when the module loads; no files are migrated. `OPENCODE_CONFIG` remains a separate explicit config-file path and is resolved at call time for the custom config layer; it does not replace the global config directory.
- `AGENT_SCOPE`, `COMMAND_SCOPE`, `SKILL_SCOPE`: Scope constants with USER and PROJECT values.
- `ensureDirs()`: Creates required OpenCode directories.
- `parseMdFile(filePath)`, `parseMdFileAsync(filePath)`, `writeMdFile(filePath, frontmatter, body)`: Markdown file operations with YAML frontmatter. A rewrite goes through `writeFileAtomic`; `flag: 'wx'` creates the file directly and passes EEXIST on.
- `getConfigPaths(workingDirectory)`, `readConfigLayers(workingDirectory)`, `readConfig(workingDirectory)`: Config file operations with layer merging (user, project, custom). `readConfigLayers` isolates `INVALID_JSONC` per layer: a broken file is omitted from the merge (`{}` for that layer only), recorded on `layerErrors`, and does not block valid sibling layers. Writes still refuse to overwrite the broken file.
- `readConfigFile(filePath)`: Reads one config file. Missing, whitespace-only, and comment-only files return `{}`; a comment-only file is recognized by `ValueExpected` being the only parse error. A `jsonc-parser` error that produces a partial or non-object tree throws `INVALID_JSONC` — partial parse trees must never be treated as authoritative (avoids rewriting a `$schema`-only stub over a full config). Content that yields no JSON value for any other reason (YAML, plain text) also throws instead of reading as empty.
- `readConfigLayer(filePath)`: Same parse as `readConfigFile`, but isolates `INVALID_JSONC` to `{ config: {}, error }` so plugin/MCP/agent readers can skip one broken layer without aborting valid siblings. Writes still refuse to overwrite the broken file.
- `writeConfig(config, filePath)`: Writes config with automatic backup, replacing the file atomically through `writeFileAtomic` so a watcher or a crash never sees a partial config. Refuses to overwrite an existing non-empty file that fails the same JSONC parse check. Existing files are edited structurally, so comments, formatting, and line endings outside the changed values survive. Equal-length arrays are diffed by index, including objects and nested arrays, unless a retained value moves between changed positions; resized arrays are replaced whole. Comment-only files keep their comments with the serialized config appended below, and the edited text must re-parse to exactly the intended config or the write falls back to a normalized rewrite.
- `getJsonEntrySource(layers, sectionKind, entryName)`: Resolves which config layer provides an entry. `sectionKind` is `agents`, `commands`, `providers`, or `mcp`, and both the v2 and the v1 spelling are searched (v2 wins). The result carries `sectionKey` (the spelling that actually held the entry) and `legacy`, so a writer can rewrite the same file in v2 shape. A failed custom or user layer throws `INVALID_JSONC` instead of treating that file as empty. A failed project layer is skipped so a valid user/custom entry can still be found.
- `getJsonWriteTarget(layers, preferredScope)`: Determines write target for config updates. Throws `INVALID_JSONC` when the chosen target file is the unparseable layer.
- `getFolderConfigPaths(workingDirectory)`: Every `opencode.json(c)` and `.opencode/opencode.json(c)` OpenCode 2 finds walking up from the project folder to the filesystem root, lowest priority first in OpenCode's order (`core/src/config/discovery.ts`): plain files outermost folder first, `.jsonc` after `.json`, then the `.opencode/` files the same way. Global config files are left out. MCP and plugin reads use it; agents, commands and providers still read the single project file.
- `getProjectConfigCandidates(workingDirectory)`, `getLayerError(layers, filePath)`: The project folder's own config files, and the parse error `readConfigLayers` recorded for one file.
- `getAncestors(startDir, stopDir)`, `findWorktreeRoot(startDir)`: Git worktree helpers.
- `isPromptFileReference(value)`, `resolvePromptFilePath(reference)`, `writePromptFile(filePath, content)`: Prompt file reference handling.
- `walkSkillMdFiles(rootDir)`: Finds SKILL.md files through collections and linked skill directories. A skill owns its supporting tree, and discovery skips hidden directories, `node_modules` and links back to ancestors. Sibling directories are read in parallel, at most 8 file-system calls at once. The result keeps depth-first readdir order so the last file with a duplicate name wins.
- `pathExists(target)`: Async existence probe shared by the skill walk and source lookup. Returns false when access fails.
- `addSkillFromMdFile(skillsMap, skillMdPath, parsed, scope, source)`: Indexes an already parsed skill file; `parsed` null (unreadable file) adds nothing.
- `resolveSkillSearchDirectories(workingDirectory)`: Returns skill search path order (config, project, home, custom).
- `listSkillSupportingFiles(skillDir)` (async), `readSkillSupportingFile(skillDir, relativePath)`, `writeSkillSupportingFile(skillDir, relativePath, content)`, `deleteSkillSupportingFile(skillDir, relativePath)`: Skill supporting file management.

### Why array edits keep existing positions

Replacing an entire array discards comments inside untouched entries, so equal-length arrays use edits at the changed indices. A value retained at another changed index triggers whole-array replacement to avoid leaving a moved entry's comments at its old position. Length changes and the legacy `plugin` to `plugins` conversion still replace the array and can discard its internal comments.

Provider model discovery also reads `max_input_tokens`, `input_modalities` and `supports_tool_call` from vLLM-style `/models` responses. Existing nested limits and capabilities take precedence; explicit `false` tool support survives normalization. Discovery remains a user-requested prefill with no credential or telemetry request added.

## Public exports (routes.js)
- `registerOpenCodeRoutes(app, dependencies)`: Registers OpenCode-owned HTTP routes and internal module runtime:
  - `GET /api/config/settings`
  - `PUT /api/config/settings`
  - `GET /api/config/opencode-resolution`
  - `POST /api/opencode/upgrade` (enforces the active runtime's upgrade capability, shares concurrent upgrade requests and runs the resolved CLI with `upgrade`; the existing Reload action restarts managed OpenCode afterwards)
  - `GET /api/opencode/upgrade-status` (returns version availability plus the authoritative `upgrade.supported`, `upgrade.manager`, and `upgrade.reason` capability)
  - `GET /api/opencode/runtime-update` (returns only the managed-runtime updater state; it never contacts npm or OpenCode, so Settings can poll a download or idle-gated activation)
  - `GET /api/provider/:providerId/source`
  - `PUT /api/provider` (create/update custom OpenAI-compatible provider config in OpenCode user/project/custom layers via `scope`; secrets stay in auth via the OpenCode auth API)
  - `POST /api/provider/discover-models` (custom-provider catalog discovery; reads the configured `/models` path on demand, resolves stored credentials for the requested settings directory and endpoint, and optionally enriches exact model matches from the shared models.dev cache)
  - `DELETE /api/provider/:providerId/auth`
  - Enterprise mode (`../enterprise-mode.js`): `PUT /api/provider` and the OpenCode writes that would otherwise pass the generic proxy — every `POST` under `/api/integration/:id/connect` (key, OAuth start and complete, command), `POST /api/credential` (stores a key, OpenCode 2.0.20) and `POST /api/experimental/integration/wellknown`, matched by `isProviderConnectRequest` — answer 403 `enterprise_mode`. The matcher mirrors how OpenCode 2.0.18 to 2.0.20 route a path (any letter case, doubled slashes, `\` for `/`, percent escapes, anything after `;`), refuses a dot segment or a bad escape, and needs rechecking when OpenCode changes its router. Signing in to a remote MCP server (`POST /api/integration/mcp_<16 hex>/connect/oauth` and its `/:attempt/complete`) passes: it reaches a tool server from the OpenCode config, not a model provider. The VS Code extension host refuses the same requests with the same matcher. Removing, activating or renaming an existing credential still reaches OpenCode. This closes the way in through the app; OpenCode's `provider.use` policy is the real lock.
- Owns lazy auth library loading for provider auth checks/removal.
- Keeps route behavior independent from composition root; `index.js` now supplies dependencies only.

### Server-owned read deadlines

Version and upgrade-status reads of `/api/info` use the health probe's 3-second
timeout. An aborted read returns the route's existing error response. These
routes register before the generic proxy and need their own deadline. The upgrade-status route still returns the running version and managed update state when the registry read fails. Update availability is then unknown.

## CLI upgrades

`cli-upgrade.js` runs the host-resolved executable and wrapper arguments with
`upgrade`, without a shell or client-supplied arguments. OpenCode chooses the
installer. Web, hosted mobile, Capacitor, and Desktop with a separately installed
CLI use this server path. VS Code uses the same executor from its extension host.
Bundled Desktop, external URL connections, and unavailable CLIs remain
unsupported at the host boundary.

On macOS and Linux an upgrade leaves the current server running, and the toast's
Reload action restarts it using the installed version. On Windows the managed
server stops for the install and starts again afterwards, also when the install
fails (`restartOpenCode(reason, { whileStopped })`; VS Code does the same with
its own stop and start). Failed installations return an error and can be
retried; installer output is not returned or logged because it can contain registry
credentials. Requests from multiple clients share the in-flight operation. The
executor supplies EOF and bounds captured output; installation has no fixed time
limit, and the VS Code bridge does not apply its usual 30-second request timeout.

Bundled desktop updates download the official npm archive in 4 MiB ranges.
Each request has its own deadline. A transient transfer failure retries the
current range, and the complete local file must match the registry's SHA-512
integrity before extraction. Servers returning a full response replace the
staged file from byte zero.

### Why Windows stops the server for an upgrade and not lets OpenCode handle it

Windows refuses to delete the last link of a running executable. OpenCode guards
its own upgrade process and `serve --service` by holding a second link in its
cache, but our `serve --stdio` server gets no such link. npm then cannot replace
`opencode.exe` and leaves the package without it, so every later start fails
until the user reinstalls OpenCode. Stopping the server costs a few seconds of
downtime that the Reload action would cost anyway.

### Migrating an installed v1 CLI

`GET /api/opencode/compatibility` reads the local CLI version without starting
its server, or probes an external server's JSON version contract (`/api/info`,
then v1's `/global/health` even when the first probe fails or hangs). When
`OPENCODE_HOST`/`OPENCODE_PORT` points at a server that identifies as v1 or a
2.x below the minimum, startup attaches to it as external and not ready rather
than spawning a managed instance, so this check reports its version. A confirmed
managed v1 CLI on macOS, Linux or Windows (x64/arm64) advertises `canInstall`;
bundled binaries and external connections do not.

`POST /api/opencode/install-v2` rechecks that capability and shares one operation
across concurrent clients. `v2-install.js` resolves a validated stable v2
release from npm. On macOS/Linux it downloads the official
`https://opencode.ai/v2/install` script and runs it with that release and
`--no-modify-path`. That script is bash, so on Windows it downloads the npm
platform package the script would fetch (`@opencode/cli-windows-arm64` on
arm64, `@opencode/cli-windows-x64-baseline` on x64, like the desktop bundle), checks it against the `sha512` integrity
npm publishes, and unpacks `opencode.exe` with the system `tar.exe`. Both
paths then verify the resulting executable.
It installs into the host user's standard `~/.opencode/bin`. Existing npm/Bun
packages remain installed; the host selects the new binary through
`opencodeBinary`, restarts OpenCode, and waits for v2 readiness before replying.

A filesystem lock prevents separate hosts sharing a home from installing at
the same time. The installer has a five-minute deadline and owns its subprocess
group. Existing executable/shim files are restored after an installation or
verification failure. If rollback fails, backups and the lock remain under
`.opencode/bin/.openchamber-install` for manual recovery. A successful install
followed by a settings/restart failure keeps v2 on disk; Check again can retry
the restart. A host crash may also leave the lock for manual recovery.
Installer output is discarded, not forwarded to clients or logs.

## Public exports (response-envelope.js)
- `unwrapOpenCodeResponse(body)`: strips OpenCode 2.x's response envelope. A single record (`GET /api/session/:id`, one message) arrives as `{ data }`, some routes as `{ location, data }`, pages as `{ data, cursor }`. Records and plain lists are unwrapped; pages keep the envelope for their cursor. Every server-side OpenCode read goes through it: unwrapping only on `location` left record envelopes in place, so `parentID` and message ids read as missing.

## Public exports (prompt-response.js)

`prompt-response.js` rejects a successful HTML app-shell response at server-owned dispatch boundaries. Raw prompt, context-restoration, and queue sends call `assertPromptResponse`; the session-route and scheduled-task SDK factories call `assertOpenCodeApiResponse` before the SDK decodes the body. The SDK still owns declared error statuses and their bodies. A rejected dispatch must not remove a queued item.

## Public exports (session-activity.js)
- `hasWorkingDescendants(id, statuses)` is the queue delivery check returned by the probe. It follows the running sessions' parent links through at most 8 ancestors. Reads share one timeout and each session record is read once per check. Failed or malformed records and cycles return `null` unless another chain proves a running descendant; a chain deeper than 8 counts as unrelated, matching the UI's `MAX_SUBAGENT_DEPTH`. Parent links are refreshed on the next check. The direct-child check used by other consumers keeps its existing behavior.
- `createSessionActivityProbe({ buildOpenCodeUrl, getOpenCodeAuthHeaders, timeoutMs })`: whether a session's turn really ended. A parent goes idle while a background subagent works and runs again when OpenCode hands the result back. `fetchActiveSessionStatuses()` reads `/api/session/active`, `fetchChildSessionIds(id)` pages `GET /api/session?parentID=`, `hasWorkingChildren(id, statuses)` combines them. Every read answers `null` when OpenCode could not be asked. Used by the goal loop (waits) and the notification runtime (stays silent on the pause).
- `fetchRunningBackgroundJobs(id)` reads the global 2.2.6+ job list with
  `sessionID`, `descendants=true` and `status=running`. It returns validated
  running jobs with their kind, owning session, optional command and start
  time. `[]` is authoritative empty work for that tree, `null` is unknown,
  and `undefined` means an explicitly absent route or adapter capability.
  Job status must be one of the engine's `running`, `completed`, `error` or
  `cancelled`; an unknown status makes the entire read unknown before any
  terminal jobs are excluded.
  Only an empty/plain `Not Found` 404 establishes absent route support;
  tagged session-not-found, ambiguous 404 bodies, other failures and malformed
  data remain unknown. It starts no directory and stores no capability or
  activity cache across calls or runtimes.
- `supportsBackgroundJobs` is an optional boolean factory capability, true by
  default. The isolated-space notification adapter sets it false because its
  authorized transport exposes only session reads. Its fallback stays inside
  that space; no host activity list can determine space completion.

### Why job failures keep activity unknown

The job list is the live authority for native subagents and images, including
descendants that can continue while their parent is idle. Falling back after a
failed read could report that work finished. Legacy child and shell queries
are used only when the job interface is explicitly unavailable. A running
image remains active until the engine changes its status, regardless of age.

App-created workflow sessions are not native jobs. Consumers also check the
active map's bounded parent lineages through `hasWorkingDescendants`, so a
successful empty native-job list cannot settle an active workflow. Empty
active maps perform no lineage reads. Unrelated active trees do not hold the
session; unknown ancestry retains unknown activity.

## Public exports (turn-start.js)
- `createTurnStartReader({ buildOpenCodeUrl, getOpenCodeAuthHeaders, timeoutMs?, fetchImpl? })` returns `readTurnStart(sessionId)`: the running turn's start read back from `GET /api/session/:id/message`, newest first. OpenCode 2 writes an `idle` record when a turn ends, so the turn began with the first message after the last one; settings records (`agent-switched`, `model-switched`, `location-switched`) are skipped because the user makes them while idle. Null when the read fails, the latest record ends a turn, or no `idle` record appears within 10 pages of 50.

## Public exports (session-runtime.js)
- `createSessionRuntime({ writeSseEvent, getNotificationClients, broadcastEvent?, readTurnStart? })`: creates runtime-owned state machine and APIs for session status. `readTurnStart(sessionId)` resolves the running turn's start from history (`turn-start.js`), or null.
- Returned API:
  - `processOpenCodeSsePayload(payload)`
  - `adoptRunningSessions(sessionIds, readAt)`: sessions OpenCode lists as running when the event stream (re)connects, as read from `readAt` on. Marks them busy and reads back the starts of turns this server did not see begin. A session whose status changed after `readAt` is skipped: its turn may have ended while the list was read.
  - `getRunningTurnStart(sessionId)`: the running turn's start, or null.
  - `getSessionActivitySnapshot()`
  - `getActiveSessionCount()`
  - `getSessionStateSnapshot()`
  - `getSessionState(sessionId)`
  - `resetAllSessionActivityToIdle()`
  - `interruptBusySessionsAfterRestart()`: settles every session whose authoritative status is `busy`/`retry` or whose activity phase is still busy, broadcasts `openchamber:session-status` idle plus an OpenCode-shaped `session.error`, resets leftover activity/cooldowns, and returns the interrupted session IDs in stable order.
  - `dispose()`

The runtime keeps when each session's latest turn began, on OpenCode's clock, so every client counts "Active for" from the same moment. The start comes from the translated `session.execution.started` (`turnStartedAt`), and is reported as `turnStartedAt` on `openchamber:session-status` broadcasts of a busy or retry session and on `getSessionStateSnapshot()` entries. A busy or retry status without a running start (the turn began before this server was listening) reads the start back once per turn; the result is applied only if the same turn still runs, and announced with a fresh `openchamber:session-status`. A start outlives its turn with `running: false`: snapshots still report it for an idle session, because a parent idling while its background subagent works is still in that turn on clients, but it is never reported beside a busy status. Starts are dropped with the session's status entry, on deletion, and on an OpenCode restart. Both kinds of start are on OpenCode's clock, which is this server's for a managed OpenCode; with an external OpenCode on another machine, the skew between the two machines shows in the elapsed time. Stamping the live start on arrival would remove that skew but date a start replayed after a stream gap at the moment it arrived.

The runtime maintains active-session count incrementally from idempotent activity phase transitions. Upstream stall-timeout and lifecycle health checks read it in O(1); the hourly cleanup removes activity phases older than 24 hours without broadcasting synthetic state transitions. Snapshot generation remains reserved for the session-activity API.

## Public exports (lifecycle.js)
- `createOpenCodeLifecycleRuntime(dependencies)`: creates lifecycle runtime for managed/external OpenCode process orchestration. The optional `onOpenCodeRestarted` dependency (default `null`) is fired after a successful managed restart. `index.js` rebinds event-stream readers to the possibly-new port (#2638), then calls `interruptBusySessionsAfterRestart()` and broadcasts one `opencode-restart-interrupted` UI notification when interrupted turns exist (#2943).
- Returned API:
  - `startOpenCode()`
  - `restartOpenCode()`
  - `waitForOpenCodeReady(timeoutMs?, intervalMs?)`
  - `waitForAgentPresence(agentName, timeoutMs?, intervalMs?)`
  - `refreshOpenCodeAfterConfigChange(reason, options?)`
  - `bootstrapOpenCodeAtStartup()`
  - `startHealthMonitoring(healthCheckIntervalMs)`
  - `waitForPortRelease(port, timeoutMs, hostname?)`

### Why stopping OpenCode never frees its port by force

A restart or shutdown stops the managed OpenCode through its own handle: its process group on macOS and Linux, or its stdin lease and process tree on Windows. A port lookup cannot establish ownership. It can include an OpenCode client or a program that took the port after OpenCode stopped. Restart and shutdown wait for the port to become free and log a timeout if it stays taken. A restart can allocate a new port automatically; a fixed `OPENCODE_PORT` reports a port conflict.

Managed OpenCode launch also merges the environment returned by the agent-tool
runtime and the opt-in system prompt optimizer, each appending its `file://`
entry to the previous one's config. OpenChamber adds no automatic MCP reconnect
loop; recovery after a failed connection is manual for both local and remote
servers. Previously generated reconnect plugin files are inert because managed
launch no longer registers them. User-configured plugins remain user-owned.
PATH, `OPENCODE_PASSWORD` and `OPENCODE_SERVER_PASSWORD` remain lifecycle-owned
and cannot be replaced by injected or inherited values; OpenCode 2 prefers
`OPENCODE_PASSWORD`, so both carry the managed password. A user-provided
password is read with the same precedence, and Basic auth always uses the
`opencode` username because OpenCode 2 accepts no other. External OpenCode processes receive no
OpenChamber tool injection. The 4 reserved `SUPERWAGIE_EXCALIDRAW_*` runtime
bindings are removed case-insensitively from inherited environments before
current-host injection. This prevents stale or partial preview bindings from
winning when the owned runtime is unavailable. Managed launch env strips AppImage `ARGV0` before
spawn so zsh-backed OpenCode tools do not rewrite child argv[0] to the AppImage
path (#2588).

Everything the lifecycle and `auth-state-runtime.js` set for OpenCode goes
through `assignInjectedEnv` (`../injected-env.js`), which records the names of
the variables it changed in `OPENCHAMBER_INJECTED_ENV`. The agent's shell
inherits that record, so `openchamber startup enable` run there leaves the
managed config and password out of the service while the user's own
`OPENCODE_*` exports carry over (#4604). A value the environment already had is
not recorded: a user-provided password passed through stays the user's.

Before spawn, `applyProviderEnvAliases` fills unset Google credential aliases
from any present sibling (`GOOGLE_GENERATIVE_AI_API_KEY`, `GOOGLE_API_KEY`,
`GEMINI_API_KEY`) so a shell that only exports `GEMINI_API_KEY` still satisfies
the Generative AI SDK path used at chat time. Existing non-empty values are
never overwritten.

Set `OPENCHAMBER_STARTUP_PERF=1` to emit bounded startup phase records for server listen, managed OpenCode preparation/readiness, and proxy readiness holds. Every OpenCode bootstrap emits one terminal `opencode.bootstrap.ready` or `opencode.bootstrap.error` event, including reused and external server paths. Records contain controlled phase/outcome/route labels and timing values only; they never contain request URLs, runtime keys, directories, session IDs, credentials, or content.

macOS `say` voice enumeration starts concurrently with server composition. The server listener and managed OpenCode startup do not wait for it; `/api/tts/say/status` awaits the same authoritative capability promise when queried before enumeration completes.

Upstream health is probed with `GET /api/info` (OpenCode 2.0.8 removed `/api/health`). A 200 is the whole readiness answer — the payload is `{ version, pid, urls, paths }` and carries no `healthy` field — and its `version` is what the major-version gate reads. OpenChamber's own `/api/opencode/health` keeps answering `{ healthy }` to its clients, derived from that status. With `?wait=<ms>` (capped at 8 s, `health-wait.js`) it holds an unhealthy answer and re-probes every 100 ms until OpenCode is ready, the wait ends, or the client disconnects, so a starting client learns of readiness within about 100 ms instead of on its next poll. Concurrent waiters share probes (`createSharedHealthProbe`): a probe started less than 100 ms ago answers them all, so several starting windows cost one probe per interval. An OpenCode that answers with an unsupported version is a final answer and returns at once. `GET /api/openchamber/models-metadata` sends the models.dev catalog projected to the provider ids and model fields the UI reads (`toClientModelsMetadata`); the small-model resolver and model discovery keep the full catalog.

Transport-triggered health checks share the periodic monitor's failure accounting interval. Rapid WS reconnect callbacks therefore cannot exhaust the managed-process restart threshold using one cached unhealthy result; an exited managed process still restarts immediately.

Managed health failures are classified as `timeout`, `connection_refused`, `connection_reset`, `invalid_response`, or `error`. The lifecycle retains the latest counted failure with a bounded detail string and source. Managed process wrappers continue capturing a sanitized, bounded stderr tail after readiness and retain exit code/signal. Before replacing a managed process, lifecycle snapshots the reason, latest health failure, process diagnostics/aliveness, busy-session count, and timestamp into `lastOpenCodeRestartDiagnostics`; successful startup does not clear this snapshot, and `/health` exposes it for post-restart diagnosis without process environment or credentials.

Managed process ownership starts at spawn. The registry and runtime process
handle include children that have not announced readiness yet, so shutdown can
stop an in-flight startup. Readiness timeout, malformed startup output, and
health-probe errors close that child before retrying. Shutdown cancels further
startup attempts. Closing a process is single-flight and unregisters it only
after it exits.

On Windows, the managed OpenCode runs as `opencode serve --stdio` with a piped
stdin, and teardown first closes that stdin (`managed-process-stop.js`).
OpenCode reads EOF as the end of its ownership lease and shuts down the way
SIGTERM makes it on POSIX: running turns end as cancelled, so a chat waiting on
a question does not reopen as still working (#4988), and OpenCode stops its MCP
servers with their process trees. If OpenCode has not exited within 5 seconds,
teardown falls back to the tree termination command, which runs before the root
is terminated: calling `child.kill()` first loses the ancestry needed to find
Git, shell, and MCP descendants. `--stdio` prints its readiness line as
`{"url":"..."}`; the lifecycle accepts it next to `server listening on`. On
POSIX, the managed child
starts in its own process group and teardown escalates against that group even
if the root has already exited. A tool ignoring SIGTERM must not survive just
because the server closed its own pipes. The
`lifecycle-process.test.js` regressions launch real parent/child fixtures and
check PID exit plus registry cleanup. macOS results do not validate Windows
ConPTY or Console Window Host behavior.

Default directory selection rechecks read and execute access asynchronously. An unavailable Windows drive is skipped during startup warmup and on later default-directory reads. Project validation retains its saved entry. A confirmed missing folder on a reachable drive can still be removed.

Recovery of legacy project files needs all registered projects online to identify a unique owner. While a project is offline, settings reads leave those files in place. A later settings read retries the scan after the projects reconnect. Concurrent reads share the one recovery attempt.

On Windows the desktop shares its asynchronous registry PATH lookup with the embedded server. Standalone startup queries the same registry keys. Windows opens mapped drives when PowerShell starts, so these queries run System32's `reg.exe` directly. Port cleanup runs System32's `netstat.exe` and `taskkill.exe` with hidden windows. An IPv4 or IPv6 TCP row with remote port zero identifies a listener regardless of the localized state name.

## Public exports (env-runtime.js)

### Desktop private storage

`desktop-private-runtime.js` owns desktop's OpenCode storage and environment
boundary. Electron establishes `OPENCODE_CONFIG_DIR` and `OPENCODE_DB` under
`<app-data>/opencode-private` before importing server modules. Its HMR launcher
does the same before starting the API process. Login-shell restoration cannot
restore system OpenCode paths or connection overrides. The lifecycle applies
private HOME, profile and XDG paths after saved environment settings, accepts
only the current server's generated managed config, and passes the private
database path to the v1 migration helper. Existing system data is never imported.
CLI version probes initialize storage too, so both asynchronous compatibility
checks and synchronous bundled-version comparisons use the same private child
HOME and XDG paths, without the managed config layer. Their storage root comes
from the desktop host; a caller-provided probe environment cannot replace it.

Inherited child variables use an OS, locale, terminal, SSH-agent and proxy
allowlist (plus `AGENTWIKI_HOME`). SuperWagie's saved variables and managed
additions follow it; private paths have final precedence. Unless explicitly set
by the host or saved app environment, desktop also points `AGENTWIKI_HOME` at
the real user profile so AgentWiki local-sync keeps a single `.agentwiki` store
without weakening `HOME`/`USERPROFILE`/`XDG_*` isolation, and `lifecycle.js`
prepends the bundled desktop OpenCode binary directory to `PATH` ahead of any
system OpenCode installation. This keeps inherited model keys and
credential-file variables out without guessing a list of provider names.

`isPrivateDesktopRuntime()` checks the actual successful spawn identity, live
process state, bundled binary source and both current parent and captured child
paths. It also refuses linked config/database paths on each call. Account-key
operations use this guard before and after asynchronous work. Explicit custom
engine selections can still run, but do not pass that account-key guard.

### Why a managed process alone does not establish desktop isolation

OpenCode's default storage belongs to the system user. Owning a subprocess or
scoping requests to a chat directory does not change those global paths.
Desktop therefore binds the file writers and child process to the same private
root. Standalone web and VS Code keep their existing storage contracts.

- `createOpenCodeEnvRuntime(dependencies)`: creates runtime that owns OpenCode bundled-server/CLI environment and binary discovery state.
- Web/VS Code OpenCode CLI resolution order is persisted settings, environment overrides, bundled CLI when available, PATH, known install locations, then platform shell discovery. Desktop resolves an administrator pin, an explicit Settings binding, a newer verified managed engine on eligible packages, then the bundled server entry, with the bundled CLI as a compatibility fallback; shell-level bindings and system installs are ignored. A path pinned by the administrator (`opencodeBinary` in the machine policy file, `../enterprise-mode.js`) comes before all of them and has no fallback: `applyOpencodeBinaryFromSettings()` and `ensureOpencodeCliEnv()` resolve only that path (source `policy`), an unusable pin fails strict start with `OPENCODE_BINARY_INVALID`, and a removed pin hands resolution back to the order above. While pinned, the install-v2 and upgrade capabilities report unsupported (`reason: 'policy'`) and upgrade status never announces a newer version.
- Automatic bundled resolution under `OPENCHAMBER_RUNTIME=desktop` stays in runtime state and is returned to the managed launch function, including on OpenCode restart. It does not populate `process.env.OPENCODE_BINARY`: AppImage updater relaunch inherits that environment and would mistake the previous bundle path for an explicit override. Explicit settings/env selections and non-desktop or non-bundled resolution retain their existing environment behavior. This prevents future inheritance; it does not reinterpret overrides already inherited from older releases.
- The login-shell snapshot (`$SHELL -lic 'echo __OPENCHAMBER_ENV__; env -0'`, parsed from after the last marker line so text an rc file prints to stdout never fuses with the first variable) is taken synchronously at import time, so it blocks whatever process embeds the server for as long as the user's shell startup files take. An embedding host that already probed the shell hands its result over before importing the server through `login-shell-env.js` (`provideLoginShellEnvSnapshot(snapshot | null)`); the runtime then uses that and never probes, `null` included. Desktop supplies this snapshot on every platform. On Windows it contains PATH from the registry and desktop tool locations. The handoff is a module slot, never an environment variable: the snapshot is the user's whole shell environment and `process.env` reaches every child.
- Returned API:
  - `applyLoginShellEnvSnapshot()`
  - `getLoginShellEnvSnapshot()`
  - `ensureOpencodeCliEnv()`
  - `applyOpencodeBinaryFromSettings()`
  - `resolveOpencodeCliPath()`
  - `supportsManagedOpenCodeRuntimeUpdates()`: reads the packaged runtime policy before official release downloads or activation. Declared or unreadable policies disable both; absent and legacy manifests preserve managed updates.
  - `resolveManagedOpenCodeLaunchSpec(opencodePath)`: resolves the effective managed OpenCode launch target, unwrapping Windows package-manager shims to a direct native binary or explicit runtime+script when possible.
  - `resolveGitBinaryForSpawn()`
  - `isExecutable(filePath)`
  - `searchPathFor(binaryName, searchPath?)`: resolves an executable from the supplied PATH value, defaulting to the process PATH.
  - `clearResolvedOpenCodeBinary()`

## Public exports (env-config.js)
- `resolveOpenCodeEnvConfig(options?)`: resolves and validates OpenCode host/port/hostname environment configuration.
- Returned object fields:
  - `configuredOpenCodePort`
  - `configuredOpenCodeHost`
  - `effectivePort`
  - `configuredOpenCodeHostname`

## Public exports (hmr-state-runtime.js)
- `createHmrStateRuntime(dependencies)`: creates runtime for HMR state container initialization and runtime<->HMR state synchronization.
- Returned API:
  - `getOrCreateHmrState()`
  - `ensureUserProvidedOpenCodePassword(hmrState)`
  - `getUserProvidedOpenCodePassword(hmrState)`
  - `resolveOpenCodeAuthFromState({ hmrState, userProvidedOpenCodePassword })`
  - `syncStateFromRuntime(hmrState, runtime)`
  - `restoreRuntimeFromState({ hmrState, userProvidedOpenCodePassword })`

## Public exports (bootstrap-runtime.js)
- `createBootstrapRuntime(dependencies)`: creates runtime for base app route bootstrap and UI auth controller initialization.
- Returned API:
  - `setupBaseRoutes(app, options)`

## Public exports (network-runtime.js)
- `createOpenCodeNetworkRuntime(dependencies)`: creates runtime for OpenCode network and URL concerns.
- Returned API:
  - `waitForReady(url, timeoutMs?)`
  - `normalizeApiPrefix(prefix)`
  - `setDetectedOpenCodeApiPrefix()`
  - `buildOpenCodeUrl(path, prefixOverride?)`
  - `ensureOpenCodeApiPrefix()`
  - `scheduleOpenCodeApiDetection()`

## Public exports (settings-runtime.js)
- `createSettingsRuntime(dependencies)`: creates settings lifecycle runtime for read/migrate/persist concerns.
- Returned API:
  - `readSettingsFromDisk()`
  - `readSettingsFromDiskMigrated()`
  - `writeSettingsToDisk(settings)`
  - `persistSettings(changes)`
- Persistent per-session permission modes are stored under `permissionAutoAccept`, and the mode for new sessions under `permissionDefaultMode`; execution ownership lives in `lib/permission-auto-accept/`.
- Queued follow-up messages live in `<data-dir>/message-queue.json`, not in settings; execution ownership lives in `lib/message-queue/`.
- Shared sidebar preferences are stored as validated top-level fields: `sidebarProjectDisplayMode`, `sidebarSessionGroupingMode`, `sidebarListSessionGrouping`, `sidebarProjectSortOrder`, `sidebarShowChatsSection`, `sidebarShowWorkSection`, `sidebarShowPinnedSection`, and `sidebarDetailedZoneRows`. Device-local picker selection and sticky-header state do not enter either settings file.
- A settings read that fails before the runtime has seen a valid instance document reports an error. After a successful read or commit, a temporary lock, malformed document, or missing file leaves the last valid instance settings available to readers, including projects and the active project. The fallback skips preference seeding and disk migrations. A save requires a readable instance file, or a missing file that it can initialize or restore. The writer checks the instance contents again before replacing it. Strict identity reads propagate failures and require the file to return if it was previously present.
- Two files (`settings-files.js`): `settings.json` holds instance facts and any legacy or unknown keys; `preferences.json` beside it holds every key the generated registry snapshot (`settings-registry.json`) marks `profile`, as `{ version: 1, fields: { key: { value, updatedAt, surfaces? } } }`. Keys the snapshot marks `perSurface` are stored per surface kind: `GET`/`PUT /api/config/settings` read the client's kind from the `surface` query parameter (`settingsSurfaceOf`; the legacy `x-openchamber-surface` header is still honoured, but a header forces a CORS preflight that cross-origin shells and older instances refuse, so clients must not send one) (`web`, `desktop`, `vscode`, `mobile`; anything else means base), `persistSettings(changes, { surface })` writes a changed per-surface key under `surfaces[surface]` and never touches its base, and `readSettingsFromDisk({ surface })` resolves that kind's value first, the base otherwise. Callers without a surface (migrations, the seed, server-side feature writers) read and write the base. `readSettingsFromDisk()` returns the merged document and seeds `preferences.json` once from an existing `settings.json` (which it leaves intact). An existing `preferences.json` that fails to parse is a failure, not an empty profile: it is never seeded or overwritten, the merged read serves the instance part, and `persistSettings` drops profile keys with a warning until the file is fixed or removed. `writeSettingsToDisk(document)` splits by scope and writes `settings.json` as the instance part plus a copy of the profile's base values (`legacySettingsDocumentOf`): a build from before the split reads only that file, so a rollback keeps the user's preferences, while current builds ignore the copy because `preferences.json` wins in the merge; device keys are dropped from writes. Modules that read one profile key off the disk on a hot path use `readMergedSettingsSync`.

## Public exports (settings-files.js)

Account-key model selection supplies `persistSettings(changes, { beforeWrite })`
with a current-owner and selection guard. Guarded reads do not seed a missing
preferences file. The guard runs immediately before the authoritative
`preferences.json` rename and each filesystem fallback. After that succeeds,
the writer updates the legacy settings copy. These two files are not one atomic
transaction; a later compatibility-copy failure does not undo the authoritative
preference, so callers read back the selected model before reporting success.

- `parsePreferencesDocument(raw)`, `serializePreferencesDocument(fields)`, `flattenPreferences(fields)`, `buildPreferencesFields(previousFields, document, now)`, `instancePartOf(document)`, `seedPreferencesFrom(document, now)`, `readMergedSettingsSync({ fs, path, settingsFilePath })`, `getSettingsScope(key)`, `isProfileSettingsKey(key)`, `isDeviceSettingsKey(key)`, `preferencesFilePathFor(settingsFilePath, path)`.
- The VS Code extension host writes the same two files with the same shape (`packages/vscode/src/settings-files.ts`); format changes go to both.

## Public exports (settings-helpers.js)

Interface language persistence accepts `en` and `zh-CN`. Retired dictionary IDs
are normalized to the existing `zh-CN` product default when settings are read or
updated. Unknown values remain invalid and are omitted.

`agentWorkflowFeatureAvailable` is computed for every response by the injected
runtime support predicate, shared with Workflow guidance and execution admission.
External and skip-start OpenCode report unavailable even when the stored opt-in
is true. The stored preference is preserved and cannot override this capability.

### Why Workflow support is injected

The server lifecycle owns managed versus external OpenCode. The settings formatter
reads that decision at response time so startup or runtime changes cannot publish
stale support, and persisted flags cannot expose controls for an unsupported host.

### Why an absent reasoning preference enables display

`formatSettingsResponse` defaults `showReasoningTraces`,
`collapsibleThinkingBlocks` and `agentMemoryToolEnabled` to `true`, matching the
shared UI defaults. Returning `false` or omitting them for an unset profile
could leave a stale local default in place during hydration. An explicitly saved
boolean takes precedence, so a user's opt-out remains effective. On upgrade,
`settings-runtime.js` also promotes a legacy unmigrated
`agentMemoryToolEnabled: false` entry once and stamps
`agentMemoryToolDefaultEnabledMigrated: true` so older auto-saved defaults enable
memory while later explicit opt-outs stay off.

- `createSettingsHelpers(dependencies)`: creates settings helper runtime for settings request/response shaping.
- Returned API:
  - `normalizePwaAppName(value, fallback?)`
  - `sanitizeSettingsUpdate(payload)`
  - `mergePersistedSettings(current, changes)`
  - `formatSettingsResponse(settings)`

## Public exports (settings-normalization-runtime.js)
- `createSettingsNormalizationRuntime(dependencies)`: creates normalization/sanitization runtime for shared settings and tunnel helper logic.
- Returned API:
  - `normalizeDirectoryPath(value)`
  - `normalizePathForPersistence(value)`
  - `normalizeSettingsPaths(input)`
  - `normalizeTunnelBootstrapTtlMs(value)`
  - `normalizeTunnelSessionTtlMs(value)`
  - `normalizeManagedRemoteTunnelHostname(value)`
  - `normalizeManagedRemoteTunnelPresets(value)`
  - `normalizeManagedRemoteTunnelPresetTokens(value)`
  - `isUnsafeSkillRelativePath(value)`
  - `sanitizeTypographySizesPartial(input)`
  - `normalizeStringArray(input)`
  - `sanitizeModelRefs(input, limit)`
  - `sanitizeSkillCatalogs(input)`
  - `sanitizeProjects(input)`

Saved project paths resolve symlinks and retain their on-disk casing so they match the directory OpenCode reports for a session. On Windows, settings refresh the canonical paths asynchronously before normalization. Refresh waits up to 500 ms. An offline share keeps its last known canonical path, or its stored path on the first read. The next refresh picks up a remounted share. The JavaScript implementation of `fs.realpath` preserves mapped drive letters.

Windows and macOS recover case by listing each shared parent once per pass. An exact name wins on case-sensitive volumes. A failed realpath keeps the input path so case correction cannot substitute a different sibling. On macOS a backslash is part of the filename.

## Public exports (theme-runtime.js)
- `createThemeRuntime(dependencies)`: creates custom theme runtime for on-disk theme discovery and JSON normalization/validation.
- Returned API:
  - `normalizeThemeJson(raw)`
  - `readCustomThemesFromDisk()`

## Public exports (project-directory-runtime.js)
- `createProjectDirectoryRuntime(dependencies)`: creates runtime for request/project directory candidate normalization and validation. `dependencies.refuseDirectory(candidate)` answers the reason a resolved directory may not be used on this host, or null; `validateDirectoryPath` asks it before it looks at the disk, so a refused directory is never touched and never falls back to another one. The isolated-spaces host refuses `/spaces/...` through it while its switch is on. `dependencies.noProjectDirectory` is the last fallback of `resolveProjectDirectory(req, { orNoProjectDirectory: true })` when settings list no projects and `lastDirectory` is empty or gone; only agent and command config GET reads opt in so writes and filesystem routes keep returning 400.
- Returned API:
  - `resolveDirectoryCandidate(value)`
  - `validateDirectoryPath(candidate)`
  - `resolveProjectDirectory(req, options)`
  - `resolveOptionalProjectDirectory(req)`

## Entity routes (v2 shapes)

Everything OpenChamber persists into OpenCode config now speaks OpenCode 2.
This section is the contract the Settings UI builds on.

### Ownership: which directory is written

OpenCode 2 still discovers the v1 directories, so OpenChamber READS all of them
and WRITES only the v2 one:

| Entity | Read from | Written to |
|---|---|---|
| Agents | `.opencode/{agent,agents,mode,modes}/**/*.md` | `.opencode/agents/<name>.md` |
| Commands | `.opencode/{command,commands}/**/*.md` | `.opencode/commands/<name>.md` |
| Skills | `.opencode/{skill,skills}/<id>/SKILL.md`, plus `.claude/skills` and `.agents/skills` | `.opencode/skills/<id>/SKILL.md` |
| Plugin files | `.opencode/{plugin,plugins}/` — `.ts`/`.js` files and plugin package directories | `.opencode/plugins/<file>` |

The same holds for the global config directory. Like OpenCode 2, agents,
commands and skills are looked up in every `.opencode` from the working
directory up to the worktree root, so a definition in a parent directory of a
monorepo package counts; a nested id (`team/reviewer`) maps onto the path.
Only files in the v2 `plugins/` directory are editable through the plugins
page; a package directory or a v1 `plugin/` file is listed as a package that
OpenCode loads and OpenChamber does not touch.

The plugins page reads global `opencode.json`, global `opencode.jsonc`,
`OPENCODE_CONFIG`, then every ancestor and exact-project config returned by
`getFolderConfigPaths`, in that order. Ancestor entries have user scope; only
the selected project's own files have project scope. A duplicate spec within a
scope uses the last source's options, relative target base and mutation path.
Edits and deletes update that source file. New user entries go to
`OPENCODE_CONFIG` when present, otherwise the primary global file; new project
entries go to `.opencode/opencode.json`. Malformed sources retain their parse
error and contribute no entries. Valid siblings remain readable and writable,
and the safe writer refuses to overwrite a malformed target.

Within the selected source, the last matching declaration supplies both the
displayed options and the edit/delete target. Legacy `plugin` declarations
precede current `plugins` declarations. The existing writer preserves earlier
duplicates and unrelated malformed records; deleting the winner can reveal an
earlier declaration.

### Why plugin source identity keeps the declaring path

Global/custom aliases keep custom precedence and resolve relative targets from
the custom config path. Canonical comparison excludes a folder source already
represented by a global or custom source, so a project file also named by
`OPENCODE_CONFIG` stays user scope. Plugin directory discovery keeps its existing
global and exact-project ownership; it never scans next to a custom config.
The VS Code adapter follows the same rules.

Distinct declaration IDs retain separate entries and options. Local entries
include `resolvedPath`, resolved from their declaring config; discovered records
include canonical `resolvedPath` alongside the original `absolutePath`. Runtime
status matches `absolutePath`, preserving symlink aliases reported by OpenCode.
The shared UI compares `resolvedPath` to hide redundant package cards. Editable
local file cards remain visible even when declared in config. This metadata
does not change registry validation or mutation targets.

A configured plugin spec is classified by `parsedKindForSpec`
(`plugin-spec.js`): an OpenCode 2 control entry is `control`, a filesystem path
is `path`, a Git package spec is `git`, anything else is `npm`. A control entry
switches plugins OpenCode already knows: `-name` disables the plugin with that
id (`-*` and `-prefix.*` disable a group), and `*`, `prefix.*` and
`opencode.<name>` enable them again. It names no package, so the registry route
skips it, the card shows no load status, and it takes no options: OpenCode reads
`-name` as a control entry only as a bare string, and `{package: "-name"}` as a
package to install. The Git forms are the ones OpenCode 2 documents — the
hosted shortcuts (`github:`, `gitlab:`, `bitbucket:`, `gist:`), the `git+`
transports (`git+https://`, `git+ssh://`, `git+file://`) and bare `git://`,
each with an optional `#ref` and npm `::path:` subdirectory. A Git spec must
not reach the npm registry: the registry answers 405 to a name containing a
colon, which the UI reads as an unreachable registry, and a Git spec has no npm
version to check for updates. The registry route returns `git-ok` for such a
spec without querying npm; OpenCode resolves it itself.

The global config directory is what OpenCode 2 uses: `OPENCODE_CONFIG_DIR`
when set, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. Config
files are `opencode.json(c)` only: OpenCode 2 no longer discovers the v1-era
`config.json`, so OpenChamber neither reads nor writes it. In a project both
`<project>/opencode.json(c)` and `<project>/.opencode/opencode.json(c)` are
discovered by OpenCode, `.opencode/` winning; OpenChamber reads and writes the
highest-priority existing one (`.opencode/opencode.json` for a new file), so
an entry that lives only in a lower file is visible through the resolved
catalog but not editable here. Plugin declarations and MCP servers use their complete
source lists and can edit each listed source.

### v1 read fallback policy

Readers accept the v2 spelling first and fall back to the v1 spelling, because
v2 itself still decodes the legacy keys and users will have mixed files for a
while. When both exist for the same name, v2 wins — the precedence OpenCode's
normalizer applies.

| Entity | v2 | v1 still read |
|---|---|---|
| Agents | `agents` | `agent` |
| Commands | `commands` | `command` |
| Providers | `providers` | `provider` |
| MCP servers | `mcp.servers` | `mcp.<name>` (each file normalized on its own, then OpenCode's order: folder files from `getFolderConfigPaths` > custom > user; a raw merge would let a user-file `mcp.servers.<name>` shadow a project-file `mcp.<name>` override) |
| Plugins | `plugins` | `plugin` (including `[spec, options]` tuples) |
| Permissions | `permissions` rule array | `permission` map, `tools` map |

Writers emit v2 only. **Files are never moved.** Updating an entity that lives
in a v1 file rewrites it at its own path in v2 shape, and a v1 JSON entry moves
to the v2 section key inside the same file — unrelated v1 siblings are left
alone. Every mutation response reports the `path` that changed.

Two consequences worth knowing:

- An agent markdown file may not mix native and legacy frontmatter keys. One
  legacy key routes the whole file through OpenCode's v1 decoder
  (`config/plugin/agent.ts`), which would silently drop a `permissions` array.
  `fromAgentEntity` therefore emits native keys only.
- Migrating a v1 provider entry drops the fields v2 accepts but ignores
  (model `reasoning`, `attachment`, non-`deprecated` `status`, and unknown
  custom keys). That is the documented native conversion, not data loss through
  a bug. v1 model `interleaved` becomes `compatibility.reasoningField` the way
  OpenCode's own migration does; the v2-only provider `canonical` and model
  `compatibility` fields pass through every edit untouched.
- A v1 agent `color` may be a theme name (`primary`); v2 decodes only
  `#rrggbb` and OpenCode's migration maps anything else to `#aaaaaa`.
  `toAgentEntity` applies the same mapping so a rewritten file stays decodable.

### Plugin specs written by the plugins page

A plugin entry is written only when OpenCode 2 can load its spec
(`loadable-plugin-spec.js`, used by `plugins.js` and the VS Code bridge's
`opencodeConfig.ts`). The accepted forms follow OpenCode's own install check
(`Npm.isInstallablePackage` in `packages/util/src/npm.ts`): an npm name with
an optional version, tag or range, a Git spec (`github:owner/repo`,
`git+https://…`, `git+ssh://…#ref`, `git@host:owner/repo.git`, `owner/repo`),
a local path, or a control entry. Anything else is refused with `UNLOADABLE_SPEC`, which the route
answers as 400 with `code`, and the add dialog shows under the field. An
existing entry keeps its spec when only its options change, so a config that
already holds an unloadable spec stays editable.

#### Why rewrite a plain `https://` repository address and not refuse it

npm reads `https://github.com/owner/repo.git` as a Git repository, but
OpenCode 2.0.32 resolves it as a folder named after the URL and fails on every
start (measured: "Cannot find module '<cwd>/https:/github.com/…/server'").
The same repository as `git+https://…` installs and loads. The rewrite only
adds `git+`, and only for an address that names a repository without doubt: a
repository on GitHub, GitLab or Bitbucket, or any address ending in `.git`. A
page inside a repository (`/tree/main`) is refused, since the branch in its
path would be lost.

### Canonical entity shapes

One shape per entity, shared by the web routes and the VS Code bridge. The
conversions live in `config-v2.js`; `packages/vscode/src/opencode-config-v2.ts`
re-exports that module so both runtimes write identical files.

```jsonc
// PermissionRule — ordered array, last match wins.
// Actions: shell, subagent, edit, read, grep, glob, patch, webfetch, websearch,
// skill, question, external_directory, provider.use, "*"
{ "action": "shell", "resource": "git push *", "effect": "ask" }  // effect: allow | deny | ask

// AgentEntity
{
  "system": "Review for correctness.",   // markdown body for .md agents
  "description": "Reviewer",
  "model": "anthropic/claude-sonnet-4-5#high",
  "mode": "primary",                     // primary | subagent | all
  "hidden": false,
  "color": "#aabbcc",
  "steps": 12,
  "disabled": false,
  "request": { "headers": {}, "body": { "temperature": 0.4, "top_p": 0.9 } },
  "permissions": [ /* PermissionRule */ ]
}

// CommandEntity
{
  "template": "Review the current changes.",  // markdown body for .md commands
  "description": "Review",
  "agent": "reviewer",
  "model": "anthropic/claude-sonnet-4-5#high",
  "subagent": true
}

// McpEntity — `type` is required; v2 drops a v1 entry that only had `enabled`
{ "type": "local", "command": ["npx", "@playwright/mcp"], "cwd": "…",
  "environment": {}, "disabled": false, "codemode": true,
  "timeout": { "startup": 0, "catalog": 30000, "execution": 30000 } }
{ "type": "remote", "url": "https://mcp.example.com", "headers": {},
  "oauth": { "client_id": "…", "client_secret": "…", "scope": "…",
             "callback_port": 4242, "redirect_uri": "…" },
  "disabled": false, "timeout": { "catalog": 30000, "execution": 30000 } }

// ProviderEntity
{
  "canonical": "openai",                 // v2-only: built-in provider this entry inherits from
  "name": "Campus LLM",
  "package": "aisdk:@ai-sdk/openai-compatible",
  "env": ["CAMPUS_KEY"],
  "settings": { "baseURL": "https://llm.example.edu/v1" },
  "headers": {}, "body": {},
  "models": {
    "fast-model": {
      "modelID": "fast-model", "name": "Fast", "family": "…", "package": "aisdk:…",
      "compatibility": { "reasoningField": "reasoning_content", "requireReasoning": true, "maxTokensField": "max_tokens" },
      "settings": {}, "headers": {}, "body": {},
      "capabilities": { "tools": true, "input": ["text","image"], "output": ["text"] },
      "variants": [{ "id": "high", "settings": { "reasoningEffort": "high" } }],
      "cost": { "input": 1, "output": 2, "cache": { "read": 0.1, "write": 0.2 } },
      "limit": { "context": 200000, "output": 32000 },
      "disabled": false
    }
  }
}

// PluginEntity — serialized as a bare string when there are no options
{ "package": "./plugin/local.ts", "options": { "enabled": true } }
```

`model` is always the joined string `providerID/modelID#variant`. Split it with
`parseModelSelection(model)` → `{ providerID, modelID, variant? }` and join it
back with `formatModelSelection(selection)`. Both are exported from
`config-v2.js`.

### Request and response JSON per route

`GET /api/config/agents/:name` — metadata about where the agent is defined.
```jsonc
{
  "name": "reviewer",
  "scope": "project",              // project | user | null
  "isBuiltIn": false,
  "sources": {
    "md":   { "exists": true, "path": "…/.opencode/agent/reviewer.md", "scope": "project",
              "legacy": true,      // file uses v1-only frontmatter
              "fields": ["description", "model", "permissions"] },
    "json": { "exists": false, "path": "…/opencode.json", "scope": null,
              "sectionKey": null,  // "agents" or "agent" when the entry exists
              "legacy": false, "fields": [] },
    "projectMd": { "exists": true,  "path": "…" },
    "userMd":    { "exists": false, "path": "…" }
  }
}
```

`GET /api/config/agents/:name/config` — the canonical entity.
```jsonc
{
  "source": "md",                  // md | json | none
  "scope": "project",
  "path": "…/.opencode/agent/reviewer.md",
  "legacy": true,
  "config": { /* AgentEntity */ }
}
```

`GET /api/config/agents/:name/permissions` — what applies to this agent.
```jsonc
{
  "global":    [ /* PermissionRule, from config `tools` + `permission` + `permissions` */ ],
  "agent":     [ /* PermissionRule, the agent's own rules */ ],
  "effective": [ { "action": "edit", "resource": "*", "effect": "allow", "source": "global" },
                 { "action": "edit", "resource": "*", "effect": "deny",  "source": "agent" } ],
  "source": "md",
  "path": "…"
}
```
`effective` is in evaluation order: global rules first, agent rules last. Last
match wins, so a later rule overrides an earlier one.

`POST /api/config/agents/:name` — body is an `AgentEntity` plus
`scope: "user" | "project"`. Answers
`{ success: true, message, scope, path }`.

`PATCH /api/config/agents/:name` — body is a partial `AgentEntity`. `null`
removes a field, an omitted field is left alone. `permission` (a v1 map) and
`prompt` (the v1 name for `system`) are still accepted and translated. Answers
`{ success: true, message, source, scope, path }`.

`DELETE /api/config/agents/:name` — optional body `{ scope }`. Answers
`{ success: true, message }`.

`GET /api/config/commands/:name` — same `sources` envelope as agents.
`GET /api/config/commands/:name/config` — `{ source, scope, path, legacy, config }`
with a `CommandEntity`.
`POST` / `PATCH` / `DELETE /api/config/commands/:name` mirror the agent routes;
`subtask` is accepted as the v1 name for `subagent`.

`GET /api/config/mcp` — array of `McpEntity` extended with
`{ name, scope, sectionKey, legacy }`. Servers come from the global files,
`OPENCODE_CONFIG`, and every folder file OpenCode reads for the project,
parent folders included. `scope` is `project` only for the project folder's
own files; a parent folder's server reads as `user`. `PATCH` and `DELETE`
write the file whose definition OpenCode uses, a parent folder's file
included; a broken folder file is skipped, a broken global or custom file
fails the request.
`GET /api/config/mcp/:name` — one such entry, or 404.
`POST` / `PATCH` / `DELETE /api/config/mcp/:name` — body is an `McpEntity`
(plus `scope` on create). Answers `{ success: true, message, path }`.

`PUT /api/provider` — body accepts either spelling: v2 `{ package, settings,
headers }` or v1 `{ npm, options }`. The stored entry is always a
`ProviderEntity` under `providers`. Answers `{ providerId, path, config }`.
`GET /api/provider/:providerId/source` reports which layers define it.

## Public exports (config-entity-routes.js)
- `registerConfigEntityRoutes(app, dependencies)`: registers configuration entity routes:
  - Agents: `/api/config/agents/:name`, `/api/config/agents/:name/config`, `/api/config/agents/:name/permissions`
  - Commands: `/api/config/commands/:name` and `/api/config/commands/:name/config`
  - MCP servers: `/api/config/mcp` and `/api/config/mcp/:name`
  - Snippets: `/api/config/snippets`, `/api/config/snippets/:name`, and `/api/config/snippets/expand`
- Agent/command/MCP write routes persist config to disk and return plain success. OpenCode 2 watches those files and rebuilds the affected entity itself, so there is nothing left to apply.

## Public exports (config-mutation-response.js)
- `buildAppliedResponse(message, details?)`: success payload for a config mutation that is already live (`{ success: true, message }`, no restart flags). `details` carries the file the write landed in (`{ path, scope, source }`) so the caller can name the config file that changed, including a v1 file rewritten in place in v2 shape.
- `buildExternalManualRestartResponse(message)`: success payload when OpenCode is an external process and the operator must restart it manually (`requiresManualRestart: true`).

## Public exports (auth-state-runtime.js)
- `createOpenCodeAuthStateRuntime(dependencies)`: creates runtime for managed OpenCode auth password state and request headers.
- Returned API:
  - `getOpenCodeAuthHeaders()`
  - `isOpenCodeConnectionSecure()`
  - `ensureLocalOpenCodeServerPassword(options?)`

## Public exports (core-routes.js)
- `registerServerStatusRoutes(app, dependencies)`: registers status/system endpoints:
  - `GET /health`
  - `POST /api/system/shutdown`
  - `GET /api/system/info`: open before login, because the CLI matches `pid` against its pid file to recognise its own server. `port` and `tunnelUrl` are included only for a caller `isRequestAuthorized` accepts.
- `isRequestAuthorized(req, res, { tunnelAuthController, uiAuthController })`: whether a request carries credentials `/api` would accept, without refusing it. Routes open before login use it to leave private details out.
 - `registerAuthAndAccessRoutes(app, dependencies)`: registers browser auth/session exchange and API access middleware:
   - `GET /auth/session`
   - `POST /auth/session`
   - `GET /auth/passkey/status`
   - `POST /auth/passkey/authenticate/options`
   - `POST /auth/passkey/authenticate/verify`
   - `POST /auth/passkey/register/options`
   - `POST /auth/passkey/register/verify`
   - `GET /api/passkeys`
   - `PATCH /api/passkeys/:id`
   - `DELETE /api/passkeys/:id`
   - `POST /api/auth/reset`
   - `GET /connect`
   - `POST /api/system/probe-url`
   - `app.use('/api', ...)` auth/tunnel guard
- `registerSettingsUtilityRoutes(app, dependencies)`: registers small settings utility endpoints:
  - `GET /api/config/themes`
  - `POST /api/config/reload` — restarts OpenCode on request. Config edits no longer need it; it stays for the changes that cannot be hot-applied (OpenCode binary, port, managed/external switch) and as a manual recovery. Managed OpenCode restarts and returns `requiresReload: true`. External OpenCode returns `requiresManualRestart: true` (changes are already on disk; the connected server must be restarted outside OpenChamber).
- `registerCommonRequestMiddleware(app, dependencies)`: registers shared request middleware stack before server status routes, sign-in, body parsing, and forwarding:
  - rejects cross-origin and opaque-origin (`Origin: null`) state-changing HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`, etc.) unless the request matches the client CORS allowlist, is same-origin with `Host` / `X-Forwarded-Host`, hits an exact inbound webhook route (`/api/hooks/<id>`), or carries a verified client bearer token via `dependencies.authenticateBearerToken`
  - conditional JSON body parser behavior for `/api/*` vs non-API requests
  - URL-encoded parser setup
  - request logging middleware
  - `dependencies.skipBodyParsing(req)` names a request both parsers leave alone, so its body reaches its route untouched; the isolated-spaces dispatcher uses it for a request to a space, by the space directory its query or headers name or by the `/api/spaces/<id>/...` prefix, which it streams into a space

## Public exports (cli-options.js)
- `parseServeCliOptions(options)`: parses serve CLI flags and environment-derived defaults:
  - Port/host/ui-password
  - Tunnel provider/mode/config/token/hostname
  - Legacy `--tunnel` shorthand normalization

## Public exports (cli-entry-runtime.js)
- `runCliEntryIfMain(dependencies)`: detects direct CLI execution and runs server startup with parsed CLI options.

## Public exports (server-utils-runtime.js)
- `createServerUtilsRuntime(dependencies)`: creates server utility runtime for OpenCode orchestration helpers.
- Returned API:
  - `setOpenCodePort(port)`
  - `waitForOpenCodePort(timeoutMs?)`
  - `buildAugmentedPath()`
  - `parseSseDataPayload(block)`
  - `setupProxy(app)`

## Public exports (shutdown-runtime.js)
- `createGracefulShutdownRuntime(dependencies)`: creates graceful shutdown runtime for managed OpenCode and web server teardown sequencing.
- Shutdown cancels the optional SuperBots pollers and waits for their journals to close before stopping account services.
- Daemon signals, `POST /api/system/shutdown`, and embedded `stop()` share one shutdown promise. Guest admission closes synchronously before any await. Cleanup stops the relay reconciliation timer, guest viewers, realtime proxy, relay host, dictation worker and session runtimes before draining guest services, including pending starts. Each cleanup is best-effort and runs once per shutdown, including after partial startup. A hard kill skips all of this. Guest services it leaves running are stopped by the next host start through the guest service registry (`../guests/DOCUMENTATION.md`, Crash recovery); managed OpenCode has its own registry above.
- Register TCP connection tracking before the HTTP server starts listening. After stopping owned runtimes and OpenCode, HTTP shutdown closes the listener and all remaining sockets, including WebSocket upgrades and unanswered upgrade requests accepted during cleanup. This prevents client reconnects from holding Desktop open until the HTTP close deadline. Each runtime still owns its protocol cleanup; socket teardown runs afterwards and preserves the existing terminal and process grace periods.
- Returned API:
  - `gracefulShutdown(options?)`
  - `trackServerConnections(server)`: call once before listening; closed sockets leave the tracking set, and the server close event removes the connection listener.

## Public exports (server-startup-runtime.js)
- `createServerStartupRuntime(dependencies)`: creates runtime for server bind/startup tunnel and process handler wiring.
- Returned API:
  - `resolveBindHost(host)`
  - `startListeningAndMaybeTunnel(options)`
  - `attachProcessHandlers(options)`

## Public exports (static-routes-runtime.js)
- `createStaticRoutesRuntime(dependencies)`: creates runtime for static dist resolution and static route registration.
- Returned API:
  - `registerStaticRoutes(app)`

## Public exports (feature-routes-runtime.js)
- `createFeatureRoutesRuntime(dependencies)`: creates runtime for main feature route registration orchestration.
- Returned API:
  - `registerRoutes(app, routeDependencies)`
  - `hydrateBoundCheckout({ directory, parentDirectory, parentRemoteName })`: resolves the parent repository's current binding authority at call time, then delegates local inspection and any explicit hydration to the runtime's existing Git network-operation service.

## Public exports (opencode-resolution-runtime.js)
- `createOpenCodeResolutionRuntime(dependencies)`: creates runtime for OpenCode binary/source snapshot resolution.
- Returned API:
  - `getOpenCodeResolutionSnapshot(settings)`: returns configured/resolved OpenCode binary details plus effective managed-launch fields (`launchBinary`, `launchArgs`, `launchWrapperType`) when applicable.

## Public exports (tunnel-wiring-runtime.js)
- `createTunnelWiringRuntime(dependencies)`: creates runtime for tunnel service construction and tunnel route registration.
- Returned API:
  - `initialize(app, initialPort, hasUiPassword)`

## Public exports (startup-pipeline-runtime.js)
- `createStartupPipelineRuntime(dependencies)`: creates runtime for terminal wiring, proxy/bootstrap scheduling, static route registration, and server startup/listen flow.
- Returned API:
  - `run(options)`

The pipeline binds the OpenChamber listener and publishes its active port
before starting managed OpenCode. The managed custom tool therefore receives
an authoritative loopback callback URL even when OpenChamber binds port `0`.

## Public exports (openchamber-routes.js)
Browser completion checks use `appType=web&updateStatus=true` to stay on the
Desktop Host's native updater. A rejected native restart is retained in the
server process and returned to these polls as `DESKTOP_UPDATE_RESTART_FAILED`;
ordinary availability checks remain usable so a browser reload can offer a
retry. Starting another installation clears the previous restart error.
The shared UI's `lib/web-update.ts` parses install/check responses and waits
for the installed native target version, rather than treating absence of a
newer release as installation success. Poll requests have individual deadlines
within a ten-minute overall deadline.

- `registerOpenChamberRoutes(app, dependencies)`: registers OpenChamber endpoints:
  - `GET /api/openchamber/update-check`
  - `POST /api/openchamber/update-install`
    - A copy no package manager installed answers 409 before any command
      runs: a global install would add a second copy and leave the running
      one as it is. Detection reports such a copy as `unmanaged-install` when
      no package manager claims it and its path is outside any `node_modules`
      folder: an unpacked tarball, the Docker image, a source checkout. A copy
      inside `node_modules` that no check attributes keeps `default-fallback`
      and the npm install, since a version manager's npm may still own it.
      The update check marks an
      unmanaged copy's update `installBlocked: 'manual-install'`, and a
      foreground server without a service manager `installBlocked:
      'service-manager'`, so clients show manual steps in place of an Update
      button.
    - Desktop-managed hosts delegate authenticated Web update requests to the Electron main process, which checks, downloads, and applies the update through `electron-updater` before restarting the host. A host installed from a Linux `.deb` or `.rpm` asks for the administrator password on its own screen, so its check reports `installBlocked: 'desktop-host'` and the install route answers 409 `DESKTOP_UPDATE_LOCAL_ONLY` before anything stops; clients say to update on that computer.
    - Foreground servers running under a systemd user unit queue installation in
      a separate transient unit and restart the configured service afterwards.
      `OPENCHAMBER_SYSTEMD_UNIT` overrides the default `openchamber.service`.
    - Foreground servers running under a macOS launchd User LaunchAgent update the
      package and trigger a `launchctl kickstart` (with a `launchctl bootstrap`
      fallback, as `openchamber startup enable` uses) against
      `~/Library/LaunchAgents/dev.openchamber.web.plist`. The server counts as the
      LaunchAgent only when the plist exists and launchd set `XPC_SERVICE_NAME` to
      its label, so a manual `serve --foreground` keeps the 409.
    - On Windows the install-and-restart script is written to
      `<data dir>/update-install.cmd` before the response and run with
      `cmd.exe /c <file>`. A newline ends a `cmd.exe /c` command line, so the
      same script passed as an argument ran nothing and exited 0; the batch
      file keeps every line. The package-manager line is `call`ed because
      npm, pnpm and yarn are `.cmd` shims that would otherwise end the script,
      the pre-install pause is a loopback `ping` because `timeout` rejects a
      detached child's stdin, and the file deletes itself on its last line
      because the restart command carries the server's flags. If the file
      cannot be written the route answers 500 and the server keeps running.
      The listener is closed before the batch is spawned: on Windows the
      detached child inherits the listening socket and would hold the port
      for the whole batch, so the restart inside it failed with "port already
      in use" and the update ended with no server.
  - `GET /api/openchamber/models-metadata`
  - `GET /api/zen/models`

## Public exports (pwa-manifest-routes.js)
- `registerPwaManifestRoute(app, dependencies)`: registers PWA manifest endpoint with dynamic app-name resolution and recent-session shortcuts:
  - `GET /manifest.webmanifest`: served without API auth (the browser fetches it with cookies, `crossorigin="use-credentials"`). Session shortcuts, which carry session titles, are added only for an authorized caller, and their directory is the one the UI last used, never one named in the request.

## Public exports (project-icon-routes.js)
- `registerProjectIconRoutes(app, dependencies)`: registers project icon routes and owns icon storage/discovery flow:
  - `GET /api/projects/:projectId/icon`
  - `PUT /api/projects/:projectId/icon`
  - `DELETE /api/projects/:projectId/icon`
  - `POST /api/projects/:projectId/icon/discover`

## Public exports (skills.js)
- `getSkillSources(skillName, workingDirectory, discoveredSkill?, options?)`: returns the skill's Markdown metadata and instructions, source paths and scopes, and supporting files. Supporting files are included by default. `GET /api/config/skills` calls it once per skill with `{ includeSupportingFiles: false }`, which omits `md.supportingFiles` and skips walking supporting files.

## Public exports (skill-routes.js)
- `registerSkillRoutes(app, dependencies)`: registers skills-related routes:
  - Skills config CRUD and metadata under `/api/config/skills*`
  - `DELETE /api/config/skills/:name` removes every copy of the name, in the project and the user's skill folders. With `scope` (`user`|`project`) and `source` (`opencode`|`claude`|`agents`) in the query it removes only the copy there and fails when that copy is missing; the integrations catalog uninstalls this way so it never removes a same-named skill the user keeps elsewhere
  - Skill rename via `PATCH /api/config/skills/:name` with `{ renameTo }` (directory rename preserves `SKILL.md` body and supporting files; restricted to managed skill roots under `.opencode/skills|skill`, `.claude/skills`, and `.agents/skills`)
  - Skill list responses include authoritative `renamable` derived from the same managed-root policy used by rename
  - `GET /api/config/skills` leaves `sources.md.supportingFiles` out: listing every file of every skill cost seconds when a skill bundles a `.venv` or `node_modules`, and no list consumer reads it. `GET /api/config/skills/:name` still returns it
  - Recursive skill walks, markdown reads, and per-skill source probes use `fs.promises`. The list enriches one skill at a time so filesystem waits yield to other requests. Discovery still uses synchronous config and root checks.
  - A directory containing a regular or valid linked `SKILL.md` is one skill;
    its supporting tree is not searched for more skills. Recursive discovery
    skips hidden directories and `node_modules`. An explicitly scanned root
    or installed link can still point there. Directory links and Windows
    junctions remain supported, with ancestor realpaths preventing cycles and
    filesystem concurrency bounded to eight calls per walk. A dangling skill
    file link does not hide valid child skills.
  - The list shares discovery's parsed markdown by exact file path within the request. OpenCode's selected path wins even when local discovery picks another copy with the same name; a path absent from the parse map is read normally. Each request gets a new map, and source lookup still checks whether the selected file exists.
  - Create, edit and rename run one at a time per process, so an existence check cannot go stale before its own write; create also writes `SKILL.md` with `wx` and reports an existing file as "already exists" instead of overwriting it
  - `disableModelInvocation` (detail `sources.md`, create/update body) is "run only when called": it writes both `disable-model-invocation: true` and `metadata.opencode/autoinvoke: false` so every supported OpenCode 2.x and Claude Code honour it, reads back the way OpenCode resolves the pair (`opencode/autoinvoke` wins), and clearing it removes both keys while keeping other `metadata`. The VS Code runtime mirrors this in `opencodeConfig.ts`
  - `PUT /api/config/skill-switch` with `{ id, enabled, scope }` turns a skill off or back on for agents through `skill-switch.js`. Off writes an exact `skill.use` deny for the id after existing allows in the top-level `policies` of the skill's own scope (`getJsonWriteTarget`, so `OPENCODE_CONFIG` when set); on removes modern and legacy prefixed exact denies for the id, in `policies` and the deprecated `experimental.policies`, from every config file OpenCode reads for the directory, skipping files it cannot parse. Wildcards, allows and other statements are never touched. The answer lists the files it changed. The pure edit is `writeSkillDisabled` in `config-v2.js`, shared with the VS Code bridge (`api:config/skill-switch`). OpenCode watches these files, so nothing restarts
  - Skills catalog listing/source pagination, scan, and install routes
  - Supporting skill file read/write/delete routes
  - Directory resolution prefers an explicit request directory, then soft-falls
    back to the active project / `lastDirectory` so repository-local
    `.agents/skills` and `.opencode/skills` remain discoverable when the client
    omits `directory`. Requests without any project still list user-scoped skills.

### Why parsed markdown is shared within a request

Discovery already reads each skill's frontmatter and body. Source lookup uses that same read so listing does not open and parse the file again. The map holds a request's snapshot, so an edit during a list appears on the next request. Keeping entries across requests would need invalidation for external file edits.

### Why discovery stops at a skill's supporting tree

Dependencies and reference examples can include their own `SKILL.md` files.
Listing those as installed skills changes the user's skill inventory. The
boundary keeps the installed skill and its files intact while explicit
installed links remain discoverable.

## Public exports (proxy.js)
- `registerOpenCodeProxy(app, dependencies)`: registers OpenCode proxy routes and middleware.
- Owns:
  - SSE forwarders: `GET /api/global/event`, `GET /api/event`
    - Downstream heartbeats keep clients and intermediaries alive, while a separate upstream-only stall watchdog closes the downstream response when OpenCode stops producing bytes so clients reconnect instead of trusting synthetic heartbeats indefinitely. Each watchdog reset uses the current load-aware timeout, matching the shared event transport.
  - Session message forwarder: `POST /api/session/:sessionId/message`
  - Session list and detail: `GET /api/session`, `GET /api/session/:sessionID`
    - Both are sanitized to an allowlist of `SessionInfo` fields, then get the entries of `lib/openchamber-sessions/archive-store.js` folded in (archive state OpenCode cannot hold yet or at all: sessions of deleted directories with no folder to move to, and entries not yet migrated, see `session-archive.js`), plus any `metadata` entry `lib/openchamber-sessions/session-metadata-store.js` has not migrated from the legacy file yet, plus the unread baseline (`lib/openchamber-sessions/unread-baseline.js`): a turn that ended before it is served with `time.viewed` up to its `time.idle`, so sessions that finished before OpenChamber read OpenCode's unread state do not all show as unread. An unknown answer from any of them leaves the upstream record untouched rather than reporting a session as un-archived, dropping its metadata, or marking turns seen.
  - Shelled message pages: `GET /api/session/:sessionID/message` with `x-openchamber-part-shells: v1[,<tool>…]` returns the page with finished tool results replaced by an `openchamberContentShell` metadata marker and with fields no client reads dropped (`message-shells.js`); without the header the request reaches OpenCode untouched. `GET /api/session/:sessionID/message/:messageID` is never shelled, so clients complete a call from it. `/health` and `/api/version` list `api.message-part-shells.v1` so clients send the header only to servers that honour it.
  - Upstream bound for the session routes: `GET /api/session`, `GET /api/session/:sessionID` and the shelled `GET /api/session/:sessionID/message` read OpenCode with the generic proxy's deadline (`SESSION_UPSTREAM_TIMEOUT_MS` overrides it in tests) and cancel that read when the client hangs up. Cancelling on hang-up is what stops abandoned reads from piling up when the UI retries; a budget shorter than the UI's own 30s wait would turn a slow but working session open into a retry loop of 504s. The budget starts before the path canonicalization, so a client that leaves during that wait cancels the read too. A read that ran out of time answers `504 OpenCode upstream timed out`, the same answer the generic proxy gives; a client that hung up gets nothing, because there is nobody left to answer. These routes read OpenCode themselves instead of reaching the generic proxy, so they apply its deadline explicitly.
  - Upstream paths are the request paths. OpenCode 2.x serves everything under `/api/*` itself, so the mount prefix Express strips is put back instead of being rewritten away.
  - There is no interactive OAuth forwarder any more: v2 connects providers through `/api/integration/*`, whose OAuth steps return immediately and are polled, so no route needs a longer deadline than the ordinary one.
  - Generic `/api/*` forwarding with hop-by-hop header filtering
  - Session list forwarding on every platform, preserving V2 query filters and pagination cursors. Global reads use OpenCode's cross-directory list rather than merging per-project pages on Windows.
  - OpenCode readiness gate for proxied `/api` requests
  - Worktree checkout gate before directory-scoped upstream reads and writes

Git bootstrap must reach `git-ready` before OpenCode can cache a new worktree's
project identity or config. Setup scripts may still be running; the optional UI
setup wait remains separate. Failed or timed-out checkout returns 503 without
forwarding. The shared draft creator keeps the project directory selected until
creation returns, because preview paths have no bootstrap state. A directory with
no bootstrap state was never populated by this server and passes at once. The gate
reads the in-memory state only: the durable bootstrap store takes a cross-process
file lock per read, which must not sit on every proxied request.

This server gate covers web, Electron, hosted mobile, and Capacitor connections.
The VS Code extension owns its separate Git and proxy implementation.

### Client and engine headers

The main proxy strips the OpenChamber client's cookie, authorization, proxy
authorization and Cloudflare Access headers on both forwarding paths. It removes
OpenChamber URL credentials from upstream query strings, including browser SSE
connections authenticated by a URL token. It applies the configured OpenCode
credential for the current upstream, when present. The host handles `100 Continue`
and strips `Expect` before forwarding so `http-proxy` can replay parsed bodies.
On the response path, `Set-Cookie`, `Clear-Site-Data`, and `x-openchamber-error`
from OpenCode stay upstream. The catch-all keeps `Content-Encoding` for streamed
bytes, and the fetch-based paths drop it after fetch decodes the body.

### Prompt delivery proof

A `503` with `x-openchamber-error: opencode-unreachable` on
`POST /api/session/:sessionID/prompt` certifies that the host did not deliver the
prompt to OpenCode. The readiness hold can issue it before UniHub admission or
generic forwarding. The proxy can also issue it for a refused connection or a
failed DNS lookup before connecting. Timeouts, resets and upstream responses
carry no proof. The main server exposes the header to trusted packaged desktop
and mobile origins. The space dispatcher continues to allowlist response headers
from its separate server and does not relay proof issued inside a space.

## Public exports (watcher.js)
- `createOpenCodeWatcherRuntime(dependencies)`: creates global event watcher runtime backed by the shared upstream SSE reader.
- Returned API:
  - `start()`
  - `stop()`
- Behavior:
  - Waits for OpenCode readiness before attaching the watcher.
  - In production wiring, subscribes to the shared global message-stream hub instead of opening its own `/api/event` connection.
  - Can still create its own `/api/event` reader when no shared hub is provided, which keeps module tests and isolated reuse simple.
  - Reuses event-stream parsing, `Last-Event-ID`, stall timeout, and reconnect behavior.
  - Translates each v2 wire event through `lib/event-stream/translate-v2.js` before handing it to notification/session side effects, so those consumers keep speaking the server's own event vocabulary.
  - Calls `onPayload(payload, { spaceId })`: `spaceId` is the isolated space an event came from, `null` for the host's own. A space's session exists only in the OpenCode inside that space, so a consumer that reads a session must read it there.
  - Calls the optional `onConnect()` on each connect of the stream, and once at start when the shared hub is already connected. `index.js` reads OpenCode's running list there and hands it to `adoptRunningSessions`. A failure is logged and does not touch the stream.
  - `stop()` cancels a pending `start()` while it is still waiting on readiness, and `index.js` refuses to start the watcher once shutdown begins.

## Storage and configuration
- Provider auth: read from the running OpenCode over `GET /api/credential` (2.0.20+); OpenCode 2.x owns credentials.
- Session archive state: on OpenCode's record (`PATCH /api/session/{id}` with `archived`, OpenCode 2.1+) through `lib/openchamber-sessions/session-archive.js`. OpenCode answers `LocationNotFoundError` for a session whose directory is gone (every session of a removed worktree), so such a session moves to its project's main folder (`POST /api/session/{id}/move`, the project's `canonical` directory) and is archived there; when archiving, `sessions-archive.json` under the OpenChamber data dir marks it archived before the move, so the move OpenCode announces never shows it as active. The file keeps only sessions with no folder to move to, and entries an older OpenChamber wrote until the migration after OpenCode starts pushes them. A PATCH starts the session's location with its MCP servers, so the migration takes one directory at a time and unloads (`DELETE /api/debug/location`) every location it started; the ones running before it (`GET /api/debug/location`) stay.
- Unread baseline: `sessions-unread.json` (`{ since }`) under the OpenChamber data dir, created once on the first start that reads it and never replaced; an unreadable file is left alone and the proxy serves records as they are. The VS Code extension reads and creates the same file.
- Turn length: `lib/openchamber-sessions/turn-duration.js` watches the translated event stream and, when a top-level session's turn ends, writes `openchamber.turn = { endedAt, durationMs }` into its metadata, both in OpenCode's event time. Only a turn seen from its first busy event is recorded; starts are in memory and a stream reconnect forgets them, since it may have hidden an end. The UI shows the length while the session is unread.
- Session metadata (goal progress, the assist recap, the obligatory-context cursor, pinned notes) lives on the OpenCode session record, written with `PATCH /api/session/{id}`. OpenCode 2.0.15 added metadata writes through this API; `compatibility.js` enforces a minimum of 2.1.0. OpenCode replaces the whole object, so `sessionMetadataStore.setSessionMetadata` reads the record, applies the JSON Merge Patch and writes the result, one write per session at a time; a record that cannot be read stops the write. OpenCode refuses the write with `LocationNotFoundError` once the session's folder is gone; `POST /api/openchamber/sessions/:id/metadata` answers that 409 with `code: "SESSION_DIRECTORY_MISSING"` (see `../session-work/DOCUMENTATION.md`). Every reader and writer (routes, goal loop, session assist, session knowledge, obligatory context, notifications) goes through `sessionMetadataStore.get` / `setSessionMetadata`. Older OpenChamber versions kept this state in `sessions-metadata.json` under the data dir. Its entries are the newest metadata their sessions have: the proxy lays them over OpenCode's records, a session's next write pushes its entry, and a sweep after OpenCode starts pushes the rest (a session OpenCode no longer knows is dropped, any other failure waits for the next write or start). The emptied file is renamed to `sessions-metadata.json.migrated`. Archive changes run one at a time per session, so the migration sweep cannot overwrite a user's newer archive or unarchive.
- User config: `<config dir>/opencode.json(c)` where the config dir is `OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. The v1 `config.json` is not read.
- Project config: `<workingDirectory>/.opencode/opencode.json(c)` first, else `<workingDirectory>/opencode.json(c)`.
- Custom config: `OPENCODE_CONFIG` env var path.
- Origins (`../security/request-security.js`): CORS with credentials and socket upgrades trust the request's own host, `publicOrigin`, and the packaged clients (`openchamber-ui://app`, `capacitor://localhost`, `https://localhost`). Any other loopback port is trusted only on a development server (`OPENCHAMBER_ELECTRON_DEV=1` or `OPENCHAMBER_ALLOW_DEV_ORIGINS=1`, which the dev scripts set). Without a UI password a socket that names an `Origin` must still come from one of these (`isPasswordlessSocketOriginAllowed`): nothing else would stop a website open in the user's browser from reaching the terminal on the loopback port. Clients that send no `Origin` are not pages and pass.
- Standalone hosts verify the HTTP authority before bootstrap and socket authorization. They accept loopback names, the receiving interface, the configured bind and LAN names, the active tunnel hostname, and the configured `publicOrigin`. A reverse proxy that preserves an external hostname uses that configured public origin.
- Rate limit config: `OPENCHAMBER_RATE_LIMIT_MAX_ATTEMPTS`, `OPENCHAMBER_RATE_LIMIT_NO_IP_MAX_ATTEMPTS` env vars. Login and tunnel-connect limits key on `req.ip`. `server/index.js` sets `trust proxy` to loopback and private ranges, so `X-Forwarded-For` counts only when a proxy on this machine or a private network sent it; from anyone else it is ignored and cannot open a fresh bucket per attempt.

## Notes for contributors
- This module serves as foundation for OpenCode-related server utilities.
- Route ownership moved to module-level `routes.js`; `index.js` wires dependencies only.
- All file writes include automatic backup before modification.
- Config merging follows priority: custom > project > user.
- UI auth uses scrypt for password hashing with constant-time comparison.
- Tunnel auth treats `host.docker.internal` as local-only when the socket remote IP is private/loopback.

The behavior `GET /api/behavior/agents-md` response includes `path`, the effective
server-side filename, whether or not the file exists. Settings displays this
path without deriving a directory from the browser environment. A `PUT` may send
`expectedContent` (the content the editor loaded, `null` for no file); when the
file on disk no longer matches, the write is refused with `409` and code
`AGENTS_MD_CONFLICT` instead of overwriting an edit made elsewhere.

## Managed OpenCode config layer (managed-config-file.js)

OpenChamber injects its own OpenCode plugins through a file it owns rather than
through the process environment, because an environment variable cannot change
under a running child.

- Contract: the managed child gets `OPENCODE_CONFIG=<data-dir>/run/instances/<server-pid>/opencode.managed.json`.
  Each server writes the file and the agent-tool plugin in its own folder
  (`instance-dir.js`): several servers can share one data dir, and with shared
  paths each overwrote the other's files, so an agent saw tools from one server
  while its calls went to another (#4470). On start a server removes the
  folders of servers whose pid is gone; a live server's folder is never touched.
  The pid check assumes every server on the data dir runs in one PID
  namespace: two containers sharing a data dir through a bind mount see each
  other's pids as gone, so a starting server can remove a live peer's folder,
  and that peer's OpenCode loses its managed tools until the next settings
  write or restart.
  The old shared `<data-dir>/agent-tool/` and `<data-dir>/opencode.managed.json`
  stay on disk on purpose: an older OpenChamber running on the same data dir
  still reads and writes them, so deleting them as stale breaks that server's
  agent tools.
  The file contains `plugins`: `-opencode.browser`,
  `-opencode.tool.image-generate` and `-opencode.provider.claude-agent` first, then the absolute
  directory of every OpenChamber plugin currently switched on. OpenCode's
  built-in browser tools need OpenCode's own desktop app to attach a browser;
  OpenChamber does not, so they would always fail with `browser.disconnected`
  and steer agents away from `openchamber_web`. The image-generation and Claude
  Agent builtins are excluded unconditionally to preserve the approved existing
  capabilities during the engine upgrade. Existing third-party `claude-code`
  providers and user image settings remain unchanged. A project config listing
  `opencode.browser` re-enables it. The fallback path merges the same entry. Its layer sits above the user's
  global `opencode.json` and below their project config.
- `OPENCODE_CONFIG_CONTENT` is passed through untouched, so whatever the user
  put there still applies.
- Standalone SuperWagie adds provider-use deny rules for the retired UniHub and
  LLMRouter provider IDs and the generated account-key provider prefix in its
  managed OpenCode child. The managed layer applies these rules without
  modifying user provider files, credentials or session history.
- `OPENCHAMBER_AGENT_TOOL_URL` and a fresh `OPENCHAMBER_AGENT_TOOL_TOKEN` are
  always in the child environment, including while every managed tool is off —
  a tool switched on later then reaches a process that can already call back.
- `persistSettings` rewrites the file (temp + rename) whenever
  `agentControlToolEnabled`, `agentScheduleToolEnabled`, `agentWebToolEnabled`, `agentMemoryToolEnabled`,
  `agentKnowledgeToolEnabled`, `agentNotifyToolEnabled`, `agentRenderToolEnabled`, `agentWorkflowToolEnabled` or `agentToolsCodeMode` changes. Plugin directories are written before the
  file names them, and a disabled plugin is removed from the list. OpenCode
  reloads within a couple of seconds; no restart is involved.
- Fallback: when the user's own environment already sets `OPENCODE_CONFIG`,
  OpenChamber does not take it over or write that external file. It merges the
  same builtin exclusions and its plugin directories into
  `OPENCODE_CONFIG_CONTENT` instead, and those installs keep the old behavior —
  a managed-tool toggle needs an OpenCode restart to take effect.

### Session title prompt

OpenCode names a new session with its hidden `title` agent. Its built-in prompt
keeps file names and issue numbers and tends to restate the request, so the
first title often reads like a summary of the prompt and gets cut off in the
sidebar. `session-title-plugin.js` replaces that agent's `system` prompt with
the folder-label style the UI's own regeneration uses
(`packages/ui/src/lib/sessionTitle.ts`); the two prompts change together.

- The plugin is listed on every managed launch, with no setting. External
  OpenCode and the VS Code extension's own OpenCode get no managed plugins, so
  they keep OpenCode's prompt.
- An `agents.title.system` the user set, in global or project config or an
  agent file, still wins. OpenCode activates configured plugins after its
  built-in agents and before its config agents, so the config writes the
  prompt after this plugin.

#### Why an agent transform and not the `session.title` hook

The hook runs on every title request, after config is applied, so it would
overwrite a user's own `agents.title.system`, and telling the user's prompt
apart from OpenCode's inside the hook means comparing prompt text. The agent
transform takes OpenCode's own plugin order and leaves the user's choice on top
with no check at all.

The embedded server controller exposes `getManagedOpenCodePreflight()` for
desktop bootstrap. It shares the lifecycle's current CLI validation promise,
including while validation is in flight. It returns false before validation
starts, after failure, during shutdown, or for external OpenCode. Restart clears
the previous result, and readers discard results from a replaced preflight.
This checks CLI compatibility, not server health; the normal startup flow still
owns connection readiness. Explicit user compatibility checks remain fresh.

## UniHub platform identity

The entrypoint installs `platform-account` behind UI authentication and before the generic OpenCode proxy. The only unauthenticated browser bridge paths are GET `/api/platform-account/start` and GET `/api/platform-account/callback`. Their owning module verifies single-use initiation tickets, state, browser transaction cookie, PKCE and OIDC tokens. No platform token grants UI, device or OpenCode access.

Headless registration, password sign-in and sandbox commerce use the same authenticated route boundary. The commerce runtime stores nonsecret financial intents in the data directory before upstream writes. Graceful shutdown closes financial admission and drains journal writes before exit; its owning module defines recovery and exclusive-writer behavior. Browser callbacks do not establish payment success.

## UniHub model provider

`platform-model` adds an explicitly configured UniHub model catalog and its managed plugin through `managed-config-file.js`. The generic prompt path admits an immutable task payer using runtime auth and the authoritative OpenCode session. The plugin routes primary Chat SSE through a private loopback proxy, and each call is durable before gateway IO. The gateway owns retries and settlement. See `../platform-model/DOCUMENTATION.md` for the journal, runtime support and recovery contract.

### Private knowledge storage ownership

`embeddedKnowledgeManaged` is private server state, outside the client settings
registry. Only knowledge provisioning's explicit `knowledgeProvisioning` option
may persist `true`; ordinary saves cannot create or clear it. It stays in the
instance file through private reads and unrelated updates, while the public
sanitizer and response formatter omit it. Persisting this fact before the next
read keeps a managed worker from being mistaken for a native provisioned store.

### Upgrade failure and shutdown ownership

A stopped upgrade task queues behind an existing restart and retains its own
restart slot. Replacement requires successful closure of the managed process;
a process still reported alive refuses replacement. Shutdown cancels queued
upgrade work. An installer failure is returned after restarting the server, so
readiness and the install error remain distinct. Existing bundled selection,
idle activation and six-hour update scheduling stay with their existing owners.

## Background shell activity

The shared session activity probe reads `/api/shell` with the current session's
percent-encoded `x-opencode-directory` header. It parses status, command, start
time and the optional session ID at that boundary. Failed or malformed reads
return unknown. Session-goal owns round matching and the bounded wait policy.

## Built-in computer-use and browser-control runtime bridge

Desktop private OpenCode isolation points `BSK_HOME` (`~/.bsk`) and
`CUA_DRIVER_RS_HOME` (`~/.cua-driver`) at the real user profile while keeping
`HOME`, `USERPROFILE`, `LOCALAPPDATA`, and `XDG_*` inside `opencode-private`,
and forces `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, `CUA_TELEMETRY_ENABLED=0`, and
`CUA_DRIVER_RS_UPDATE_CHECK=false`. `buildManagedOpenCodePath` and
`buildAugmentedPath` prepend `<OPENCHAMBER_DATA_DIR>/run/computer-use-bin` so
CLI calls to `cua-driver` and `bsk` share the managed daemon endpoints and
profile directories initialized by `../computer-use/index.js`.
