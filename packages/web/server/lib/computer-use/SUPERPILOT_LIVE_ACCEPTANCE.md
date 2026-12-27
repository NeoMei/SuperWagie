# SuperPilot live macOS acceptance, 2026-12-27

## Follow-up on interrupt latency and speaker rejection

The signed follow-up pairs host `e6151faf63` on `feat/builtin-superpilot` with
standalone engine `f02a6ed`. The sections below this follow-up describe
earlier revisions. All latency figures here use milliseconds.

### When a stop takes effect

Engine `0fc0c9b` publishes speech onset through the existing drain RPC.
The host cancels an in-flight plan or transcription and requests a stop
scoped to that speech event. The daemon accepts the event once, releases
the old task and keeps the new speech. It decodes microphone segments
off the capture loop. A manual stop or a newer utterance invalidates late
results. An onset can preempt work before any words are recognized.
Unrelated speech or a sufficiently loud ambient sound can also preempt it.

The earlier 12-run test on engine `19daeb0` measured 726–2,240 ms from VAD
onset to sending stop, with five values above 1,200 ms. The new measurement
starts before injecting the first fixture audio frame, including leading
silence in the file, and ends at a parsed positive stop response. Each
fresh instance used isolated data and sockets, local SenseVoice 2024-07-17,
real screen watch, a waiting local planner fixture, and ten concurrent
CPU workers on ten logical cores. No network inference was involved.
For the baseline, 300 ms of calibration silence preceded the fixture.
The noise series attenuated speech to 0.22 amplitude and mixed it into
seeded noise for each command. Its timer starts at the beginning of the
30 ms frame that contains the first speech sample after 1 s of noise.

| Test series | Count | Host abort | Confirmed stop | Final local transcript | Confirmations over 1,200 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 停止, 暂停, Stop, four rounds | 12 | 128.8–279.3 | 129.6–291.4 | 924.8–1,126.4 | 0 |
| Same commands at −55, −48 and −42 dBFS noise | 9 | 137.0–334.7 | 141.4–342.3 | 949.2–1,226.8 | 0 |

All 21 runs had exactly one waiting planner call, one scoped stop, one
matching local transcript, no remote ASR request and an idle planner at
completion. Mean time to acknowledgement was 207.6 ms. The slowest
transcript (暂停 at −42 dBFS noise) arrived at 1,226.8 ms. That stop was
acknowledged at 155.2 ms. The synthetic timings exclude microphone capture
and hardware buffering.

### Physical microphone

On engine `f0bfd8b`, a single authorized external microphone attempt under
ten workers produced an onset and a confirmed stop 312 ms after opening.
One segment completed, with no exact local match for the stop command.
The source of the early sound was undetermined. Input was released after
11,567 ms. **This is an inconclusive human trial.** Neither the onset nor
the receipt establishes the requested human speech-to-stop interval.
The harness dropped unrecognized content and kept only timing and counts.

### Built-in speaker comparison

One 3.51 s synthesized phrase per trial was played at 0.20 per-stream gain
on a private built-in speaker queue. A 5.7 s built-in microphone stream
fed the protected signed daemon live, then an unprotected control from the
same in-memory samples. Neither queue changed default devices or system
volume. Both closed after each trial. Audio was discarded. The ordinary
player used a silent WAV of equal duration to signal playback without
routing the phrase to the headphones. Playback was signaled at 690 ms of
captured input. The test checked the full capture, including startup,
plus the playback tail. No output of either run executed as a command.

| Trial | Engine | Protected onset time | Protected commits / queued | Control starts / queued | Envelope correlation | Whole capture |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `0fc0c9b` | 240 | 0 / 0 | 1 / 1 | 0.773 | Failed before playback |
| 2 | interim | 630 | 0 / 0 | 2 / 2 | 0.216 | Early onset and below 0.25 similarity |
| 3 | interim | 240 | 0 / 0 | 1 / 1 | 0.626 | Failed before playback |
| 4 | `f0bfd8b` | 600 | 0 / 0 | 2 / 2 | 0.695 | A loud input preceded playback |
| 5 | `f0bfd8b` under ten workers | none | 0 / 0 | 1 / 1 | 0.663 | Passed |

