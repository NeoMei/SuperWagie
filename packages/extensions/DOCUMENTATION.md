# Built-in extension ownership

## Source and build

- `registry.json` is the app-owned allowlist. IDs use the reserved `openchamber-builtin-` prefix and remain stable across releases.
- Each package uses the ordinary SDK manifest and public SDK APIs. Built-in status does not expose private stores, credentials, or native bridges to its iframe.
- `scripts/build-builtin-extensions.mjs` copies only declared files, bundles declared entries, stamps the app version, and validates the staged output before replacing the previous complete bundle. Browser output is a self-contained IIFE. Node service output is ESM.
- `contributes.background.when` is author-side: `"always"` asks the host to keep one headless frame mounted while the extension is enabled. Omit it and the entry loads only for an action or slash command — the default `action`, which is what every built-in and existing package declares.
- Panel translations live with the package and use `HostReadyContext.locale`. They cannot consume the host React i18n context across the iframe boundary. Cover the two supported host languages, English and Simplified Chinese. Repeated ready messages update copy without remounting the iframe or discarding user input. Host navigation and action labels for these app-owned packages use the host dictionary; external extension metadata stays unchanged.
- `packages/web/server/built-in-extensions/` is generated app code, not user data. Web builds, web prepack and root postinstall prepare it. Packaged Electron keeps it in `app.asar.unpacked/node_modules/@openchamber/web/server/built-in-extensions` and supplies that physical root to the in-process backend.

## Runtime authority

- `server/lib/guests/builtins.js` parses the registry; `catalog.js` binds it to an instance's persistence path during server startup. HTTP requests and extension manifests cannot change that binding.
- Only packages reached through that registry, with a matching ID and a canonical directory inside its root, become `source: 'bundled'`. An invalid individual package is skipped without blocking valid packages; a missing or invalid registry is a startup/build failure.
- The server derives grants from the built-in's current declarations. Keep normal capability, path, credential-target and enabled-state checks. Automatic approval is not unrestricted authority.
- User installs cannot use the reserved namespace, even with `replace`. Built-ins cannot be removed, Git-updated or have their grants edited through the public API.
- `disabledGuests` persists the user's decision independently of code paths and versions. Provider credentials and extension storage stay in the instance data directory. Disable stops services and API access while retaining data and credentials.
- A built-in may take a service role (`provides: ["browser"]` or `["source-control"]`) under the same rules as a user install: the same manifest contribution, the same host-derived provider id (`ext-<id>`, so the id must be at most 28 characters, which leaves eight after the `openchamber-builtin-` prefix), the same outbound proxy and host-owned accounts, and Disable withdraws the provider while keeping its accounts. Built-in status grants nothing beyond what the role grants any extension. A Git host the app should own outright (device flow, uploads, review threads, creating changes by push) belongs in core as a provider module instead (`packages/web/server/lib/source-control/DOCUMENTATION.md`).
- Settings puts enabled built-in token/OAuth cards inside Built-in integrations. Other extension accounts stay in their existing section.
- Current iframe renderer support remains web and Electron, direct or relay. VS Code and mobile keep the existing explicit unsupported behavior. Hosted mobile has a separate account-bound read-only projection of explicitly selected official material, described in `server/lib/guests/DOCUMENTATION.md`; it loads no extension code or ordinary grants. Migrate an existing core feature only after deciding its behavior on every surface where it already exists.

## Current built-ins

`workbench` (`openchamber-builtin-workbench`) is SuperWagie's office workbench: a
full page that lands on launch, a rail panel for today, and a background entry
for the message action and `/task`. Tasks are Markdown: `任务.md` in the open
project and `~/.config/openchamber/tasks.md` for tasks that belong to no project.
Its filesystem grant also covers `~/Documents/SuperWagie/**` and `~/Downloads/**`
so the recent-results card grid can scan finished works and open their files.
Cross-project aggregation still needs explicit projects; scanning arbitrary
folders is deliberately absent.

The recent-results grid asks the host for a first-page cover for each
deliverable and falls back to a type card when the host has no Quick Look
renderer. The guest never reads binary bytes itself.

`creation` (`openchamber-builtin-creation`) is the guided creation panel: one rail
panel, no page. A four-step wizard (content, audience, shape, confirm) creates a
project under `文稿/SuperWagie/<category>/<title> <date>` and starts a session.
The host loads the matching skill in that session before the first prompt.
The panel declares `files`, `prompt` and `sessions`; its only
allowlisted request is `POST /api/creation/projects`, and everything else it
reads goes through the files API. The panel
reads the skills' state files (`superppt.json`, `协作状态.json`, `project.json`,
`superweb.json`) and never writes them: an approval is a composed message, so
the skill's own state machine stays the only writer. A web work follows
SuperWeb's `需求 → 方向 → 样页 → 整页 → 验收 → 交付` stages; the panel shows the
direction choices, sample page, acceptance screenshots and delivery. The panel
supports English and Simplified Chinese, including its built-in instructions and
controls. Locale changes preserve the user's form values and current step.
Skill state file names, stage identifiers and existing work-folder paths remain
stable; user content is never translated by the interface.

