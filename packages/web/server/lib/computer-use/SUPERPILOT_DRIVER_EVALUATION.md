# P0-2 Cua driver evaluation

Keep the lock at 0.73.7 for this change. Both builds already provide the
structured element tokens, window-scoped writes and observed batches that
SuperPilot needs. GitHub marks the
[0.86.0 release](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.86.0)
as a prerelease. The driver reports a contract change from 0.9.0 to 0.10.0.

On 2026-12-27 the isolated macOS arm64 checks compared the pinned archive and
the upstream 0.86.0 archive. The latter matched the release SHA-256
`52e706ac4cc943f4b9cedd03f4818919c7005c4428d021cb7f343cc7d3ee6453`
and passed strict Developer ID verification for Cua AI, Inc. Both launched
embedded with a private socket, returned structured rows for a visible editor,
returned a diff for an observation-only run_steps check and rejected a bogus
token scoped to a nonexistent window. These tests issued no live UI input.

| Tool | 0.86.0 input schema change |
| --- | --- |
| get_window_state | Removes capture_mode and max_dimension, adds capture_timeout_ms |
| click | Removes from_zoom, adds coordinate_space |
| set_value, run_steps | Same top-level parameter names |

A future upgrade should check the coordinate contract, actual writes on a
disposable document, packaging and permissions on each supported target.
The current evaluation covers neither Windows and Linux nor Intel macOS.
The lock and bundled driver remain unchanged. The evaluation can be reverted
independently of the SuperPilot implementation.