Trial 4 reached −29 dBFS before playback. The onset preceded the marker
by 90 ms. In trial 5, the acoustic match peaked at 900 ms into the capture.
The unprotected stream triggered at 990 ms. With protection, the player
remained active for at least 4,230 ms after the marker. No protected onset
occurred during playback or its tail in either trial on `f0bfd8b`.
These are limited low-volume observations. All five authorized trials
were used before the subsequent waveform change.

### Offline echo and overlapping speech

Engine `f0bfd8b` learns a fresh floor when a microphone starts, drops
transient minima across startup gaps and retains early speech. Unit tests
cover three device-level traces and 160 combinations of floor, startup
gap and attenuation. A wider offline test then found 60 false starts in
192 loud echo cases with the level gate alone.

Engine `f02a6ed` additionally compares up to 120 ms of microphone input
with the actual PCM16 WAV sent to the player. It fits up to four delayed
copies of the output, including reflections. The gate vetoes interruption
when these explain at least 80% of the candidate energy. The reference
is bounded to 60 s of mono or stereo PCM16 at 8–96 kHz and expires with
the player. Compressed audio, silent or unsupported WAVs and the system
speech fallback retain level, tail and text checks.

An isolated Rust harness compiled the same playback gate and reference
code against the tested audio crate. No audio devices were opened.

| Input | Coverage | Result |
| --- | --- | --- |
| Echo only | Two delay grids, including sub-millisecond offsets, three room levels, eight gains and two reflections | 0 starts and 0 commits in 384 cases |
| Independent strong signal after those cases | 384 | 384 starts and 384 commits |
| Synthesized 停止, 暂停 and Stop over the phrase | Four voice gains, four echo gains, three room levels and four start positions per word | 576/576 onsets and commits, no early starts, latest onset 330 ms |

The mixing test measures detector timing in sample frames. It excludes
transcription and host scheduling. Physical simultaneous speech, a real
cloud planner, and a final-build hardware rerun remain unverified.

### Build and regression checks

- The final Rust workspace passed 60/60 with the offscreen icon fixture.
  The host suite passed 65/65 across nine files. The host changed-file
  check passed with two existing React hook warnings. The existing Vite
  deprecations and rust-objcopy libLLVM warning remain.
- With ten workers, the signed watch probe returned 32 samples with
  p95 0.89 ms and maximum stop 14.08 ms. A stop during local decode took
  0.22 ms. The interrupted result was discarded, with zero late commands.
  A future speech identifier and a duplicate stop both failed as intended.
- Strict signature verification passed for team `UJ9QW86MZ3`. The staged
  binary SHA-256 was
  `1aeba3e1aaf45d1970d5dc215f420c830196691ec5466c4e723b4252cf644742`.
  Source binary, staged executable, configuration and all packaged files
  matched the staging manifest.
