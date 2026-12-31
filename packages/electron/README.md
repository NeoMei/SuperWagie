# OpenChamber Desktop

Electron desktop runtime for OpenChamber on macOS, Windows, and Linux.

> This branch ships as 犇马 (SuperWagie) for macOS and Windows. Visible
> identity lives in `branding.mjs` (shell) and `packages/ui/src/lib/branding.ts`
> (UI); package names, the `~/.config/openchamber` data directory, IPC channel
> names and the `openchamber-ui://` protocol stay as upstream so upstream
> changes still merge. Desktop updates use the SuperWagie release feed.

This package owns the native shell: windows, menus, deep links, native notifications, auto-updates, host switching, SSH connections, tunnel helpers, and packaged desktop builds. The web UI and OpenChamber server logic still live in `packages/web` and shared React UI lives in `packages/ui`.

The embedded official-material controller also coordinates existing creation
approval decisions through `desktop_creation_approval`. The actual current
application top frame is required, together with the local runtime and current
account authentication. Guests and remote pages cannot acquire that controller.
Decision persistence and source validation belong to the web runtime; the native
bridge only supplies the guarded call.
The bridge rechecks the same frame, controller and operation lease after the
controller resolves. A stale result never returns dispatch permission, even
when the controller already published a retained unknown claim.

Event-scoped notification withdrawal uses `event-notifications.mjs`. macOS
removes only IDs retained for the exact event tag and runtime. Windows and Linux
report delivered-notification retraction as unsupported. Missing IDs and native
failures remain unknown. These results do not prove an approval or generation.

The shared interface and native menus include English and Simplified Chinese.
The renderer sends its normalized language to the native menu dictionaries.

Release notes in `latest.json` and Windows `latest-x64.yml` carry the same Chinese
and English blocks, selected by the open dialog's language. If an older Windows
manifest omits notes, Desktop reads `latest.json` from that exact SuperWagie
version and rejects a mismatched version. A missing note leaves the update
available without substituting upstream OpenChamber notes.

Desktop release feeds use `NeoMei/SuperWagie`. The generic Windows manifest and
the x64-specific manifest both point at the current Windows x64 installer, so
clients that predate the architecture-specific channel can still upgrade in
place. Keep the old repository name unused; GitHub redirects older URLs to the
canonical repository.

Feed checks retry timeout or transient connection failures twice before
surfacing an error. macOS feed and release-note fetches allow 30 seconds per
request. A failed recheck never discards an already offered or downloaded
update.

Each macOS download uses a private temporary directory. The downloader requests
16 MiB ranges and resumes interrupted transfers from the flushed file size. A
server returning the entire ZIP replaces the partial file. The downloader checks the full ZIP
against the feed size and SHA-256 before extraction. An interrupted unpack
can contain an `app.asar` file that Electron presents as a virtual directory.
Failure cleanup uses the physical filesystem, and a retry creates a fresh
directory. If the running bundle has been moved or removed, the update dialog
offers the release DMG.

Run `bun run test:customizations` from the root before packaging. The macOS and
Windows build workflows run it before their builds. The release process and
required bilingual notes format are in
[`docs/specs/2026-10-24-auto-update.md`](../../docs/specs/2026-10-24-auto-update.md).

## Device account window

Sign in and Create account open the UniHub verification page in a child window.
Main accepts these requests from a registered application window's top frame
on the bundled UI origin or the configured development HMR origin. Both actions
start at `/device/verify/<uuid>` on `OPENCHAMBER_UNIHUB_API_URL`, which defaults
to `https://unihub.quukk.com`. Explicit loopback fixtures can use HTTP.

The native window title uses the parent window's language and stays fixed when
the verification page changes its document title. Each attempt uses its own
in-memory session with sandboxing, context isolation and no preload. Top-level
navigation follows only this challenge, its identity forms and the authentication
callback. An unrelated destination prompts the user to retry in SuperWagie and
closes the child. Styles and other subresources use the configured origin. The
window denies popups, downloads and permission requests. Its owner can close
or reopen the page while the code remains valid. Replacing the attempt or
closing the owner discards the portal session. The server owns device grants.

## How It Runs

Desktop starts the OpenChamber web server in the same Electron main process. There is no separate sidecar subprocess for the OpenChamber server.

Full installers can embed the product model proxy's public HTTPS origin. Set
`OPENCHAMBER_UNIHUB_PRODUCT_MODEL_PROXY_URL` when packaging locally or as the
release workflow repository variable. Packaged startup passes the embedded
origin to the in-process server. The file contains only the origin and takes
priority over an inherited value. Development and packages without the file
use the server environment. UniHub still controls product-wallet availability.
Remote-client distributions use the selected server's configuration.

Desktop's local OpenCode has private storage under
`<OPENCHAMBER_DATA_DIR>/opencode-private`, with the app data directory defaulting
to `~/.config/openchamber`. Config, database, cache, state and child home stay
inside that root. The entry module establishes the config and database paths
before server modules load. HMR and bundled development use the same boundary.
No system OpenCode keys, configuration or history are copied into it.

The child inherits a limited OS, locale, terminal, SSH-agent and network-proxy
environment. Model credentials and credential-file variables from the host
shell are excluded. Variables explicitly saved in SuperWagie remain available,
while private storage paths override every environment layer. The parent
process keeps its home and XDG paths. Symbolic links and hardlinked config or
database files cannot redirect the private store to another installation.

The bundled engine directory comes from this installation or the staged
development resources. A missing staged development engine fails startup.
Explicit Settings and administrator engine choices remain available, but
automatic SuperWagie account-key configuration requires a live owned bundled
engine and matching private parent and child paths at every operation.

### Why desktop storage has a separate root

A separate executable and listening port still share OpenCode's default global
files. A private root keeps the system installation independent, including
credentials, model defaults and the database checked by the legacy migration
helper. Standalone web and VS Code retain their own runtime configuration;
hosted mobile and Capacitor use the storage of the server they connect to.

The bundled knowledge backend is pinned to a complete repository, ref and
commit. The default ref and commit are both `7ee503205c14b6a410674ff69d5646af0f778b27`.
Preparation rejects dirty or ignored checkout data without deleting it,
and preserves existing staging that differs from the requested build. Packaging
checks the worker's target architecture and the digest and source label in its
manifest; these self-reported values detect accidental mismatch, but do not prove
the binary was built from the named source. Preparation vendors the official
AnyDoc 0.2.4 crate with its fixed crates.io checksum and verifies the complete
path crate before and after Rust and Go builds, including the sole required
re-export, marker, file contents, links and POSIX modes. This prepopulates the
pinned Bash script's marker branch so its unverified download/cache branch is
never used. Unknown patched trees are preserved and rejected; old staging
without this source-policy identity is not reused. The final packaging check
requires the same exact three-field policy even when invoked without preparation;
the fixed older Windows x64 prebuilt is accepted only with its independently
pinned binary digest, complete source label and Windows patch. These manifest
fields describe the required receipt and cannot attest how a binary was built.
Source and policy details
are in [`scripts/vendor/README.md`](scripts/vendor/README.md). Toolchains, other
dependency caches and the binary's reproducibility need separate verification.
The audited
Windows prebuilt is separately pinned by its installer and binary digests.
Preparation also rejects hidden Git index flags and symbolic links along the
source, build and staging paths below the Electron workspace root. These checks
occur before use and do not protect against another local process replacing a
path concurrently; run release preparation in a trusted, non-concurrently
modified workspace. Ignored build caches are refused rather than cleaned.

The memory-index overlay and native build use an independent Git clone without
hard links. Windows patches and AnyDoc build files stay in that build copy, so
the pinned source cache remains clean for later verification. The staged manifest
records both the exact memory overlay and the AnyDoc source policy. Hy resources
and the knowledge worker retain their separate package checks.

Apple Silicon knowledge builds target macOS 13.0 explicitly in Go/CGO and Rust.
Both staging reuse and packaging read the executable's Mach-O header and require
a thin generic ARM64 slice with a deployment target no newer than 13.0, plus
`macosDeploymentTarget: "13.0"` in its manifest. Preserve incompatible staging
outside the resources directory before rebuilding it with `--force`.
On Darwin ARM64, Cargo host build dependencies use `strip=none`: the current
Rust/Apple linker combination otherwise produces a misaligned LINKEDIT string
pool in procedural macros. Target release artifacts retain their normal
stripping and macOS 13 deployment target.

A remote-client distribution carries `resources/desktop-mode.json` with
`{"mode":"remote-client"}`. Its native process keeps the local server disabled
even when inherited shell settings request one. Bundled UI remains available
for connection recovery and the existing instance switcher; saved hosts and
connection credentials continue through native host IPC. Projects, the knowledge
library and memory belong to the selected remote SuperWagie service. Missing
distribution metadata keeps normal desktop startup, while invalid metadata stops
startup instead of enabling a local backend. Development ignores this packaged
policy and retains its explicit server/HMR controls.

The Intel local compatibility distribution keeps the full in-process backend,
local OpenCode, knowledge library, memory runtime, terminals and speech resources.
It uses Electron 43.8.4 with a macOS 12 deployment target. It carries no
`desktop-mode.json` override. The independent remote-client distribution above
has different resources and cannot provide local execution.

`scripts/prepare-intel-opencode.mjs` builds the pinned OpenCode 2.1.4 source as a
Node 24 service bundle. Its fixed launchers use the application's own Electron
runtime in Node mode, remove that mode flag before starting tools, and preserve
Node child-process semantics. OpenCode's HTTP APIs remain the GUI's engine;
the standalone terminal interface and service-management CLI commands are not
part of this compatibility runtime. The upstream web client and TUI/FFF native
assets are omitted; file search uses OpenCode's ripgrep fallback. Its adjacent
manifest declares `runtime.kind: "electron-node24"` and `serverOnly: true`.
The backend keeps that compatible engine with the package instead of replacing
it with an official Bun executable that requires a newer macOS. Explicit user
and administrator engine selections retain their existing priority.

`scripts/prepare-intel-speech.mjs` rebuilds the pinned speech addon from verified
upstream source against Electron 43 headers for macOS 12, keeping its original
libraries and API. It verifies exported functions and real resampler output
before replacing the build input. It runs only in the isolated Intel build.

The knowledge backend's `jieba-dict` directory contains the pinned Chinese
segmentation dictionaries and both upstream licenses. Preparation verifies the
Go module checksums and each resource's hash, then records them in the manifest.
An older verified executable can receive these resources without recompilation.
Packaged startup sets `JIEBA_DICT_DIR` to that adjacent directory; it never needs
the build machine's Go module cache. Native memory fixtures use the same path.

