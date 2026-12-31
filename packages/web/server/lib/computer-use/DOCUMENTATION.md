# Computer Use and Browser Control Runtimes

## Ownership

`packages/web/server/lib/computer-use` owns discovery, local lifecycle, private
profile bridging, optional verified download, and local stdio MCP registration
for SuperWagie's two built-in automation guests:

- `openchamber-builtin-cua` (`cua-driver` `0.73.7`, MCP server `cua-driver`)
- `openchamber-builtin-browserskill` (`bsk` `0.6.0`, MCP server `browser-skill`)

Guest UI panels communicate exclusively through host-local guest routes handled
in `packages/web/server/lib/guests/routes.js` (`/api/cua/*` and
`/api/browserskill/*`). No separate guest Node sidecar sits between the Electron
main process and `cua-driver`.

## Invariants

- **macOS TCC responsibility chain**: On macOS Desktop (`OPENCHAMBER_RUNTIME=desktop`),
  the in-process server spawns `cua-driver serve --embedded --host-bundle-id com.quukk.superwagie --no-permissions-gate`
  directly via `child_process.spawn`. Accessibility and Screen Recording
  attribute to `犇马.app` (`com.quukk.superwagie`). After TCC permissions change,
  `restartDaemon()` spawns a fresh embedded driver child so macOS refreshes the
  per-process TCC cache.
- **Short private Unix socket**: Managed Cua sockets live under
  `<os.tmpdir()>/sw-cua-<uid>/cua-driver.sock` (`0o700`, verified owned by
  `process.getuid()`) on Unix and `\\.\pipe\superwagie-cua-driver-<hash>` on
  Windows, avoiding macOS `SUN_LEN` (104-byte) path truncation inside deep
  data directories.
- **Desktop private profile bridging**: Desktop OpenCode runs with redirected
  `HOME`, `USERPROFILE`, `LOCALAPPDATA`, and `XDG_*`. `desktop-private-runtime.js`
  and `mcp-bridge.js` pass the real user profile's `BSK_HOME` (`~/.bsk`) and
  `CUA_DRIVER_RS_HOME` (`~/.cua-driver`), while `writeComputerUseCliShims`
  publishes `<OPENCHAMBER_DATA_DIR>/run/computer-use-bin` onto managed `PATH`
  so both MCP tools and shell CLI invocations share the same active daemon and
  browser extension bridge.
- **Telemetry and unsolicited network checks off**: Every Cua spawn and MCP
  configuration injects `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`,
  `CUA_TELEMETRY_ENABLED=0`, and `CUA_DRIVER_RS_UPDATE_CHECK=false`.
- **Local-only BrowserSkill daemon and non-blocking cold start**: `bsk daemon`
  runs only in local loopback mode (`127.0.0.1`), never `--mode server`, as a
  supervised hidden `--foreground` child process (avoiding detached child pipe
  inheritance hangs on Windows). At cold startup, `prepareBeforeOpenCodeStart()`
  reads the enabled extensions and writes their CLI shims and local MCP entries without spawning child
  processes, and `startDaemonsAtStartup()` launches the Cua and BrowserSkill
  daemons concurrently without holding managed OpenCode startup. Pairing links
  from `bsk daemon pair` return only to the authenticated UI action and are
  never written to logs or disk.
- **MCP ownership and deactivation**: `mcp-bridge.js` inspects existing
  `cua-driver` and `browser-skill` MCP entries before writing. Unrelated
  user-defined entries with the same name report `conflict: true` and are never
  overwritten or deleted. Disabling a built-in extension stops its managed
  daemon and removes its managed CLI shim and owned MCP entry. Each verified
  write records only a SHA-256 digest under the instance's `computer-use/mcp`
  directory. It covers the config root, effective source file, server name
  and full entry. A missing receipt (including upgrades), unreadable receipt
  or changed entry leaves the server under user control.
- **Enterprise Mode**: Startup auto-initialization, daemon control, online
  binary installation, and MCP sync refuse with `403 enterprise-mode` when
  `isEnterpriseMode()` is active.

## SuperPilot planning

The local runtime reads only the SuperPilot Agent Window. It resolves an active
Chromium title to one agent tab or uses the tab returned by the current goal's
open action. Each DOM action binds the current snapshot ref and tab to a bsk
expectation. A guard rejection needs a new observation. An unknown write result
ends the run to prevent replay. Guide and dry run skip live browser probes.

