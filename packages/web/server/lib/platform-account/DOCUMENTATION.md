# Platform account

Desktop requires a verified UniHub device session before opening the workspace.
A web host can use the same contract with `OPENCHAMBER_UNIHUB_MODE=device`.
The client needs no callback or shared client secret. Native JSON login handles
registration, password verification, account selection, MFA and profile-sharing
consent through the managed backend. The legacy browser device-code endpoints
remain available for compatibility. A device grant is scoped to the registered app
and the payer that the user authorized. Account login does not enable the legacy
model gateway. Web hosts default to standalone. An explicitly configured legacy host uses
`on`. Disabling UniHub with `off` or `OPENCHAMBER_UNIHUB_DISABLED=1` keeps a
desktop backend locked. A standalone web host can still authorize by runtime
identity unless it has an instance-owner policy.

The device authority defaults to `https://unihub.quukk.com` and the registered
SuperWagie application. Private instances configure `OPENCHAMBER_UNIHUB_API_URL`
and `OPENCHAMBER_UNIHUB_APP_ID` together. The runtime keeps the private device
code during legacy browser authorization and encrypts the issued bearer in its credentials
directory. A different runtime identity, authority or application cannot reuse
that login. A restored grant must pass a fresh authority check before use.
Queries of the workspace and live streams have a bounded identity lease.
The store reads the current published goods for the grant. Checkout uses the
selected version and a purchase identifier so a retry can recover the order.

Device mode retains the existing self-service profile and avatar browser
routes. The device profile runtime reads and writes the user's shared profile
through `/api/device/profile` and `/api/device/profile/avatar`, using the
current device grant. The JSON profile contains the fixed user ID, display
name, email, avatar availability and authoritative version. The UI never
receives the device bearer or an external avatar URL. PNG and JPEG downloads
are bounded to 512 KiB and retain their private read-only proxy behavior.
Profile mutations recheck the runtime and session after upstream IO. The
password-change endpoint belongs to the legacy mode and has no device-mode
route; device users retain their explicit local logout.

## Ownership

This module owns UniHub browser and JSON login, registration, the global user gate, self-service profile operations, account projection, personal API key metadata reads, subscription purchases and upgrade quotes for managed web and desktop backends. UI authentication and device pairing remain in `ui-auth` and `client-auth`. UniHub owns identity, billing membership, credits, funds and account permissions. Platform model transport owns immutable task payer bindings separately.

## Invariants

- A signed-in device session exposes UniHub's `accessTier` and `usageMode` to
  both identity consumers and the server-side actor. Responses that omit these
  fields retain paid behavior. The device bearer remains an identity credential
  and never becomes a model API key.
- The account projection reports `modelRecoveryAvailable` separately from
  `modelService`: a suspended model runtime can still allow the original
  authenticated owner to read and reconcile an existing task. This flag
  indicates local journal availability, not permission to read a task or its
  generated artifacts; the model routes enforce identity and payer checks.
- In standalone mode the access gate uses validated runtime identity for API
  requests and WebSocket upgrades. The server verifies the request host against
  its local or configured hostnames before bootstrap and credential issuance.
  Business writes require a credential already
  present on the request, including in passwordless mode. Named browser origins
  must pass the runtime origin check. Originless browser writes with Fetch
  Metadata must be same-origin. An instance with either platform owner setting
  present still requires owner verification and stays locked when the platform is
  unavailable.
- With the platform enabled, the managed server installs `access-gate.js` before bootstrap route registration. Every `/api/*` business request and every host WebSocket upgrade must carry a validated UniHub actor. Identity, runtime pairing, discovery and health metadata remain exact bootstrap exceptions; the GET-only preview, guest-file and guest OAuth callback paths carry their own capability and are validated by their owning routes. Missing configuration, external OpenCode, expired sessions and unsupported runtimes fail closed.
- `GET /api/platform-account/session` returns only the verified identity status, public user and expiry. Password login returns this same contract. Financial projection has a separate request, so unavailable balances cannot prevent a valid user from entering the app. The renderer defers workspace bootstrap and app mounting until identity is verified or the server authoritatively reports standalone mode.
- Native password login, account authorization and MFA exchange fixed JSON bodies with `/api/device/native/login`, `/api/device/native/authorize` and `/api/device/native/mfa`. `account_required` and `mfa_required` preserve their public challenge without creating or publishing a session. Only an `issued` grant enters the existing encrypted store and verified-session pipeline. Passwords, MFA codes and access tokens never enter URLs or logs, and access tokens never enter renderer responses.
- Device grants may also carry an opaque `refreshToken` and absolute `refreshExpiresAt`; those stay only in the encrypted device credential file and never reach the renderer. Before the access token enters its final five minutes, or after an upstream 401, the runtime performs one single-flight public-client `POST /oauth/token` refresh per session, atomically replaces the stored grant and retries the request once. Only `invalid_grant` or an expired refresh deadline clears the session; rate limits, 403 account errors and transient failures keep the refresh token for a later retry. Logout clears local state and additionally calls `POST /oauth/revoke` to revoke the refresh-token family. Account refresh failures never expose tokens to the browser.
- The access gate admits the exact native authorization and MFA POST continuations before a session exists. Other business APIs still require a verified actor.
- A native authorization ID belongs to the runtime identity that started password login. Account selection and MFA must continue that same 5 minute attempt. A newer login, an authorization ID returned by MFA, attempt expiry and logout invalidate the previous ID before any issued grant can be persisted. Native registration uses `/api/device/native/register` with the configured app ID and caller's stable idempotency key. Its `UNKNOWN` result remains HTTP 202.
- Attempt ownership is checked again after asynchronous grant verification. An obsolete grant is removed before it can become the authoritative session or unlock a replacement login.
- Personal identity reads and profile operations remain valid across billing-account selection. Commerce captures still reject a billing-account change. An authoritative upstream authentication failure revokes the exact captured local session; a late response cannot revoke a newer login in the same runtime namespace.
- Self-service routes capture the current identity session before network IO and reject replacement or expiry before accepting the result. Profile reads and display-name writes expose the fixed provider username, display name, email, avatar availability and version. Only the display name is writable through the profile endpoint; email and login username remain read-only.
- Profile and avatar GET/HEAD reads accept a missing Origin only when Fetch Metadata explicitly reports `Sec-Fetch-Site: same-origin`. Explicit origins still require the configured origin check, including packaged desktop origins. Writes always require that check. Runtime authentication and the platform access gate remain mandatory, and reads accept no URL-token identity.
- Avatar upload accepts PNG or JPEG bytes up to 512 KiB. UniHub validates dimensions, normalizes the image and stores it privately. Reads proxy only authenticated `/v1/me/avatar` bytes with a bounded size and image type. External avatar URLs are rejected.
- Password changes require the current password. Success invalidates every local session for that user and issuer, and UniHub revokes identity-provider and browser sessions. An uncertain upstream password result also invalidates local sessions and requires a fresh login. This includes a local logout or session replacement racing the successful upstream response. A rejected current password preserves the session. Passwords never enter logs or persisted settings.
- WebSocket upgrades and readable HTTP media/event streams use the same scoped runtime URL-token rules as the existing UI-auth layer. A URL token minted for one readable/socket path cannot authorize another API path. Open responses and sockets are revalidated on a bounded 1 second timer and close after the actor session expires, is replaced or is removed. Already-started background tasks continue under their existing authority.
- Managed agent-tool, agent-shell-environment, limit-failover, notification and Git credential callbacks bypass user-session checks only at exact POST paths after their existing capability authentication succeeds. An absent or invalid service capability receives the ordinary user-session check. Isolated-space container servers receive no environment bypass; their independent UniHub session is required until an explicit delegation contract exists.