`xuangene` (`openchamber-builtin-xuangene`) is the panel for the Xuangene CLI
that runs local agent tasks: it shows whether the binary is installed, which
version and build it is, whether the daemon answers, and the autostart setting,
and it can start, stop or restart the daemon, toggle autostart, and install or
upgrade the CLI. It is a single rail panel with no page and no filesystem grant:
everything it reads is the CLI's own JSON output (`daemon status --output json`,
`update --check --output json`, `update --manifest --output json`,
`version --output json`), and the only file it writes is
`~/.xuangene/install.json` plus the CLI binary it installs. Before the first release, end-to-end runs were done by temporarily pointing
`RELEASE_BASE` at a local fixture and reverting afterwards, without committing
it. There is no environment variable and no test-only entry point: the channel
has exactly one source.

The extension also runs an always-on background entry (`when: "always"`), so a
reworked task can continue without the panel being open. While the app is open,
one silent poll of the local task list runs every 30 seconds; only a pending task
on a later round (`attempt > 1`) that carries a `resumeSessionId` is claimed, and
that session gets the rework prompt. A session that cannot continue
(`NOT_FOUND` / `NOT_OWNED` / `LOCATION_MISSING`) is replaced in the task's own
directory and the new session is bound. Claim 404/409 and every other failure
stop that task for the current listing: there is no local retry counter, and the
platform's TTL recycle is the only retry. `promptDispatched` records delivery,
not that the agent started. A prompt delivered just before a failed bind can be
delivered once more after the TTL recycle; without a platform delivery id that
is the accepted cost of retrying.

In a recorded live run the claim landed 3–14 seconds after the task appeared,
usually before the UI's 30-second poll could see the pending row, which is why
the UI explains a return round from one snapshot instead of remembering a
pending frame. The platform also gives every round a new task id under the same
issue, and `reworkReason` can be absent rather than empty; both are normal
shapes, not missing data.

Outside the CLI, the panel keeps only task handoff failure reasons. They live in
the guest's device storage, keyed `fail:<taskId>`, because that store survives a
panel reload and belongs to the panel; the extension service never reads or
writes them (the host strips `OPENCHAMBER_DATA_DIR` from a service's
environment, so it cannot own a state file). A host without device storage
keeps them in memory for that panel session.

The daemon probe
does not read `HOME` and ignores `XUANGENE_DAEMON_PORT` outside a task-identity
context, so a stop it issues really reaches the daemon the user is running:
daemon actions are user-initiated only, and every install/upgrade spawns the CLI
under a sandboxed `HOME`/`USERPROFILE`/`APPDATA`/`XDG_*` for its own writes, not
to isolate that connection.

The release source is a single trust root: `RELEASE_BASE` in
`service/release.ts` is compiled into the signed build and handed to the CLI on
every spawn. There is no environment override — the host spawns services with a
fixed env allowlist, so a variable read here would be dead in the real host
while looking alive in tests. Only `https` and loopback `http` are accepted,
checked on every redirect hop (five at most) rather than on the final URL, and
the channel is probed (latest + manifest + an artifact for this platform) before
the install button is enabled, so a channel that cannot serve this build shows
manual install instructions instead of a button that cannot work.

Installs are staged: the archive is downloaded to a per-process temp directory,
hashed against the manifest, extracted to a sibling temp file, then swapped in
under a machine-level `<target>.lock`, with the previous binary renamed aside
and restored if the new one cannot run or reports a different version than the
manifest promised. Two backends under one OS user cannot upgrade the same binary
at once. The side-effect chain is ordered stop → replace → start → record: a
failed replace restarts the old daemon, while a new binary that installs but
fails to start is reported as `daemon-restart-failed` and deliberately not
rolled back. `panel/main.ts` owns the user-facing copy for every code and falls
back to the service's message only for codes it does not know.

## Adding a package

1. Add its SDK manifest and source under this directory.
2. Add an ID/directory entry to `registry.json`, with explicit files and build entries.
3. Add source type-check/lint coverage to the root checks when introducing executable package source. Run the build command in the README and the focused build/catalog/route tests.
4. Check Enable/Disable, retained data, automatic grants, and account placement. A newly requested capability should appear in the server's granted set without an approval dialog.
5. Verify the web tarball includes the registry and built files. Native services also need the unpacked Electron resource path.

### `clawmessenger` unified-identity assertion