### Why recheck browser refs

Before publishing a DOM table the host checks the connected browsers and
a scoped control context for the identified agent tab. A uniquely labeled
desktop click can resolve to its matching button or link. The host clears
the DOM table and pending batch on a proven no-effect refusal. An immediate
retry also needs an unchanged URL and reference, a fresh foreground capture
and a new token for the same unique AX button. Ambiguous effects, human
control and unavailable background tabs stop the run.

An agent tab can navigate or reuse a field number during planning. Before a
write, the host compares the tab, URL and full row to a fresh read.
BrowserSkill 0.6 omits the URL from snapshots. The host brackets each
snapshot with agent tab listings and rejects a change of owner or URL.
The planner sees only the origin and path. The local comparison includes
the query and fragment.
While planning against a DOM table it blocks desktop gestures and keystrokes
because the visible desktop may belong to a different window.

The signed daemon reads structured window elements over the managed Cua socket.
A unique AX frame and role bind each SoM target to a session token. The planner
sees the SoM number only. Native text entry and an optional Return share one
observed batch. Only a stale first step can be retried once, after a fresh read
of the same window identifies a unique matching control. A partial or uncertain
result stops the run. A missing token permits the existing visual path for
ordinary clicks and typing. A disabled, secure or ambiguous driver match
blocks numbered input, including both ends of a drag. When an old handle
expires, a replacement write requires a fresh, explicitly empty field.
Setting a value or choosing an option requires AX.

### Why reject stale numbers

Only an omitted or zero target number requests visual grounding. A missing or
ambiguous numbered target triggers another inspection. A conflicting driver
receipt can mean a write already happened, so the router stops the batch.

A SmartHybrid verdict for an ineffective background step carries the current
loop id. Only the next matching execution can consume it. A foreground failure,
a sparse AX tree or a stale handle does not request foreground input.

### Why check the foreground window again

A person can switch or move windows during planning. A recovery step requires
the same process and window on the next turn. Just before dispatch a metadata
read checks the foreground identity and bounds. A mismatch cancels that input.
Driver diffs are display data and cannot request a foreground step.

The first planner observation requests local OCR. The daemon starts it after
capture while the native tree and driver read are in flight. The planner gets
the original capture resolution and the complete numbered table. Only unnamed
or duplicate AX labels receive badges. An empty badge set uses the clean JPEG.
On a first visual pass with at least 32 AX results and no identified modal,
the native worker waits up to 100 ms from capture start for OCR. It reports
a missed deadline explicitly and discards late results. Sparse and modal
windows have a 700 ms budget. A busy OCR worker defers the visual pass
without starting another synchronous read. Text-only planning and
corrective reads request full OCR.

### Why badge priority differs from numbering

The daemon allocates badges in region priority order. The table keeps reading
order so its numbers agree with the image. The host scales pixel coordinates
using both dimensions of the actual capture, including narrow or portrait
windows. A normalized point keeps its original scale.

Window gestures derive both endpoints from the current capture. The driver
must confirm the same window and size before converting to screenshot pixels.
Strict background mode refuses foreground-only modifier clicks and focus
changes. Horizontal scrolling uses signed dx. A clipboard request needs
explicit user intent and goes through SafetyGate. Read responses are for a
temporary local card only, never planner context, speech or action summaries.

After mutations the host calls pilot.wait_for_ui_idle. Two identical nonempty AX reads
or two consecutive low tile differences in the same window release the wait. The sampler uses masked downscaled frames and
its own gate, without advancing the planner's baseline. An unstable UI ends
the batch before a dependent input. Requested delays and human takeover
cooldowns remain separate.

### Why input follows a second identity check

Idle samples measure stability. After a focus click or selection, the host
also checks that the process and window still match before sending dependent
input. For known editable controls, one focused AX editor must match the
observed bounds. An explicit window activation requires the requested
foreground window. The metadata read captures no image.

### Why the planner keeps a separate transcript for each goal

Each inspection carries compact observation and decision pairs. Rust projects
them through RollingComputerMemory and returns a pair boundary and image budget.
The host appends the live observation after up to three prior images. Earlier
frames retain their id, AX summary and decision. Only current references can
authorize actions. The transcript expires with the loop and stays separate
from MCP history. Older daemons use the four-image default. Only UniHub sees
model requests, and enterprise mode blocks them.

