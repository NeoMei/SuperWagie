# SuperPilot follow-up validation on macOS arm64

This pass starts at host `cbb2264555` and engine `a3b9d31`. The earlier
[P0 record](SUPERPILOT_P0_VALIDATION.md) and
[integration record](SUPERPILOT_INTEGRATION_VALIDATION.md) describe the
first implementation, the pinned driver decision and the simulated
comparisons. The new checks used private temporary data, sockets, a separate
loopback port and a disposable browser profile. HUD and TTS were disabled.

The final signed build passed **49 engine tests and 60 host tests**.
The live interruption deadline remains sensitive to machine load. Native
write accuracy on real applications is still unmeasured.

## Changes

Host paths are relative to this directory. Each implementation commit also
updates `DOCUMENTATION.md`. Engine paths are relative to `SuperPilot/crates/`
unless otherwise indicated.

| Task | Host | Host files | Engine |
| --- | --- | --- | --- |
| P0-1 | 70ebdba9ad | superpilot-browser.js, superpilot-browser.test.js | 284ba49 in superpilot-router/src/lib.rs |
| P0-2 | e7cc716e40 | superpilot-native.js, superpilot-native.test.js, superpilot-gestures.js, superpilot-gestures.test.js | e192892 in superpilot-router/src/cua.rs |
| P0-4 | Engine only | None | 3ac6a9c, 70783f1 and 1472834 in superpilot-daemon/src/rpc.rs, superpilot-capture/native/ax_inspect.m, superpilot-capture/native/sck_capture.m, superpilot-capture/src/lib.rs, superpilot-capture/src/macos.rs and superpilot-capture/tests/prepared_capture.rs |
| P1-3 | 2abfe529df | superpilot-assert.js, superpilot-loop.test.js, superpilot-runtime.js | None |
| P1-4 | a4255932ec | superpilot-batch.js, superpilot-loop.test.js, superpilot-runtime.js | None |
| P2-1 | d7a12518fe | superpilot-tools.js, superpilot-tools.test.js | None |
| P2-2 | d809165f4d | superpilot-loop.test.js, superpilot-runtime.js | 2e0d720 in superpilot-capture/src/icons.rs, superpilot-capture/src/lib.rs, superpilot-capture/tests/icon_gaps.rs, superpilot-daemon/src/rpc.rs and the engine root OMNIPARSER_EVALUATION.md |

## Before and after

| Controlled scenario | Prior implementation | New behavior |
| --- | --- | --- |
| Agent tab navigates but reuses a ref and label | An absent URL on both snapshots could pass the check | The agent tab listings bracket each snapshot. A changed URL stopped the click in Chromium |
| Approved browser open, snapshot omits URL | Could never reach final verification | A matching fresh tab URL reaches the verifier. A redirect is rejected |
| Ambiguous or disabled native control | Could become a numbered pixel target | Numbered input and drag endpoints fail closed |
| Stale set_value and a newly populated field | A unique role and label could rebind the write | A replacement requires the fresh field to be provably empty |
| Bound background window disappears | Desktop pixels could be paired with unrelated process metadata | The capture fails. A masked or mismatched process cannot supply AX, OCR or driver observations |
| Old frame or switched app during completion | A different frame id could pass | A newer stored frame must match both process and window |
| Missing visual diff, reused or swapped handles | Some speculative tails remained eligible | Only disjoint fresh handles and a bounded measured diff allow the next step |
| Offscreen toolbar with 16 system symbols | No supplemental hints in the running application | 16 local shape hints matched the 16 centers with no extra proposals on this fixture |

## Capture and interruption

The macOS path encodes masked RGBA with ImageIO. The portable encoder remains
available on other platforms and if ImageIO fails. A forced capture starts
compression on the existing blocking worker while the accessibility and
driver reads run. The daemon still serializes the tile gate and archive write.
A fresh marked image uses the original pixels. A cached JPEG is decoded only
if a badge will be drawn. The final engine preserves the original AX
traversal floor and the original 60-item menu scan.