`clawmessenger` (`openchamber-builtin-clawmessenger`) resolves the desktop platform user through the local `/api/platform-account/session` endpoint (using `desktopLocalClientToken`/port from settings; host env overrides are stripped by `server/lib/guests/service.js` outside the explicit allowlist `OPENCHAMBER_DATA_DIR` and `AGENTSBB_WEB_BASE_URL`; the host also passes its own listening port directly as `OPENCHAMBER_HOST_API_PORT`). For `/login-url`, pairing (`/pair-info`, `/pair-bind`) and `/pair-platforms`, the preferred credential is the host's UniHub seamless handoff: `POST /api/platform-account/xiashuo/web-handoff` returns a one-shot URL whose `seamless_handoff` code is exchanged at `/api/auth/unihub/seamless/device-handoff/exchange` for a 虾说 Bearer token of the current 犇马 user. When the host does not expose that route, the service falls back to a legacy 120-second HMAC-SHA256 assertion `<base64url(claims)>.<base64url(hmac)>` with claims `{ v: "1", sub, email, name, iat, exp, nonce }` signed with `~/.agentsbb/assert-secret` (never bundled) and sent as `X-Benma-Assertion` or redirected to `/api/auth/benma/assert`. When no desktop platform session is available (such as web renderers), it falls back to the legacy app-secret ticket flow if configured; otherwise it returns an error and the panel stays on the AgentsBB page instead of redirecting to UniHub's external login page.

The service also exposes an in-panel device-pairing flow: `GET /pair-info?code=<code>&origin=<origin>` and `POST /pair-bind` (`{ code, origin, agents, force }`) call the 虾说 pairing APIs (`/api/claw/pairing/code/...`) with a fresh `X-Benma-Assertion` header, so the ClawMessenger pane can authorize `agentsbb pair` sessions without a browser round-trip. `origin` is restricted to the trusted configured `AGENTSBB_WEB_BASE_URL` origin (defaulting to `https://agentsbb.quukk.com`); untrusted origins are rejected with `untrusted-origin` before any assertion is minted. On platform sign-out or account switch, `ClawWorkspacePane` clears origin-scoped browser storage via `desktop_browser_clear_data` so persisted sessions never carry over across accounts.

### `agentwiki` knowledge base panel

`agentwiki` (`openchamber-builtin-agentwiki`) is the right-side rail panel for AgentWiki. Its panel slot renders the real responsive AgentWiki web application directly inside `AgentWikiWorkspacePane` (`packages/ui/src/components/layout/AgentWikiWorkspacePane.tsx`) using the shared persistent browser partition (`persist:openchamber-browser`, with automatic UniHub device-session handoff via `POST /api/platform-account/agentwiki/web-handoff` and an iframe fallback on non-Electron web hosts), so narrow panels automatically use AgentWiki's mobile-adapted layout and wider panels expand to its desktop layout. A compact toolbar in the 40px `ContextPanel` header (`ContextPanelHeaderToolbar`) provides back/reload navigation, attaching the active page or space to the current chat composer, and a lightweight MCP connection popover backed by the extension's local service (`~/.agentwiki/local-sync.json`, `@neomei/agentwiki-local-sync` under `~/.agentwiki/runtime/`, and the host-local `/api/agentwiki/mcp-*` bridge in `server/lib/guests/agentwiki-mcp.js`). On clean Windows or macOS machines without a standalone Node 24/26 or npm installation, `service/runtime.ts` installs the gateway package via the bundled Bun-capable `opencode` binary (`BUN_BE_BUN=1`) and runs the gateway under the desktop host binary with `ELECTRON_RUN_AS_NODE=1` injected into the registered MCP environment.


## Passive result consumers

The workbench displays SDK session activity, pending reply, unread state and current live tool name. A missing status/tool source is unknown. Selecting one project task publishes its plain result card to the host; global tasks and device-local notes do not enter phone selection.

Creation retires its work view and cards synchronously when the directory or session owner changes. A nonempty publication requires source data accepted for that owner and the current load generation, so delayed or failed reads cannot attach the previous work to a new project. Creation publishes the current sample or delivered artifact through `setResultCards` when advertised, retaining its existing text and preview controls for older hosts or refused cards. The host owns phone selection; the guest cannot request a grant, approve a sample through a phone, mark project acceptance, generate a new result or call an account service through the passive card.

Existing creation approval buttons first inspect `/api/creation/decision` through the SDK host bridge. Supported native local account sessions receive a source-bound inspection and a durable receipt. Submit goes back through that host bridge, which owns the claim and the single existing prompt send. The panel disables a retained decision and displays accepted or unknown receipts separately from generation completion. Reopening rereads the receipt. A stale sample blocks confirmation. Browser, remote-runtime, unavailable-account and older-host connections retain the existing prompt action with visible coordination-unavailable copy. Those actions carry no cross-client guarantee. Phone result cards remain passive.

## Computer Use (`cua`) and Browser Control (`browserskill`)

`openchamber-builtin-cua` ("桌面操控" / "Computer Use") and
`openchamber-builtin-browserskill` ("浏览器操控" / "Browser Control") provide
Settings-only initialization and status panels backed by host-local guest routes
(`/api/cua/*` and `/api/browserskill/*`) in
`packages/web/server/lib/computer-use`.

`cua` displays driver readiness, macOS Accessibility and Screen Recording
permissions with direct grant actions and embedded TCC daemon restart, local MCP
registration status, and `cua-driver doctor` probes. `browserskill` displays
local `bsk` daemon readiness, Chrome and Edge extension installation links,
connected browser profiles, one-time local pairing link generation, active
session cleanup, local MCP registration status, and `bsk doctor` checks.