### Why the round limit depends on the goal

Compound tasks get 24 planner rounds, document creation gets 20 and simple
tasks keep 8. A third occurrence of the same one, two or three round cycle
stops the loop before the next input. New snapshot handles alone do not
count as progress. The separate repeated click guard still applies.

### Why completion needs fresh evidence

A first-turn answer to a conversational question with no actions can go
straight to the user. For computer tasks, even a plan labeled as an answer
must pass the completion check.

A planner's done flag requests verification. A single literal desktop
request can be proven locally with a fresh unmasked foreground observation.
The supported proofs are an exact application name, a changed complete value
in the same focused editor, and the confirmed disappearance of one named
sheet. AX values must be untruncated. A failed sheet enumeration cannot
prove absence. Other requests use the independent UniHub verifier with the
goal and a fresh capture or the exact agent tab. It receives no prior success
claim. DOM and AX evidence must quote observed content. Missing, masked or
inconclusive evidence stops execution without replay. Dry runs report a
simulation and make no claim about the desktop. A forced desktop capture
must have a strictly newer stored id from the same process and window.
An application or URL launch starts another observation before completion
to establish the new target.

### Why a batch still reads each intermediate screen

Only visible token-backed targets can continue without another planner call.
Each successful edit or focus change must match its expected diff. A fresh
window, changed unrelated field, modal, idle timeout, missing or ambiguous
control, or unchanged token discards the remaining actions. Every surviving
step uses the fresh id and passes the same guards as an individual action.
A missing tile diff or a non-increasing capture id discards the tail. The
new set of target tokens must be unique and disjoint from the old one.

### Why tool requests have separate tickets

Only the local macOS desktop host with LAN access off can offer local tools
in SmartHybrid or Drive. Enterprise mode blocks them. The native SafetyGate
binds one ticket to a typed tool, mode and interrupt epoch for at most 30
seconds. The host consumes it through the existing approval card. Only
fixed System Events focus scripts, an explicitly quoted shortcut name or
the bundled BrowserSkill open command can run. The process receives separate
arguments, a timeout and a cancellation signal. Its exit code alone proves
nothing. Approved browser opens require the exact approved URL on a fresh
agent tab read. The host checks the fresh GUI or returned tab and fails
closed without retry. No shell, script source or executable path comes from
the planner. Web, VS Code and mobile hosts have no local runner.

System Events can acknowledge a focus request while the previous app is
still frontmost. After running an approved focus script once, the host
polls window metadata for the intended unmasked process before testing
stability. Completion still requires a new screen and the GUI verifier.
Cancellation, an owner mismatch or a timeout cannot replay the script.

### Why icon hints have no target id

Only the visual grounder receives optional normalized centers for aligned,
unlabeled shapes. The engine computes them on the current masked capture
outside AX and OCR rectangles. They cannot supply a handle, a numbered
action, a verification result or any automatic input. Missing evidence
leaves the clean-image path unchanged. The experimental Core ML detector
remains outside the application.

### Why an interrupt must work before the first screenshot

A cold screen read can outlast speech. An explicit stop invalidates pending
chat work and closes read-only planner sockets before querying daemon state.
An action already submitted still needs its receipt. Treat a missing stop
acknowledgement as unconfirmed. A replacement voice command checks for
speaker echo, then invalidates the prior loop including its JSON retry.

The signed integration tests cover both phases. One holds the observation
and status sockets open and checks that a spoken stop releases the read and
reaches the daemon. The other waits for the first model request to start,
then measures the 1.2 second cancellation deadline from the interruption.
Only the replacement may issue another model request.

The microphone poll runs independently of cloud transcription. The host
keeps at most four pending utterances and transcribes one batch at a time.
An exact local stop that passes the speech and echo filters cancels the
prior batch even if its remote ASR is still pending. A late response from
a previous speech session cannot restart the planner. Recheck the speech
session after binding resolution and before every remote ASR fallback.
An already dispatched provider request may finish.