An intermediate build (`70783f1`, signed `a74d602b3e88`) checked the AX
deadline after eight visited nodes and gave menu discovery a shared 120 ms
budget. In three matched alternating pairs, median AX counts changed from
69 to 8, menu items from 60 to 8 and numbered targets from 58 to 2. Median
wall time changed from 1,246 to 1,129 ms. Seven pairs failed the matching checks
and were excluded. An earlier attempt had only one matched pair, which was
slower on the intermediate build (1,487 to 2,095 ms). The sample is too
small for a trend, but the loss of controls was enough to remove those
limits. The native AX file now matches `2e0d720` byte for byte.

These single read-only samples used signed builds `55c23972d9a6` and
`0f38a98a98cb`, one fresh socket per build. Dry run was enabled, driver
inspection disabled. The timing probe kept counts and timings only. The visible
content changed and the machine was heavily loaded. This is diagnostic
evidence only. Exact screen content and AX availability can change even
between two reads of the same window.

| Forced read | Earlier, ms | Latest, ms | Earlier AX / OCR / menus | Latest AX / OCR / menus |
| --- | ---: | ---: | --- | --- |
| Cold first pass | 6592 | 1110 | 16 / 0 / 56 | 4 / 0 / 55 |
| Metadata | 85 | 8 | 0 / 0 / 0 | 0 / 0 / 0 |
| AX and menus | 730 | 51 | 16 / 0 / 56 | 4 / 0 / 55 |
| JPEG | 2317 | 700 | 0 / 0 / 0 | 0 / 0 / 0 |
| AX, badges and JPEG | 4694 | 747 | 54 / 0 / 56 | 4 / 0 / 55 |
| Full OCR | 3617 | 964 | 43 / 40 / 56 | 4 / 20 / 55 |
| Another first pass | 2538 | 976 | 19 / 0 / 0 | 4 / 0 / 55 |

For a closer comparison, two private daemons each warmed up once. Six
additional first-pass pairs alternated observation order on the same
process, window id, image size and capture bounds. These runs used a live
window, disabled driver inspection and left first-pass OCR enabled.

| First-pass measure | Earlier | Final |
| --- | ---: | ---: |
| Median RPC elapsed, ms | 796.5 | 728 |
| Range, ms | 777–811 | 546–736 |
| Median AX elements | 144 | 122.5 |
| Median menu items | 60 | 60 |
| Median numbered targets | 92 | 88.5 |
| OCR deferred | 6/6 | 6/6 |

The recorded median was 68.5 ms lower. Target counts still vary with the
live content and AX deadline. Counts measure availability, not correct
clicks. No matched pair yielded first-pass OCR text.

## Browser and native checks

The official BrowserSkill 0.6.0 Chrome extension archive matched the GitHub
release digest `9013b8b58b32d936c9b25ca7a002fa98d68be4f3b9690983c373aceb5dcc6d9e`.
A headless Chrome for Testing instance loaded that extension and connected
to a separate 0.6.0 daemon. A loopback page exposed a search box, two links
and a select control. The check inspected the resulting field value, Enter
handler output, selected value and location hash. It also navigated within
the same tab without changing the link label or id and verified rejection
of the old action. No user tab was borrowed.

The real 0.6 snapshot omitted the URL. Later runs under heavy concurrent
load also produced uncertain receipts. The instrumented CLI reported a
three-second RPC timeout. The new timeout is six seconds within the outer
eight-second host RPC. Unknown effects still stop the loop. Independent
runs use a fresh profile and page.

The final Developer ID build on a fresh profile passed all four
`browser_skill_dom` calls. Observed form content matched the Chinese and
English input, the Enter handler received the same string, the select value
was HZ and the hash was #second. A separate same-tab hash change invalidated
the earlier ref. This test exercised the host browser helpers with the
extension and signed router. It did not use a live model or a public site.

The pinned native driver 0.73.7 enumerated an unordered AppKit test window,
text field and button. Attempts on that hidden fixture returned focus and
window-scope errors. A refusal can have an executed count of one even at
failed step zero. No successful native input is inferred from that receipt.
The router keeps the no-replay rule for uncertain writes. The fixture stayed
invisible, although AppKit reported an active process during the experiment.
No input was sent to a user's application. Real Notes, TextEdit, System
Settings, live modals and physical mouse interactions remain unmeasured.

