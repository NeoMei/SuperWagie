# Client Auth Module Documentation

## Ownership

This module owns the two stores behind trusted-device access to the server: remote client bearer tokens (`remote-clients.json`) and short-lived Pairing v2 sessions (`client-pairing-sessions.json`). Password and passkey session authentication belong to `../ui-auth/`; relay provenance belongs to `../relay/`.

`remote-clients.js` mints, lists, revokes and authenticates `oc_client_...` bearer tokens. `pairing.js` creates a one-time session that a device redeems for that same token, marks the session used and records the created client id. Both stores keep only hashes, normalize records on every read and write, and serialize mutations per runtime.

`hub-clients.js` and `hub-exchange-route.js` mint scoped hub client tokens (`hub:<serverId>`). `agents-off-route.js` updates per-device background agent policy, and `client-policy.js` checks enterprise client-kind policy. `client-connections.js` tracks open SSE and WebSocket streams by client id so revocation closes live streams. `redeem-rate-limit.js` bounds pairing redemption attempts in memory: it tracks at most 4096 keys, scans all tracked entries for expiry on every check because insertion order diverges from expiry order if the system clock steps backward, and evicts the oldest tracked key when a new key arrives at capacity. Pairing ids longer than 128 characters share one `:oversized` key per client address so caller-chosen strings cannot grow limiter memory without bound.

## Invariants

- Bearer tokens and pairing secrets are persisted only as SHA-256 hex digests; plaintext credentials are returned only once at issuance or redemption.
- Secret and token digests are compared in constant time over equal-length buffers.
- Store directories use mode `0o700` and store files use mode `0o600`, reapplied on every write.
- Concurrent store mutations run under one serialized queue per runtime so parallel requests never clobber sibling records.
- `redeem-rate-limit.js` never exceeds 4096 tracked keys and never lets oversized subject strings allocate unbounded map keys.

## Decisions

### Why the redeem rate limiter evicts the oldest key and scans all entries on check

Rejecting new keys when the map reaches 4096 entries would let a single unauthenticated caller flood synthetic pairing ids and lock legitimate devices out of pairing for five minutes. Stopping expiry sweeps at the first non-expired map entry breaks when the system clock moves backward, leaving later-inserted keys with earlier expiry timestamps stranded ahead of live entries. Scanning the bounded 4096-entry map on check removes every expired key before evicting the oldest remaining entry, and collapsing pairing ids over 128 characters into `<ip>:oversized` bounds per-entry key size while rate-limiting abusive callers per address.
