# Agent memory

## Ownership

The runtime owns manual memory validation, scoped CRUD, capacity limits,
instruction-bearing text flags, atomic local JSON storage
(`<userConfigRoot>/memory.json` and `<projectsDir>/<projectStem>/memory.json`,
mode `0600`) and one-time read-only SQLite back-migration for scopes previously
moved to the retired embedded ledger. Actions resolve project identity from the
current session directory.

## Invariants

- Global and project memory remain separate scopes. IDs, types, creation times
  and optional originating session IDs survive migration and explicit updates.
- Mutations run inside a per-scope queue against the latest committed file bytes
  and write atomically through a sibling temporary file with mode `0600`. A
  failed write leaves the previously committed entries available.
- An unreadable or malformed scope fails independently. It cannot authorize a
  replacement with empty memory or hide a healthy scope in `readAll`.
- Saves replace only an exact normalized title match or an explicitly named
  `id`. Word overlap returns bounded `related` title hints without merging
  separate manual memories.
- Instruction-bearing text is scanned on write and on every read. Matching
  entries remain stored, flagged, excluded from session instructions and visible
  in the UI with a warning. Explicit updates recheck the new title and body.
- When a sibling `<filePath>.shared-state` marker exists and `dataDir` holds
  `<dataDir>/embedded-knowledge/embedded-knowledge.db`, the first access opens
  SQLite read-only through `node:sqlite`, merges committed `manual` collection
  rows into the local JSON file without restoring entries deleted after the
  marker timestamp, atomically writes `memory.json` and removes `.shared-state`.
  If `memory.json` is absent and the SQLite ledger is missing, unreadable or
  corrupt, `.shared-state` stays on disk and the scope fails closed so an empty
  store cannot overwrite recoverable entries.
- Native memory availability is independent of `OPENCHAMBER_MEMORY_ENABLE`. The
  persisted `agentMemoryToolEnabled` setting defaults to enabled (`!== false`).

## Decisions

### Why mutations serialize per scope on local files

Reading a scope and later replacing it outside a serialized queue can overwrite
another request's completed save. The per-scope promise chain reads the latest
on-disk JSON snapshot, computes the mutation and commits the replacement before
the next queued read or write runs.

### Why `.shared-state` back-migration uses read-only SQLite

Upgraded installations that previously migrated manual memories into
`embedded-knowledge.db` carry a `.shared-state` marker next to `memory.json`.
Reading `hy_memory_records` directly in read-only mode restores those entries to
`memory.json` without starting `embedded-knowledge-server` or mutating the
embedded knowledge database.
