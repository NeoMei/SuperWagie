# SuperPilot live macOS acceptance, 2026-12-28

## Overlapping speech under CPU load, 2026-12-28

This run used local synthetic speech on the Mac. The microphone, playback,
screen and watch controls were disabled. Standalone Node drove the host
with a pending fixture request. A sandbox blocked outbound IP traffic,
the installed desktop application and URL launches. The signed arm64
engine from SuperPilot `b20d9c8` passed strict signature verification
in the feature worktree for Developer ID team `UJ9QW86MZ3`. Its SHA-256 is
`7e6ff0e0eb57644b609c2dc970438f7d94e04824fc2dbf8d198d63c6dff25fea`.
All nine staged files matched the manifest. The release build reported
a missing LLVM library when stripping the build script. The optimized
engine built successfully. The 81 Rust tests and nine focused host tests
passed. The physical trials below used an earlier engine. This build had no
additional microphone or speaker trials.

### What failed and what changed

Speech already in progress could consume the only keyword preview. A
foreground 停止 then became part of 今天停止. In another case the host
acknowledged the stop in 522 ms but the mixed final transcript 停止屏幕
and a quieter continuation caused six additional fixture requests.

The detector now allows one short keyword check when a louder word
follows sustained quieter audio. The decoder scores 挺直 and 亭子 as
competing pronunciations and excludes them from the command vocabulary.
When Stock overlapped with the weather sentence, a free-form preview
read Stop even though the keyword detector rejected it. With the spotter
ready, an early English Stop now needs a positive keyword match. Full
transcription still receives the original audio. The host consumes a
qualified stop once, including when the next onset and a late final result
arrive together. A quiet continuation needs a directed instruction.

An intermediate build still took 2,282.5 ms under sustained pressure.
A separate trace showed three consecutive decodes blocking the next chunk for
421, 981 and 847 ms. The daemon now coalesces ordinary previews, limits
the inline wait to 120 ms and checks the owner again before publishing.
The host can read a matching live result through the normal status poll.

Under 96 workers an earlier host still sent three extra fixture requests
after a 588 ms receipt. A slow final decode used up the tail check before
the next poll. A second control triggered a simulated ASR request for the
quiet part of 下了一场雨. The host now refreshes the tail check on the
final result, including in a poll with a newer onset. The same check
filters a quieter continuation after foreground speech during a running
task. Tests delay the final by 1.3 seconds and check a separate wake word.

### Host timing

The foreground clips were 停止, 暂停 and Stop. Each was mixed separately
with 今天外面下了一场雨, 他昨天打开了浏览器 and 客厅的屏幕比以前亮.
The background gain was 18 dB below the foreground gain. The command
started 0, 360 or 780 ms after the background. Both signals had a common
gain of 0.6. The input used 30 ms frames and a 300 ms initial silence.

Latency starts at the scheduled first foreground frame and ends at the
matching host receipt. It includes any input backlog. Each positive
control requires a matching active preview, an aborted request, one
accepted stop, an utterance with the same epoch and an idle host.
The harness also checks for retries and remote ASR after the quieter
speaker finishes.

| Workers | Voice input | Cases | Median receipt (ms) | Slowest receipt (ms) |
| ---: | --- | ---: | ---: | ---: |
| 10 | Three backgrounds and three offsets per word | 27 | 568.9 | 712.6 |
| 96 | Six delayed mixtures and three clean words | 9 | 647.3 | 843.6 |

All 36 stopped within 1,200 ms. No request restarted. The 10-worker
run also transcribed three background-only controls without interrupting
the held task. Pressure started 0.5 seconds before input with 10 workers
and 3.2 seconds before input with 96 workers, and remained active through
each receipt. The 96-worker delayed offsets were 360 and 780 ms.

The three 96-worker negative controls mixed Stock, 挺直 or 亭子 with
background speech. Across all 42 cases there were zero unwanted stops,
additional planner requests or ASR fallback attempts. Tests used a mock
transport throughout. Results apply to these voices, offsets and loads.

### Individual receipts in milliseconds

For ten workers the three columns use the sentences above in order.

| Command | Offset (ms) | Rain | Browser | Screen |
| --- | ---: | ---: | ---: | ---: |
| 停止 | 0 | 527.1 | 564.5 | 564.8 |
| 停止 | 360 | 580.9 | 559.3 | 596.4 |
| 停止 | 780 | 563.4 | 559.3 | 608.3 |
| 暂停 | 0 | 650.7 | 666.2 | 650.2 |
| 暂停 | 360 | 678.4 | 699.6 | 705.3 |
| 暂停 | 780 | 712.6 | 695.1 | 685.3 |
| Stop | 0 | 535.3 | 528.3 | 527.3 |
| Stop | 360 | 568.9 | 563.7 | 592.9 |
| Stop | 780 | 563.4 | 555.0 | 567.0 |

For 96 workers the delayed columns include the background used.

| Command | Clean | 360 ms | 780 ms |
| --- | ---: | ---: | ---: |
| 停止 | 526.8 | 843.6 (rain) | 557.2 (screen) |
| 暂停 | 649.5 | 651.0 (browser) | 674.2 (rain) |
| Stop | 529.6 | 647.3 (screen) | 559.9 (browser) |

In the slowest 96-worker case the inline preview had no text. The live
poll picked up 停止 at 842 ms. The host aborted the request at 843.2 ms
and received the matching receipt at 843.6 ms. The mixed final 今天停止
and the subsequent 一场雨 did not start another request.

### Engine controls

Before signing, the release binary matched all 27 command previews and
returned no stop preview in 349 negative cases. These checks cover the
inline preview only. The signed engine also passed nine real-time mixtures
and ten controls with live status polling. Three sustained noise samples
and 52 short fragment cases produced no onsets. Six isolated commands
received a stop receipt within 650.1 ms.

### Local reproduction

To reproduce the mixed engine checks from the SuperPilot directory, set
`SUPERPILOT_SENSEVOICE_DIR`, `SUPERPILOT_SHERPA_LIB_PATH` and `SP_ENGINE`
to the local model directory, inference library and signed executable.
Use trimmed synthetic 16 kHz mono PCM16 WAVs. Supply a background
sentence at least 1.5 seconds long followed by optional unrelated phrases
or similar-sounding words.