- The dedicated `uiAuthController.resolvePlatformAuthContext` validates runtime identity before selecting a server session through an HMAC namespace. Explicit bearers have sole authority; invalid bearers cannot inherit ambient cookies. Passwordless browser identities require the independent signed instance cookie. Session and client identities are distinct. Without an explicit instance-owner policy, an instance has no global platform user or account.
- Authorization uses Code + S256 PKCE, state, nonce, a fixed redirect URI and signature, issuer and audience verification. Browser login uses its configured public OIDC client; a one-time start ticket and HttpOnly transaction cookie bind the callback. JSON login uses an explicitly configured headless client and verifies its exact audience. Logout and a newer login invalidate pending authorization, including a pending token response.
- Legacy registration forwards the caller's stable idempotency key. `UNKNOWN`, an invalid success payload or a service failure after dispatch preserve uncertainty. Legacy reconciliation sends the original key and metadata without a password. `CREATED` still requires login. Passwords and provider responses are never logged or persisted. The access-token session is persisted only in the encrypted, mode-`0600` backend store described below; the public error contract contains only known error codes, supported interaction kinds and allowlisted password issue codes.
- Upstream `rate_limited` errors retain a validated positive integer wait of at most 86400 seconds through `retry_after` and the numeric `Retry-After` response header. Valid JSON metadata takes precedence; a bounded numeric upstream header is the fallback. Missing, malformed, zero, negative and excessive waits keep the generic error, and other error codes never receive wait metadata. The adapter does not infer a cooldown, parse HTTP-date wait headers or retry a registration, password authorization or token exchange automatically.
- Registration limits match UniHub: display names contain at most 80 Unicode code points; a supplied registration password contains 8 to 128 Unicode code points, at most 72 UTF-8 bytes and no control characters. The adapter adds no composition, username or email exclusion rule. UniHub remains authoritative for explicit organization policy. `invalid_password` errors may include `password_issues` containing only `too_short`, `too_long`, `too_many_bytes`, `control_character`, `letter_case_and_digit_required`, `special_character_required` or `repeated_character`; absent or malformed metadata retains the generic error. New profile passwords also accept the 8-character minimum, while current-password login remains unchanged. A passwordless recovery rejected with `invalid_password` becomes `platform_registration_password_required`; the caller can re-enter a password using the same key and metadata. Other recovery errors do not authorize a new key.
- The managed backend keeps the current UniHub access-token session encrypted in `$OPENCHAMBER_DATA_DIR/platform-account-sessions.json`, with an opaque identity index, atomic writes and `0600` file permissions. The file never contains the raw runtime identity or a plaintext token, and public responses never contain tokens. Approved UniHub clients also return an opaque refresh token; the backend stores it in the same encrypted record with a 30-day refresh expiry and rotates it before the one-hour access token expires. A restart restores both credentials without exposing either token to the renderer. If the refresh family is expired, revoked or rejected by UniHub, the local session is cleared and the UI asks for a fresh login. Runtime authentication, BYOK configuration and pairing are unchanged by platform logout.
- Account switching verifies current UniHub membership. Failure leaves the previous selection intact. Task transport must capture actor/account before a task starts and must never re-read the current selection to charge an existing task.
- The server-only knowledge result reader binds a current user session, payer, model and task to a fresh task credential. It sends the current access token only to the configured HTTPS gateway, refuses redirects and caps the response. It rechecks the session before returning bytes. It is not a browser API and does not expose either token to WeKnora. The gateway validates the original call, current account membership and settlement; a later revocation can race that point-in-time check.
- The server-only managed knowledge adapter keeps the original access token and task credential inside the account runtime. Paid preflight and dispatch accept only the two fixed model/wire pairs and use both credentials at the trusted HTTPS gateway. Embedding requests keep the public UniHub model and 1024 dimensions; when `encoding_format` is present, only `float` is accepted. Rerank requests keep the nested native input and parameters body. Both dispatch the validated caller bytes unchanged. `index_read` uses only the captured original access token and has no task or dispatch headers. It returns route metadata without paid authority, including a nonnegative upstream access version that remains separate from the local account version. Network operations check the same login and account version before and after IO.
- Managed result evidence comes from one no-store HTTPS response. The adapter hashes the exact body bytes and validates the receipt from that response, including duplicate fields, schema, identity, task, call, current reader credential, settled status, model, wire, expiry and body digest. The historical producer and pin remain historical facts; a consumer checks the active route before reuse. Raw credentials and encoded receipts stay private.
- Managed knowledge preflight, route reads, dispatch and result reads refuse external gateways in enterprise mode. Loopback-only gateways remain local to the machine.
- The product client sends no OIDC client secret. Configuration pins the issuer and API URL. Browser login uses `OPENCHAMBER_UNIHUB_CLIENT_ID` and `OPENCHAMBER_UNIHUB_REDIRECT_URI`. JSON login and registration require `OPENCHAMBER_UNIHUB_HEADLESS_CLIENT_ID`; `OPENCHAMBER_UNIHUB_HEADLESS_REDIRECT_URI` defaults to the existing redirect. There is no audience fallback. The console URL is optional. HTTP is allowed only for loopback services. Discovery endpoints share the configured issuer origin.
- Legacy auth-method availability reports local configuration. UniHub still controls whether that client may register or authenticate. Legacy MFA, CAPTCHA and policy challenges remain explicit unsupported interactions. Device mode advertises native password login and registration, with Totp and BackupCode challenges handled by the native JSON flow.
- The auth-method response includes a same-issuer password recovery URL when UniHub is configured. The UI opens that provider-owned page in the system browser; SuperWagie never handles or stores recovery passwords.
- Upstream requests use an exact method and path allowlist. A commerce capture fixes the backend session, actor, account, service URL and client audience. It rejects a changed account or login before and after network IO. A mutation interrupted after dispatch remains uncertain and must be reconciled by its original operation; an HTTP failure is not evidence that no mutation occurred.
- VS Code, external OpenCode and mobile are unsupported in this slice. The shared UI displays that state. The backend refuses external OpenCode independently.
- Account, subscription and credit fetch failures are errors. They never become an empty authoritative balance. Membership is filtered to SuperWagie. Available credits include valid, unfrozen batches only.