- Reproduction commands for the durable host and daemon checks appear
  [below](#repeating-the-local-checks). The timed and mixed fixture
  sweeps used temporary harnesses. No human recordings were kept.

---

## Earlier live checks

The starting revisions were host `139f5370a3` and engine `1472834`. Only
the dedicated host worktree and standalone engine were changed. The tests
used temporary data roots, private Unix sockets and the bundled Cua driver
0.73.7. HUD was disabled. Speech output was disabled except during the
authorized local audio check. No screen or audio was uploaded.
The test planner and remote ASR transports were local stand-ins. The
managed 4789 service was left running as found.

The signed build passed the engine and host suites. The physical microphone
success was measured on the preceding build. The final speaker comparison
kept the queue empty but registered a speech onset. See the
[playback comparison](#built-in-speaker-and-microphone) and
[latency measurements](#audio-path) for the remaining limits.

## Changes and checks

All host files are in this directory. Each host source change also updates
`DOCUMENTATION.md`. Engine paths are relative to its repository.

| Revision | Files | Behavior |
| --- | --- | --- |
| Engine `567cb1d` | crates/superpilot-daemon/src/rpc.rs, tools/watch_latency.py | Skip missed watch ticks. Capture, mask, hash and compress outside the shared state lock. Discard work after watch cancellation. |
| Host `b9740dbc49` | superpilot-runtime.js, computer-use.test.js | Stop pending planning reads before lifecycle queries. Prevent a cancelled JSON retry and report an unconfirmed stop honestly. |
| Host `261da737eb` | superpilot-runtime.js, computer-use.test.js | Poll for a local stop while an older utterance awaits remote transcription. Invalidate late replies and limit the pending queue to four utterances. |
| Engine `42d1624` | crates/superpilot-daemon/src/rpc.rs, crates/superpilot-daemon/src/mcp.rs, tools/watch_latency.py | Release state during injected audio decoding. Check the microphone generation, interrupt and speech onset before publishing transcripts and pre-warmed frames. |
| Engine `1a2351b` | crates/superpilot-capture/native/ax_inspect.m | Alternate the front and back of wide sibling lists without changing the node count or time budget. |
| Host `2f2430603e` | superpilot-tools.js, superpilot-tools.test.js, superpilot-loop.test.js | Verify the approved foreground owner before sampling idle state and requesting a fresh GUI observation. |
| Host `b0f7727e84` | superpilot-runtime.js, index.js, computer-use.test.js | Bound the wait for a stop receipt and the status refresh. Suppress ASR fallback after cancellation. |
| Engine `19daeb0` | crates/superpilot-daemon/src/tts.rs | Preserve speech onset while idle and keep the real playback tail intact. |
| Engine `7336dee` | crates/superpilot-daemon/src/rpc.rs, crates/superpilot-daemon/src/mcp.rs | Share the acoustic playback check across both inputs. Keep close speech during the player's drain window. |

- Rust workspace tests passed 53/53 including the offscreen icon fixture.
  The staged arm64 engine passed strict Developer ID verification for
  UJ9QW86MZ3. The release and staged hashes match the manifest. The signed
  executable SHA-256 is
  `9bb16dc0dd961931bf18e092c8503d2bbec300f9be713442f9dc1e9feedd2aaf`.
  The pre-existing rust-objcopy warning for libLLVM during build-script
  stripping persists.
- The final host run passed 64/64 in nine files, including 19 cases in
  `computer-use.test.js`. The earlier run passed 63/64 because the focus fixture
  lacked a metadata-only observation. The fixture now supplies that read
  separately. The verifier still has to see the fresh third image.
- `bun run check:changed` passed on each host source set. Two existing
  unrelated React hook warnings remain. Test runs excluded global CLI
  shims from PATH and used one worker.

## Interruptions under contention

The previous model test spent its 1.2 second budget waiting for the first
model request. A cold capture alone could exceed it. That failure did not
measure cancellation. The revised tests wait for an actual in-flight
request (up to eight seconds) and enforce 1.2 seconds **from interruption**
to cancellation. A separate test holds the first inspection and status
sockets open. It requires the host to close the read and send stop within
1.2 seconds without submitting the picture. A third test blocks the ASR
response and supplies a later local stop in a batch. No stale transcript
may restart the loop. The original readiness condition is no longer a
release assertion. There is no 1.2 second guarantee for the first image.

| Test | Before | After |
| --- | --- | --- |
| Passive watch at 120 ms, 32 mixed status and stop RPCs | P95 582.43 ms, slowest stop 505.78 ms | P95 20.39 ms, slowest stop 66.27 ms on the watch fix |
| Same watch, ten busy processes and workspace checks on the AX build | No matched baseline | P95 15.49 ms, slowest stop 114.47 ms |
| Same watch, ten busy processes on the idle speaker fix | No matched baseline | P95 1.67 ms, slowest stop 14.75 ms |
| Same watch, ten busy processes on the final signed build | No matched baseline | P95 12.30 ms, slowest stop 31.56 ms |
| Stop racing local utterance completion | Waited 466 ms for 487 ms of decoding | 0.24 ms on the final loaded build, interrupted response, zero late commands |
| Interrupt during cold inspection with status held | Timed out | Passed |
| Replaced model request across the retry delay | Three requests for two commands | Two requests, first aborted |
| Local stop during remote ASR stall | Timed out | Passed, late response discarded |

Holding the status socket open after stop dispatch reproduced a second
1.2 second timeout. The revised test keeps it blocked until teardown.
It verifies the full return with a real receipt, a missing voice receipt
and a missing emergency receipt. The host allows 800 ms for confirmation
and 120 ms for the status refresh. It marks stale metadata and reports
unconfirmed stops without replay. An in-flight write can still finish.
Blocking ASR binding resolution reproduced a second transcription after
cancellation. The test now counts one request across both interruptions.

The four focused cases passed three consecutive rounds with ten independent
CPU workers on this ten-core Mac. Load from other processes varied. These sample
measurements do not provide worst-case bounds. The watch still serializes
the final archive write and metadata update. The cancelled read socket
discards the result. An OS capture already underway may finish. Write
receipts remain connected to avoid speculative replay.

### Audio path

The host runtime and signed engine also ran with an isolated copy of the project's
2024-07-17 SenseVoice int8 model, the installed Sherpa library, real VAD,
real screen watch and 16 kHz synthesized PCM in 30 ms chunks. A local
stand-in held the first model request. The microphone start was intercepted
in this test so only the known PCM could enter the pipeline. With ten CPU
workers each command produced one model request, one stop acknowledgement
and zero remote ASR requests.

| Command | Onset to stop RPC, ms | Decode completion to abort, ms | Decode completion to stop RPC, ms |
| --- | ---: | ---: | ---: |
| 停止 | 1195 | 78 | 79 |
| 暂停 | 1075 | 96 | 97 |
| Stop | 817 | 92 | 93 |

The onset values include the rest of the spoken phrase, silence detection,
decoding and scheduling. The table shows the final signed revision.
On `19daeb0`, four rounds of the same three commands produced 12
confirmed stops. The onset-to-send range was 726 to 2,240 ms. Five
of 12 exceeded 1.2 seconds from onset. Abort after decode took 5 to
91 ms and sending stop took 7 to 91 ms. All three final-build probes
also passed. These samples establish cancellation after recognition.
They do not establish a fixed time from the start of speech.
Both the 2024 and 2025 local models transcribed the separately synthesized
停一下 as 听一下. That ambiguous phrase was deliberately kept distinct from
a stop command.

The physical test used the default CoreAudio route with unchanged
volume. A later check identified an external microphone and headphones.
The route during this early check was not independently confirmed.
A local 3.51 second fixture played via the daemon. Playback
and tail lasted 4.98 seconds and produced zero accepted echo commands.
Playback of an independent command through the same output did not
reliably produce an utterance. One background synthesis attempt missed its
wait window. The pre-rendered rerun and a separate 暂停 trial did not yield
a matching completed command. These physical checks used the locally
available 2025 model initially and the configured 2024 version in the
last trial. No microphone audio or ambient transcript was retained.

An eight-second near-field window registered no speech. A second
ten-second window on the external microphone detected two starts and
zero committed commands. The observed peak was -35.5 dBFS. The native
path checked the playback tail before every frame. Calling
`stop_for_barge_in` on speech onset inserted a 120 ms tail even with no
active player. The next frame reset the detector. The equivalent unit test
reproduced one start and zero commits. It now gets one start and one
commit, with the speaker both enabled and disabled. The second regression
test preserves the timestamp of a real playback tail.

On signed engine `19daeb0` the external microphone test under existing
system load produced one onset, one completed stop utterance, one
cancelled local planner request and one confirmed daemon stop. The
one-minute load average at activation was 58.67. Microphone shutdown
was confirmed at 1,551 ms. From delivery of the local transcript, abort
took 6 ms and sending stop took 7 ms. There was no remote ASR request.
The test harness passed only exact local stop matches to the host and
discarded audio payloads. No human voice was recorded to disk. This was
a real microphone against a waiting test planner with no concurrent TTS.
The subsequent shared playback change was rechecked with synthetic
commands, without another human microphone trial.

### Built-in speaker and microphone

To avoid altering the user's headphone route, an isolated CoreAudio
test selected the built-in devices only on its own two queues. The local
3.51 second fixture played at 0.20 per-stream gain. Input stayed in memory.
The 10 ms RMS envelopes correlated at 0.702. Peak and baseline levels
were -26.9 and -50.3 dBFS. Two segments entered an empty-history control.
Registering just the spoken text reduced that to one queued segment.
Its origin could not be determined without retaining speech. No queued
segment was executed. The input stream API lacked the native playback
check. Text history alone is insufficient to establish echo rejection.

With silent playback active, a split synthetic signal previously
produced two speech starts, two commits and an unwanted player stop.
On `7336dee` it produced zero starts and zero queued utterances and the
player remained active. A louder sustained interruption then produced
one start and one commit. A separate synthetic timing comparison also
gave one queued utterance without protection and zero with protection.

The second physical check on `7336dee` used one authorized playback
and one capture on the built-in devices. Both queues closed. The capture
stayed in memory and was discarded after the comparison. The two runs
fed the same input to the signed daemon in 30 ms chunks. A silent player
marked the playback interval in the protected run, starting at 600 ms.
The test used a local replay of physical audio, with no model call to an
external service. It did not include simultaneous human speech.

| Same physical input | Speech starts | Completed segments | Queued commands |
| --- | ---: | ---: | ---: |
| No playback protection | 1 | 1 | 1 |
| Playback protection | 1 | 0 | 0 |

**The zero-command check passed. The stricter zero-onset assertion failed.**
The peak was -31.2 dBFS with a -49.0 dBFS baseline. Envelope correlation
was 0.669 at a 1,170 ms offset. Each 30 ms frame contains three aligned
10 ms measurements. Even allowing for rounding, its energy stayed below
the -29 dBFS minimum for interrupting an active player. The counter
included the time before and after playback. It did not timestamp the
event, so the cause cannot be established. A future test should log
onset time relative to player start, playback state and whether playback
was interrupted. The clip cannot be reexamined.

The terminal disconnected during the final check. The saved metrics
include closure of both audio queues. A separate read afterward matched
the original default input, output, volumes and mute state. No extra
playback was used to recover the result.

## Native applications

The three application checks used token-targeted `cua_steps` calls on the signed engine using the
private resident driver. A fresh driver observation checked the effects.
The target rows were selected by the test harness. The results measure
delivery to the chosen controls. Autonomous model accuracy was outside
the scope of the check.

| Application | Real action and independent check |
| --- | --- |
| TextEdit | Wrote a mixed Chinese and English marker into an empty temporary document, read back the value, invoked its close button and checked the saved file. |
| Notes | Opened search, wrote an isolated marker to the search field, read it back and pressed Cancel. The field cleared. No note body action was issued. A lost foreground check blocked one attempt before dispatch. |
| System Settings | The driver exposed the placeholder as the search value. A direct AX probe confirmed the actual field was empty. After writing the marker both reads matched. Cancel restored an empty AX value. No preference was changed. |

The app checks used the first signed watch fix. Later builds exercised
the same pinned driver with the window and focus fixtures.

An AppKit fixture placed 96 sidebar buttons beside a main editor and a real
sheet with a search field and an action button. Five of six earlier frames
included all three targets. After alternating traversal order, all six
ordinary and all six loaded frames included the three controls.
The six inspection times ranged from 651 to 1,114 ms before, 257 to
529 ms after, and 240 to 668 ms after under load. OCR deferral and
background work differed, so timing changes cannot be attributed solely
to traversal order. Each final frame contained 92 numbered targets.
The test used a real AppKit fixture. No live Feishu or DingTalk workspace
was accessed. An earlier cold launch could return
only one target. A changing foreground was excluded by specifying the
fixture PID. A separate dense screen without the sheet yielded Chinese,
English and digits on full OCR (105 observations in a 2,722 ms RPC).
Both speculative passes deferred OCR under load. No 120 ms guarantee
or hardware Neural Engine placement was established.

Single-use JXA and AppleScript focus approvals were exercised between
two disposable AppKit processes using the actual scripts and SafetyGate.
The harness required a fresh image, the expected PID and fixture AX
content. Both ultimately passed. Both consumed tickets refused reuse.
One early attempt sampled the prior owner and returned window_changed.
Another lost focus and correctly withheld success. No focus action was
automatically replayed.

Per the requested local scope there was no real UniHub inference,
clipboard mutation or invocation of personal shortcuts. The existing
[follow-up record](SUPERPILOT_FOLLOWUP_VALIDATION.md) covers simulations
and browser checks. The isolated service returned 401 to an unauthenticated
status request and was left untouched.

## Repeating the local checks

From the engine checkout, set `PILOT` to the signed executable inside the
isolated host's `packages/electron/resources/superpilot`. The second probe
also needs the local model directory in `SUPERPILOT_SENSEVOICE_DIR` and
the installed library in `SUPERPILOT_SHERPA_LIB_PATH`. Use a synthetic
stop fixture. No microphone is opened by either command.

```sh
python3 tools/watch_latency.py "$PILOT"
python3 tools/watch_latency.py "$PILOT" /path/to/stop-16khz-mono-pcm16.wav
```

The full host regression used the following command from the isolated
worktree with private temporary data and no global CLI wrappers.

```sh
SUPERPILOT_HUD_DISABLED=1 SUPERPILOT_TTS_DISABLED=1 \
bun x vitest run --maxWorkers=1 --testTimeout=30000 packages/web/server/lib/computer-use/
```