The manual `build-macos-intel-local.yml` workflow builds the complete compatibility
package and checks native deployment targets, frozen source bytes, memory with
the shared knowledge backend, local engine tools, and actual application startup
and crash recovery. Native installed-app CI invokes the startup probe with
`--packaged-only`; its receipt explicitly excludes development HMR. The default
probe still checks HMR, which is validated separately on the selected Electron
runtime and records its host architecture. A failed native HMR cold-start check
is retained as a development limitation rather than reported as a pass.
`verify-intel-local.mjs` also compares extracted installer
bytes with the CI inventory. The manual `validate-macos-intel-local.yml` workflow
runs those checks on unchanged existing DMG and ZIP files. Its first installed-payload
check verifies source, resource manifests and native targets without a build staging
directory; the second installer must match that complete inventory. Source-only
empty `.gitkeep` placeholders are excluded from staging comparisons, as they are
from the package. The native PTY probe runs the packaged addon and JavaScript through
the packaged Electron runtime and executes a shell in an isolated directory. Native Intel CI runs on a newer macOS; macOS 12
hardware acceptance remains a separate check.

| Surface | Compatibility behavior |
| --- | --- |
| Electron desktop | The Intel local package runs the full backend on this Mac. Standard packages retain their normal runtimes. |
| Web | Uses its existing server runtime; the desktop compatibility bundle is not installed. |
| VS Code | Uses its existing engine resolution and extension host. |
| Hosted mobile | Connects to its selected server, including a local Intel desktop server if configured. |
| Capacitor mobile | Connects to its selected server with the existing transport. |

`main.mjs` imports `@openchamber/web/server/index.js` and calls `startWebUiServer()`. The Electron window then loads the UI from the local server in development, or from packaged `resources/web-dist` assets in packaged builds.

Electron loads `entry.mjs`, not `main.mjs`. Electron holds `ready` until the
entry module's import graph has evaluated, and importing the server module
graph blocks the main thread for a few hundred milliseconds, so the entry
stays small: the configuration that must precede `ready`, the single-instance
lock, and the first window. On `ready` it creates the main window on the HTML
splash through `early-startup.mjs`, waits (bounded) until the splash is on
screen, and only then imports `main.mjs`, which adopts that window through
`takeEarlyWindow()` and attaches its listeners. With packaged UI the splash is
served as `openchamber-ui://app/__splash` by the same scheme handler as the
application, so the navigation to the application stays on one origin and
Chromium keeps the splash frame until the application has painted; a splash on
a `data:` URL is another origin and the process swap shows an empty frame. Deep links and second launches
that arrive before `main.mjs` is loaded are buffered by the entry and replayed
once startup has resolved. The frame colour, window state, splash markup and
window options live in `early-startup.mjs` so the early window and any later
main window are built from one definition; both bundles import that module at
runtime rather than inlining it, or the handoff would see two copies.
Window state is saved only while the main window is not minimized. Maximized
and full-screen windows save the windowed position and size alongside their
state, so restoring the window uses its previous dimensions.

Login-shell environment discovery starts as soon as `main.mjs` runs and
proceeds asynchronously, so shell startup files run while the window comes up.
Startup callers share one probe and await its result before reading
shell-provided server flags or importing the backend. The probe tries
interactive login, then login-only on failure, with a five-second timeout per
attempt. The probe finishes after the shell exits and its environment
arrives, even when a job from a startup file keeps stdout open. The app
drains that job's output without making startup or quit wait for it. Output
from startup banners and exit hooks stays out of the environment. Failure
preserves the inherited process environment. Confirmed quit cancels an
in-flight probe and waits for its shell to exit.

Packaged builds turn on Node's on-disk V8 code cache in `entry.mjs`, under
`<userData>/v8-compile-cache`, so later launches compile `main.mjs` and the
server's module graph from cached bytecode (`compile-cache.mjs`). The entry's
own static imports compile before it runs and stay outside the cache.
Development and AppImage launches skip it (an AppImage mounts at a new path
every launch, and entries are keyed by path). `NODE_COMPILE_CACHE` is kept out
of the environment, so OpenCode, terminals and git hooks never write into the
app profile. Five seconds after startup main flushes the cache and removes the
subdirectories of other Node versions left by an Electron upgrade. Removal is
confined to `<userData>/v8-compile-cache`, a root computed from userData and
never from the directory Node reports; when Node's active directory is not a
direct child of that root, nothing is removed.

On a plain local launch with packaged UI (no `OPENCHAMBER_SERVER_URL`, no
remote or SSH default instance, local server not skipped) main navigates the
splash to the application as soon as the login-shell probe has resolved,
before the local server is imported, and the renderer parses, fetches and
compiles the application while the server starts. The runtime values the
application needs before any request (local origin, API base, client token)
do not exist yet, so that document ends with a parser-blocking
`<script src="/__runtime-config.js">`. Main answers it once
`activateMainWindow` has the resolved runtime (`packaged-runtime-config.mjs`).
The script reads the values synchronously through the preload bridge. Main
checks the actual IPC sender frame: only a top frame on
`openchamber-ui://app` receives them. Child, foreign-origin, missing and
disposed frames receive `null`. Served HTML and JavaScript contain no runtime
origins or client token, even when another frame requests them. Once startup
has resolved, the same static bridge reader runs at the start of `<head>`.
Existing per-window preload values keep their priority. Module scripts run
only after parsing ends, so no application code runs before the values are
set. Remote, SSH,
environment-target, HMR and background launches keep the previous order:
resolve, then navigate, with the splash reporting the connection attempt.

### Why runtime values use the preload bridge

The packaged protocol serves frames in the app session without reliable
frame identity in the request. Keeping values in main and authorizing
`event.senderFrame` confines credentials to the app's top frame. A nonce on a
script URL cannot protect resolved HTML that already contains those values.

`bun run profile:startup` measures a packaged build's launch in an isolated
profile; see `scripts/perf/DOCUMENTATION.md`.

Quit, relaunch, and update installation await the in-process server's `stop()`
before exiting Electron. This lets the backend release its terminals, managed
OpenCode process, and guest services. `server-shutdown.mjs` bounds the server
wait to 35 seconds, allowing the terminal runtime's 20-second grace plus the
remaining backend cleanup. It uses the detached OpenCode killer only if normal
shutdown fails or times out. An external OpenCode server remains externally
owned. Closing to the tray does not stop the backend.

Update installation bounds the full background-service shutdown, including SSH,
to 40 seconds. This outer deadline leaves the backend's 35-second wait intact;
its timer is cleared when shutdown finishes.

The ordinary platform installer handoff awaits the bounded renderer-storage
flush after background shutdown and before setting quit/install flags. This
preserves browser-panel session cookies even when the installer's quit bypasses
normal quit preparation. An updater error during the flush cancels the handoff
and retains the existing failure rollback.
While installation is pending, ordinary quit requests leave quit state and
development tunnels intact. The installer's own quit remains allowed once
`installingUpdate` is set, including before the pending flag clears.