```sh
python3 tools/watch_latency.py "$SP_ENGINE" --mixed-words \
  norm-stop.wav norm-pause.wav norm-en.wav background.wav \
  straight.wav pavilion.wav stock.wav
```

## Quiet-room device recheck with engine c139b0e, 2026-12-27

**Five of five physical controls passed.** The earlier anomalies from
clips 4 and 5 did not recur in the quiet room. The one manual stop and
all 40 deliberately loaded synthetic stops were confirmed within 1,200 ms.
This run used the same signed arm64 engine `c139b0e` and feature host
`21a422003b` throughout. The signed engine SHA-256 was
`05ed52f0dcf2c814b7a5a9e9cd4df43be8846b657d41f6d6456e281a14adb0b5`.
The new regression in `422e1d1` changes only the test driver.

The harness verified Developer ID team `UJ9QW86MZ3`, the manifest, the
source and config hashes, and two clean starts with local speech detection,
keyword recognition and SenseVoice ready. It used standalone Node, private
data directories and Unix sockets, a local pending request, HUD off and
an isolated copy of the signed inference libraries. The runtime sandbox
blocked launching the installed desktop app, opening URLs and outbound IP
connections. The installed app was not started. No full web suite ran.
No microphone audio or ambient transcript was kept or sent off-device.

### Click-to-start stop on this build

The user clicked 准备 and spoke 停止 once with ten CPU workers active.
Capture opened once and closed after 2,286 ms. The first voiced frame
was 1,050 ms into capture, about 926 ms after the green cue. Measured
from that frame, detection took 341 ms. The host aborted the pending
request and received a matching `pilot.stop` receipt at **815 ms**.
The single final 停止 transcript arrived at 1,204 ms. Preview, final
transcript, cancellation and receipt shared one speech epoch. The host
returned to idle. The estimate uses the mic-enable request plus the
capture sample offset in 30 ms frames. It includes any device startup
delay and does not independently measure acoustic mouth onset.

### Device playback and immediate in-memory replays

The built-in speaker played at private queue gain 0.20. The built-in
mic supplied identical input to protected and unprotected instances.
The signed player ran a muted reference. Each of the five captures
lasted under six seconds, all queues closed, and default input, output
and volume snapshots matched before and after each trial. Trial 3
used no extra CPU load. The others used ten workers. Times in the
first two timing columns are relative to the capture stream.

| Trial | Original clip | Device start (ms) | Unguarded onset (ms) | Live coverage after release (ms) | Replays with starts |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | 4, three stop words | 579 | 2,490 | 750 | 0 / 13 |
| 2 | 5, narration | 567 | 780 | 1,860 | 0 / 11 |
| 3 | Reordered stop words | 564 | 1,680 | 870 | 0 / 12 |
| 4 | 4, three stop words | 569 | 780 | 870 | 0 / 12 |
| 5 | 5, narration | 600 | 840 | 1,830 | 0 / 14 |

Every unprotected instance detected speech once during physical playback
and reproduced the onset offline. The maximum difference between the
device queue clock and energy alignment was 61 ms. All five protected
runs had zero onsets, partials, stop matches, commits and queued utterances.
Trials 4 and 5 continued through 5,850 and 5,880 ms, covering both prior
late anomalies. The 62 distinct per-trial release estimates included
nominal, energy-aligned, device-clock and actual player timing. All
produced zero starts and commits. In separate positive controls, a
synthetic 停止 injected at the nominal, energy and device release times
started and committed exactly once in all 15 cases.

The earlier detector also stayed idle on these quiet-room inputs.
Consequently this run confirms the result in a quiet room but cannot
attribute every earlier sound to echo or prove rejection of arbitrary
third-party speech. The separate fragment test below isolates a specific
defect without relying on a room recording.

### Signed stop timing with the mic disabled

Each case measured the first synthetic spoken chunk through a successful
same-epoch stop receipt in the host. The checks required one abort,
one stop, one matching final transcript, no remote ASR and an idle host.

| Pressure | Commands | Median receipt (ms) | Slowest receipt (ms) |
| --- | ---: | ---: | ---: |
| 96 busy threads starting 3.2 s before each input | 6 | 693.4 | 897.8 |
| 96 busy threads per burst | 6 | 664.2 | 832.2 |
| 48 busy threads per burst | 6 | 570.5 | 654.8 |
| Ten workers including attenuated speech and three noise levels | 21 | 554.9 | 687.4 |
| Ten workers after three background sentences | 1 | 531.6 | 531.6 |

Across 40 cases the median was 583.8 ms, nearest-rank p95 was 822.2 ms
and the maximum abort time was 872.0 ms. The fifth 暂停 with sustained
pressure was the slowest receipt at 897.8 ms. All three synthetic
background sentences were transcribed without cancelling the request.

### Reproducible fragment regression

With the local assets configured as described below, run
`python3 tools/watch_latency.py "$SP_ENGINE" --stop-words norm-stop.wav norm-pause.wav norm-en.wav`
from SuperPilot using trimmed synthetic 16 kHz mono PCM16 files. Require
speech detector readiness and check the reported fragment count.
The test extracts 60 ms fragments, leaves one quiet 30 ms frame, then
introduces a 150 ms, 200 Hz tone at 5,490 ms. It verifies that the
detector stays idle and the speech epoch and queue do not change.

Using these fixtures, standalone replay probes for the previous and
current gates opened on the tone in 22 / 52 and 0 / 52 cases respectively.
The signed engine passed all 52 fragment checks and three sustained noise
checks. The six subsequent real-time daemon-only stop receipts each met
the deadline, with a maximum of 663.1 ms in the final run. These six
receipts are separate from the 40 host timings.

## Follow-up with room speech and a second signed build

**Stop latency met the budget in the measured sessions. Strict speaker
acceptance remains open.** There were five speaker trials and one
click-to-start human trial. The first four speaker trials and the human
trial used engine `f29b9db` (signed hash `e1cf0fa66f2d…`). The fifth
speaker trial used `c139b0e`. The new signed arm64 executable has SHA-256
`05ed52f0dcf2c814b7a5a9e9cd4df43be8846b657d41f6d6456e281a14adb0b5`.
Developer ID team `UJ9QW86MZ3`, the manifest, packaged resources,
source binary and configuration were verified. Two clean launches
reported SenseVoice, stop words and speech detection ready.

