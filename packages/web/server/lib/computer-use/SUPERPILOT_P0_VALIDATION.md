# SuperPilot P0 validation on macOS arm64

On 2026-12-27 the host started at `e81701dbd2` on `feat/builtin-superpilot`.
The standalone Rust repository started at `38702d0` on its own `main`.
The tests used private sockets, temporary data and frame directories, and
disabled HUD and speech. No production service was restarted. No live mouse,
keyboard, clipboard, app activation or document writes were used for acceptance.

## Changes and checks by step

Host paths are relative to `packages/web/server/lib/computer-use/`. Rust paths
are relative to `crates/`. Counts cover the cumulative suites at each commit.

| Step | Host commit | Rust commit | Host tests | Rust tests |
| --- | --- | --- | ---: | ---: |
| P0-1 | 5254599afe | b14ebf8 | 25 | 18 |
| P0-2 | c67d3629d8 and b6985d5ed5 | 0afc36c | 27 | 22 |
| P0-3 | 76c73a70fe | f185e3f | 28 | 23 |
| P0-4 | 7d8fd6c7eb | 8b4a3b4 | 28 | 25 |
| P0-5 | 5044eebccb | fda1ab3 | 31 | 34 |

### P0-1 · Browser references

- Host files include `superpilot-browser.js`, `superpilot-browser.test.js`,
  `superpilot-runtime.js` and `DOCUMENTATION.md`.
- Rust files include `superpilot-protocol/src/lib.rs`,
  `superpilot-input-guard/src/lib.rs` and `superpilot-router/src/lib.rs`.
- The original loop lacked four web actions. The router test exercises all
  four. A signed daemon and the bundled bsk 0.6.0 CLI used a simulated
  extension endpoint backed by a DOM with a search box and two links. Fill,
  Enter and clicking link two all used `browser_skill_dom`. The DOM received
  the expected search and link. This checks command routing and effects in a
  fixture. A live extension was outside this run.
- Only a scoped agent tab can use the reference table. Unavailable snapshots
  can fall back to visual observation. An uncertain mutation stops execution.

### P0-2 · Native handles

- Host files include `superpilot-native.js`, `superpilot-native.test.js`,
  `superpilot-runtime.js`, `DOCUMENTATION.md` and
  [SUPERPILOT_DRIVER_EVALUATION.md](SUPERPILOT_DRIVER_EVALUATION.md).
- Rust files include `superpilot-protocol/src/lib.rs`,
  `superpilot-input-guard/src/lib.rs`, `superpilot-daemon/src/rpc.rs`,
  `superpilot-router/src/lib.rs` and `superpilot-router/src/cua.rs`.
- The original loop had no snapshot-bound actions. Tests verify unique matches,
  an observed batch, one refresh after a stale first step, rejection of
  ambiguous matches and no replay after a partial effect.
- Final read-only metadata samples on the pinned driver yielded 15 distinct
  tokens among 27 Notes targets, including the rich editor, 24 among 66
  Feishu targets, 25 among 92 Antigravity targets and zero in DingTalk.
  Only a subset of visible controls matched driver rows. The driver request
  is capped at 650 elements. The AX walker and driver can reach different
  regions in the same application.
- TextEdit and System Settings were unavailable in the visible window set.
  Native click and write success rates on these apps and Notes remain unmeasured.
  The pinned version stays at 0.73.7. The separate evaluation explains why.

### P0-3 · SmartHybrid

- Host files include `superpilot-native.js`, `superpilot-native.test.js`,
  `superpilot-runtime.js` and `DOCUMENTATION.md`.
- Rust files include `superpilot-brain/src/lib.rs`,
  `superpilot-daemon/src/rpc.rs` and `superpilot-router/src/lib.rs`.
- The original stalled-click path issued no verdict. The JS tests cover
  stagnant observations, background unavailability and suspected no-ops.
  A private mock socket returned a failed first step to the signed daemon.
  The observed lanes were `cua_background_ax`, `foreground_drive_hid`,
  `cua_background_ax`. The three driver payloads also requested background,
  foreground and background in order. No foreground input was posted.

### P0-4 · Perception

- Host files include `superpilot-runtime.js` and `DOCUMENTATION.md`.
- Rust files include `superpilot-capture/native/ax_inspect.m`,
  `superpilot-capture/src/lib.rs`, `superpilot-daemon/src/rpc.rs` and
  `superpilot-router/src/cua.rs`.
- The final pair of Antigravity runs used the same window size, one warmup
  and ten timed forced inspections per build. Each included driver state,
  AX, numbered targets and image transfer. P0-3 used the old first-step
  OCR setting. P0-4 enabled first-pass OCR. Times include RPC. Target counts
  describe the last observed frame. The window remained live.