## Other acceptance cases

The [integrated dry-run comparison](SUPERPILOT_INTEGRATION_VALIDATION.md#before-and-after)
records the original baseline. The changing task budget rose from 12 to 24
rounds, the latest request kept four images instead of one, and the
unchanged-screen loop stopped after two identical actions instead of 12.
These are controlled counts. They do not estimate a success rate on user apps.

## Results and remaining risks

- `cargo test --workspace --offline -- --include-ignored` passed 49 tests on
  macOS arm64 with `SP_ICON_FIXTURE` set to the generated 16-symbol PNG.
  The latest run includes the odd-sized ImageIO channel and blackout check,
  lazy badge loading and forced versus gated archive integration.
- The release passed strict Developer ID validation for team UJ9QW86MZ3.
  Both the release and staged binary digests match the staged manifest.
  The signed SHA-256 is
  `0f38a98a98cb80be8ce1be96d9c5a99f38222607707077c5e4db2a5fd3472bf3`. The existing
  rust-objcopy warning about libLLVM during build-script stripping remains.
- `bun run check:changed --base cbb2264555` passed on the host source set
  with two existing React hook warnings. No host source changed afterward.
- The signed dry run simulated all eight actions, including drag, hover,
  modifier click, both clipboard operations, window focus, set value and
  scroll. A read-only idle check reported AX stability in 162 ms. Under
  heavier load the earlier probe timed out and did not claim stability.
  The mock driver received background, foreground, background. The signed
  RPC kept four images across 24 pairs. One ticket was restricted to the
  intended mode and refused on reuse. No approved script or shortcut ran.
- The full host command was `bun x vitest run --maxWorkers=1 --testTimeout=30000 packages/web/server/lib/computer-use/`.
  The signed runs used a private data root and a PATH without the machine's
  global CLI shims. An earlier run found the system BrowserSkill port busy.
  Browser and native coverage are described separately above.
  The intermediate build passed 57/60 and 58/60. The first
  timed out in capture and inspection. The second recovered capture. A
  focused rerun recovered the UniHub inspection case. A clean environment
  then passed 59/60.
- On the intermediate build, the original interruption test did not see the first model
  request within its 30 polls of 40 ms. A separate diagnostic waited for
  the first request before interrupting. The asynchronous response took
  249 ms and the first model request started after 3,683 ms. The new
  command cancelled it in 164 ms and the final reply matched. This isolates
  cancellation from readiness. The repository test and its window are unchanged.
- On final engine `1472834`, two full runs passed 59/60 with the same
  readiness miss. A direct diagnostic measured 2,337 ms to first data on
  the initial inspection, 2,425 ms to the first model request and 18 ms
  from the new command to cancellation. The reply was correct. The original
  `computer-use.test.js` then passed **17/17** in a separate unmodified
  run (22.30 seconds). This is a load-sensitive timing risk.
- The final full run passed **60/60 across nine files** in 17.69 seconds,
  including the original interruption test. The last two passing runs used
  an isolated environment with only system tools, Bun, Node, the temporary
  paths and the HUD, speech and telemetry switches. No assertions, inner
  polling intervals or RPC timeouts were changed to obtain these results.

The toolbar test uses one generated layout. The separate engine report
`SuperPilot/OMNIPARSER_EVALUATION.md` records 14 of 16 matches with 18
extra proposals in the 640-pixel Core ML trial. Actual Neural Engine
execution was not confirmed. The full detector remains disabled. The local
center matching rule differs from the Core ML box scoring rule. The lightweight hints require
nonempty AX and OCR observations and are consumed only by the existing
visual grounder. There is no automatic icon click. No OmniParser weights or
AGPL runtime were added. Deferred OCR can still leave a sparse window without
text on the first planning turn. No 120 ms Chinese OCR guarantee follows
from these tests. Real UniHub model accuracy, live voice and speaker echo,
clipboard effects and irreversible shortcuts were outside this isolated run.