### One human trial on the initial build

Host `26ccb3a955` ran a pending local fixture with ten CPU workers.
The user clicked 准备 and spoke 停止 after the green signal. There was
one mic opening, one preview and one matching final transcript. The
first voiced frame was 870 ms into the capture stream, approximately
704 ms after the cue. Relative to that frame, speech detection took
327 ms. Both abort and the matching stop receipt took **757 ms**.
The full transcript took 1,433 ms. The host returned to idle and
closed the mic at 2,445 ms. Timing uses the capture sample offset plus
the mic-enable request time, with 30 ms frames. The later build has
no human measurement in this run.

### Five speaker trials

Private built-in speaker and mic queues used gain 0.20 and at most
six seconds of input. The signed player used a muted reference. Each
input also went to an unprotected local control. Trial 3 had no added
CPU load. Trials 1, 2, 4 and 5 used ten workers. The local direct
engine tests did not dispatch transcripts to a planner. All five
had zero protected partial or final stop matches. The stricter test
counts even an unintended onset as a failure and requires an effective
control. No recording or ambient transcript was saved or uploaded.
Input and output queues closed and all device and volume checks matched.

| Trial | Clip | Queue start (ms) | Unprotected starts (ms) | Protected starts (ms) | Commits / queued | Timing estimates with starts | Result |
| --- | --- | ---: | --- | --- | --- | ---: | --- |
| 1 | Original clip 4 | Unmeasured | 2,880 / 5,340 | None | 0 / 0 | 0 / 13 | Inconclusive control |
| 2 | Original clip 5 | 561 | 630 / 3,390 / 5,520 | None | 0 / 0 | 0 / 13 | Pass |
| 3 | Reordered stop words | 553 | 270 / 3,210 / 4,710 | 270 / 5,760 | 1 / 1 | 13 / 13 | Fail |
| 4 | Original clip 4 | 590 | 5,220 | None | 0 / 0 | 12 / 14 | Replay failed and control missed the clip |
| 5 | Original clip 5 | 565 | 960 / 2,460 / 5,550 | 5,520 | 1 / 1 | 12 / 13 | Fail |

Trial 1's energy alignment put the end of the drain beyond capture.
For trials 2–5 the harness also sampled both Core Audio queue clocks
six times and used their median offset. The clocks locate the output
buffer relative to input. They cannot attribute sound to a speaker.
The unrestricted energy fit wandered by up to 3,395 ms relative to
the device clocks. Both estimates were kept in the sweep.

The user confirmed other voices or media during trial 3. Its first
onset preceded actual playback by about 283 ms. Trial 4's replay
started at 5,580 ms, about 2,740 ms after the end of the 2,250 ms
clip. Trial 5's live onset was about 3,155 ms after the end of the
1,800 ms clip. Its nominal and device-clock replays started at
5,490 ms. Both detector versions registered starts on 12 of the 13
trial 5 timings with the same in-memory input. The source of the
late sounds is unresolved. A voice detector can recognize other
people speaking. It does not authenticate the person giving a command.

### Two independently reproduced defects

- In `c139b0e`, a previous above-threshold fragment cannot confirm
  a new candidate across a quiet gap. The detector keeps contiguous
  quiet consonants. ASR still sees the complete 210 ms pre-roll.
  Three synthesized sentences, 28 positions and five fragment lengths
  produced 420 fragment-only controls and 420 paired cases. Each pair
  added a 30 ms gap and 150 ms of 200 Hz tone. Starts on the later
  tone fell from 254 to zero. Earlier onsets during the speech itself
  are counted separately. Removing the whole pre-roll missed 12 soft
  words in development. The final gate passed 288 positive cases,
  36 weak-burst clock checks and 180 sustained-tone checks.
- In host `bb9a76d356`, partial and complete voice transcripts need
  evidence of a directed instruction to preempt a busy task. A topic
  such as a screen in an ordinary statement used to preempt the plan.
  A completed unrelated sentence could also supersede it via chat.
  Idle conversation, explicit stops, direct requests, corrections
  and dictation retain their respective paths. In a signed local test
  the engine transcribed three synthesized background sentences while
  the same plan kept running. Only the subsequent 停止 cancelled it.
  There was one matching receipt at 552.7 ms. This check covers
  recognized speech with local models ready. An explicit command from
  another person and the legacy no-recognizer fallback remain risks.

### Final signed host timing

The harness blocked mic input and used real-time synthetic PCM and
an isolated pending request. Each row required one abort, one scoped
stop, the matching receipt, a matching final transcript, no remote
ASR and an idle host. The clock runs from the first chunk containing
the word to the host's receipt. Five of the six commands in the
targeted session ran without additional pressure.

| Condition | Commands | Slowest receipt (ms) |
| --- | ---: | ---: |
| Ten workers including attenuated speech and three noise levels | 21 | 695.4 |
| 48 busy threads active through receipt | 6 | 851.1 |
| 96 busy threads active through receipt | 6 | 1,010.6 |
| 96 busy threads starting 3.2 s before the fifth word 暂停 | 6 | 696.7 |
| Ten workers, silent player release +0, +1,050 and +1,200 ms | 3 | 538.0 |
| Ten workers after three background utterances | 1 | 552.7 |

All 43 receipts were below 1,200 ms. Median was 559.6 ms, nearest-rank
p95 851.1 ms, maximum abort time 1,005.1 ms. The slowest receipt
across the 38 deliberately loaded commands was 1,010.6 ms. These
measurements establish the result for this test set only.

The Rust workspace passed 79 tests. The host passed 67 computer-use
tests and the changed-code checks. The wider web run initially had
12,624 passes, 44 failures and 164 skips. In a clean test environment
with the required local tools, all 44 passed in targeted reruns
(41 initially, two GitHub CLI fixture tests with gh available, then
the writing-bundle test with the existing Pillow environment).
The full web suite was not repeated in one invocation.