- Usage reads only the selected billing account, checked before and after upstream I/O. The two report pairs use fixed UniHub routes: product `/usage/summary` and `/calls?limit=20` under `usage:read`; LLMRouter `/model-pool/usage/summary` and `/model-pool/calls?limit=20` under explicit `usage:llmrouter`. UniHub enforces client instance, account role and the LLMRouter native `product_runtime` filter. The adapter verifies the returned scope and row bindings, strips identity and provider fields, and omits finance fields from actor-only reports. Missing scope or an invalid response is an error.
- Signed-in quick setup may POST the fixed UniHub account model-discovery path. UniHub applies the registered catalog scope and account policy before returning model metadata. Other methods and subpaths are not allowed.
- Authorized usage reports retain UniHub's confirmed charged and refunded amounts even when a later operation leaves the call `UNKNOWN`. Call status and completeness remain authoritative; an unknown operation neither erases confirmed amounts nor turns held funds into a confirmed charge.
- Failed usage reads recheck the captured login and account selection before applying authentication failure. A stale response returns `platform_session_changed` without revoking the current session or broadcasting expiry. An authoritative 401 for the current selection still revokes that login and returns `platform_session_expired`.
- Reporting reads existing records from the configured identity and billing service. It submits no new usage, prompt or telemetry and adds no gateway or provider egress. The account gate and managed web/desktop support are unchanged; VS Code, hosted mobile, Capacitor and external OpenCode remain unsupported.
- `GET /api/platform-account/api-keys?accountId=...` reads existing UniHub managed API key metadata for the selected account. It captures the refreshed login and account selection, checks both before and after upstream IO (including failures), and never lets a stale authentication response revoke a newer selection or login. UniHub checks its registered `model-credentials:write` scope, client instance and current account role. The adapter additionally filters by the captured actor, account and `superwagie` product, including for account owners and billing administrators.
- The key response is `{ accountId, keys: [{ id, name, createdAt, expiresAt, revokedAt }], incomplete }`; expiry and revocation may be null. IDs are record identifiers, not usable keys. Credentials, digests, masks, model scopes and internal ownership fields are not projected. A malformed list or failed read remains an error. `incomplete` is true when the original upstream list reaches its 500-row cap, before owner filtering, and does not claim that older keys are absent. No key is issued, revealed, copied, revoked or configured by this read, and it does not describe LLMRouter native keys or host-wide model connections. This fixed identity/billing-service read remains available in enterprise mode and adds no provider entry, model request, listener or telemetry.

- SuperWagie keeps durable UTC daily activity in `unihub-usage/activity.sqlite` under the managed data directory. Each observation uses the existing account `calls?limit=1&from=...&to=...` report's exact transaction total; no detail pagination or 5000-call cap is involved. Updating a date replaces its observed total instead of adding the total again. The journal contains daily counts and authorization scope, with no credentials, call rows, model output or balances. Historical dates have no TTL. A lower upstream total preserves the saved count and marks that date for review instead of erasing local history.
- A verified identity read starts collection during ordinary application use, without opening the chart. A new identity with no selected payer resolves the same authorized personal-account default as the account page, without changing the selection. Collection immediately checks today, closes yesterday, and fills missing historical dates in small background steps. A 60-second task and coalesced completion/reconnect hints maintain the record. Events only wake authoritative reads; a message, model result or BYOK event never increments the counter directly. Initial account/storage failures retry while the same identity remains valid, and do not prevent sign-in.
- Web and Electron share this managed-backend collector. Electron saves it locally; a web client uses its connected server's data directory. VS Code, hosted mobile, Capacitor and external OpenCode retain the explicit unsupported account state. There is no new provider, listener, telemetry upload or conversation egress. Session, account-selection and configuration changes invalidate captured jobs before and after network IO and journal writes; logout and shutdown cancel requests and drain work before closing SQLite.
- History reads authenticate the current session and payer, then make one fresh single-day probe to establish current product, instance, actor/account visibility and financial permission. Only the corresponding saved scope can be read. A 403 clears the previous scope and waits for a new authorized observation; later permission restoration resumes collection without requiring a new login. Issuer, API, client, user and account are stable journal keys across credential refresh and restarts. A stale response cannot borrow a newer revision: the journal revision is captured before the network request and committed with CAS in a short SQLite transaction.
- The chart returns 365 daily integer counts with per-date `unknown`, `partial` or `complete` coverage, plus saved/synchronization metadata. A known zero requires a successful observation; missing dates remain unknown. Today's coverage describes the captured probe cutoff, with the same cutoff anchoring the calendar across midnight. An incomplete or under-review day keeps the yearly result incomplete. Undated history remains a separate scope-level count and is never added once per date. Failed reads cannot produce an empty successful calendar; the renderer may retain an already loaded same-owner snapshot while displaying a refresh failure.
- SQLite uses private directory/file permissions and full synchronous commits. Malformed data, unknown schemas, linked paths, busy writes and storage failures remain explicit errors; the original database is preserved. The journal never authorizes access on its own. Its saved observations are activity history, not an alternative financial ledger.

