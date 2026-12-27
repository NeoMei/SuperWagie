# SuperPilot integration validation, 2026-12-27

The host branch `feat/builtin-superpilot` started at `1cfeaed491` with
18 source and documentation files awaiting commit. All ten handoff patches
passed SHA-256 and sequential application checks against a temporary Git
index. The resulting file contents matched the working directory byte for
byte. Commits preserve the handoff boundaries. This pass also corrected
first-pass OCR scheduling and restored conversational answers after barge-in.

The standalone engine started this pass at `148109c`, which already included
the parallel Rust work listed below. Its final executable source is
`71f371d`. The icon experiment is offline and has no release dependency.
Only the isolated worktree was staged. The live service and main product
worktree were left alone.

See [P0 validation](SUPERPILOT_P0_VALIDATION.md) for the original P0 changes, driver limits and read-only measurements.

## Change map

All host source changes include `superpilot-runtime.js` and
`DOCUMENTATION.md` in this directory. The table adds the remaining host files.
Engine crate paths are relative to `SuperPilot/crates/`. The offline report and tools are relative to the engine repository root.

| Step | Host commit | Other host files | Engine changes |
| --- | --- | --- | --- |
| P0-1 | 202297f19e | superpilot-browser.js, superpilot-browser.test.js | Already in b14ebf8 |
| P0-2 | 9a9fe02644 | superpilot-native.js, superpilot-native.test.js | bc49ec2, 9ae8ce1 in superpilot-router/src/cua.rs |
| P0-3 | fb7cf077e2 | superpilot-native.js, superpilot-native.test.js | Already in f185e3f |
| P0-4 | 2a094a34a8 | superpilot-gestures.test.js | f31481e in superpilot-capture/src/lib.rs and 71f371d in superpilot-daemon/src/rpc.rs |
| P0-5 | 2be428e50d | superpilot-gestures.js, superpilot-gestures.test.js | Already in fda1ab3 |
| P1-1 | b5f3bd61dc | superpilot-trajectory.js, superpilot-trajectory.test.js | 3119525 in superpilot-brain/src/lib.rs and superpilot-daemon/src/rpc.rs |
| P1-2 | 89f61ec88c | superpilot-budget.js, superpilot-budget.test.js | Host only |
| P1-3 | 0a1bc36710 | computer-use.test.js, superpilot-assert.js, superpilot-loop.test.js | Host only |
| P1-4 | 9abb2a445a | computer-use.test.js, superpilot-batch.js, superpilot-loop.test.js | Host only |
| P2-1 | 15bec2b4a9 | superpilot-loop.test.js, superpilot-tools.js, superpilot-tools.test.js | 3d6c7f7 in superpilot-input-guard/src/lib.rs, superpilot-input-guard/src/tools.rs and superpilot-daemon/src/rpc.rs |
| P2-2 | Engine only | None | 148109c in superpilot-capture/tests/icon_gaps.rs and a3b9d31 in OMNIPARSER_EVALUATION.md, tools/icon-evaluation/fixture.m and tools/icon-evaluation/probe.py. |

## Checks

- The release passed strict Developer ID validation for team UJ9QW86MZ3.
  The source and signed executable hashes match the staged manifest.
  The signed executable SHA-256 is
  `74cb188d318e0047981a635623f62c86de75af2c4e44ac0ee210ddaddf002f4c`.
  The existing local rust-objcopy debug stripping warning persists.
- `cargo test --workspace --offline` passed 41 tests. The host command
  `bun x vitest run --testTimeout=15000 packages/web/server/lib/computer-use/`
  passed 54 tests across nine files, including all 17 original integration
  cases. The handoff run had six integration failures. With a matching
  engine and working sockets, one failure remained in the barge-in case.
  A conversational response had incorrectly required GUI proof, and the
  first model request could also miss the existing 1.2 second check.
  The fixes kept the original barge-in assertions. Host load can still
  affect timing. The release build and tests used private data paths,
  isolated sockets, `SUPERPILOT_HUD_DISABLED=1` and `SUPERPILOT_TTS_DISABLED=1`.
- `bun run check:changed --base 1cfeaed491` passed on the full host delta
  with two existing unrelated hook warnings. The checked file hashes were
  verified before committing each slice. Each intermediate Git tree was
  compared with its planned content. Tests used the integrated source set.
- Signed RPC checks verified a four-image budget for a 24-pair transcript
  without writing to MCP memory. A separate local tool ticket was refused
  in guide, dry run and background modes, accepted once in SmartHybrid
  and refused on reuse. No real script or shortcut was executed.
- The final signed engine repeated all eight dry-run actions successfully.
  The mock driver received background, foreground, background. The DOM
  fixture received the search query, Enter and the click on the second link.
  The pinned Cua version remains 0.73.7.

## Before and after

The baseline values come from the parallel handoff's offline comparison at
`1cfeaed491`. The current values are covered by the host loop tests. The
first three scenarios use dry run and the others use simulated SmartHybrid.

| Controlled case | Before | Integrated |
| --- | ---: | ---: |
| Planner rounds on a changing compound task | 12 | 24 |
| Images in the last planning request | 1 | 4 |
| Identical Tab actions on an unchanged screen | 12 | 2 |
| Unverified success reported | Yes | No |
| Writes issued after expected first edit in a two-field plan | 1 | 2 |
| Writes issued when first edit diverged | 1 | 1 |

## Boundaries

No real browser extension, application edits, clipboard access, external
model calls or system automation were exercised. The counters above describe
controlled behavior. They cannot establish a live task success rate.

Sparse or modal visual observations now wait up to 700 ms from capture start
for first-pass OCR, down from 2300 ms. Busy OCR skips the speculative read.
A late result is discarded. Text-only and corrective reads still wait for
full OCR. More fallback to the clean image is possible on slow screens.
No 120 ms Chinese OCR claim is supported.

An independent completion call can add latency and model cost. It can still
misinterpret a visual result. The limited local tool catalog requires approval,
and a shortcut may have irreversible effects. Tool timeout cannot undo them.
The experimental icon detector remains disabled. No weights, converted models,
or conversion packages are bundled with the product. In the single synthetic
16-icon test at confidence above 0.10, the 640 model covered 14 centers and
returned 18 unmatched boxes. The 320 model covered 10 centers with 15
unmatched boxes and returned one box on a blank canvas. Both measurements
allowed CPU and Neural Engine execution. The Core ML plan estimates device
placement. Actual ANE utilization remains unverified.