**Test isolation note.** The first wider web run inherited the desktop
environment. A synthesis test launched the installed desktop executable
with the feature worktree's resolver and the synthesis flag. Both the
app and its child server had isolated application data, but the renderer
also referenced the normal Electron user-data path. Possible cache
writes were not ruled out. The identified test instance was asked to
quit normally. Its exit and child exits were verified. For web test
runs start from a clean environment with a separate HOME, TMPDIR and
application data path. Use a standalone Node runtime and include npm,
Go, gh and the existing Python environment with Pillow in PATH. Keep
the HUD and TTS disabled. The focused reruns used this isolation.

## Fifth replay anomaly and follow-up checks

### Timing reproduction

The earlier narration trial 5 released at 4,650 ms. Its two offline
estimates released at 3,540 and 3,870 ms. At the first estimate the
four noise buckets expired before the first weak burst. At the second
estimate they expired before the next burst. Under the actual clock
both were still in recovery. With synthetic periodic bursts at
4,680–4,770 and 4,860–4,950 ms and a different floor at 3,570–3,870 ms,
`ecb11d0` reproduced the pattern of starts at 4,740 ms, 4,920 ms and
none respectively. Only metrics survived the original test. The
reproduction establishes a timing defect but cannot identify the
sound in the room.

SuperPilot `f6e0330` keeps checking weak or fading bursts after the
960 ms recovery interval. The 1,350 ms drain stayed unchanged.
`03fd0f9` reports the first voiced frame on the capture sample clock,
including qualification time and excluding pre-roll.

### Physical tests with the timing fix

The signed arm64 engine was `03fd0f9` on host `c9b5140f98`, SHA-256
`66fc9164ebb1d6a04251f1d7f8c62c2f5842b41b6cb94cd3bc0253a0e463712f`.
All 33 local synthetic host interruptions passed before device testing.
The slowest took 930.4 ms.

One person clicked 准备 and spoke 停止 into the built-in mic under ten
CPU workers. Capture closed after 2,066 ms. The first voiced frame
was 870 ms into the capture stream. Times from that frame were 260 ms
to speech detection, 806 ms to abort the local fixture, 807 ms to a
matching scoped stop receipt, and 1,187 ms to the exact final transcript.
There was one onset, one matched preview and one cancellation. The host
returned to idle. The time origin uses the sample offset added to the
mic-enable request and may include device startup overhead.

Each low-volume trial used separate built-in input and speaker queues,
gain 0.20, an inaudible signed player reference and a parallel
unprotected control. Trial 2 ran without extra load. The others used
ten CPU workers. Input lasted at most six seconds. Queues closed and
default device and volume snapshots matched before and after all five.
No recording was kept or sent to an external service.

| Trial | Clip | Unprotected starts | Protected start times (ms) | Protected commits / queued | Nominal / aligned starts | Strict result |
| --- | --- | ---: | --- | --- | --- | --- |
| 1 | Narration | 1 | None | 0 / 0 | 0 / 0 | Pass |
| 2 | Narration | 1 | None | 0 / 0 | 0 / 0 | Pass |
| 3 | Three stop words | 1 | None | 0 / 0 | 0 / 0 | Pass |
| 4 | Three stop words | 1 | 270, 5,580 | 1 / 1 | 2 / 1 | Fail |
| 5 | Narration | 2 | 5,190 | 1 / 1 | 1 / 1 | Fail |

All five had zero protected stop keyword matches. Strict acceptance
also requires zero unintended speech starts. Trial 4 started before
the 390 ms playback marker and again after release. The correlation
was only 0.357. Trial 5 started 750 ms after the live release at
4,440 ms. Both estimates showed a start at 5,400 ms. These failures
cannot be attributed solely to the previous recovery boundary.

### Independent voice check after the physical tests

SuperPilot `f29b9db` and feature host `32fa173900` add a local Silero
check before exposing a new speech epoch. The detector rechecks a
candidate roughly every 90 ms. After 360 ms without confirmation it
discards the candidate and retains rolling pre-roll. Time spent waiting
counts toward the keyword preview. The latest Developer ID signed engine
(team `UJ9QW86MZ3`) has SHA-256
`e1cf0fa66f2dd97113ad614e131fa98f0e43a8f2836f6f57364cf2af10df2410`.

- All 36 synthetic clock cases and 180 sustained-tone cases had zero
  starts and zero commits. Three sustained controls that opened the
  previous gate now stayed idle.
- All 288 positive cases gave one onset within 510 ms and one commit
  across three words, four gains, three background levels and eight
  offsets from release. These are gate checks. They do not time a stop.
- A silent simulation for each of clips 4 and 5 passed all 13 timing
  estimates per clip. Each unprotected control started. Injected speech
  at both estimated release times was accepted. The original room
  audio was unavailable.
- All 31 negative phrases gave zero targeted stop previews.

The host checks timed the first synthetic spoken chunk through receipt
of a successful same-epoch `pilot.stop`. They required one cancellation,
one matched stop, a correct final transcript, an idle host and zero
remote ASR calls. Microphone input was disabled.

| Load / condition | Commands | Slowest receipt (ms) |
| --- | ---: | ---: |
| Ten CPU workers, including quiet speech and added noise | 21 | 694.5 |
| 48 busy threads per burst | 6 | 652.8 |
| 96 busy threads per burst | 6 | 658.2 |
| Six commands with pressure targeted at the fifth | 6 | 664.5 |
| Ten workers, silent player release +0, +1,050, +1,200 ms | 3 | 535.8 |

All 42 receipts were below 1,200 ms, with median 540.9 ms, nearest-rank
p95 677.9 ms and maximum 694.5 ms. The targeted fifth 暂停 took 651.2 ms
with 96 busy threads running from 3.2 s before input through the receipt.
These tests cover the synthetic fixtures only. The physical results
above predate this additional voice check. Device acceptance of
`f29b9db` remains open.

### Rebuilding the signed resources