Both spoken and emergency stops wait up to 800 ms for a receipt. The
original socket keeps its regular deadline. A missing receipt is reported
as unconfirmed and the host never resends the command. After a stop,
allow 120 ms for a live status refresh and skip diagnostic probes.
If that refresh fails, mark the status stale and preserve the last known
stream switches for the same daemon PID pending the next regular poll.
The regression test holds status open even after dispatch, then withholds
two stop receipts. Each response must arrive within 1.2 seconds.

### Why the host checks speech identity before preempting a plan

Noise can cross the activity threshold just before a real stop command.
During a busy plan or transcription, remember the generation at the first
poll for that speech epoch. When local ASR is available, wait for a directed
partial from the same active epoch or an exact local stop in its final
transcript. Never use stale text to cancel a newer goal. If the engine
reports that ASR is unavailable, retain immediate acoustic interruption.
Native input release and playback cutoff remain immediate. Partial text
can preempt work but cannot dispatch a new command.

For streamed PCM, a nonempty preview wakes the regular drain during a
running task. Buffered silence can otherwise clear the preview between
polls. The chunk response alone never authorizes cancellation. The
existing live epoch, generation and echo checks still apply. Waiting
for that check is bounded to one 95 ms poll interval, even if another
utterance needs a slow transcription.

The daemon waits up to 120 ms for an inline preview. A slow result may
still reach the regular status poll while the same utterance is active.
Record an exact stop preview once when it cancels a task. Keep its mixed
final transcript out of the planner. Start checking for a quieter tail
immediately, then refresh the 1.2 second window when the final arrives.
This covers slow decodes and a new onset in the same poll. During a
running task, a foreground final of at least −29 dBFS also starts a check
for a quieter tail, even if that speaker gave no command.

Only the next onset within that window qualifies. If its peak is at least
13.5 dB lower, require a directed follow-up before sending the segment to
remote ASR or the planner. Apply the same rule while a stopped utterance
has no final peak. The two levels follow the native detector's foreground
and pause thresholds. Preserve active dictation, explicit wake words and
corrections to a recent target. A new goal or voice session clears the check.

The daemon accepts a stop scoped to that speech epoch once. It releases
held inputs, stops the player and clears the HUD while preserving that
utterance. Ordinary stops still reset audio. A subsequent local stop
transcript for the same epoch cannot resend the stop or confirm a missing
receipt. Requests with superseded epochs are refused. The CoreAudio
receiver continues consuming frames during final recognition.

The live onset regression times the interval from the first voiced PCM
chunk through both the read cancellation and daemon receipt. It requires
both within 1.2 seconds before providing any trailing silence. It then
checks that the intact utterance completes and generates only one stop.
With local recognition it also sends an unrelated sound, a filler and a
partial from an older epoch before allowing the matching stop.

### No-SenseVoice keyword fallback and UniHub negotiation hygiene

When SenseVoice weights are absent (`sensevoice_ready === false`) but the
bundled Zipformer stop-word model is ready (`stop_words_ready === true`),
live preemption still requires a directed stop signal instead of letting
ambient room speech cancel a running plan. Acoustic fallback stays active
only when neither local recognizer is available.

During UniHub model negotiation, HTTP 403/404 responses record the denied
model for that key signature and exclude it from `/v1/models` selection
for five minutes, allowing fallback even when a denied model remains in
the catalog (such as `gui-plus` returning `model_not_allowed`). Empty
`response_format` retries run only when `response_format` was actually
sent and the gateway returned 400/422. HTTP 402 billing failures bypass
the outer 350 ms retry, and null planner responses bypass the invalid-JSON
repair retry. Non-billing planner HTTP or network errors also stop before
falling back to `recognizeScreen`, avoiding an extra doomed capture and
model request while reporting the error clearly.

`readPage` now uses a 4000 ms timeout and the same clean minimal
`BSK_HOME`/`BSK_SCOPE` environment as `runLocalTool` (up from 1500 ms) so
transient BrowserSkill 0.6 snapshot latency under load does not drop
browser tasks back to pixel clicking.

Default UniHub `base_url` fallback now honors `OPENCHAMBER_LLMROUTER_API_URL`
before falling back to `https://llmrouter.quukk.com/v1`, preventing test
environments from sending unbound requests to production.

### Domestic model compatibility and fast vision ranking

Testing all 18 domestic chat/vision models on `llmrouter-test.quukk.com`
revealed two client compatibility issues:

