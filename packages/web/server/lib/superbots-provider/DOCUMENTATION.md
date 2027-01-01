# SuperBots provider v1

## Ownership

The web server owns the SuperBots provider for web and embedded Electron.
Hosted and Capacitor clients use their server. VS Code has no provider.
SuperBots owns registration, customer permissions, billing authorization,
knowledge access, human handoff and all delivery. A claim starts testing.
Only SuperBots can register a member or use a candidate.

## Invariants

The server defaults to off. Enterprise mode blocks claims and all outgoing
requests, including model requests and usage reporting. The UI has no access
to the provider credentials. A deployment that enables the provider sets
these variables in the server process.

| Variable | Required value |
| --- | --- |
| OPENCHAMBER_SUPERBOTS_PROVIDER | 1 |
| OPENCHAMBER_SUPERBOTS_ORIGIN | Exact HTTPS origin of SuperBots |
| OPENCHAMBER_SUPERBOTS_MODEL_ORIGIN | Separate, approved HTTPS origin of the stateless model gateway |
| OPENCHAMBER_SUPERBOTS_GRANT_FILE | Absolute path to a private, regular file provisioned by the operator |

Only literal loopback addresses can use HTTP in isolated tests. Both origins
exclude paths, query strings and credentials. Redirects fail. The operator
must isolate the grant file from agent workspaces and child processes.
Use owner-only permissions on POSIX or a private ACL on Windows.

The grant file contains a JSON array of up to 8 independent sources. The
strict schema in [contract.js](./contract.js) defines the fields. The
issuer binds a short-lived Provider bearer to the tenant, workspace,
stable agent, revisions, proof and protocol. The model token must be
separate. The issuer can atomically rotate both tokens and expiresAt
within a 15-minute window. Scope changes require a fresh invitation and
server restart. Pin the operator as ownerRef using the base64url SHA-256
of JSON.stringify([issuer, userId]) from the signed-in account. The agent
name selects the authorized source on this server. It grants no authority.

## Integration contract

1. The signed-in Web client submits only origin, inviteId and agent to
   POST /api/openchamber/superbots/claim after an explicit send. The
   server checks the request origin, owner and local binding. A 202 with
   state claimed acknowledges claimInvite. Preview and ordinary text
   cannot trigger a claim.
2. Under /api/v1/bridge/provider the worker uses the v1.1 claimInvite,
   pullProviderWork and providerResult bodies without extensions. Every
   write has a stable Idempotency-Key. GET /work is a read-only page
   of up to 16 items. Use a nondecreasing viewRev, return promptly while
   work runs, prioritize cancellations and keep outstanding items readable
   on a cursor restart. The worker allows 4 simultaneous generations per
   source. It polls every second when idle and every 250 ms during work.
3. Two controlled reference operations need SuperBots implementation.
   GET /work/{requestId}/context with X-Context-Ref rechecks the bearer,
   current admission, request, session, revisions, knowledge and deadline.
   Return the immutable envelope defined by validateContext. The worker
   repeats this read before publishing. A changed snapshot invalidates the
   candidate. A cancel or status envelope names targetRequestId in the same
   opaque session. The service must also invalidate the original request
   locally before asking the worker to cancel.
4. POST /work/{requestId}/artifacts accepts evidence bound to admissionId,
   challenge, contextRef, both revisions and result. It stores the approved
   text, selected fact, configuration and probe evidence, tool log and
   metering when present. Return unique proofRefs, contentRef for a reply
   or draft, and usageRef for an attempt. Reauthorize at upload and again
   on result. Reject stale content, duplicate challenge keys and mismatched
   proofs. Support usage-only reconciliation after cancellation. Expire
   unpublished artifacts. The final providerResult carries references only.
5. During testing send two independent trial requests, then challenge
   requests with fresh probeRef values. Group evidence by settings
   (two profiles and instructions), knowledge (including withdrawal),
   memory (isolated summaries and memory off), handoff (refund), stop
   (cancel during inference) and draft (approved template with one
   {{fact}} slot). Evaluate the observations server-side. A provider
   cannot declare its own pass. Only a registered source may receive
   generate or draft work. Drafting never authorizes an action.

The gateway must enforce the authorized model and quota before dispatch,
honor Idempotency-Key and retain original receipts. Its /v1/chat/completions
response must include the actual model, reasoning_effort, request id and
token usage. The adapter sends only instructions, a redacted question,
approved facts and an optional same-session summary. The model selects a
fact index or requests help. The adapter renders only approved text.
Withdrawn or unavailable knowledge, unsafe input and malformed output
cannot produce a candidate.

## Decisions

### Why the provider uses a separate inference path

Workflow children inherit permissions and can continue after a knowledge
sync failure. The provider starts no child session. A stateless completion
has no tool, filesystem, device, network or delivery interface. The gateway
and SuperBots must independently enforce data classification and retention.

### Why the web server keeps a journal

A closed tab must leave the worker running. A single SQLite writer under
the server data directory records an admission and challenge digest,
request fingerprints, attempt IDs, billing references and receipt IDs.
No prompt, knowledge snippet, answer, bearer or raw challenge goes to disk.
Restart resumes polling for a matching admission. A lost poll stops the
worker. Revalidate the grant and restart to reconnect. A failed result
write leaves the original attempt unknown. A status request reads its
receipt and meter for reconciliation by attempt ID. Never rerun inference
to recover a receipt. The billing reference must identify a single payer,
rate and quota reservation in the SuperBots ledger.

Disable the flag and restart to stop all work. Revoke the grants and
pause assignments in SuperBots. Keep the journal for outstanding receipts.
Startup prunes confirmed work and cancellation tombstones after 30 days.
Unresolved attempts require operator reconciliation before removal.