## Decisions

### Why daily snapshots and not yearly detail traversal

UniHub already returns an exact query total beside one requested row. Saving that total per UTC date makes repeated synchronization idempotent and keeps the yearly graph independent of the number of calls. Persistent SQLite rows and a short CAS transaction protect restarts and concurrent identities without retaining every call ID. The previous bounded yearly traversal could only display a partial result above 5000 calls and repeated that work whenever the chart reopened.

### Why identity reads restore account-key consumer ownership

After a successful identity or account read, the server can restore the current
account-key receipt's in-memory owner. This is per-process state repair, not
part of answering the read: it runs in the background and concurrent reads for
one runtime identity share a single restoration, so opening the user center
never waits on provider verification or conversation-store migration. The hook
never issues a key, starts a probe or changes selected models. A missing
receipt or a consumer recovery failure leaves the verified identity usable.
The account projection is captured before restoration is scheduled, so a
later account or login change cannot make a stale read visible; the change
is reflected on the next read.

The captured commerce session allows model discovery, key issuance and exact
same-key `POST /api-keys/:id/models` additions and `POST /api-keys/:id/scope`
upgrades only for its selected account. Other methods and subpaths remain
forbidden. Scope upgrades
retain the existing credential and use the server's registered product and
instance, with ownership and eligible models enforced by the account service.

### Why API key records are filtered again for the current user

UniHub permits account owners and billing administrators to list other members' keys. The personal user center exposes only the current actor's records, so the adapter filters server-side and projects only stable identifiers and timestamps. The upstream service stores only key digests; inventing a mask or reading a host-wide model connection would misrepresent both the credential and its owner.

### Why the access gate uses actor state

Every business API, including BYOK, requires a UniHub user. The gate reads the bounded local identity session without querying balances, subscription state or financial permissions. Login remains available when financial projection fails, and model funding retains its own authorization.

### Why socket checks run locally

A single timer checks active connections once per second against the account runtime. Logout, expiry and session replacement close those connections within that interval without remote identity requests. Scope validation happens before the URL token's bound identity is selected.

### Why the backend session store is encrypted and bounded

The repository has no shared protected OS credential store, while the managed
web and desktop backends need the same restart behavior. The encrypted stores keep
an access-token session and, for approved clients, its opaque refresh token under
the existing data directory, keyed by a hash of the validated runtime identity.
The access token remains bounded to 1 hour; renewal happens through UniHub's
one-use rotating refresh grant, never by extending an access token or storing a
provider password. Desktop uses its existing device identity to select its
independent platform session. Native login uses local JSON forms; the
system-browser device flow remains available through its compatibility routes.

### Why device refresh token rotation stays behind the runtime

The renderer receives only public identity and expiry, so one server-side
single-flight owner performs every refresh-token rotation and request retry.
Two renderer callers, or a refresh timer racing a business request, therefore
cannot replay one rotating token and trigger family-wide reuse detection. A
transient refresh failure keeps the mounted workspace and stored refresh token
until a later retry; only an authoritative `invalid_grant`, 401 refresh response
or elapsed refresh deadline returns the user to sign-in.

### Why native device login shares the existing grant pipeline

The renderer submits passwords and MFA codes only to the managed backend. Native
challenges use the identity-keyed transaction map that also fences the legacy
device flow, and issued grants use the same encrypted store and authority
verification. This keeps restart recovery, logout, revocation and session
replacement consistent across both login paths.

### Why managed knowledge requests stay in the account owner

The account runtime owns the current access token and selected payer. Its knowledge adapter captures that session and keeps credentials inside server-side closures while it calls the fixed LR routes. `index_read` has a separate request shape and cannot issue paid dispatch authority.

### Why the callback uses a browser bridge

The system browser cannot send the desktop device bearer. A 5 minute, single use start ticket transfers only login initiation to that browser. The resulting platform session is attached to the original validated device namespace. Neither start nor callback grants runtime access.

### Why JSON login has a separate configured client

The existing browser audience retains its original permissions. An explicit headless client gives deployment control over registration and commerce scopes, while preserving the browser flow for existing installations. A configured form can still receive a service policy refusal.

### Why registration uncertainty retains the original key

An identity insert can succeed before the response or local persistence fails. The original key and nonsensitive metadata let UniHub read that registration; issuing a new key could attempt another identity creation.

### Why platform login does not install a model provider

Adding a provider requires immutable task identity and durable model call recovery. Account login displays membership and credits. The injected model-runtime availability check controls whether the page offers platform model guidance. That check reports configured managed service availability, while task settlement remains an independently queried authoritative state. Identity reads contain no conversation content and create no provider entry.

## Subscription commerce

The commerce adapter owns product-wallet recharge intent, sandbox settlement,
first or expired membership purchases, add-on purchases, upgrade quote acceptance,
and read-only order projection. UniHub owns prices, membership authorization, wallets, payment
operations and fulfillment. The adapter neither calculates model charges nor
uses a redirect or HTTP success as evidence of funds arriving.

- Commerce captures the verified actor, selected account, service namespace and
  backend session before work begins. Its request closure rejects account or
  session changes. Financial actions recheck membership, financial role and
  product scopes against UniHub; caller-supplied account IDs must match.
- Published SuperWagie memberships and addons, plus legacy llmrouter addons,
  remain visible. Existing authorized cash can purchase legacy formal offers.
  `payments.mode` describes external funding, while `canPurchase` describes
  financial authorization. External collection is available only when UniHub
  reports configured payment providers; missing configuration stays unavailable.
  Sandbox offers are never listed, and product-wallet recharge or simulated
  settlement is not exposed even when UniHub reports a sandbox capability.
  Only published non-sandbox offers can be purchased from an existing
  authorized balance or through an external provider checkout.