See [process ownership and the #3589 investigation](./process-lifecycle.md)
for the launch paths, controlled reproductions, and Windows validation limits.

Additional windows keep their own per-window runtime bootstrap instead of being overwritten by the main window. Child pages (extension iframes, the browser panel) never receive this runtime state.

The packaged UI protocol rejects relative `/api`, `/auth`, and `/health` requests with JSON `503`; runtime calls must use the per-window HTTP base and never fall back to the app shell.

Extension frames load from `/api/guest-files/<grant>/…`, or `/api/guests/<id>/…` on a server without grants; the desktop navigation guard treats both prefixes as the extension's own pages.

The HTML file preview runs in a sandboxed iframe without `allow-same-origin`, so it has an opaque origin like an extension frame. The desktop navigation guard lets the main app frame load `/api/fs/preview/<grant>/…` into an empty direct child, or reload a preview child with a new grant after the file is saved, and lets the preview follow its own links between pages of the same grant. A preview cannot reach another grant or any other route, and loaded extension frames and their children cannot navigate to a preview.

For a saved host, the guard treats both its `url` and its `apiUrl` as the app's own origin. When a relay host's LAN address changes, the candidate refresh in `packages/ui/src/lib/desktopRelayRestore.ts` rewrites only `apiUrl`, and the window then loads extension pages from that address.

PDF iframes also start with an opaque origin under the packaged UI protocol. The guard lets the main app frame load the HTTP `/api/fs/raw` route into an empty direct child, including under a host path prefix. This does not let loaded extensions, HTML previews, or nested frames navigate to raw files. Isolated-space raw routes are not part of this exception.

The preload bridge exposes desktop-only APIs to the web UI through `window.__OPENCHAMBER_DESKTOP__`. Privileged commands are checked in `main.mjs`, not only in the UI.

Confirmed chat application links use the local-page-gated `desktop_open_external_url`
command and the OS protocol handler. `external-url-policy.mjs` validates schemes
again in main, with the same exclusions as the shared UI classifier. Native
opening failures do not fall back to a browser window for application links.

Native menu actions reach the renderer as one DOM event per click. Main must not also send them over IPC: preload turns every IPC emit into a call to its bridge listeners and a DOM event, so the action would run again. Update-check notifications go over IPC only, for the same reason.

Native Copy link uses `context-menu-clipboard.mjs` to write URL text and bookmark
metadata together through Electron's `ClipboardItem` API. Electron 43 compatibility
builds use its object-shaped clipboard write. Main reads the optional constructor
from Electron's default export so that those builds can load the module.
`electron-context-menu` 4.1.2 still uses the old object-shaped clipboard write.
Inside its `prepend` hook,
`defaultActions.copyLink()` returns the existing item, so replacing that item's
handler preserves menu order, visibility and live translations. Copy failures are
logged without clipboard data.

`scripts/smoke-context-menu.mjs`, run with Electron on an isolated display and
clipboard, checks the real dependency's menu identity, translations, native
clipboard writes and Paste and Match Style (a formatted clipboard pasted as plain
text into a textarea and a contenteditable element). On Linux, run it inside a disposable container with its own Xvfb
display; it writes synthetic data to that display's clipboard and selection.
The fixture clicks the built menu item programmatically. A live right-click,
menu selection and paste in the app still need a separate interaction check.

From the repository root inside that disposable container:

```bash
xvfb-run -a packages/electron/node_modules/.bin/electron --no-sandbox packages/electron/scripts/smoke-context-menu.mjs
```

The local diagnostics IPC combines the desktop log with the SSH manager's in-memory history. `main.mjs` classifies SSH messages in the native process before returning them; host names, stderr and other raw SSH output never cross to the renderer. Remote SSH files are not read.

A window whose renderer crashes is reloaded (`renderer-recovery.mjs`). A crash
counts as one in a row when it comes within two minutes of the previous one.
The first two in a row reload as they are. The third reloads once in a safe
start: preload asks main over sync IPC before any page script runs and exposes
`window.__OPENCHAMBER_SAFE_START__`. The shared UI then forgets expanded
folders, open files and open panels before the first render, saves that, and
says so in a toast. A fourth crash in a row leaves the window alone; View >
Reload is still there. A quiet spell of two minutes starts the count again.

### Why a safe start and not a fixed reload budget

Issue 4907: a restored expanded folder with 28,000 files crashed the window
about 25 seconds after every load. The earlier budget of three reloads per
minute never ran out at that pace, and every reload restored the same folder,
so the window crashed for hours. Counting crashes in a row stops any such
loop, and dropping the saved layout removes the trigger seen so far. Settings
and the open chat stay; a crash they cause still stops at the fourth crash.

The compatibility gate can reuse the embedded managed OpenCode CLI preflight
through `desktop_managed_opencode_compatible`. Main matches the requested
API origin to the local backend and reads the lifecycle-owned preflight promise.
A pending check is shared; successful checks allow UI initialization before
server health becomes ready. Restart invalidates the result. This avoids a second
CLI version process during startup.
External OpenCode, remote instances, HMR backends without an embedded handle,
and unavailable IPC retain the HTTP compatibility check. The renderer discards
IPC results if its endpoint changes while the read is pending.

## Main Files

| File | Purpose |
|------|---------|
| `entry.mjs` | What Electron loads: pre-`ready` configuration, single-instance lock, the first window, then a dynamic import of `main.mjs` |
| `compile-cache.mjs` | Node's V8 code cache for the packaged main process: enabling it under userData, keeping it out of child environments, flushing and pruning after startup |
| `packaged-runtime-config.mjs` | Static runtime bridge reader, sender-frame authorization, and the blocking script and gate used while the first navigation runs ahead of the local server |
| `early-startup.mjs` | Settings and window-state reading, splash markup, main-window options, the early window handoff and buffered app events; shared by both bundles. Its window icon in an unpackaged Windows run is `dev-icon.ico`, the Windows icon behind construction tape (source `resources/icons/dev-icon-win.svg`), so the taskbar tells a dev copy apart; Linux keeps the usual icon, because GNOME takes the dock icon from the installed app's `.desktop` entry |
| `main.mjs` | Electron main process, app lifecycle, windows, menus, deep links, native IPC handlers, updates, local server startup |
| `electron-host-probe.mjs` | Chromium direct-host probes, identity checks, attempt deadlines, and response cleanup |
| `host-probe-policy.mjs` | Selector fast attempt and unreachable-only retry policy |
| `startup-url-selection.mjs` | Pure bundled/HMR startup probe and loopback connection-limit policy |
| `app-cache.mjs` | Help > Clear Cache: drops the HTTP cache only, keeps site storage (device settings, pinned sessions, login cookies), reloads windows |
| `pairing-deep-link.mjs` | Validates an `openchamber://connect` pairing link for the confirmation prompt. After the user confirms, the main window's renderer redeems it (`desktop_take_pending_host_actions`) with the same code as Import Link, so relay-only links pair over the E2EE tunnel. `openchamber://host/<id>` for a host with a relay leg goes through the same queue |
| `remote-page-policy.mjs` | What remote-safe IPC accepts from and returns to another server's page: splash colour parsing, host list without credentials |
| `shell-environment.mjs` | Asynchronous login-shell environment discovery and shared one-shot probe |
| `windows-app-discovery.mjs` | Windows "Open in": which apps are installed, their icons, and launch candidates. Every `where.exe` and PowerShell lookup is awaited, because a synchronous spawn per candidate froze the window for the whole scan |
| `preload.mjs` | Safe bridge from the rendered UI to Electron IPC |
| `ssh-manager.mjs` | SSH host import, connection lifecycle, tunnel/port forwarding helpers |
| `startup-ssh.mjs` | Opening the default SSH instance's tunnel during startup, bounded, with teardown so a failed attempt boots Local (`sshStartupFallbackHostId` in the boot outcome) |
| `dev-dock-identity.mjs` | Unpackaged macOS runs only: the dev icon, the app icon behind construction tape, in the Dock and the issue or PR number from the checked-out branch on its badge, so copies from several worktrees can be told apart. On a numbered branch the number keeps the badge over the unread-chats count; without a number the count works as in the packaged app |
| `dev-window-tape.mjs` | Unpackaged runs only, every platform: a 5px strip of the same construction tape along the top edge of the main and mini chat windows, so a dev window can be told apart on screen. It ignores the pointer, so clicks and window dragging pass through |
| `scripts/electron-dev.mjs` | Desktop dev launcher with Vite HMR support |
| `scripts/ensure-electron.mjs` | Verifies the installed Electron binary is complete and repairs it via the postinstall under Bun |
| `scripts/build-web-assets.mjs` | Builds `packages/web` and stages UI assets into `resources/web-dist` |
| `scripts/prepare-opencode-cli.mjs` | Downloads and stages the pinned OpenCode CLI into `resources/opencode-cli` |
| `scripts/windows-executable.mjs` | Reads the CPU architecture of a Windows executable from its PE header |
| `scripts/opencode-cli-version.mjs` | Reads the pinned OpenCode CLI version and parses `opencode --version` output |
| `scripts/bundle-main.mjs` | Bundles Electron main code into `dist-bundle/{entry,main,early-startup}.mjs` for packaging |
| `scripts/rebuild-native.mjs` | Rebuilds native modules against the Electron runtime |
| `scripts/package.mjs` | Runs `electron-builder`, verifies complete macOS signatures, and supports unsigned Windows builds when signing env is missing |
| `resources/` | Packaged web assets, SuperWagie artwork, macOS entitlements, and the NSIS include for the Windows installer. Native icon generation is owned by this package; see Packaging |

## Development

### Direct-host probe invariants

After app readiness, direct-host probes use Chromium `net.fetch`, not Node fetch.
Each attempt shares one deadline across optional `/health` identity verification,
`/api/version`, and `/auth/session`, including JSON body reads. The fast attempt
has a 2-second budget. The selector retries once with a 10-second budget only
after Unreachable. Reported latency is the final attempt's application-probe
duration, excluding an earlier failed attempt. It is not raw network ping.

Probes never follow redirects. A redirected identity check returns Wrong Service
before any bearer-bearing request. An explicit server ID mismatch also stops the
probe. Electron 43 reports a manual redirect as a rejected fetch rather than a
3xx response; the identity gate handles both forms. Identity requests carry
neither the client token nor custom headers;
version and session requests use sanitized custom headers and the client bearer
token. Older servers without identity metadata remain supported. HTTP 401 and
403 mean authentication is required, not that the instance is offline.

`/api/version` must advertise `api.runtime-url.v1` and report an
`openchamberVersion` of 2 or later, or the host is Incompatible and the app asks
to update OpenChamber on the server. A server before 2.0 runs OpenCode 1.x with
the same API version and capabilities, so its own version is the only thing that
tells it apart. A version that does not parse does not block.

The Incompatible recovery screen can ask the host to update itself
(`desktop_host_update_server`, local pages only, `remote-host-update.mjs`). The
command takes only a saved host id and reads the address, client token, and
request headers from the hosts file, so a page cannot aim the token at another
address. It posts to the host's `/api/openchamber/update-install`, the route
every server since 1.9 serves to its own web UI, and reports `started`, `auth`,
or `failed` with the host's reason. The renderer then probes the host until it
answers compatible and restarts the app to boot against it again.

Every exit aborts the attempt's requests and cancels unused response bodies before
clearing the deadline timer. This includes early HTTP classifications and a
successful session response whose body is not needed. TLS verification remains
enabled. These rules do not change relay probing or the preload/IPC contract.

From the repo root:

```bash
bun install
bun run electron:dev
```

`bun run electron:dev` builds the bundled web assets and launches Electron against `packages/electron/entry.mjs`. It does not start DevHMR. Start DevHMR from the Work Status panel when needed. For explicit desktop HMR development, set `OPENCHAMBER_ELECTRON_AUTO_START_HMR=1`; the launcher then starts Vite and the API and waits for both `/health` endpoints on its selected loopback ports before starting Electron. On Windows, the HMR launcher resolves npm's `bun.cmd` shim to the underlying `bun.exe` before spawning Bun child processes.

The explicit HMR launcher gives the API and Vite 120 seconds together to become
healthy. Each health request has a 1-second limit. An unhealthy response keeps
Electron closed until the next probe or the deadline. A timeout reports both
selected URLs and exits with status 1. A dev-server exit or spawn failure stops
the launch immediately. Ctrl+C and termination signals cancel pending health
requests and stop the launcher's owned process trees. Electron exit also stops
the owned development servers. A successful default or bundled override launch
continues to build web assets before starting Electron.

### Why the HMR launcher waits for both servers

The API watcher builds extensions before its HTTP listener is ready, and Vite
can start independently. Launching Electron concurrently lets its normal
5-second API probe expire and start another backend. The launcher owns these
cold development processes, so it waits for their health before handing the
ports to Electron. The 120-second deadline allows cold extension builds and engine startup while
keeping readiness failures bounded. Packaged startup and separately launched Electron retain
their existing fallback behavior.

The Electron workspace package trusts Electron's install script so `bun install` downloads the platform runtime in fresh checkouts and worktrees.

Electron's postinstall (`node install.js`) is run by `bun install` with the system Node. Older Electron releases bundled `extract-zip@2.0.1`, which under Node 24 silently unpacked only the first entry of the Electron zip, leaving `dist/` without the binary and `path.txt` missing. Electron 43+ ships its own fixed extractor (`@electron-internal/extract-zip`), but to keep interrupted or wrong-architecture installs from blocking desktop work:

- The root `postinstall` runs `ensure-electron.mjs --best-effort`, which detects an incomplete Electron install (missing binary, stale `dist/version`/`path.txt`, or a binary of the wrong architecture) and repairs it by re-running the postinstall under Bun (which extracts correctly), falling back to Node.
- `electron-dev.mjs` runs the same check (fail-fast, not best-effort) before launching, so `bun run electron:dev` self-heals even when an install was interrupted. On Windows, the repair resolves npm's `bun.cmd` shim to the underlying `bun.exe` before spawning it from Node.
- The check can be run on demand with `bun run --cwd packages/electron ensure:electron`; set `ELECTRON_SKIP_BINARY_DOWNLOAD=1` to skip repair (e.g. CI without a network).
- Unit tests in `scripts/ensure-electron.test.mjs` (run via `bun run --cwd packages/electron test:architecture`) cover healthy/missing/stale installs, wrong-architecture binaries, repair fallback, and `--best-effort`.

Useful variants:

```bash
bun run electron:dev:bundled
bun run --cwd packages/electron ensure:electron
bun run type-check:electron
bun run lint:electron
```

`electron:dev:bundled` explicitly selects bundled web assets, even when `OPENCHAMBER_ELECTRON_AUTO_START_HMR=1` is inherited from the environment.

The web build also bundles the private model resolver into
`server/generated/model-resolver.mjs`. Packaging unpacks that single file so
bundled skills can read the active server's model bindings with the desktop
runtime. The managed OpenCode environment contains the resolver path and data
directory, without model credentials. Resolver output is private child-process
input and must never be logged or returned to the renderer. Externally managed
OpenCode processes do not receive this environment automatically.

Both dev variants run the staged OpenCode CLI from `resources/opencode-cli` (the one `prepare:opencode-cli` stages and packaged builds ship). `electron-dev.mjs` pins that directory for the backend as `OPENCHAMBER_BUNDLED_OPENCODE_CLI_DIR`; a missing staged binary stops startup with a preparation instruction.

## Packaging

The Windows application, shortcuts and NSIS installer share
`resources/icons/icon.ico`. Regenerate it from the rounded, transparent
`resources/icons/icon.png` with `bun run --cwd packages/electron generate:windows-icon`.
Every ICO size retains the source alpha channel, including its corners.

Built-in SDK extensions are built by the web build into `@openchamber/web/server/built-in-extensions`. Electron Builder unpacks that directory from ASAR, and `main.mjs` supplies its physical path to the backend. This keeps both iframe assets and future Node service entries usable. Sources and the registry live in `packages/extensions`; user data remains in the instance data directory.

From the repo root:

```bash
bun run electron:build
```

That runs, in order:

1. `prepare:presentation` to stage the pinned presentation runtimes.
2. `prepare:superweb` to stage SuperWeb and its locked production dependencies.
3. `build:web-assets` to build the web UI and copy it into `packages/electron/resources/web-dist`.
4. `prepare:opencode-cli` to download/cache the pinned OpenCode CLI and copy it into `packages/electron/resources/opencode-cli`.
5. `prepare:ripgrep` to download/cache the target architecture's ripgrep and copy it into `packages/electron/resources/ripgrep`.
6. `prepare:embedded-knowledge` to build/cache the pinned knowledge backend and stage its executable and manifest.
7. `prepare:hy-memory` to stage portable Python, locked dependencies and the pinned Hy worker under `packages/electron/resources/hy-memory`.
8. `bundle:main` to create `packages/electron/dist-bundle/{entry,main,early-startup}.mjs`.
9. `rebuild:native` to rebuild native modules for Electron.
10. `prepare:macos-speech` to rebuild the ARM64 speech addon for macOS 13; other platforms and target architectures skip it.
11. `package.mjs` to run `electron-builder`; its `afterPack` hook verifies the Hy resource receipt, stages the compiled macOS icon asset catalog, and sets the main executable UUID. On macOS, the wrapper also requires a valid complete bundle signature before returning success.

Build output goes to `packages/electron/dist`.

### Apple Silicon compatibility and local signing

Regular ARM64 packages declare macOS 13.0 as their minimum system version.
`prepare:macos-speech` builds the pinned speech addon with generic ARM64 CPU
instructions and an explicit macOS 13 target, against unchanged pinned speech
libraries. Before replacing the build input, it checks native deployment
metadata, all 104 exports and real resampler output in the selected Electron
runtime. A repeat run reuses the addon only when its bytes, libraries, build
inputs, compiler options and successful runtime receipt all match. Keep
`dist/arm64-speech.json` with the rebuilt dependency; unknown modified addons
are refused. The separate Intel preparation retains its macOS 12 profile.

For local packaging without a Developer ID certificate, run
`bun run --cwd packages/electron package --mac --arm64 --adhoc`. The explicit
flag asks Electron Builder to sign the launcher, frameworks, helpers and outer
bundle ad hoc. The top-level `Contents/Resources` payload retains its verified
bytes and is covered by the outer resource seal. This mode forces
`--publish=never`; review and distribution are separate steps. Normal certificate
selection remains available when `--adhoc` is absent.

The `package.mjs` wrapper runs `codesign --verify --deep --strict` after artifact
creation and rejects missing or broken bundle signatures, including builds
where signing was skipped. Direct `electron-builder` calls bypass this wrapper
check. Ad-hoc signing verifies integrity but supplies neither Developer ID
identity nor Apple notarization. A downloaded copy can still require an explicit
Gatekeeper exception. Native checks on a newer Mac do not establish M1 or
macOS 13 hardware acceptance.

Intel macOS compatibility builds require manual downloads. The regular macOS
update feed carries ARM64 packages, so an Intel check returns no update before
requesting it. This prevents an Intel app from offering an incompatible package
when the next regular release becomes available.

Electron 44 disables native page zoom with `setZoomMode`. The Electron 43
compatibility runtime uses its visual zoom limits and resets native zoom events
to zero. Interface scaling remains owned by the app on both runtimes.

The manual `build-macos-intel-compat.yml` workflow builds a frozen Intel candidate
on an x64 runner. The compatibility branch pins Electron 43.8.4 and sets macOS 12
as the deployment target. This distribution is a remote client: a separate
SuperWagie service hosts OpenCode and owns project, knowledge and memory data.
The client omits local service resources and native modules.
`scripts/verify-intel-compat.mjs` checks all
packaged Mach-O files and compares the payload with staged files or a CI receipt.
`scripts/smoke-intel-compat.mjs` uses isolated profiles for startup, recovery settings,
saved remote connections, forced restart and update-check IPC, then stops all owned
descendants. Its controlled HTTP fixture verifies the connection flow and login
form; it does not establish real account login or model execution.
Deployment metadata and tests on a newer Intel OS do not establish macOS 12
hardware acceptance. Compatibility installers are published separately from the
regular update feed.

### Hy memory resources

Packaged Desktop starts the local Hy worker with the interpreter under
`Resources/hy-memory/runtime` and its script under `Resources/hy-memory/python`.
Both paths are private environment values supplied before the in-process web
server starts. Development uses these resources when their manifest is staged;
otherwise the web worker's development runtime selection applies. The worker
and pinned core live outside ASAR so Python can read them. Other clients use
their active backend; this packaging adds no client-side Python requirement.

`scripts/hy-memory-runtime.lock.json` pins the
[Astral CPython standalone release](https://github.com/astral-sh/python-build-standalone/releases/tag/20261026)
and every dependency archive by URL and SHA-256. Native wheels are pinned per
target. Pure Python dependencies share one lock. The lock covers macOS ARM64
and x64, Linux ARM64 and x64, and Windows ARM64 and x64. The existing desktop
target guards still apply. The default release matrix is macOS ARM64 and
Windows x64; additional pins do not cause optional builds or publication.

Staging verifies archives before extraction and checks direct requirements
against the lock. It extracts wheels with bundled Python on native builds.
The pure Python jieba and langdetect source packages are copied without running
build hooks. Worker tests and bytecode caches are excluded from the source
payload. Pip and its launcher executables are removed after extraction.
Source licenses, dependency licenses and the Python distribution's
notices remain in the resources. Staging replaces the previous directory only
after extraction and validation succeed. A failed preparation preserves it.

On a native host, preparation imports the required libraries and runs the
worker capabilities handshake with an empty `PATH`, disabled user packages
and no provider credentials. The receipt records whether this ran, the exact
runtime and archive identities, source digest, and every staged file hash or
relative symlink. `afterPack` rejects missing or modified resources and a
receipt for another package target. Its check runs before code signing; the
receipt does not certify signing or installed-app acceptance.

For resource inspection on a different host, run
`node packages/electron/scripts/prepare-hy-memory.mjs --target=win32-x64 --output=packages/electron/.cache/hy-memory/windows-x64`.
Cross-target staging verifies integrity and leaves `runtimeVerified` false.
The native Windows build must complete its own handshake. Run focused checks
with `node --test packages/electron/scripts/prepare-hy-memory.test.mjs`.

The embedded knowledge preparation applies the local memory-index overlay
before its Go build. Its manifest records the overlay digest. A missing or
changed digest, or changed executable bytes, invalidates the staged backend
cache so a binary without the memory routes cannot be reused.

SuperWagie releases are packaged locally for macOS arm64 and uploaded to the
fork's GitHub Releases as DMG and ZIP files. The inherited npm and VS Code
publication workflows are limited to `openchamber/openchamber`; they do not
publish the upstream package names from this fork. Local packaging uses
`--publish=never`, and release uploads follow artifact verification.

Web asset staging uses the desktop's bounded Windows rename retry for transient
`EPERM`, `EACCES`, and `EBUSY` locks. Other errors stop immediately; an exhausted
retry leaves the staged directory available for diagnosis.

SuperWeb staging installs its locked production dependencies with npm when its
`node_modules` directory is absent. On Windows it resolves `npm-cli.js` from
the invoking npm, PATH, or the Node installation and runs it with Node. This
avoids executing a `.cmd` shim through a shell and preserves paths containing
spaces. An installation failure stops before replacing the staged resource.

The embedded knowledge backend builds AnyDoc with Git Bash on Windows. The
staging script resolves Bash beside Git for Windows so a WSL launcher earlier
on PATH cannot select a Linux toolchain. Windows x64 knowledge builds select
Rust's `x86_64-pc-windows-gnu` target and require GNU GCC/G++ for cgo, Go 1.26
or newer, and SQLite headers. Electron native modules still require Visual
Studio C++ tools. A pinned, identity-checked patch aligns AnyDoc's GNU archive
and static C++ runtime linkage without disabling panic recovery; the staging
manifest records its target and hash. See [Windows validation](./WINDOWS-VALIDATION.md)
for prerequisites, parser tests, and the remaining runtime acceptance gates.

The Windows acceptance record covers local x64 build stages and packaging,
with failed runs and packaging retries recorded separately. The Windows jobs in
`windows-build.yml`, `release.yml` and `release-desktop-smoke.yml` stage SuperWeb
and build the exact pinned worker with AnyDoc and the current memory-index
overlay. All 3 workflows provision the same pinned Go, Rust, GNU toolchain and
SQLite headers. The legacy Windows restore script remains available only for
its exact historical source label and binary digest. Current workflows use the
source build. Signed distribution and a clean Windows VM remain separate
validation results. Local build scripts do not install or select
GCC, SQLite headers or Visual Studio components. Configure `CC`, `CXX`, GCC's
`bin` on `PATH` and `CGO_CFLAGS` in the build shell as documented in
[Windows validation](./WINDOWS-VALIDATION.md). That record also describes the
temporary `ForceImportAfterCppProps` override used only because this machine
lacked matching Visual Studio Spectre libraries.

The fork's current [Windows build workflow](../../.github/workflows/windows-build.yml)
builds Windows x64 only, stages SuperWeb and builds the pinned Windows
x64 knowledge backend with the current memory overlay before packaging.
Go, Rust and the GNU toolchain are pinned. The workflow prepares portable Hy
resources natively and runs both memory smoke fixtures before packaging.
It verifies packaged resource hashes,
diagnostic scripts and native binary architectures, then emits one resource
receipt. These packaging checks leave clean NSIS installation, signing and
native self-update as separate acceptance results.

### Windows architecture support

Windows desktop packages and update manifests support x64 only. The shared
target resolver rejects Windows ARM64 before staging, rebuilding or packaging.
The Windows release and smoke jobs use the same x64 target. Builds containing
the current updater guard reject ARM64 check, download and install requests.
macOS and Linux retain their ARM64 targets.

Windows ARM64 packages are no longer produced because their local speech
native addon did not match the app architecture. Local STT and TTS retain the
existing speech dependency in the x64 distribution.

### Windows update channel

Manual Windows installation uses an assisted wizard with an installation
directory picker. Because `productName` is non-ASCII (`犇马`), electron-builder
would otherwise derive the default installation directory from `package.json`'s
sanitized name (`@openchamberelectron`). `resources/installer.nsh` overrides
`APP_FILENAME` to `SuperWagie` so fresh installs default to
`%LOCALAPPDATA%\Programs\SuperWagie` (or `Program Files\SuperWagie` for
per-machine installs) without changing `appId`/`APP_GUID`, `PRODUCT_FILENAME`,
or workspace package naming. On upgrade from a legacy `...\@openchamberelectron`
directory, `installer.nsh` migrates the trailing folder segment to `SuperWagie`
(respecting explicit `/D=` overrides and custom parent paths) so existing
installations do not remain under `@openchamberelectron` or nest as
`...\@openchamberelectron\SuperWagie`. The normal wizard defaults to
current-user installation and keeps an existing installation's scope without an
additional mode-selection page. The installer handles `--updated` by entering
silent mode, including updates started by older clients. Updates reuse custom
installation directories and retain the updater's automatic relaunch. The app
identity and user-data directory stay independent of the selected program
directory.

Windows x64 production clients use `latest-x64.yml`; older clients that still
request the generic `latest.yml` receive the same current x64 installer. The
provider configuration carries `channel: 'latest-x64'` for current x64 builds,
while publishing both manifests keeps the migration backward-compatible.
Setting the provider configuration avoids the updater channel setter, which
enables downgrades as a side effect. Native Windows ARM64 distributions remain
unsupported.

This source change does not modify already published releases or installed
clients. The migration takes effect only when a future release publishes the
new client and both feeds together. Loopback provider/version tests cover feed
selection; an installed Windows NSIS update remains a separate acceptance.

Windows native rebuilding temporarily changes node-pty's node-addon-api GYP
lookup to the direct argv form. GYP otherwise uses CMD and can mistake an
AutoRun banner for part of the dependency path. The original binding file is
restored byte-for-byte after either build success or failure; no registry
setting is changed. Unexpected dependency syntax fails before editing it.

Electron Builder copies the `@openchamber/web` workspace package whole, ignoring its `files` field, so `build.files` in `package.json` excludes what the packaged runtime never loads: the web package's `dist` (packaged builds serve `Resources/web-dist` through `OPENCHAMBER_DIST_DIR`), its `src`, configs, tests and stray tarballs; TypeScript sources, source maps and Markdown other than licenses from every dependency; `bun-pty`, which only the Bun runtime imports; luxon builds other than `build/node` (CommonJS, for cron-parser) and `build/es6` (ESM, for the server); and `node-pty` prebuilds other than `${platform}-${arch}` (the Electron-rebuilt `build/Release` binary loads first; `${platform}` is the build host, which matches the target because `rebuild:native` already builds for the host OS). Keep these exclusions in the top-level `files`: Electron Builder treats a platform-level `files` list as its own file set, and one holding only exclusions copies the whole package directory into the archive. The `afterPack` hook then reads the `app.asar` header (`scripts/packaged-app-contents.cjs`) and fails the build when anything outside `node_modules` other than the bundled main files, `preload.mjs` and `package.json` is packed, when the web `dist` is packed, or when the bundled main files, the web server entry and manifest, or the unpacked git helpers are missing.

Built-in skill Markdown under `@openchamber/web/server/builtin-skills` is runtime
content. Its `SKILL.md`, referenced instructions and notices must survive the
dependency Markdown exclusion. A separate file set maps Markdown from the
source payload into its archive directory, excluding nested `node_modules`.
That file set also retains the pinned SuperVideo engine payload, including its
dependency lock and TSX render inputs, which dependency filters otherwise remove.
Its source and destination stay explicit: Electron Builder merges a same-root
file set into the dependency exclusions and can discard its Markdown again.
Other dependency Markdown remains excluded.
`afterPack` checks every source Markdown file in that payload against the archive,
excluding nested `node_modules`, and rejects a package with missing instructions
or references. It also checks the SuperVideo engine manifest and every file that
manifest lists before the runtime attempts its integrity-checked installation.

macOS builds produce `dmg` and `zip` artifacts. Windows builds produce an NSIS installer. Linux builds produce an AppImage, a `.deb` and an `.rpm` for the native x64 or arm64 host; the `.rpm` needs `rpmbuild` on the build host.

## Platform Notes

macOS packaging needs Xcode/build tools for notarized builds and icon asset compilation.

Windows x64 packaging needs NSIS support through `electron-builder`. If no Windows signing env is set, `package.mjs` disables code signing and builds an unsigned installer. `build.nsis.include` adds `resources/installer.nsh`, which declares the installer and uninstaller DPI-aware (#5010), overrides the Windows installation directory name from `@openchamberelectron` to `SuperWagie`, and migrates legacy `...\@openchamberelectron` installs on upgrade. New Windows clients use `latest-x64.yml`; `latest.yml` stays on the retired legacy baseline. Windows ARM64 packages and update manifests are not produced.

Linux packages must be built natively. Set `OPENCHAMBER_TARGET_ARCH=x64` or `OPENCHAMBER_TARGET_ARCH=arm64` when packaging; the build rejects a target that does not match the Linux host. The same target selects the bundled OpenCode CLI, native Electron rebuild, and Electron Builder architecture. Linux identity is stable across architectures: executable `openchamber`, desktop file `openchamber.desktop`, icon `openchamber`, and `StartupWMClass=openchamber`.

The Linux icon is the 512×512 `resources/icons/app-icon.png`, which the AppImage carries at `usr/share/icons/hicolor/512x512/apps/openchamber.png`. Keep it a PNG of at most 512×512: electron-builder's default AppImage path puts an SVG at `hicolor/scalable/` without the `apps/` directory, and the hicolor theme declares no size above 512, so in both cases launchers cannot resolve `Icon=openchamber` (#4766, #2934).

GNOME 46+ shows a window's icon only through a `.desktop` file that matches its app id (`openchamber`); a window without one gets the generic executable icon on Wayland and XWayland alike. So a packaged AppImage started directly, with no integration tool, writes its own launcher entry at startup (`linux-desktop-entry.mjs`): `$XDG_DATA_HOME/applications/openchamber.desktop`, marked `X-OpenChamber-Managed=true`, with the image's 512×512 icon copied to `$XDG_DATA_HOME/icons/hicolor/512x512/apps/openchamber.png`. Each start rewrites `Exec` and `TryExec` if the AppImage moved; `TryExec` hides the entry once the file is deleted. The app never touches an entry without that marker, and it withdraws its own once another integration exists: a launch with `DESKTOPINTEGRATION` set (Gear Lever), or another entry in `$XDG_DATA_HOME/applications`, where those tools write theirs, that is named `openchamber.desktop`, claims `StartupWMClass=openchamber`, or starts this AppImage. An entry the user hid with a menu editor (`NoDisplay=true` or `Hidden=true`) is left as it is. GNOME re-matches open windows when the entry appears, so the first launch gets its icon a few seconds after start. The `.deb` and `.rpm` install their own `openchamber.desktop` under `/usr/share/applications`, which a user entry of the same name would hide. So while a system data directory holds `openchamber.desktop`, a packaged start that is not an AppImage removes the marked user entry and an AppImage start writes none. An extracted AppImage, which also runs without `APPIMAGE`, leaves the entry alone when no package is installed.

The `.deb` and `.rpm` install to `/opt/OpenChamber` and use their own `resources/linux/after-install.tpl` and `after-remove.tpl`: electron-builder's scripts minus the `/usr/bin/openchamber` link, because `openchamber` on `PATH` is the CLI of `@openchamber/web` and the link would replace it. The menu entry starts `/opt/OpenChamber/openchamber`. The package `Maintainer` and `Homepage` come from `linux.maintainer` and `homepage` in `package.json`; `fpm` refuses to build a `.deb` without them.

After packaging, run `bun run --cwd packages/electron verify:linux-appimage`. The verifier extracts the final AppImage and checks its ELF architecture, desktop identity, theme icon and `.DirIcon`, Electron executable, pinned OpenCode CLI version and architecture, and all packaged native `.node` modules.

Running a packaged Linux AppImage requires FUSE (`libfuse.so.2`, typically `libfuse2` / `libfuse2t64` on Debian/Ubuntu). Without FUSE, start with `APPIMAGE_EXTRACT_AND_RUN=1`. Keep the AppImage on a writable path so in-app updates can replace it.

Desktop clears AppImage `ARGV0` from `process.env` before probing the login shell and starting the in-process server. Leaving it set makes zsh rewrite argv[0] for integrated-terminal and managed-OpenCode child commands to the AppImage path.

The variables Desktop sets for the in-process server (`OPENCHAMBER_RUNTIME`, `OPENCHAMBER_HOST`, the UI password, and the rest in `main.mjs`) go through `assignInjectedEnv` (`packages/web/server/lib/injected-env.js`), which records their names in `OPENCHAMBER_INJECTED_ENV`. The integrated terminal and agent shells inherit the record, so `openchamber startup enable` run from them keeps Desktop's configuration out of the startup service (#4604). Add a new variable the same way; a bare `process.env.X = ...` would leak into the service again.

The AppImage launcher also prepends its own directories to `PATH`, `LD_LIBRARY_PATH`, `GSETTINGS_SCHEMA_DIR` and `XDG_DATA_DIRS`, leaving a trailing `:` when a variable was unset. Desktop keeps them in its own process and removes them only from the integrated terminal, the managed OpenCode server, and the git environment the server builds (`stripAppImageLauncherEnv` in `packages/web/server/lib/inherited-env.js`), so user tools, agent commands and git hooks started from those paths see the user's values (#4177). `XDG_DATA_DIRS` keeps the standard system directories the launcher adds around the user's value.

Linux updates are supported when the packaged app runs from a writable AppImage or from an installed `.deb` or `.rpm`. electron-updater picks its installer from `resources/package-type`, which electron-builder writes into the packages: the AppImage is replaced in place by electron-updater. A package is downloaded by electron-updater but installed by `linux-package-install.mjs`: one `pkexec` call running `apt install` for a `.deb`, or the first of `zypper`/`dnf`/`yum`/`rpm` for an `.rpm`, so the system asks for the administrator password once. It runs asynchronously because electron-updater's installers use `spawnSync`, which freezes every window through the prompt and the install, and because its dpkg path retries a cancelled `dpkg -i` with `apt-get install -f`, a second prompt. Package installs relaunch through `linux-relaunch.mjs` instead of `app.relaunch()`: Chromium starts the relaunched process with `no_new_privs`, which every later `pkexec` refuses ("must be setuid root"), so the next update would fail without a prompt. A failed install after the backend stopped, a cancelled prompt included, relaunches the current version on every platform. Update checks, downloads, and installation report an actionable error when neither an AppImage nor a package type is found, or the AppImage is invalid or read-only; a missing release feed (`latest-linux.yml` 404 before the first Linux publish) is treated as “no update available”. Authenticated Web clients connected to the embedded Desktop Host use this same `electron-updater` check, download, and restart flow rather than a package-manager command, except on a `.deb` or `.rpm` host: its password prompt would appear only on the host's screen while its server is down, so the check reports `installBlocked: 'desktop-host'` and the install route refuses with 409, and clients tell the user to update on that computer. Release builds keep `latest-linux.yml` (x64) and `latest-linux-arm64.yml` separate; each lists that architecture's AppImage, `.deb` and `.rpm`, each updater takes the file of its own format, and `verify-update-manifest.mjs` checks every listed file against its bytes before upload. Linux updates download full files (no `.blockmap` differential channel yet).

`desktop_restart` does not answer the renderer before the install is decided. On the apply-update path it calls `quitAndInstall()` and keeps the IPC call open until the app quits or `autoUpdater` emits `error`, which the platform installers do asynchronously (a rejected code signature, or a Squirrel session disabled by an earlier failure). A failed install rejects the IPC call and rolls back the quit/install flags. A failure before backend shutdown leaves the app running; one after it relaunches the current version, because the in-process server does not restart in place. A Linux package install runs its own async install in place of `quitAndInstall()` and detaches the `error` listener first, so an unrelated update-check error during the password prompt cannot relaunch the app under a running install. A still-running app after the grace period resolves the call. The installer grace period starts after backend cleanup, so a slow terminal shutdown cannot remove the error listener before installation begins.

### Updater End-to-End Fixture

Updater checks preserve downloaded payloads for the same version. Feed errors
preserve an existing pending record; a missing feed with no pending record
keeps the first-release "no update" behavior. An authoritative no-update
response clears the record. The desktop check sets `upToDate` when it reads
a published release and confirms the current build needs no update. Downloads
for the same version share one process-wide promise until the payload is on disk,
including cached downloads without an event.
A request for another version fails as busy until that promise settles. Both the
download event and promise completion mark readiness only for their own version,
so an intervening check for a newer release cannot attach the old installer to it.

A loopback-only updater fixture is available for contributor QA of N-to-N+1 AppImage replacement and restart behavior. It is test infrastructure, not a user-configurable update source. See [`scripts/updater-e2e-fixture.md`](./scripts/updater-e2e-fixture.md) for the controlled test procedure. Unit tests cover feed selection, check failures, no-update results, and fixture generation; actual AppImage replacement and restart remains a manual native N-to-N+1 release boundary because it requires executing two packaged versions on each supported architecture.

The package supports macOS, Windows, and Linux desktop features. Linux builds include in-app window controls, auto-update, system tray (right-click Show / Hide / Close), and launch-at-login (XDG autostart). Opening files in installed apps, installed-app discovery, and FreeDesktop icon lookup (including the default file manager) work on macOS, Windows, and Linux.

On Windows and Linux, the General setting persisted as `desktopMinimizeToTrayEnabled` keeps the app running in the tray when the main window is **closed**. Minimize — the in-app control, the native title-bar button, and the taskbar — always performs a normal window minimize, so the taskbar entry stays available.

Every path that hides a window instead of closing it goes through `hideWindow` (`window-hide.mjs`). On macOS a native full-screen window leaves full screen before hiding so its empty Space does not leave the display black. Hide and toggle shortcuts restore full screen when shown again; closing returns a normal window. Explicit show paths use `showWindow` to cancel pending hiding before showing or focusing, even while the window is still visible during the native transition. A repeated hide shares the pending transition, and closing discards its full-screen restoration. Windows and Linux hide in place.

An exit requested during entry remains queued in Electron even after an explicit show. The hide helper keeps its exit listener until that exit completes so Hide can restore full screen. Early entry remains a known gap: Electron exposes no public entry-start event or transition-state getter, and `isFullScreen()` can still report false while entry is pending, allowing an immediate hide before entry completes.

The macOS menu bar item is enabled by default and can be disabled in General settings. The setting applies after restart. While disabled, Desktop skips the native tray controller, tray-specific subscriptions, polling, and quota refresh. Dock badges remain independent: unread activity, session membership, and badge preferences still update the Dock through the shared IPC command. Turning off the Dock badge clears its count without enabling the menu bar item.

## Bundled OpenCode CLI

Packaged Desktop builds include the official OpenCode CLI release pinned by `opencodeCli.version` in `packages/electron/package.json` (OpenChamber requires OpenCode 2.x). OpenCode 2.x ships on npm rather than as GitHub release assets, so `prepare:opencode-cli` downloads the platform package tarball (`@opencode/cli-<os>-<arch>`, the same one OpenCode's own installer uses), caches it under `packages/electron/.cache/opencode-cli`, stages `opencode` or `opencode.exe` into `resources/opencode-cli`, and verifies `opencode --version` before packaging. Re-running the step is fast when the staged binary already matches the pinned version. The target architecture comes from `OPENCHAMBER_TARGET_ARCH` or `ELECTRON_BUILDER_ARCH`, falling back to the build host. Windows supports only the x64 target. On Windows `verify:opencode-cli` and `verify:opencode-cli:packaged` also read the binary's PE header (`scripts/windows-executable.mjs`) and reject a binary built for another architecture.

`node packages/electron/scripts/smoke-packaged-runtime.mjs --app <app> --receipt <json>`
checks a macOS app bundle or Windows executable with fresh private app data,
Electron profile and home directories. It seeds synthetic history using that
package's CLI, cold-starts the application, checks its mounted packaged renderer,
then checks the installed version's identity mode. In standalone mode it checks
that runtime authentication still protects the backend and confirms zero requests
to a localhost account fixture. Earlier packages exercise the fixture login.
Runtime credentials remain in the renderer while the official SDK's requests
read the engine version and seeded history through the authenticated backend.
Windows also runs a multiline PowerShell command and checks its exact UTF-8
output and exit status. The fixture explicitly sets `Console.OutputEncoding`
before calling .NET console methods. It separately records the original Windows
code page and whether default PowerShell pipeline output preserves Unicode.
The check does not establish Unicode capture for arbitrary legacy-code-page
programs. Native quit must complete. The receipt excludes cross-version
migration, installer GUI, automatic recovery and real billing. Windows CI runs
this check after resource verification and uploads its sanitized receipt even
when the check fails. `--root` accepts only a new directory; no existing app
profile or user history is reused.

Windows CI builds the application from `inputs.ref` and overlays the runtime
probe from the workflow revision only after packaging and resource verification.
Its source receipt records the application commit and tree, workflow revision
and probe digest separately. API checkpoints retain status, expected-value
comparisons and bounded error categories without credentials or response bodies.
Verified installer artifacts remain available when a probe fails; publishing
still requires a passing native runtime receipt.

Managed local Desktop owns one engine and resolves it in this order:

0. `opencodeBinary` in the machine policy file, when an administrator pinned one. It has no fallback: an unusable pin stops startup (see `packages/web/server/lib/enterprise-mode.js`).
1. `settings.opencodeBinary`, set by the user in Settings → Engine CLI.
2. The bundled Desktop CLI in `process.resourcesPath/opencode-cli`.

Desktop ignores shell-level OpenCode variables and never searches PATH, npm/Bun/Homebrew/Scoop/Chocolatey locations, `where opencode`, or login shells. A missing bundle fails startup with a reinstall/update message instead of running an unrelated system installation. The user's existing OpenCode installations stay untouched.

The packaged CLI is pinned by `opencodeCli.version` and remains the offline fallback. In Desktop, a background updater checks the official npm release at launch and every six hours, downloads the platform package for a compatible OpenCode 2.x release, verifies npm's SHA-512 and the executable's reported version, then atomically installs it under `<data dir>/opencode-runtime/`. The resolver compares that managed runtime with the packaged fallback and starts the newer one. A downloaded update applies after the managed engine restarts; a failed check or download leaves the current engine active. Updating SuperWagie still refreshes the packaged fallback. Only an explicit Settings path or administrator pin leaves the SuperWagie-managed path.

Web and VS Code runtimes have no packaged Desktop resource, so their service-side resolver continues with environment overrides and system discovery after the settings value. The configured path must point to the standalone CLI, not the OpenCode Desktop app executable.

## Bundled ripgrep

Find in files (the contents mode of the sidebar's file search) runs ripgrep, which `@openchamber/web` gets from `@vscode/ripgrep`. That package installs one platform package (`@vscode/ripgrep-<os>-<arch>`) for the machine running `bun install`, so a desktop build for the other architecture would ship the wrong binary. `prepare:ripgrep` downloads the target architecture's platform package tarball from npm at the version the lockfile pins, checks the tarball, downloaded or cached, against the sha512 that `bun.lock` records for that package, caches it under `packages/electron/.cache/ripgrep`, stages `rg` or `rg.exe` into `resources/ripgrep`, and runs `rg --version` on it. Windows stages the supported x64 binary. `extraResources` ships that directory as `Resources/ripgrep`, and `build.files` keeps every `@vscode/ripgrep-*` platform package out of the asar. The `afterPack` check fails the build when the staged binary is missing or a platform package was packed; the Linux AppImage verifier also checks the binary's ELF architecture.

The server (`packages/web/server/lib/fs/ripgrep.js`) looks for ripgrep in this order: `Resources/ripgrep` in a packaged build, the installed `@vscode/ripgrep` platform package (desktop development, web installs, Docker), then `rg` on the PATH. Without any of them the search route answers 501 and the file tree says the server cannot search contents.

## Common Env Vars

| Variable | Use |
|----------|-----|
| `OPENCHAMBER_ELECTRON_DEV=1` | Marks the runtime as desktop development mode |
| `OPENCHAMBER_ELECTRON_USE_BUNDLED_UI=1` | Explicitly selects bundled web assets and disables automatic HMR startup |
| `OPENCHAMBER_ELECTRON_AUTO_START_HMR=1` | Opts desktop development into automatically starting Vite and the HMR API; off by default |
| `OPENCHAMBER_SKIP_LOCAL_SERVER=1` | Skips the in-process local OpenChamber server and uses the configured default remote instance; Desktop imports this from the user's login-shell environment, and packaged/bundled UI remains available for connection recovery. The host switcher then lists no Local entry and names the window's address as the current instance. Every start that skips the server, or opens `OPENCHAMBER_SERVER_URL`, says so in `main.log`, because a launcher that inherits these variables leaves no other trace |
| `OPENCHAMBER_HMR_UI_PORT` | Preferred Vite UI port for desktop dev, default `5173` |
| `OPENCHAMBER_HMR_API_PORT` | Preferred API port for desktop dev, default `3901` |
| `OPENCHAMBER_ELECTRON_REMOTE_DEBUGGING_PORT` | Development only: opens Chromium's DevTools protocol on this loopback port so a debugger can attach to the dev window; ignored in packaged builds |
| `OPENCHAMBER_RUNTIME=desktop` | Set by Electron before starting the web server |
| `OPENCODE_BINARY` / `OPENCODE_PATH` / `OPENCHAMBER_OPENCODE_PATH` / `OPENCHAMBER_OPENCODE_BIN` | Ignored for packaged Desktop engine selection. Desktop uses the bundled CLI unless Settings → Engine CLI or the machine policy binds an explicit path. Web and VS Code service runtimes still honor these variables. |
| `OPENCHAMBER_OPENCODE_CLI_VERSION` | Optional packaging override for the bundled OpenCode CLI version; defaults to `opencodeCli.version` in `packages/electron/package.json` |
| `OPENCHAMBER_TARGET_ARCH` | Explicit desktop package architecture (`x64` or `arm64`); Windows requires `x64`, Linux requires the native host architecture |
| `OPENCHAMBER_DESKTOP_NOTIFY=true` | Enables desktop notification flow in the web server |
| `OPENCHAMBER_SKIP_API_COMPRESSION=true` | Defaulted by Desktop to reduce local CPU overhead |
| `OPENCHAMBER_STARTUP_PERF=1` | Enables privacy-safe startup phase timings in Desktop/server logs; disabled by default |
| `OPENCHAMBER_DESKTOP_USER_DATA_DIR` | Test hook used by `profile:startup`: moves the Electron profile (single-instance lock, Chromium caches) so a measured launch does not share it with the installed app |
| `OPENCODE_HOST` / `OPENCODE_PORT` / `OPENCODE_SKIP_START` | Connect Desktop to an external OpenCode server instead of starting one locally |

## Native Features Owned Here

- Floating Mini Chat windows. Each new one opens pinned on top of other
  windows; its pin button unpins that window only, and nothing is persisted.
- Quake Mode (Windows Terminal-style): one configurable global hotkey
  (``Ctrl+` `` by default, deliberately without the Win key) toggles the existing
  main window between hidden and a top-attached dropdown on the display holding
  the cursor. Startup always opens a normal window; Quake geometry (fullscreen
  by default, adjustable down to 30%) applies only when the hotkey is pressed
  while Quake Mode is enabled. The window stays an ordinary window otherwise
  (taskbar, Alt+Tab, minimize/maximize all behave normally). Hiding never
  destroys the renderer or its sessions; showing never reloads it. The hotkey
  hides the window only when it is visible and focused; a window behind
  another app is brought forward instead. Closing the window hides it while
  Quake Mode is enabled and its hotkey is registered; without a registered
  hotkey close behaves as usual, since nothing could bring the window back.
  A shortcut given to another action is stored as `__unassigned__` and never
  falls back to the default. See `quake-mode.mjs` (pure
  settings/geometry/toggle helpers) and the `desktop_get/set_quake_mode*` IPC
  commands in `main.mjs`.
- Mini Chat loads from the resolved local UI origin in HMR development, not the
  API server origin. Bundled mode keeps `openchamber-ui://` assets. Native zoom
  targets the focused window directly; composer focus adjusts interface scale,
  while terminal and file-editor focus adjust their own font sizes.
- New Mini Chat windows default to the managed Chats target. Explicit project/worktree drafts retain their target, existing managed chat sessions reopen in their own directory, and the compact header omits project/branch metadata for Chats. Opening a managed draft back in the main window preserves that target.
- Multiple native windows.
- Native notifications. On macOS, viewing a session (the UI's
  `markSessionViewed`: opening it, or returning to the window while it is
  open) removes that session's delivered notifications from Notification
  Center through `desktop_clear_session_notifications`. Main removes only
  notifications it delivered in the current run.
- User-confirmed local folder selection. The shared UI supplies the requested directory as the picker `defaultPath`; confirmation is required before filesystem access is retried.
- Theme-file selection uses the local `~/.vscode/extensions` directory when present.
  The local-page-gated `desktop_pick_theme_file` command returns only the selected
  filename, bounded text, and byte size. Its host stays local when the renderer
  connects to a remote API server; remote pages receive no native picker privileges.
- One-click open/reveal/open-in-app actions.
- Desktop host switcher and deep-link imports.
- Local and remote instance handling. The switcher lists Local only with the origin main reports for the local server, never with the page's own origin. A window can show another instance's own page, for example after a connect link redirects to that server. Such a page cannot switch to Local in place, because the local server answers only the app's own origins and the local token stays with local pages. The switcher asks main through the remote-safe `desktop_switch_to_local`, and main loads the Local UI into the main window the way `openchamber://host/local` does. The command acts only for the main window, because other windows keep the runtime they were opened with. Everywhere else it returns false and the switcher switches in place.
- Which instance a new window opens on. The main window and the menu New Window open the default instance: on launch the renderer reconnects a relay-capable default host (`restoreDesktopRelayRuntime` with no target). A window opened for a specific instance (the switcher's "Open in new window", a host deep link, Mini Chat) is marked with `--openchamber-explicit-runtime` and keeps that instance. A direct instance arrives as an injected endpoint and skips the restore; a relay-capable one arrives as `--openchamber-relay-host-id`, and the renderer connects it with `reconnectActive`, because boot already set that host's runtime key and a plain restore would treat the window as connected. Mini Chat passes the parent's runtime key, so main resolves a relay-capable parent to its host id.
- SSH host import, connections, logs, and port forwarding.
- SSH uses OpenSSH ControlMaster on macOS/Linux. Windows uses independent hidden OpenSSH processes for setup commands and each long-lived forward because Win32 OpenSSH does not support ControlMaster reliably.
- With ControlMaster, every forward, the main one included, is added with `ssh -O forward`: the master holds the listener, and that command's exit status is the answer. A `-N -L` client through the master would open a remote login shell and exit with that shell's status, which says nothing about the forward. The connection monitor then watches the local port and the master.
- A managed SSH instance runs one server per remote host. The server outlives the SSH session by default (`keepRunning`), so every connect first asks the remote CLI (`openchamber status --json`) what is already running and reuses a server that fits the instance's password. `/api/system/info` is public, so an answer proves nothing about the password: the server has to accept it on `/auth/session`, or have none when the instance has none. An instance without a password starts servers with the `OPENCHAMBER_UI_PASSWORD` the remote login shell sets, so a protected server is checked against that one; the probe pipes it to curl on the remote, so the desktop never asks for it and it stays out of command lines. Among the servers that fit, a CLI-started daemon of another app version, or one whose bind address no longer matches the instance's network setting, is stopped and replaced. A registered server that is passed over gets a line in the connect log saying why. Foreground servers and servers with another password are neither reused nor stopped. With `keepRunning` off, disconnecting stops an adopted daemon the same way it stops one this session started. The server is shared by every client that fits it, so that stop also ends it for any other client still connected. Starting a server without this lookup leaks one server plus its opencode per reconnect.
- Tunnel lifecycle integration through the web server runtime.
- Remote dev-server previews use a direct WebSocket tunnel when the instance has an HTTP address. Relay-only instances keep the encrypted relay transport in the renderer and bridge its raw bytes to the browser panel through a local Electron listener.
- Auto-update checks, downloads, and restart/apply flow.
- The browser panel's own session (`persist:openchamber-browser`): its storage is
  cleared only through the scoped clear-data command, and camera, microphone,
  location, and device-picker requests from pages shown there are denied. A focused
  page can write to the system clipboard, so its normal Copy controls and native
  paste work across tabs and local applications. Clipboard reads are limited to a
  focused page on the literal `localhost` hostname. External and tunnelled pages
  cannot read the system clipboard. Electron
  grants permission requests by default when no handler is set, and the panel
  loads whatever address the user types. Tab favicons are fetched in this
  session too, so icons behind the page's own login resolve and the app's origin
  never requests anything from a third-party host. Self-signed loopback HTTPS
  pages may use an untrusted certificate authority; certificate failures for
  external hosts and all other certificate errors remain blocked. Its cookies
  and storage are flushed to disk before quitting, because `app.exit()` skips
  Chromium's own shutdown write and a fresh sign-in would be lost. Electron
  drops session cookies (no expiry) on quit, and many sign-ins live in one, so
  before quitting they are rewritten with an expiry (`browser-panel-cookies.mjs`),
  as Chrome keeps them when it continues where you left off.
- `window.open` from a page in that session (`browserPanelWindowOpenTarget`): a
  scripted popup opens as a sandboxed child window of the app window, keeping
  `window.opener`, so a Google, GitHub or SSO sign-in can post its result back;
  the popup itself may open nothing further. Chromium reports `window.open(url)`
  without window features as a new tab, the same as a target=_blank link, so the
  session's preload (`browser-panel-preload.cjs`, exposes nothing) marks every
  `window.open` that keeps its opener as a popup. A link aimed at a new tab is
  noopener by default and becomes a panel tab
  (`openchamber:browser-panel-open-tab` to the renderer). Pages of an
  isolated space keep everything in place, so nothing leaves the space's session.
  Popups close with the window that opened them and do not count as app windows
  when closing the last one hides the app on macOS.

## IPC Pattern

Renderer code should call the desktop bridge exposed by `preload.mjs`. Do not import Electron from shared UI code.

Add new native capabilities in this order:

1. Add or update the `preload.mjs` bridge only if a new renderer-facing shape is needed.
2. Add the real command handling in `main.mjs` under `openchamber:invoke`.
3. Gate privileged commands in main process logic so remote pages cannot access local filesystem or shell capabilities. A command added to `COMMANDS_SAFE_FOR_REMOTE` takes input from, and answers, another server's page: parse what it stores and strip credentials from what it returns (`remote-page-policy.mjs`). Splash colours, for example, end up in the trusted splash page, and `desktop_hosts_get` hands remote pages the host list without tokens or auth headers.
4. Keep shared UI runtime contracts in `packages/ui` and server/runtime APIs in `packages/web` when the behavior is not inherently native.

### Official phone selection authority

The embedded bootstrap requests an in-process `nativeOfficialSelections` controller.
It is never exposed through HTTP. `official-selection-ipc.mjs` owns temporary
operation leases for selection and revocation. Main accepts those commands only
from the actual current top frame of a tracked application window, using the same
packaged/HMR frame gate as application-menu preferences. Remote pages, child frames
and stale frames receive no controller access. The active renderer bearer or its Electron session cookie authenticates the
platform owner after that native gate. Main reads cookies from that caller's
Electron session and keeps them out of responses. Credential type and client
kind supply no native privilege. The adapter targets only this embedded server. Runtime or
caller changes cancel pending leases, while frame/server replacement invalidates
them at every server authorization check.

## Logs And Data

Electron uses `electron-log`. In development, console logs are also visible in the terminal. In packaged apps, logs are written through the platform log path for the `OpenChamber` app name.

Development builds use a separate user data directory named `OpenChamber Dev`, so dev state does not overwrite normal packaged app state.

### Windows crash collection

Double-click `collect-windows-diagnostics.cmd` to collect a ZIP on the Desktop. The collector keeps selected startup and crash records from the latest 4000 lines of each `main*.log` and `openchamber-*.log`, including version, platform, renderer reason and exit code. It also collects matching Windows Application events from the last two hours, OS metadata, SuperWagie/OpenCode process IDs and memory, and their TCP connections. It excludes configuration, auth files, cookies, command lines, memory dumps, and arbitrary model or terminal output. Use `-SinceMinutes 1440` to extend the event window to 24 hours. Log tails can include older records.

The 2.7.22 installers predate the collector; use its standalone ZIP. Subsequent packages stage both scripts under `resources/windows-diagnostics`. The same collector can be run from PowerShell with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./collect-windows-diagnostics.ps1 -SinceMinutes 1440`.

The script is UTF-8 with a BOM so Windows PowerShell 5.1 reads Chinese app names correctly. Event fields come from XML rather than localized message labels. Empty snapshots remain JSON arrays. `manifest.json` records file hashes and collection warnings. A failed required write stops collection; a failed compression preserves the collected temporary directory and returns failure. Success with missing optional evidence prints a warning.

Run `node --test packages/electron/scripts/collect-windows-diagnostics.test.mjs` on Windows for PowerShell 5.1 execution tests. On another OS, `SUPERWAGIE_TEST_POWERSHELL` can select an available PowerShell executable; record that runtime separately from Windows acceptance.

The in-app `Ctrl+Shift+L` diagnostic timeline remains useful for renderer errors and session transport events; the standalone collector cannot read that renderer-only buffer. Export that timeline separately when the UI still opens and place it beside the ZIP.

## Things To Be Careful With

- Keep desktop-specific code in this package. Do not move OpenCode feature backend logic into Electron.
- Use hidden Windows process launches for background helpers. Avoid visible console flashes.
- Keep `@openchamber/web`, `bun-pty`, `node-pty`, and native modules external in `bundle-main.mjs`; bundling them can break Electron startup. Keep `early-startup.mjs` external too: the entry and main bundles must share its one instance.
- Keep `entry.mjs` small. Anything imported there delays Electron's `ready`; everything else belongs behind the `main.mjs` import.
- Rebuild native modules after dependency or Electron version changes.
- Test both HMR dev mode and bundled UI mode when changing startup, preload, routing, or packaged asset behavior.

## Quick Checks

```bash
bun run type-check:electron
bun run lint:electron
bun run electron:dev:bundled
```

For full repo validation before shipping:

```bash
bun run type-check
bun run lint
```

## Bundled presentation runtimes

`prepare:presentation` builds SuperPPT 0.3.6 and image-to-editable-pptx 0.3.1
with their component-local lockfiles on a native worker. It stages complete
physical plugin roots in `resources/presentation-runtime`; `package` runs the
step and `afterPack` verifies the target and full inventory. The global asar
TypeScript exclusion stays unchanged. A target different from the worker is
refused before installation. Windows x64, macOS x64/arm64 and Linux x64/arm64
need their own native runs; macOS 12 compatibility requires platform acceptance.
The optional Intel remote client excludes these local resources.

SuperPPT retains source modules and production tsx/esbuild alongside compiled
JavaScript. The image runtime supports offline build/build-v1/raster-patch and
refuses live analyze/run before provider discovery or credential access. Its
managed launchers use the server executable with child-scoped Electron Node
mode; no system Node/npm is needed. No active application profile is needed to
prepare or test these resources.

## macOS executable identity

The packaging hook derives the main executable's Mach-O `LC_UUID` from the app
identifier. macOS Local Network privacy can then distinguish SuperWagie from
other apps built with the same Electron binary. The identity stays stable across
releases. Only the main launcher changes; frameworks and helpers retain their
original executable UUIDs. The hook signs the launcher ad hoc after changing it,
before Electron Builder applies any configured signing. A universal executable
fails this step; the supported native architecture packages remain separate.

### Why packaging assigns the UUID

Electron's stock launcher UUID is shared by applications using the same build.
A shared identity can inherit another app's Local Network permission decision.
Changing the launcher identity preserves attribution of terminal and managed
OpenCode activity to this app.

The custom macOS ZIP updater shares the native download lock. Same-version
checks retain the verified staged app, missing feeds preserve an existing offer,
and completion of an older download cannot replace a newer offer. A superseded
staged directory remains under the existing update cache until that version is
retried or the cache is removed; it is never installed for another version.

## Quota window visibility

The main window reports show, hide, minimize and restore through the existing
renderer event bridge. `desktop_get_current_window_state` includes `visible`,
which requires a live, visible, non-minimized BrowserWindow. Quota demand combines
that signal with document visibility; a newer event wins over an older initial
query. Opening the tray menu sends one quota refresh demand even while hidden.
This signal does not change terminal or global-session document visibility gates.

## Configurable application menu shortcuts

`menu-shortcuts.mjs` owns atomic menu binding validation, focused-window menu
state, the app-frame predicate and temporary native accelerator suppression.
The shared `packages/ui/src/lib/shortcuts/native-menu-policy.json` inventory is
bundled with main and consumed by UI conflict checks. Fixed reservations include
Electron role accelerators; their mapping follows the pinned Electron
[`menu-item-roles.ts`](https://raw.githubusercontent.com/electron/electron/v44.9.3/lib/browser/api/menu-item-roles.ts).
Keep that inventory aligned when deliberate fixed menu commands change.

Each tracked app BrowserWindow owns its language and validated shortcut snapshot.
Only the focused window rebuilds the application menu; background hydration cannot
replace either field. `desktop_set_menu_shortcuts({shortcuts})` accepts known IDs,
canonical single chords or an explicit empty unassignment. Unknown IDs are ignored;
a malformed known value, fixed reservation or duplicate physical accelerator
rejects the whole snapshot. Missing values use the declared defaults. Existing
SuperWagie menu callbacks and ordinary right-panel Cmd/Ctrl+B remain intact.

Both menu updates and `desktop_set_locale` require the actual current top frame
of that tracked window at `openchamber-ui://app` or the configured HMR origin.
Connecting the app UI to a remote backend does not change this authority. Foreign
pages, child frames and stale frames cannot mutate native shortcut state. The
separate runtime-config frame gate remains unchanged.

Preload exposes `setShortcutSequenceState` only on the app UI. The synchronous
`openchamber:shortcut-sequence-state` channel independently rechecks that same
frame/window boundary and returns a strict boolean. Its union is
`{type:'leaders',chords:string[]}`, `{type:'pending',timeoutMs:0..3000}` or
`{type:'recording',active:boolean}`. Registration publishes actual active sequence
leaders. Main's `before-input-event` prearms before renderer delivery, addressing
rapid physical input that beats the first DOM handler; sync pending updates then
preserve the renderer's remaining timeout. Invalid or unauthorized calls leave
all windows untouched. Zero clears pending state, and an empty leader list
unregisters. Recording is a separate focused-window lease, so a sequence clear
cannot end modal capture. Blur releases temporary capture; full main-frame document navigation and renderer
crash also clear registered leaders. Disposal removes native listeners. Same-document
history and fragment navigation retain accepted menu language, bindings, leaders
and recording ownership because their renderer document stays mounted.
The native smoke must demonstrate ordinary Cmd/Ctrl+B and main native input before
claiming held-leader interception; pure dispatcher tests cannot prove that path.

## Bundled Excalidraw preview

The explicit built-in skill file set retains the full Excalidraw payload,
including fonts, renderer, locks, licenses and bundle receipt. The existing
content verifier checks every snapshot path. Ordinary installation copies these
ASAR files into a physical managed skill before Python or Node executes them.
Preview reuses the existing physical SuperWeb Playwright and Hy Python resources
read-only. It requires a supported installed Chrome or Edge and successful local
preflight; no browser resource or startup download is added. Remote-client
packages retain their existing omission of local runtime prerequisites.

### Closing Settings before the window

The Settings overlay registers a higher-priority close target while open. A file tab registering later cannot take Cmd/Ctrl+W away from that overlay. Closing Settings also ends its product-help guidance; an open floating picker retains the overlay until the picker is dismissed. Other file targets keep their registration-order behavior.

## Bundled computer-use and browser-control runtimes

`prepare:computer-use` stages pinned `cua-driver` (`0.73.7`) and `bsk` (`0.6.0`)
executables into `resources/cua-driver` and `resources/browserskill` against
`packages/web/server/lib/computer-use/runtimes.lock.json`. `afterPack` verifies
manifest target architecture and pre-signing digests; remote-client distributions
omit both local resource directories.

Main passes `OPENCHAMBER_BUNDLED_CUA_DRIVER_DIR`,
`OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR`, and `desktopComputerUsePermissions` to
`startWebUiServer`. On macOS, the in-process server spawns
`cua-driver serve --embedded` directly so Accessibility and Screen Recording
attribute to `com.quukk.superwagie` (`犇马.app`), and native permission helpers
query or prompt `systemPreferences` and `desktopCapturer` before restarting the
embedded driver to refresh cached TCC grants.

### SuperPilot resource staging

On macOS, `prepare:superpilot` checks the complete cached manifest and the
QUUKK Developer ID Application signature. Set `SUPERPILOT_SOURCE_BIN` to
choose an explicit release executable. A missing explicit file stops the
build. Preparation signs and verifies a separate directory before swapping
it into `resources/superpilot`. If signing fails, the previous directory
and its model files remain available.