For this build use the keyword assets described below and the
[Silero VAD 5.1.2 wheel](https://pypi.org/project/silero-vad/5.1.2/).
The wheel SHA-256 is
`93b41953d7774b165407fda6b533c119c5803864e367d5034dc626c82cfdf661`.
Place its `silero_vad/data/silero_vad.onnx` and distribution license
in `SUPERPILOT_VAD_DIR` as `silero_vad.onnx` and `SILERO_LICENSE`.
Run `node packages/electron/scripts/prepare-superpilot.mjs`. Staging
checks both hashes and reuses complete cached assets. There is no
runtime download. Verify the manifest and signature and require
`pilot.status.local_engines.speech_detector_ready` and
`pilot.status.local_engines.stop_words_ready` to be true. With the
detector assets omitted the older gate remains available and detector
readiness is false. This fallback started twice with keywords ready.

The workspace passed 78 Rust tests, 67 host tests, three staging
tests and changed-code checks.

## Local interrupt deadline and physical recheck

The feature worktree used `5945116602` on `feat/builtin-superpilot`.
SuperPilot `8959a05` added a bilingual keyword preview. The final engine
`ecb11d0` also checks weak onsets for periodic energy, keeping preceding
unvoiced consonants in the existing pre-roll. The player drain remains
1,350 ms. Strict Developer ID verification passed for team `UJ9QW86MZ3`.
The manifest matched the source, configuration, signed executable and
four keyword files. The signed SHA-256 was
`069d6c6171aa60d76ab9ef8692995e3a5b7529d80e5dcc7d080ab86d23e262ca`.

### Why the 1,610.8 ms case was slow

In the previous six-command session, the second 暂停 started an epoch
around 93 ms. The first usable partial took about 1,610 ms. Once it
arrived, cancellation and the receipt took about 1 ms. Contended
SenseVoice inference alone could exceed the entire 1,200 ms budget.
Changing its thread count or scheduling priority did not prevent that.

The streaming PCM and native microphone paths now try a local Zipformer
on the first live preview. The decoder requires a complete leading
停止, 暂停 or Stop with plausible timestamps. A match inside 别暂停 must
not qualify. The private decoder pads right context without adding to
the recording. The first voiced preview waits for 450 ms after VAD
onset with the keyword model, or 330 ms without it. Shorter words still
get a preview after 120 ms of quiet. Every final transcript continues
through SenseVoice. Stale previews, obsolete epochs and self echoes
still fail the existing checks. There is no timer-based cancellation.

An intermediate signed build missed two repeated English previews
and reached 1,280.5 and 1,493.6 ms. Two similar-sounding Chinese words
also yielded wrong previews. Longer first-word context and stronger
evidence for 停止 resolved those cases in the final run. The 31 negative
utterances produced no stop previews in the checked vocabulary.

### Signed engine and host timing

The test fed 30 ms PCM frames at real time on this Mac, with mic capture
blocked, a pending local fixture for the model request, and no cloud
requests. Timing starts at the first chunk containing the synthetic word.
It ends when the host receives a successful `pilot.stop` for the same
speech epoch. Each case also required one abort, one stop, an exact
local final transcript, an idle host and no remote transcription.
The six-command order was 停止, 暂停, Stop, 停止, 暂停, Stop.

| Load on 10 logical CPUs | Commands | Median ms | Slowest ms | ≥ 1,200 ms |
| --- | ---: | ---: | ---: | ---: |
| 10 CPU workers, five sessions including −55, −48 and −42 dBFS noise | 21 | 554.7 | 702.6 | 0 |
| 48 busy threads, each burst active through its receipt | 6 | 535.2 | 653.4 | 0 |
| 96 busy threads, each burst active through its receipt | 6 | 541.7 | 650.3 | 0 |

All 33 passed. Median was 546.8 ms and nearest-rank p95 was 688.0 ms.
The two six-command sessions at 10 workers confirmed the fifth word
at 662.3 and 658.8 ms. A separate six-command run started 96 threads
3.2 s before feeding the fifth utterance and kept them active until
its receipt at 784.0 ms. Only that word was under the added pressure.
With ten CPU workers, three additional commands at 0, 330 and 720 ms
after release of a silent player confirmed in 528.7, 535.7 and 587.0 ms.
Across the 33 main cases, six targeted-session commands and three
release cases, all 42 receipts were below 1,200 ms. The maximum was
784.0 ms and the median was 546.1 ms.

These timings use synthesized local speech. The device tests below
measure speaker bleed and the effect of the guard. No new human
near-field utterance was collected. This sample cannot establish a
hard upper bound under arbitrary CPU starvation, on an unrecognized
phrase, or on the full-recognizer fallback.

### Five low-volume comparisons

Each trial used a private built-in speaker queue at gain 0.20 and a
private built-in microphone queue for at most six seconds. A muted
reference drove the actual signed player. A second local daemon received
the same input without playback protection. A separate in-memory replay
compared nominal clip end and energy-aligned end with the same drain.
Those estimates can differ from actual player exit. Test timestamps
and counts were retained, with no captured audio or transcript saved
or sent off-device. Before and after device and volume snapshots matched
on every run. All queues were released.

| Trial | Engine | Clip | Unprotected starts | Signed starts / commits / queued | Nominal / aligned starts | Live time after release | Strict result |
| --- | --- | --- | ---: | --- | --- | ---: | --- |
| 1 | `8959a05` | 暂停 | 0 | 0 / 0 / 0 | 0 / 0 | 1,860 ms | Inconclusive control |
| 2 | `8959a05` | 停止 | 4 | 1 / 1 / 1 | 1 / 1 | 2,130 ms | Failed |
| 3 | `8959a05` | Stop | 3 | 1 / 1 / 1 | 1 / 0 | 1,950 ms | Failed, unreliable alignment |
| 4 | `ecb11d0` | Three stop words | 1 | 0 / 0 / 0 | 0 / 0 | 750 ms | Passed |
| 5 | `ecb11d0` | Narration | 2 | 0 / 0 / 0 | 1 / 1 | 1,260 ms | Live passed, replay failed |

Trial 2 produced a scoped unprotected stop about 585 ms after estimated
acoustic onset. Its final transcript did not confirm the word. The
protected start occurred 1,500 ms after release. Trial 3 started 1,260 ms
after release and produced no protected stop keyword. The late sounds
cannot be identified from timing alone. Synthetic weak broadband bursts
could reproduce a false start after the old recovery interval. The
updated detector rejected those while accepting a following voiced vowel.

The last two live runs produced zero protected partials, final stop
matches, starts, commits or queued utterances. In trial 5 the signed
player released at 4,650 ms. With the earlier hypothetical release
times, the replays started at 4,740 and 4,920 ms and each committed once.
This prevents an all-clear for the replay test. The final two clips were
echo controls, with no stop request issued from the unprotected input.

### Reproduction and installation

For a fresh arm64 feature build, point `SUPERPILOT_KWS_DIR` at the
extracted [Sherpa bilingual keyword model](https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2)
when running `node packages/electron/scripts/prepare-superpilot.mjs`.
The upstream archive SHA-256 is
`68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6`.
Staging verifies the chunk-8 encoder, decoder, joiner and token table.
A complete staged set is reusable. Weights are outside Git. There is no
runtime network installation. With the bundled Sherpa 1.13.8 library
and local SenseVoice present, verify `pilot.status.local_engines.stop_words_ready`.
Missing or incompatible keyword resources leave ordinary ASR available.
A signed copy without the four assets passed two fallback startup tests.

From SuperPilot, with `SUPERPILOT_SHERPA_LIB_PATH` and
`SUPERPILOT_SENSEVOICE_DIR` pointing at local assets, run
`python3 tools/watch_latency.py "$SP_ENGINE" --stop-words stop-zh.wav pause-zh.wav stop-en.wav`
using trimmed synthetic mono PCM16 WAVs at 16 kHz. This checks all six
daemon receipts individually. The host timing above additionally checks
the model abort and feed. The workspace passed 75 Rust tests, 67 host
tests, two staging tests and the branch's changed-code checks.

## Post-playback recovery and built-in speaker retest

The physical tests used host `46b7cf4a98` on `feat/builtin-superpilot`. The last
physical trials used `d11fd2b`. The staged arm64 engine passed strict
Developer ID verification for team `UJ9QW86MZ3`. The manifest matched its
files, release source binary, configuration and signed executable.
The signed SHA-256 was
`84ed034c331ddb4af73aadcc59c9c3550743fa2a17bb08ad01a2e00e603ac162`.

The earlier 5,610 ms onset was on the first eligible three-frame decision
after a fixed 5,550 ms release. Only timings and counts survived that
test. Its acoustic source cannot be established. Separate deterministic
tests reproduced false starts from a stale noise floor, gain changes and
short decays. The engine now estimates the room level from the last
300 ms of the drain, discards digital padding and excludes loud tails
from calibration. Only levels enter calibration. Tail PCM never becomes
word pre-roll. The 1,350 ms player drain is unchanged.

For 960 ms after release, weaker starts require at least 150 ms of
evidence. A falling burst can take up to 300 ms to resolve. A clear
near voice can start in the usual 90 ms, including at release. A short
word does not terminate this check for the next onset. A separate
300 ms check covers a microphone startup gap followed by partial input
buffers. Both the native microphone and streamed PCM use this logic.

### Five physical trials

A private CoreAudio queue sent the synthetic fixture to the built-in
speaker at 0.20 gain. A private built-in microphone queue supplied
16 kHz mono PCM in 30 ms frames to the signed engine over its local
socket. The full reference WAV went to the daemon with verified
`afplay -v 0`. Only the device queue was audible. A separate unprotected
daemon and standalone Rust detectors processed the same samples in memory.
The fixed detector used the original marker and fixture length. A second
detector included the measured acoustic delay at the end of playback.
The full-capture check counts even a single start before playback or
after the drain. No recognition result was executed as a command.

| Run | Build | Workers | Clip, ms | Correlation | Signed starts / commits / queued | Fixed starts / commits | Aligned starts / commits | Unprotected starts / queued | Whole capture |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | --- |
| 1 | `2917ad1` | 10 | 3,510 | 0.578 | 1 / 0 / 0 | 1 / 0 | 1 / 0 | 1 / 1 | Failed |
| 2 | `befcf8a` | 0 | 2,400 | 0.753 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 2 / 2 | Passed |
| 3 | `befcf8a` | 10 | 2,250 | 0.760 | 0 / 0 / 0 | 1 / 1 | 0 / 0 | 2 / 2 | Failed |
| 4 | `d11fd2b` | 10 | 2,250 | 0.787 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 2 / 2 | Passed |
| 5 | `d11fd2b` | 10 | 3,510 | 0.701 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 2 / 2 | Passed |

Run 1 started at 270 ms, before the 750 ms playback marker. Run 3's
fixed detector started at 4,380 ms, 390 ms after its 3,990 ms release.
It also committed a second segment after adding a synthetic word in
memory. Neither event can be attributed to a particular sound.

Run 4 repeated run 3's synthetic 停止, 暂停, Stop sequence. The signed
player released at 5,010 ms with 840 ms of input remaining. The fixed
and aligned checks had 1,860 and 1,590 ms after release. Run 5 restored
the original phrase and 690 ms marker. The fixed detector had 360 ms
after release and covered 5,610 ms. The aligned detector had 90 ms.
The signed player was still in its drain when capture ended. Its long
clip does not independently establish behavior after release.

Both final captures passed, including startup, and the unprotected
controls queued four segments. The older standalone detectors were
also quiet on these two new captures. No recording of the earlier
anomaly was available for replay. The before and after comparison is
reproducible with the synthetic regressions below. Two final physical
passes cannot establish a universal zero false-positive rate.

All five input and output queues closed. Device defaults and system
volume matched their pre-test snapshots each time. No microphone audio
was saved or uploaded. There was no new human near-mic trial.

### Regression coverage on the playback build

- 270 synthetic input restarts with variable gaps, partial buffers and
  gain ramps produced 156 false starts on `2fc03ff` and zero on `d11fd2b`.
- 168 post-release cases covered changed room levels, bursts and decays
  beginning up to 930 ms after release. The intermediate `befcf8a` had
  58 failures. The final build had zero starts and commits.
- All 216 post-release word cases started and committed once across
  three words, four gains, three noise levels and six offsets. The
  latest onset was 330 ms from the first word frame. There were also
  zero false starts in 384 synthetic echo cases and 576 successful
  starts and commits with a separate overlapping word.
- Under ten workers the signed engine recognized exactly one synthetic
  停止 at each of 0, 330 and 720 ms after its own player drain. The last
  case included a four-frame burst at 330 ms. Mixing a word at each
  detector's release also yielded one start and commit per check in
  both final physical trials, with no additional audible playback.

### First speech preview under load

In 21 local host tests on the playback build, all 12 ordinary commands
and eight of nine noisy commands met the 1,200 ms stop target. With
English Stop at 0.22 gain and −55 dBFS noise, one run acknowledged at
1,427 ms. A diagnostic run of that same fixture returned only “St.”
at the first preview and waited for the final transcript. The host
correctly rejected the incomplete command.

The follow-up changes only the first voiced preview after a confirmed
onset. It now waits for 330 ms of additional voiced frames. A word
ending earlier still gets a preview after 120 ms of quiet. Regular
previews, stop matching, final segmentation and the playback detector
are unchanged. All five authorized physical trials were already used.
Both subsequent signed builds used synthetic input only.
The original physically tested package is preserved locally under
`SuperPilot/target/acceptance/d11fd2b/` outside version control.

Build `7121dea` produced the complete “Stop.” preview and a 645 ms
receipt on the previously failing fixture. In the same 21-case matrix,
three other runs exceeded 1,200 ms during heavier system contention.
The slowest receipt was 3,446 ms. The correct preview arrived at
2,847 ms. In a separate post-release host check, an immediate command
confirmed in 1,047 ms and the 330 ms offset case took 3,466 ms. These
are failures of the latency target even with correct recognition.

The thread comparison retained two local recognizer threads. A cold
recognizer probe took 49–257 ms for a first decode and 40–238 ms for
subsequent ones. That variation explains only part of the delays.
The last change runs a discarded 600 ms silent PCM fixture in the
background model loader before publishing readiness. This does not
start a capture or add a voice segment. Timings below start at the
first fixture frame containing speech, after model readiness. The
receipt must match the speech epoch. Final text has a separate timer.

### Current signed build

The staged engine is `6eb5e35`. Its signed SHA-256 is
`a3cbf703a602cfc9c8ff97c1678f229611efa710b57a34326dcf1f89d0938c97`.
Strict signature and manifest checks passed. The Rust workspace passed
73 tests including the optional icon fixture. The pre-change host passed
66 tests in nine files. Two cold starts from a responsive socket to recognition
readiness took 2,178 and 1,760 ms. Both kept the microphone off,
the speech epoch at zero and the utterance queue empty.

High-load tests used 10 CPU workers, the actual host and daemon on a
private socket, local SenseVoice, screen watch and a pending local
planner fixture. They sent 30 ms PCM frames and required one matched
final command, one abort, one positive scoped stop and zero cloud ASR
requests. The artificial noise cases used 0.22 gain and −55, −48 or
−42 dBFS seeded noise. The baseline tests covered 停止, 暂停 and Stop
four times each.

With the previous polling-only host, 16 of 21 tests passed. Five
receipts exceeded 1,200 ms, including a 7,697 ms outlier where the
correct partial became available at 3,649 ms. A buffered pause can clear the preview
before the next poll. The updated host checks live
speech identity immediately when a streamed partial arrives. It still
waits for a positive scoped stop receipt. A new integration test exposes
a matching preview for only one push. It timed out before the change.
All 67 host tests in nine files passed afterward.

The updated host ran 21 commands in five voice sessions, one per noise
level and two six-command sessions without added noise. The earlier
series used a fresh daemon per command. The two series had different
system contention and startup patterns. The observed timing difference
cannot be attributed to the code alone.

| Final host with `6eb5e35` | Tests | Confirmation, ms | Over 1,200 ms |
| --- | ---: | ---: | ---: |
| No added noise | 12 | 480.3–1,610.8 | 1 |
| Noise at −55, −48 and −42 dBFS | 9 | 465.1–806.9 | 0 |
| After the signed player drain, separate tests | 3 | 581.6–791.7 | 0 |

In the 21-command series, median confirmation was 633.7 ms and
nearest-rank p95 was 1,178.5 ms. All 21 had a single matched stop.
One 暂停 preview arrived after 1,610 ms. The host cancelled immediately
and the engine confirmed at 1,610.8 ms. The 1-minute system load average
was near 100 on ten logical CPUs around the end of that series. There
is still no hard worst-case latency bound under extreme contention.

Separate tests inserted a synthetic 停止 at 0, 330 and 720 ms after
the signed daemon left its real player drain. Only a muted silent WAV
was used as the player marker. Each command produced one exact stop,
one cancelled planner and one matching confirmation at 586.0, 791.7
and 581.6 ms respectively. The 720 ms test included a four-frame
noise burst at 330 ms. Both speaker fixtures also passed a separate
in-memory simulation on the current signed build. No physical queue
was reopened.

The five cases that timed out with the old host were then run separately
with fresh daemons and the updated host. All passed. Receipts took 565.3
and 565.7 ms for 暂停 and 停止 at −48 dBFS, 602.3 ms for 停止 at −42 dBFS
and 584.6 and 596.1 ms for two ordinary 停止 cases. These separate
measurements do not replace the original failures.
The six-command session containing the 1,610.8 ms outlier was repeated
once. All six receipts took 441.0–989.1 ms. The fifth command, 暂停,
confirmed at 572.8 ms on that repeat. The original miss remains in the
21-command total.

## On-device retest after waveform matching

This run started with host `c7ab50d169` and engine `f02a6ed`. The current
host is `c1382171c3` on `feat/builtin-superpilot`. The standalone engine
is `2fc03ff`. Older results below refer to their respective builds.
All tests used private data roots, local sockets and dry-run plans. No
microphone recording or ambient transcript was retained. No cloud
inference, default audio route change or system volume change was used.

### Human stop under CPU load

On the final pair, a user click started ten CPU workers on ten logical
cores and enabled the external microphone. A local planner fixture held
one real host request open. The engine used its native CoreAudio stream,
local SenseVoice and screen watch. Only exact local stop matches were
forwarded by the harness, with the audio payload removed. The real host
checked partial speech using the daemon's live status.

| Event | Time from microphone enable, ms |
| --- | ---: |
| Visual cue requested after calibration | 1,170 |
| First above-threshold sound, estimated | 2,228 |
| Speech activity observed | 2,358 |
| Host aborted the waiting request | 2,651 |
| Positive scoped stop reply received | 2,652 |
| Speech segment closed, estimated | 3,111 |
| Matching final transcript received | 3,221 |
| Microphone confirmed off | 3,228 |

One onset, one partial 停止, one matching final segment and one confirmed
stop shared epoch 1. The planner was idle and there were no remote
transcriptions. The measured deltas were **422 ms to abort and 423 ms
to confirmation**. Rounded timestamps above may differ by 1 ms. The
harness polled the meter at roughly 12 ms intervals, dating the start
back to the preceding poll less one 30 ms input frame. Counting from the
estimated start of the entire 1,140 ms buffered segment, including pre-roll,
gave **680 ms**. Both estimates meet 1,200 ms in this single successful
trial. Physical mouth onset and acoustic propagation were not measured
independently.

Two earlier attempts are excluded. In the first, the user missed the
cue. A 154 ms response therefore counted as an unrelated trigger. The
next attempt used a click-to-start panel. It recognized 停止 but the host
had already cancelled the planner on an earlier sound, issuing two stops.
The final host requires a directed partial from the same active speech
epoch or a matching local stop before preempting a busy plan when
recognition is available. A missing recognizer retains acoustic fallback.
Native input release and player cutoff are immediate. The host change
does not suppress every possible ambient sound or third-party command.

### Short commands and repeated timing

Engine `0e1577a` tolerates isolated spikes during the pause. This fixes
a synthetic repeatable failure to close a segment. The cause of the
first human attempt's incomplete segment is unknown. After the host
change, one noisy English Stop still took 1,468 ms to confirm. It ended
before the first streaming decode. Engine `2fc03ff` requests a first
partial after 120 ms of quiet for such short words and retains the
ordinary 480 ms final pause. The failing fixture then produced a partial
at 556 ms and a positive stop reply at 601 ms.

The final run used 16 kHz synthesized PCM in 30 ms frames, local
SenseVoice, a waiting planner fixture, screen watch and ten CPU workers.
The timer started at the first input frame containing fixture audio.
Each run had one successful stop, one matching final command, one
planner abort and zero remote ASR calls. Confirmation averaged 560.6 ms
with median 546.2 ms and nearest-rank p95 of 636.9 ms.

| Series | Runs | Stop confirmation, ms | Over 1,200 ms |
| --- | ---: | ---: | ---: |
| 停止, 暂停 and Stop, four rounds | 12 | 436.6–636.9 | 0 |
| Same words at 0.22 gain and −55, −48 and −42 dBFS noise | 9 | 444.8–1,002.1 | 0 |

The noisiest English case that previously failed confirmed at 603.2 ms
in the full run. The slowest final transcript took 1,603 ms. Its stop
had already been confirmed at 445 ms. The latency target covers stopping
the task. Final text presentation has a separate latency.

### Low-volume speaker controls

Each run played a 3.51 s synthetic fixture at 0.20 per-stream gain on a
private built-in speaker queue. Built-in microphone input stayed in
memory for 5.7 s. The signed daemon received the input in real time.
A second, unprotected daemon consumed the same samples as a positive
control. Each test also ran an independent copy of the Rust gate with
the original waveform and fixed playback timing.

Run 1 used the earlier silent WAV marker, which supplied no usable
reference. The signed daemon showed zero starts while the independent
waveform path fired twice at 3,210 and 3,660 ms. **Run 1 failed.**
Engine `cc6dc41` now retains soft initial frames but requires close
speech in at least three of four frames before accepting an interruption.
A weak match to the waveform alone cannot establish an interruption.

Runs 2–5 supplied the full original WAV to the signed daemon. The isolated
test set `SUPERPILOT_AFPLAY_MUTED=1` and verified `afplay -v 0` and the
positive `playback_reference` receipt. Only the per-device queue was
audible. Playback began at sample time 690 ms. The envelope match peaked
at 910–930 ms. The signed player and tail remained active for at least
4,230 ms after the marker in each run.

| Run | Fixture | CPU workers | Envelope correlation | Signed starts / commits / queued | Unprotected starts / queued |
| --- | --- | ---: | ---: | ---: | ---: |
| 2 | Spoken test phrase | 0 | 0.622 | 0 / 0 / 0 | 1 / 1 |
| 3 | Spoken test phrase | 10 | 0.732 | 0 / 0 / 0 | 2 / 2 |
| 4 | 停止, 暂停, Stop | 10 | 0.762 | 0 / 0 / 0 | 3 / 3 |
| 5 | Spoken test phrase | 10 | 0.794 | 0 / 0 / 0 | 1 / 1 |

Across four corrected signed runs there were zero triggers and the
controls queued seven segments. The independent harness had one
additional onset in run 5 at 5,610 ms, 60 ms after its fixed tail expired.
It committed nothing. Its stricter full-capture check failed. The source
of that sound is unknown. The signed daemon used the real player lifetime
and showed zero onsets including that interval.

A separate in-memory mix of run 5 with an independent synthetic 停止
yielded one matching transcript and one scoped daemon confirmation at
278 ms, with playback bleed removed 120 ms after interruption. This
positive control used a direct RPC client. It did not involve a second
physical playback or a simultaneous human utterance. All five authorized
physical trials were consumed. The later short-word change in `2fc03ff`
only schedules recognition after onset. The physical series tested
`cc6dc41` and was not repeated on the later binary.

### Final verification

- The Rust workspace passed 64 tests including the icon fixture. The
  isolated host passed 66 tests across nine files. The new regression
  holds a screen read across a noise event, an unrelated filler and a
  stale partial before confirming the matching interruption exactly once.
- The final Rust playback gate had zero starts and commits in 384
  synthetic echo cases. All 576 mixed cases detected and committed an
  independent signal with no early onset. The latest start was at 360 ms.
  A silent signed-daemon repeat confirmed the separate synthetic stop at
  236 ms. These are software checks.
- A concurrent stop during decode completed in 0.78 ms with zero late
  commands. The separate watch probe returned 32 samples with p95
  27.05 ms and maximum stop 27.05 ms.
- The final arm64 package passed strict Developer ID verification for
  team `UJ9QW86MZ3`. All staged file digests matched the manifest.
  Signed executable SHA-256 was
  `954a401b8d7326eaa76b8863a0adc016b3cd5c8f2a9c49ff1ebcd0b0bd6fc71b`.
  The existing libLLVM stripping warning and Vite deprecations remain.
  The host changed-file gate passed with two existing React hook warnings.

---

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