- Formal offers marked `entitlements.pricing_program=superwagie-ai-points-v1`
  expose `purchaseReadiness`. New purchases, quotes and first acceptance require
  authoritative `native_credits.ready: true`, even when paid from cash. Missing
  or false readiness returns `points_runtime_unavailable`. CREDIT rates alone
  do not establish usable point benefits. The marker does not block recovery of
  an already admitted original intent.
- Cash values remain canonical decimal integer strings in CNY/6. External
  recharge amounts must be positive whole cents. UniHub chooses the offer's own
  product wallet and any explicitly authorized unified-wallet funding. The
  adapter never transfers another product's cash or simulates real collection.
- A fresh active membership cannot be purchased again. An explicit upgrade
  obtains UniHub's quote, with exact charge, incremental credits, subscription
  version and expiry. The quote is persisted under its actor, account and service
  before it is returned. First acceptance checks that binding and expiry, then
  journals an upgrade intent with the original quote and idempotency key.
  Unknown acceptance can recover after quote expiry with the same key. A known
  order is read from the account order list; missing order IDs are never replaced
  by a newly generated request. Renewal is not exposed through this adapter.
- Product-wallet upgrade quotes and their bound checkout and wallet-acceptance
  requests advertise legacy net-upgrade support. A quote with applied old-plan
  credit must carry a positive amount due and zero estimated refund. The amount
  due plus the applied credit matches the quoted catalog price. External quotes
  retain the original amount and its cent-ceiling validation. Earlier quotes
  and scoped full-price upgrades keep the original refund contract.
- Only an upgrade acceptance returning HTTP 409 `quote_invalidated` is a
  definitive pre-admission quote rejection. It marks the intent FAILED so a
  freshly quoted action can proceed. Generic `conflict` remains UNKNOWN because
  it can originate in ledger work; it never authorizes another financial command.
- The private `unihub-commerce/state.json` journal persists actor, account,
  service namespace, idempotency key, original amount, offer or upgrade quote,
  status and object IDs before network mutation. Version 2 also stores immutable
  quote bindings. Version 1 recharge/purchase records remain readable and are
  retained on the next version-2 write. It stores no token, password, balance or model
  content. Service namespaces include API URL and authenticated client ID.
  A legacy operationId on an intent is an original ledger operation receipt,
  not an idempotency key. It remains readable and is retained unchanged on
  later writes; it is never projected to the renderer. Passive reads do not
  strip or migrate journal fields.
- Passive overview requests never submit financial commands. Explicit recovery
  reads a known object; if the original response was lost before its ID was
  saved, recovery resubmits only the original payload and idempotency key. A
  repeated request with changed parameters is rejected.
- External checkout remains pending until UniHub reports payment and
  fulfillment. Balance purchases display payment and fulfillment independently;
  their local intent is applied only once payment is PAID and fulfillment is
  FULFILLED. Response loss remains UNKNOWN and prevents the same actor from
  starting another uncertain operation on that account.
- Financial read failures remain errors. Missing financial scopes produce
  explicit null collections with missing-scope metadata, and nonfinancial roles
  receive no financial order or local intent list. Local intents also require
  the current read scope for their kind; scope revocation hides their projection
  while retaining unresolved write guards. Empty authorized results are
  represented by empty arrays.
- The journal has one writer per data directory, atomic fsync-backed writes and
  an 8 MiB limit. A SQLite kernel guard and a complete PID/UUID owner record
  fence concurrent writers; a crashed writer's dead-owner record is reclaimed
  by exactly one restart. A live, malformed or inaccessible owner, corrupted
  state and a second writer fail closed. Graceful shutdown waits for active
  commands and releases its own guard and owner record. The legacy
  `writer.lock` remains for compatibility with older writers: after a crash,
  an operator should stop all processes using the data directory, preserve
  `state.json`, and remove only `unihub-commerce/writer.lock` before restarting
  with a build that predates automatic dead-owner recovery.

### Why commerce adopts the kernel-owned writer guard

An exclusive wx owner file cannot distinguish a crashed writer from a live
one. Its leftover record made every later financial overview fail closed until
an operator removed the file, while the journal itself stayed valid. The
existing platform-model guard serializes acquisition with an exclusive SQLite
transaction and reclaims only a complete owner record whose PID no longer
exists. Reusing it recovers that restart without touching state.json, legacy
ledger receipts or uncertain financial intents. Deleting any lock on every
startup was rejected because it could admit two concurrent writers; keeping
the owner file also excludes an older application that predates the guard.

### Why recovery requires an explicit action

A response can disappear after funds were applied. Persisted keys let UniHub
return the original result, while an explicit recovery action prevents page
mounts, refreshes and account switches from initiating payments.

### Why external checkout and wallet purchase remain separate

An external provider checkout and a purchase from an existing authorized
balance have separate idempotency and authorization boundaries. External
checkout uses its own durable original-provider receipt and separate
fulfillment state. A balance purchase rechecks the offer, membership and
financial role before debit. Neither path creates a sandbox recharge or a
simulated settlement.

### Why points have a separate runtime readiness gate

Published model CREDIT rates describe pricing. They do not prove that the
activated native API key consumes CREDIT. The formal points program is enabled
only by authoritative native-credit readiness. A missing or false capability
blocks new formal points admissions. Explicit cash keys retain cash funding;
explicit credit keys require their own native readiness and account access.
These source gates do not establish deployed provider, merchant or settlement
acceptance; those require separate runtime verification.

### Why credit batches preserve their declared scope

The account projection returns batch balances, reservation, start, expiry and
frozen state. Only a batch explicitly marked for SuperWagie can appear as a
subscription or addon. Legacy batches and other products remain `other/shared`,
with no foreign product or source-order identifiers. Totals retain exact integer
arithmetic and exclude frozen, future and expired available amounts. Subscription
offer metadata is optional for older servers; missing fields do not invent an
upgrade tier or price.