- `k3`, `k3.1-pro-highspeed`, `k3.2-flash`, `kimi-k3.1-pro`,
  `kimi-k3.2-flash`, `kimi-for-coding-highspeed`, and `kimi-k2.7-code`
  reject `temperature: 0.12` with HTTP 400 (`only 1 is allowed`). The
  runtime now omits `temperature` for those families and retries once
  without `temperature` if any other model returns a temperature 400.
- `deepseek-flash` and `glm-5.3-flash` accept `image_url` natively and
  run reasoning by default; fast non-thinking calls now send
  `thinking: { type: "disabled" }` (with a one-time retry if rejected),
  and reasoning-capable domestic models receive at least 960 `max_tokens`
  when thinking is active.
- Multimodal detection now recognizes `deepseek-flash`, `kimi-k3*`, `k3*`,
  `kimi-for-coding*`, and `glm-5.*-flash`, while excluding text-only
  `glm-5.3` and poorly grounded `glm-5`. GUI-specialized models remain
  ranked first once published by the gateway, followed by `deepseek-flash`
  (`DeepSeek V4.1 Flash`, 657–884 ms, err 0–1 with thinking disabled) for
  fast grounding and `k3.2-flash` / `kimi-k3.2-flash` (both err 0 on the
  two-target UI fixture) ahead of `qwen3.8-max` for planning.

### Newly published Bailian models (`gui-plus-2026-02-26`, `qwen4-max`, `glm-5.4`)

After configuring official Bailian USD/7.3 pricing and enabling the four
passing upstream models on `llmrouter-test` Channel #3 (`gui-plus`,
`gui-plus-2026-02-26`, `qwen4-max`, `glm-5.4`):

- `gui-plus-2026-02-26` (622–867 ms, normalized 0..1000) leads the fast
  grounding rank, and `extractJsonFromText` now repairs two malformed
  formats observed live: an extra trailing `}` and an omitted `[` / `}`
  around `"point":93, 323]`. Plain `gui-plus` emits pixel coordinates even
  when normalized coordinates are requested, so it ranks behind verified
  normalized grounders.
- `qwen4-max` (`reasoning_effort: "low"`, 2.2–2.6 s, dual err 0) and
  `glm-5.4` (2.1–3.0 s, dual err 0) are recognized as multimodal reasoning
  models and lead the planning rank alongside `k3.2-flash`.

### MiniMax official (`MiniMax-M4`, `MiniMax-M3`) and Volcengine Ark 2.x VLMs

Direct vendor verification confirmed `MiniMax-M4` / `MiniMax-M3` on
`https://api.minimaxi.com/v1` and `doubao-seed-2-2-turbo-261215` (dual
err 0 with `reasoning_effort: "none"`) / `doubao-seed-2-1-lite-260915`
(1.56–1.86 s, err 1/1) on `https://ark.cn-beijing.volces.com/api/v3`.
`extractJsonFromText` now strips `<think>...</think>` blocks (observed on
`MiniMax-M3`) before parsing JSON, and only invokes `translateGuiPlusToolCall`
for recognized GUI action names (so descriptive `"action"` fields are kept
intact).

### Finalized `uh_live_` toolchain ranking (2026-12-28 benchmark)

Across an 8-task Chinese 1280×800 UI suite (20px close dot, dense sidebar,
28px gear, SoM planning, save-failure anti-hallucination, single-line safety,
colloquial cancel intent, and recovery planning) through `uh_live_`:

- **Fast / perception / verification**: `deepseek-flash` (945 ms visual,
  493 ms text, 1.1/0.7 px, 8/8) → `doubao-seed-2-1-lite-260915` (1.4 px avg
  err, ¥0.80/¥2.70, 8/8) → `gui-plus-2026-02-26` (1.54 s visual, 498 ms text,
  8/8) → `doubao-seed-2-2-turbo-261215` (1.77 s, 8/8).
- **Planning / recovery**: `doubao-seed-2-2-turbo-261215` (`reasoning_effort:
  "none"`, 1.42 s S2 recovery, 2× faster & 3× cheaper than `qwen4-max`, 8/8)
  → `qwen4-max` (`low`, 8/8) → `deepseek-flash` → `doubao-seed-2-1-lite-260915`
  → `gui-plus-2026-02-26`. `glm-5.4` was demoted after failing S2 JSON parsing.