| Antigravity | Before P0-4 | After P0-4 |
| --- | ---: | ---: |
| Decoded planner JPEG | 960 × 601 | 1600 × 1003 |
| Numbered targets | 70 | 92 |
| Editable targets | 3 | 8 |
| Distinct matched tokens | 70 | 44 |
| Median, ms | 319.5 | 316 |
| Nearest-rank P95, ms | 364 | 390 |

The new frame had 36 main-region targets and 11 badges. The larger table
trades some driver coverage for broader region coverage. Run-to-run latency
varied. An earlier tuning run measured medians of 265.5 and 337 ms. The
small sample cannot establish a general speedup. No live modal was present.
A synthetic crowded sidebar test retained a main editor and modal Save button.

Accurate Chinese OCR can exceed the AX read time. A dense first observation
waits up to 100 ms from capture start, then discards late OCR results and
sets `ocr_deferred`. The measured dense frame used this path. Sparse windows
and detected modals have a longer budget. On DingTalk with zero AX controls,
OCR returned 106 items and 42 numbered targets. Three samples took 651, 633
and 637 ms. The target of roughly 120 ms for first-step OCR was not reached.

### P0-5 · Gestures and settling

- Host files include `superpilot-gestures.js`, `superpilot-gestures.test.js`,
  `superpilot-runtime.js` and `DOCUMENTATION.md`.
- Rust files include `superpilot-daemon/src/main.rs`,
  `superpilot-daemon/src/rpc.rs`, `superpilot-daemon/src/idle.rs`,
  `superpilot-input-guard/src/lib.rs`, `superpilot-protocol/src/lib.rs`,
  `superpilot-router/src/lib.rs` and `superpilot-router/src/gestures.rs`.

Two signed daemons received the same eight encoded actions after explicit
`dry_run` selection and a status check. Success required an OK outcome on
`dry_run_simulated`. The test measures acceptance and routing. It cannot
measure whether a real application selected text or expanded a menu.

| Encoded action | P0-4 | P0-5 |
| --- | --- | --- |
| Window-scoped drag | Rejected | Simulated |
| Hover over a submenu | Rejected | Simulated |
| Cmd + Shift click | Rejected | Simulated |
| Clipboard text read | Rejected | Simulated |
| Clipboard text write | Rejected | Simulated |
| Exact window focus | Rejected | Simulated |
| Token-based set_value | Simulated | Simulated |
| Horizontal scroll | Simulated | Simulated |
| **Total** | **2/8** | **8/8** |

The baseline already supported a global drag DSL command. The comparison
specifically uses the new window-scoped gesture. Separate mock driver tests
checked scaled endpoints, modifier delivery, focus and both clipboard calls
after approval. A background hover may only move the agent cursor if an app
lacks hover support. The planner must reobserve. Strict background mode
refuses foreground-only actions.

The idle RPC accepts equivalent nonempty AX observations or two consecutive
raw tile changes below 0.8% in a stable window. Synthetic tests cover a
change between samples, persistent motion, unavailable capture, reordered
rows, text and focus changes. Final read-only checks returned AX stability
in 60 and 76 ms on the front window, 123 and 118 ms in Notes and 501 and
499 ms in Antigravity. Full-desktop sampling had previously timed out.
The host waits up to 850 ms for ordinary steps and 1800 ms for transitions.
An AX-stable UI may still have animated canvas content. Timeouts block
dependent input or force a fresh observation. Explicit waits, voice holds
and pointer-yield backoff retain their own timing.

## Reproduction and remaining checks

Run in the isolated worktree with HUD and TTS disabled. Use an isolated
data directory and managed driver sockets. Build and stage the matching
Rust release before the host suite. A P0-4 binary lacks the new RPC and
failed two dependent-input checks against the P0-5 host. Both passed with
the matching signed daemon without changing the assertions.

- Rust passed `cargo test --workspace --offline` and `cargo build --release --offline`.
  The local rust-objcopy debug stripping warning persisted. Staging and
  `codesign --verify --strict` passed with Developer ID team UJ9QW86MZ3.
- The host passed `bun x vitest run --testTimeout=15000 packages/web/server/lib/computer-use/`
  including `computer-use.test.js`, and `bun run check:changed --base e81701dbd2`.
  Two existing React hook warnings remain outside the changed paths.
- The additional model configuration suite passed 441 tests and skipped
  five with `OPENCHAMBER_UNIHUB_MODE=on` for its account-mode fixtures.
  The inherited device mode failed two MiniMax mock speech tests. No
  persistent mode or model configuration was changed.
- A disposable live session is still needed to measure browser extension
  and native action accuracy, modal coverage, and menu effects. No end-to-end
  success percentage is inferred from simulated actions or target counts.