## Sandbox setup

Registration and login can be enabled before model integration. Set the 4
identity variables below; leave `OPENCHAMBER_UNIHUB_GATEWAY_URL` and
`OPENCHAMBER_UNIHUB_MODELS` unset. The account response reports
`modelService: unavailable` while registration, login and logout remain usable.
UniHub still needs its identity service, database and ledger dependencies.

The headless client must enable registration and password login, map to
SuperWagie, and allow `accounts:read`, `subscriptions:read` and `credits:read`
for the account page. Self-service nickname, avatar and password writes also
require `profile:write`. Membership and credit reads are part of the separate
account projection. If they fail, the page reports an error while personal
profile controls remain available. No membership purchase or model credential
is required to sign in.

Configure these values in the managed backend's environment and restart it:

| Variable | Value |
| --- | --- |
| `OPENCHAMBER_UNIHUB_ISSUER` | The issuer used by the UniHub identity service. |
| `OPENCHAMBER_UNIHUB_API_URL` | The UniHub API origin. |
| `OPENCHAMBER_UNIHUB_HEADLESS_CLIENT_ID` | A public client explicitly enabled for JSON login and registration. |
| `OPENCHAMBER_UNIHUB_HEADLESS_REDIRECT_URI` | The exact redirect registered for that client. JSON login does not navigate there. |
Missing scopes are shown in the account page. Financial actions require the
account's current owner or billing administrator role.

Register and sign in at the app's login screen. Open User center to edit the
profile or password, then open membership and add-ons to select an offer.
Confirm the purchase, then verify both payment and fulfillment. A backend
restart restores a valid platform session from the encrypted local store; an
expired access token requires sign-in again. The journal and UniHub orders
remain available.

The browser OIDC client and optional console link retain their separate
configuration. External checkout requires UniHub to advertise configured
providers and the selected offer to pass native-credit readiness. Merchant
configuration alone does not prove payment, fulfillment or refund acceptance.

## Optional instance-owner HTTP access policy

A deployment may explicitly pin the existing instance to one UniHub user by
setting both `OPENCHAMBER_UNIHUB_INSTANCE_OWNER_ISSUER` and
`OPENCHAMBER_UNIHUB_INSTANCE_OWNER_USER_ID` in the trusted server environment.
The issuer must exactly match the verified session issuer and the user ID must
match the verified session user. The chosen user can continue using the same
instance across devices and billing-account changes. A different user is
refused by the common business API and WebSocket authorization gate. Incomplete
settings fail closed. With both settings absent, existing behavior is unchanged.

The operator must establish the owner independently before setting this policy.
A first browser login does not claim or migrate existing data. Restarting the
server with different environment values changes the policy, so deployment
configuration must be protected and any prior data attribution resolved.
Existing grant-only preview and guest URLs remain bearer capabilities, and
trusted service callbacks use their own credentials. The policy does not
isolate OpenCode, plugins or tools sharing the operating-system user or their
inherited credentials. It is not sufficient to run untrusted extensions or
multiple users against a shared runtime.

### Native usage and CREDIT sales readiness

Usage summaries preserve optional `native_usage` operation/measurement dimensions and `usage_coverage` canonical decimal counts after the existing scope and finance checks. Missing coverage from an older server remains absent. Native quantities use exact decimal strings, scales 0 through 9, unique operation/dimension keys, known units and compatible operations. Aggregated values may exceed the 38-digit per-call limit; the adapter bounds totals and coverage at 1024 digits, groups at 10 and dimensions at 4096 per operation. Integer dimensions require scale 0. No provider token observations are inferred from settled counts or billing completeness.

Catalog offers preserve optional transport-only `sales_readiness` as public `salesReadiness`. Absence supplies no readiness evidence and retains old-server purchase compatibility. Existing orders, balances and recovery reads do not depend on current sale readiness. Only a purchase rejected with exact `credit_rates_unavailable` and HTTP 409 marks its dispatched intent FAILED without a resource ID. Other conflicts and uncertain failures retain UNKNOWN and same-key recovery. UniHub owns the pre-admission guarantee that this rejection creates no new order or billing command; the BFF never infers that guarantee from a generic HTTP status.


## Direct merchant checkout

Commerce exposes exact account-scoped checkout routes through the private
UniHub method/path allowlist. Web and Electron use the managed backend;
VS Code, hosted mobile, Capacitor and external OpenCode retain their explicit
unsupported account state. These routes send financial metadata to the existing
account service and add no model-provider entry, conversation egress or listener.

A checkout uses exactly one offer or external upgrade quote and an explicit
WeChat or Alipay provider. The backend persists the original idempotency key,
actor, service, account, product, amount and provider before dispatch. An unknown
create is recovered with that same key. A known checkout reconciles its original
record. An unresolved local checkout intent blocks a new payment until UniHub
reports a terminal outcome. An expired artifact cannot determine whether an
earlier payment succeeded. Unknown intents with no resource can be explicitly
retried with their original key; opening or refreshing the account does not
dispatch those commands.

The purchase summary omits purchase-order history and reads checkout state in
parallel with catalog and wallets after the account and scopes are verified.
Order history uses the separate authenticated commerce orders read. Its failure
has its own state and never becomes an empty history or a purchase failure.
Provider sessions can report their expiry in UTC or with an explicit RFC 3339
offset. Both the managed backend and renderer accept those representations and
compare the resulting instant independently of the device's time zone.

A pre-admission operation_pending response is different: UniHub returns it
from its commercial check before any checkout record exists, so there is no
resource or provider session to reconcile. The BFF still records an UNKNOWN
intent under the original key to cover a late duplicate of an already admitted
request, but releases that hold after a short bounded window. Both the overview
reconciliation and the write guard heal older journal records of this exact
shape (checkout, no resource ID, UNKNOWN, errorCode operation_pending). UniHub's
authoritative commercial exclusion remains unchanged; this only stops a local
admission guard from blocking every future checkout forever after a rejected
create. Genuinely pending checkouts with a resource ID remain blocking.