### Target-window cropping for visual grounding

On partial-screen desktop apps (e.g. YoudaoNote at `[250,98 1210x800]` on a
`1710x1107` display), sending the full desktop screenshot caused all four
finalized models to latch onto a background window's `"新建对话"` button at
`(48,90)`. `superpilot-capture` now provides `crop_target_window_jpeg`, and
`pilot.inspect_screen` attaches optional `target_crop_jpeg_b64`,
`target_crop_bounds`, and `target_crop_image_size` when a frontmost target
window is smaller than ~96% of the display. `recognizeScreen` and
`groundUnnumberedTargetWithGuiGrounder` now ground on the cropped window image
and map normalized `0..1000` points back to global desktop coordinates.
`hotkey command+BackSpace` was verified to be intentionally gated by
`SafetyGate` (`approval_required`), not a bug.

### Three-slot L1 routing

SuperPilot now separates user intent routing from visual planning and pixel
grounding while keeping all macOS native L0 paths first (`AXUIElement`,
`AXMenuBar`, `Vision.framework` OCR, `icons.rs`, `BrowserSkill` DOM,
`Silero VAD` + `Zipformer` stop words):

- **`intentModel`** (text-only, no screenshot): `deepseek-flash` (~493 ms)
  handles ambiguous/conversational turns (`answer` / `cancel` /
  `ignore_ambient`). Explicit screen commands and unresolved computer
  tasks go directly to visual planning.
- **`grounderModel`** (cropped target-window pixels):
  `doubao-seed-2-1-lite-260915` (1.4 px avg err, ¥0.80/¥2.70) →
  `gui-plus-2026-02-26` → `deepseek-flash`.
- **`plannerModel`** (multi-step planning & recovery):
  `doubao-seed-2-2-turbo-261215` (`reasoning_effort: "none"`) → `qwen4-max`.

### Speech and desktop interaction

The daemon can warm one masked frame and the foreground AX cache during
speech. Only the first voice planning read can reuse pixels younger than
300 ms for the same utterance, action epoch, display and window. Reuse
still runs OCR, target binding and the normal frame gate. Verification
requests fresh pixels and AX. On compatible daemons, long Chinese replies
start with a short clause. Tail playback requires the first player's id.
Barge-in, mute or a replacement player invalidates it.

During SmartHybrid and Drive planning the host renews a 1.2 s passive input
watch. Guarded writes carry the initial input and interrupt epochs. A
changed epoch stops the plan. The nonactivating review panel and the host
card share a single decision with a 30 s deadline. Esc, cancellation and
expiry deny the request. A sensitive click needs fresh target evidence
after approval. Existing native SafetyGate checks still apply.

Both planner billing routes can show incremental top-level step labels
and short observations from SSE. Partial actions and provider reasoning
deltas cannot trigger desktop input. Teaching questions enter a read-only
path with circles, arrows and step captions. A follow-up within 90 s reads
the current screen again.

### Optional live transport

Keep the current request path as the default. A future opt-in WebSocket
session could send VAD-gated audio and low-rate, masked screen changes
through the existing authenticated gateway. Bind usage to one session id
and cancel it before switching transports. Keep action validation, review,
physical input priority and final evidence checks local to the host and
daemon. Measure first caption, first audio, interruption latency, model
cost and bytes uploaded before enabling it for users.

### Review timing and cancellation

Sending, paying, deleting and other high-risk confirmations require an
explicit decision. The optional countdown applies only to an observed
Print, Download, Export or Rename button. Only the native panel can report
that its visible countdown elapsed. The host requires a live matching
ticket within its time window and rechecks input ownership and the target.
A missing or late event cancels the proposal. An elapsed event never
approves a high-risk ticket.

The Account Key route consults the authorized catalog on a cold fast slot,
including the default GUI model. A plan resolves the BrowserSkill binary
once. Status and the first tab listing can overlap. A failed read cannot
supply actionable rows. The two URL reads still bracket each snapshot.

For speech, a local screen command can warm a frame while cloud transcription
runs. New clauses arriving during that request join the same bounded batch.
The daemon reserves RPC code `-32009` for input interruption. ASR load,
dictation target change, superseded speech capture and a busy driver use
`-32014` through `-32017` respectively.