External quote requests include `payment_source: external`. Local quote storage
retains the funding source; wallet acceptance refuses an external quote and
external checkout refuses a wallet quote. The authoritative external quote must
carry `cny_cent_ceil_v1`, its original amount, and the exact rounded-up cent total.
No adapter rounds an ordinary wallet quote for checkout.

Checkout reads preserve separate payment, fulfillment and refund states.
The backend advertises the Alipay scan contract in `alipay_checkout_qr`.
The BFF offers Alipay for new purchases only with that capability and uses
`X-UniHub-Alipay-QR: 1` on checkout requests to opt in to the scan session.
Replay retains the original order ID, provider and selected session.
The BFF sends the verified checkout back with a new intent so that the panel
can show the code immediately. Both client versions read the same intent
journal, which contains neither QR payloads nor presentation fields.

Closing, reconciliation and refund always target the original checkout.
A centrally reviewed refund can return `REJECTED`. When payment remains `PAID`
and fulfillment remains `FULFILLED`, this is an active purchase: its local
checkout intent becomes `APPLIED` and no longer blocks a new purchase. Other
unfulfilled or uncertain states remain pending. Rejection never means money
was refunded or the original purchase failed. Original checkout reads and
explicit refund replay retain the saved refund key and reason; the upstream
returns its original rejected refund without admitting a new one. No local
key rotation, automatic refund replay, wallet change or benefit mutation is
performed. If this instance has no saved refund key, an authoritative original
checkout read precedes creating one. A rejected result is returned without a
new key, refund POST or synthetic local refund receipt. UniHub owns its refund
ID and the release of reviewed batch holds.
Refund recovery persists its original refund key before network IO, including
for a server-listed checkout first recovered on this instance. Expiration is
only display metadata; it never proves closure. Capability loss does not hide
existing checkout records. Old servers lacking the checkout capability retain
their existing wallet path. Expiration is only display metadata for an
upstream checkout: it never proves closure, refund or fulfillment. For local
admission control, a passed session deadline releases the local recovery
intent after the code can no longer be paid.

Refund reasons must be nonempty and at most 80 UTF-8 bytes. The HTTP action and
new journal writes share that contract before a refund key or reason is saved.
A retry retains the original reason and key, including after response loss.
Older journals may contain a reason accepted by the former 200-character
limit. Such receipts remain readable, and unrelated intents can still be
written, but an invalid refund identity cannot be changed or newly copied by
normal journal writes. Refund dispatch returns `platform_refund_repair_required`
without replacing the reason, rotating a key or issuing another refund.

There is no automatic repair because the legacy journal contains no conclusive
upstream pre-admission rejection evidence. To repair one, an operator must stop
all processes using that data directory and back up `unihub-commerce/state.json`.
Verify the exact original checkout and refund key against authoritative UniHub
records or a conclusive validation rejection showing no refund was admitted.
Only with that evidence may the operator replace the invalid `refundReason`
with an agreed reason of at most 80 UTF-8 bytes, preserving the original
checkout, actor/account/service, refund key and all other receipt fields, then
restart and retry explicitly. A timeout, missing response or absent item in a
partial listing is not rejection evidence. If admission is unknown or a refund
was admitted, leave the journal unchanged and recover the original upstream
refund; never infer permission to replace its request.

Payment sessions are parsed at both HTTP boundaries. WeChat `weixin:` data only
becomes a locally encoded QR image. Alipay redirects require HTTPS, the exact
`openapi.alipay.com` host and `/gateway.do` path, with no credentials or alternate
port. The renderer opens an accepted link only through the shared external URL
boundary after an explicit click. Payment artifacts and merchant credentials
are never persisted in the local recovery journal.

The formal credit program is available only when `native_credits.ready` is
explicitly true. Missing readiness stays unavailable. Sandbox behavior and
legacy offer funding retain their earlier contracts. Merchant configuration is
separate from native-credit readiness, and a capability never proves an actual
payment or model settlement.


A validated checkout list synchronizes matching local recovery intent. Matching
includes captured service, actor, account, original checkout ID, product,
provider and exact amount. Failed reads and unknown creates without a resource
ID remain unresolved. The saved intent snapshot and active-operation fence
prevent an older read from overwriting a newer refund or reconciliation.
An external quote rejected with exactly `quote_invalidated` and HTTP 409 keeps
its original failed key and permits a fresh quote only after new confirmation.


## Hosted selected-material identity

The read-only hosted pilot uses a separate `session:mobile-official:<random>`
namespace, issued and resolved only by `guests/mobile-official-auth.js`. Ordinary
UI and platform identity resolvers never recognize its cookie. The global gate
allows its exact auth-control endpoints before product login, while the existing
runtime UI/tunnel gate still protects every one of those routes. Only exact GET
`/api/mobile-official/reader` list/project/content paths resolve a signed-in pilot actor. Existing full C01 read paths keep their ordinary account identity and ignore ambient pilot cookies. Prompt,
task-file, guest-service, settings, scheduling, filesystem and unknown API
requests still require independent full product authority.

`identityAccounts` verifies `/v1/accounts`, applies the existing personal-first
initial account rule, preserves an explicitly removed selection as null, and
uses session/account/mutation fences before persisting account scope. It reads
no finances, starts no usage activity and triggers no model or account-key
bootstrap. Account selection changes only the isolated login's scope. Full
managed web/desktop identities and their existing permissions remain separate.

### Why pilot identity cannot become ordinary API authority

The pilot's random HttpOnly cookie is mapped to an internal namespace only on
exact selected-material GET routes. Cookie path, viewport, user agent and client
kind provide no authorization. An explicit invalid bearer is rejected before
pilot fallback. An independently full-authorized credential keeps its existing
permissions; adding a pilot cookie neither creates nor removes those permissions.

## Product-credit wallet

Cash checkout reads and actions preserve UniHub's `close_pending` receipt.
Identical concurrent checkout actions may share a result. Different actions
for the same checkout run in order, so a reconciliation cannot consume a close.

- The backend sends `X-UniHub-Product-Credit-Wallet: product_v1` when a
  managed product model proxy is configured, the managed model runtime is ready,
  and enterprise mode permits the hosted transport. UniHub decides capability
  availability, current actor permissions, and the eligible catalog.
- The account page uses the origin product's authoritative spendable credits.
  It includes unexpired pack batches and original expiration dates after the
  membership expires. Legacy clients continue to read legacy balances.
- The wallet lists shared CNY, allowed product orders, and current renewal
  settings. Mutations capture the billing account and include the settings
  version. An active purchase or uncertain local payment blocks a second
  payment. Cash top-ups use their own upstream checkout and appear settled
  after the cash credit commits. One journal records the original payment
  version and idempotency key so retries keep the first request's semantics.
- UniHub can list payment sessions for several authorized products. The app
  validates the account on every checkout in the list, then reads SuperWagie
  checkouts and legacy LLMRouter order checkouts using their payment contracts.
  Cross-product order history and renewal settings come from the wallet view.
- The managed SuperWagie runtime sends its captured user's access token to
  the configured HTTPS model proxy. The isolated proxy validates the
  product actor with UniHub and owns the permanent product key and fresh
  origin proof. The checkout, model journal, and renderer hold no product Key
  or deployment credential. A receipt read uses the original key and call ID.
- The hosted product runtime supports Chat Completions streaming, image
  generation, masked editing, video, speech, PCM WAV transcription, and the
  governed text embedding and rerank routes. A media call keeps its original
  scope and ID. Synchronous media reads the settled original artifact from
  LLMRouter and checks its digest before returning it. Asynchronous edits
  and videos use the original status and result endpoints. Knowledge work
  persists the authorized product Key ID with the route pin, verifies
  the same-response result receipt, and never sends a second paid request
  when the first response is missing. Bundled Knowledge Library PDF OCR uses
  its confirmed document action and the selected SuperWagie payer. The
  original call supplies the settled result used to reparse the local PDF.
  Existing BYOK stays independent.
- Monthly subscription dates follow the activation day in the China
  commercial calendar, using the last day in shorter months and restoring
  the activation day when it exists. Annual plans pay for 12 such periods.
  A pack is valid for one calendar month from checkout fulfillment. A
  same-term upgrade starts a new cycle on confirmed payment. A scoped
  full-price upgrade estimates the previous plan's recoverable value for
  return through its original payment channel after its current model calls
  settle. A negotiated legacy upgrade applies that value to the quote and
  charges the amount due. The purchase journal keeps the original order
  binding and the new subscription association through recovery.

### Running the isolated model proxy

Run `node packages/web/server/product-model-proxy.mjs /path/to/private-config.json`
on a dedicated host or service identity with no user-command execution.
The configuration takes `uniHubOrigin`, `modelGateway`, `allowedModels`,
`serviceCredentialFile`, `vaultPath`, and optional `instanceId`, `host`,
`port`, `tlsKeyFile` and `tlsCertificateFile` fields. The gateway URL ends in
`/platform/v1`. New dispatch and knowledge preflight use UniHub's public
SuperWagie policy for the requested operation. An omitted operation, a null
policy map, or an HTTP 404 uses `allowedModels`. An empty operation list
denies dispatch for that operation. A failed or invalid policy read returns
503 before issuing a grant. Existing receipts and results use the original
authorization during policy changes and outages. Include `PaddleOCR-VL-1.8`
in `allowedModels` when confirmed Knowledge Library PDF OCR uses the legacy
allowlist. Supply a registered SuperWagie runtime credential with
`model:authorize`, a durable private vault, and TLS. If the proxy uses plain
HTTP on loopback, terminate TLS at the dedicated reverse proxy. Keep the
service mapping and encrypted vault stable because call receipts remain
bound to the original product Key. Run one proxy process on the vault's
local filesystem. A writer guard refuses concurrent proxy processes sharing
that vault. Keep one authoritative vault per tenant when replacing a host.
Unreadable stored Key data suspends access without issuing a replacement.

Set `OPENCHAMBER_UNIHUB_PRODUCT_MODEL_PROXY_URL` to the HTTPS origin of the
isolated proxy in the SuperWagie app process. This is trusted server
configuration because the origin receives the current UniHub user access
token. Old installs and instances without that origin retain legacy billing.

### Seamless web handoffs (AgentWiki and Xiashuo)

- `POST /api/platform-account/agentwiki/web-handoff` and `POST /api/platform-account/xiashuo/web-handoff` exchange the current verified UniHub device access token server-side at the target origin's `/api/auth/unihub/seamless/device-handoff` endpoint and return a single-use handoff URL without exposing the bearer to the renderer.
- Xiashuo handoff defaults to `https://agentsbb.quukk.com`, allows explicit loopback HTTP origins (`localhost`, `127.0.0.1`, `[::1]`), and supports private or staging instances via `OPENCHAMBER_XIASHUO_WEB_ORIGIN` (an `http:` or `https:` origin without credentials, query, or hash). Unknown origins fail with HTTP 400 (`invalid_xiashuo_origin`), and `returnTo` is constrained to safe relative paths (default `/app`). Ready responses return a hash-router handoff URL (`/#/app/unihub?seamless_handoff=...&returnTo=...`).
- Both handoff endpoints block cross-environment credential forwarding: when `OPENCHAMBER_UNIHUB_API_URL` points to a non-loopback, non-production UniHub authority and the corresponding target override (`OPENCHAMBER_AGENTWIKI_WEB_ORIGIN` or `OPENCHAMBER_XIASHUO_WEB_ORIGIN`) is unset, targeting the default production web origin skips upstream token submission and returns `status: 'direct'` with `reason: 'environment_mismatch'`.

### Device monitoring

The optional monitor accepts a random installation UUID, platform, version and either a lifecycle event or a batch of up to 20 timestamped feature names from an authenticated workspace. Feature batches carry session creation, message delivery, model changes and completed foreground intervals of 1 to 86400 seconds. Hosted app activity uses the webapp platform. The first visible workspace includes app_started in its existing request. They use the public ingestion endpoint and leave fault state unchanged. It permits only the registered production application. Enterprise mode blocks both reporting channels. The device token goes only to the grant endpoint. A short-lived, session-bound reporting grant signs status requests. The public write key cannot read data or submit verified status. Failures have no effect on product access, wallet or model calls.
