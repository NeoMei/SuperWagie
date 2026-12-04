# Platform account

## Ownership

The SuperWagie account page owns in-app registration and login, the user center profile and security controls, account selection, membership and credit display, published subscription and add-on choices, and balance-funded commerce controls. `lib/platformAccount.ts`, `lib/platformProfile.ts`, `lib/platformCommerce.ts`, and `lib/platformApiKeys.ts` validate the authenticated runtime HTTP contracts. Existing provider settings retain ownership of BYOK configuration. The backend owns credentials, financial authorization, authoritative balances and durable purchase/recharge recovery.

## Invariants

- In device mode, Sign in and Create account start separate UniHub portal flows.
  The runtime returns a public verification code, a verification URL and the
  polling interval and lifetime in seconds. The UI displays the code until the
  runtime confirms the device identity, the request fails, or the code expires.
  A retry, runtime switch or unmount retires the previous poll and closes its
  Electron window. Browser clients can reopen the portal directly while waiting.

- The renderer receives public account data and a one-time login initiation URL. Platform access and refresh tokens never reach state, persisted settings or browser storage. Password inputs are cleared before credential requests are sent and unmounted on runtime/account changes.
- Successful password login remembers only the submitted username in browser storage under the connected runtime identity. Reopened login forms restore that username with an empty password. Failed logins do not replace it, transient runtime identities do not share it, and unavailable browser storage never blocks login. Registration recovery takes precedence over the remembered username. Existing server session restoration and expiry remain unchanged.
- The device and managed user centers share the dialog layout, identity rail, responsive benefits summary, credit tiles and profile card. Device mode displays the bound payer, membership term, available and held credits from the store. Its profile shows the returned name and email. The device contract provides no avatar, account switching, profile edits or password changes.
- The managed user center reads the profile from UniHub and keeps the login username and email read-only. Users can change the display name, upload a PNG or JPEG avatar up to 512 KiB, and change the password. Avatar bytes stay behind the authenticated runtime route; object URLs are revoked when replaced or unmounted. A successful password change signs the current runtime out and returns to the gate.
- Profile editing uses one compact avatar row with a button-backed hidden file input. Username and email are read-only text, the display name keeps an explicit Save action, and password changes remain a separate form. The session expiry follows the controls. Keyboard activation uses a real button, and the file-format hint is associated with it.
- Avatar file reads capture their profile and runtime owner. If either changes before the file finishes reading, the upload is cancelled before any request is sent. Profile controls belong to the user center, not Settings search.
- Sign-in methods come from the backend configuration. Registration recovery stores only the original idempotency key, username and optional display name/email under the runtime identity. The password is never persisted. Unknown outcomes expose a same-key recovery action without a password; if the backend reports that the original key has no registration record, the form asks for the original password and retries the same key and metadata. Browser storage failure blocks new registration. Display names are limited to 80 Unicode code points. Registration passwords require at least 8 Unicode code points, at most 128 code points and 72 UTF-8 bytes, and no control characters. No baseline composition or username/email exclusion applies. Local validation shows a specific issue while typing and preserves unsent input for correction. Passwords are cleared when dispatched. Whitelisted provider password issues explain explicit organization requirements; malformed or legacy errors use a generic rejection without displaying upstream text.
- Runtime switching invalidates pending reads and clears the displayed account. A failed read or logout clears stale data and retains an explicit refresh action without claiming the user signed out. An explicit platform session expiry restores the sign-in form.
- Registration and login rate limits show a countdown only when the server supplies a positive, bounded `retry_after`. The deadline starts when the response arrives. A leaf notice uses the shared second clock and unsubscribes after expiry or unmount; the form does not re-render on ticks. Editing a password preserves the rate-limit notice. A new attempt or auth-mode/runtime change clears it. Expiry invites an explicit retry and does not claim the backend has unlocked the identity. Missing or malformed timing retains the generic error without inventing a duration.
- Account selection affects future tasks. Model transport must preserve the task's original server binding.
- Independently admitted media tasks appear in paginated account history even
  when managed dispatch is suspended. The server filters the original device,
  actor and current payer; selecting a task's settlement check is explicit and
  never re-dispatches the original model request.
- Model availability and historical recovery availability are separate runtime checks. When dispatch is suspended but the journal can be read, the current session's authenticated task status still shows its fixed payer and model, pending and unknown calls, and terminal receipts. Reconciliation only queries receipts; it cannot submit another model request. An unbound current session shows no task section. Other failures remain visible.
- Membership and add-on credits are separate from CNY model cash. One credit is one CREDIT (1,000,000 CREDIT/6 micro units). The overview omits reserved-point rows, batch-expiry disclosures and legacy CNY balance panels. The underlying holds and cash wallets remain separate accounting data for purchase eligibility. Original uncertain operations remain recoverable; hiding these panels never migrates or discards funds. Subscription purchases may use an existing authorized funding source server-side.
- Membership balances and offer grants use credits with exact integer arithmetic and insignificant trailing zeros removed. The detailed usage ledger retains its original unit. The renderer never converts ledger quantities to JavaScript Number. Source cards distinguish explicitly attributed SuperWagie subscription/add-on points from other shared points, show their earliest positive-balance expiry, and exclude frozen, future and expired availability. An older server without batches retains the authoritative total with unavailable source detail. Reserved points remain separate in the contract. The expiry-first rule does not promise a new grant after an expired membership; remaining points retain their original expiry and require renewal for SuperWagie use.
- Membership choices are grouped by monthly or annual billing, with an independently priced credit-addon list. Every option prominently shows its published price and credit amount before selection; annual pricing is the whole-year charge and still grants credits monthly. Addons show their own validity and never extend membership. Changing the membership period clears an unsubmitted membership selection and its quote when the offer leaves the catalog. Billing period and category changes preserve submitted payments without sending a financial request.
- Cash balances and offer prices preserve CNY/6 precision. Recharge accepts positive whole cents. The chosen offer shows its exact price, product wallet and credit grant before purchase.
- Wallet, catalog and order `null` values mean unavailable permission. They never render as zero balances or empty history. Ordinary members retain access to membership and credits while financial controls remain restricted.
- Consumption records show the SuperWagie 30-day summary and the 365-day local daily-activity snapshot. The summary and activity reads are independent. The page sends no recent-call list or native LLMRouter request. Activity refresh preserves the same authorized owner's previous snapshot on transient failure, while permission, session and account invalidation clear its visible data. Runtime, actor and account remount keys reject stale responses.
- Before any successful purchase-summary read, the two purchase entries are disabled; an explicit failure message and refresh action remain available. Every failed purchase-summary read closes the buying task and disables both entries until an authoritative read succeeds, including a failed follow-up read after a purchase, payment-status, close, channel-switch or refund action. The failure and refresh action stay visible, and a successful read clears the failure and re-enables the entries without opening a task. A navigation target received while that read has failed is consumed without opening a task; the later successful read only restores the purchase entries. The selected offer remains available when the customer reopens a task. A rejected financial command keeps its own confirmed outcome and retains the last authoritative state. Refreshing issues no financial command. Order history loads independently on Orders, so a slow or unavailable history read cannot disable purchases.
- A saved intent's error code describes that payment attempt. Orders show an unknown code as an unconfirmed payment and invite an explicit check again; they never label it as a failed wallets-and-orders read. Known error codes keep their precise explanations.
- A fully refunded checkout is settled, so it never holds the buying task open or greys out offer selection. Refund success clears the hold even when the checkout still reports PAID with fulfillment NOT_STARTED, matching the server commercialClear() that excludes refund_status = SUCCEEDED.
- The usage summary leads with settled CREDIT consumption, total calls and settled calls. Displayed points use whole units, calculated with exact micro-unit arithmetic. A present authorized charge map without CREDIT means zero credit consumption; a missing financial map or actor-only report remains unavailable. CNY and quota amounts are never converted to credits. Consumption records keep nonzero cash/quota totals and refunds in collapsed Billing details. Pending and unknown calls stay visible. The detailed ledger and task receipts retain the original charge asset and integer precision. Legacy task receipts with no asset report that the original billing unit is unavailable. The report does not infer usage from BYOK providers or from local task receipts.
- The default user-center tab is Membership and usage. Profile and security remain reachable through Personal details, including login-session expiry. A managed model funding refusal opens the existing billing tab at the add-on plans through the transient `platform-account.model-recharge` target. The target is consumed once, including when commerce is already mounted, and preserves any selected offer. Navigation never selects an offer, starts payment, transfers balances or changes a pending command's original product. Funding and refresh do not replay the failed chat.
- External checkout and purchase are separate explicit actions. An active member sees their current plan and term end before selecting a higher tier in the same billing period. The current plan becomes purchasable again after expiry. Selecting an eligible upgrade allows the member to request an authoritative quote and separately confirm its exact payment and additional points. Expired quotes can be refreshed. A conclusively rejected `quote_invalidated` upgrade clears the stale quote and permits a new quote; a generic conflict or unknown outcome retains same-key recovery. Quote reads do not change the subscription. Accepting an upgrade uses its durable original idempotency key, including after a lost response. New SuperWagie add-ons require membership; historical shared add-ons retain their original rules.
- Switching a waiting checkout requires the original checkout to return CLOSED before a replacement is created. A waiting response retains the original channel and any valid code returned with that checkout, and explains how to retry the switch. An expired artifact is insufficient evidence. A paid response refreshes benefits without a replacement. The offer or quote comes from the intent bound to the original checkout; a missing match surfaces an error.
- When UniHub reports `close_pending` for an Alipay QR checkout, the card shows that closure is awaiting confirmation and hides the QR and renewal action. Reopening the account reads the same pending close from UniHub. New payments remain blocked until the original checkout reaches a terminal state.
- The formal credit program is available only when the server explicitly reports native CREDIT readiness. Missing readiness keeps it unavailable. Server-provided purchase readiness disables these offers with a clear explanation; prices are never hardcoded candidate products. An unconfigured external payment gateway does not prevent eligible existing offers from using sufficient authorized balance, but it never creates a QR code or a pretend checkout. No funding action automatically retries a task.
- The backend journals financial commands before contacting UniHub. A lost response exposes same-key recovery, and overview reloads the durable intents after remount. Unknown or prepared intents block new commands. Refresh only reads state; it never settles, purchases or retries a financial command.
- Recharges shown in history are scoped to this instance. Purchase orders come from the server and show the order date when supplied. Pending actions and refunds stay available above archived attempts. A terminal request that already has a matching order or checkout is omitted from the archive. Payment, fulfillment and refund statuses remain separate.
- The account picker resolves IDs to account names with explicit personal/team labels.
- The desktop and web sidebar avatar opens this page in an independent dialog. Settings navigation, search and the command palette have no account entry. Old Settings account paths resolve through the normal unknown-page fallback. Account sign-out stays inside the user center, and the footer keeps its other actions as separate icons. An unavailable identity read renders a neutral avatar.
- `PlatformAccountDialog` owns the shared dialog chrome, on-demand page loading and shortcut suspension. The avatar and a model funding notice use this same dialog without changing Settings selection. Each trigger owns its open state and retains normal focus restoration. The funding trigger still prepares its one-time wallet target without starting a financial command or replaying chat. This also works without a mounted sidebar, including Mini Chat. VS Code, hosted mobile and Capacitor retain the page's explicit unsupported state; no new account capability or avatar entry is added there. External OpenCode remains refused by the backend.
- The signed-in dialog shows six destinations when the selected account supports the product wallet. The full-height sidebar sits beside navigation and content. In narrow windows, account details and benefits share a compact strip above navigation. The summary uses the confirmed payer's spendable credits and membership, including its expiry when available. Switching payers clears the previous summary until the server confirms the selection. Personal details holds profile and sign-out. Saving a display name or avatar updates the identity panel. Avatar object URLs remain valid across tabs and are revoked on replacement or unmount. Navigation uses focusable buttons with an `aria-current` page marker and does not issue financial commands.
- Membership and usage starts with published plans for an unsubscribed account. With no membership, available points or reserved points, an empty balance overview is omitted so the plans remain first. A subscribed account starts with membership status and exact credits, with explicit management and add-on actions. Expired memberships with remaining points retain the balance and renewal notice. The two main purchase choices are subscriptions and add-ons; legacy CNY balance purchases remain reachable through existing authorized offers and original-operation recovery. The same commerce component stays mounted when switching between overview and orders, preserving its selected offer and original pending command. Orders contains supported subscription and addon history; unresolved intent recovery remains reachable in both views. The same composition is used in Web and Electron. VS Code, hosted mobile and Capacitor mobile keep the explicit unsupported state.
- Infrastructure console links, provider setup links, service names and raw permission scopes are not shown in the user center. The account page presents SuperWagie subscriptions, its addon benefits, purpose-labeled wallet balances and records. Other products' wallets, catalogs and completed history are omitted, but uncertain original operations retain recovery controls and their original server bindings.
- The managed API Key panel lists each configured model and its tested purpose. Test all models sends sample requests through the product model proxy using the selected payer. These requests may consume credits. Opening, refreshing and polling only read the latest actor- and payer-scoped batch. Each row shows its own outcome, including untested, in progress, passed, failed and unconfirmed. This action does not issue a local API key or apply feature settings.
- Local API Key setup reads the durable activation receipt owned by the current actor, account and service on this runtime. Opening, refreshing and polling only read state. The unavailable message requires an explicit readiness refusal. An explicit Activate and configure action issues one account-scoped SuperWagie key, adds a SuperWagie model connection and native provider, and tests the server-selected models using that key. The server owns eligibility, model selection, the maximum of three concurrent probes and serial application of verified feature bindings. An explicit test-and-apply action uses this key for supported default features. Failed applications preserve the corresponding existing configuration. Project and session overrides remain unchanged. This action does not purchase a subscription.
- Before activation, a fresh installation uses the built-in OpenCode free models. Activation and explicit retesting select suitable models from the key's authoritative available catalog for supported purposes. A compatible existing choice is retained; an unavailable or incompatible choice is replaced by a suitable catalog candidate. The panel shows the actual selected model and reports connection only after its probe and application succeed. Unavailable purposes and protected existing knowledge indexes remain explicit partial results. This account setup is supported on Web and Electron; VS Code, hosted mobile and Capacitor mobile retain the explicit unsupported account state.
- Runtime identity refusals explain whether to use the built-in OpenCode or wait for it to start, then refresh before continuing. HTTP failures, durable receipts and per-purpose results use the same guidance and preserve the existing key; none automatically retries issuance or a model call.
- The renderer receives the real key's last four characters, configuration progress and per-model public test receipts, never the token. Each test names its actual purpose and model; a verified probe displays Passed, and only a verified receipt with `applied: true` displays Passed and connected. A verified probe with `applicationError` displays Passed, connection incomplete in warning color with the application-specific reason. It remains counted as a passed test while the feature stays incomplete. A terminal generic `account_key_test_failed` receipt with every probe verified and an explicit application error reports that model calls passed and feature settings need attention; its last step is partially complete. Global failures, unknown outcomes and active work retain their own guidance and progress. Older receipts retain their recorded outcomes. Real tests may consume balance or credits, and another batch requires an explicit action. Application-error guidance asks users to review feature settings or refresh status without recommending another paid probe. Each terminal batch refreshes the provider catalog and an already-mounted model settings page once, including a partially applied batch. Active testing does not trigger this completion refresh. Dirty purpose drafts and session selections remain intact.
- A named setup and connection-test panel keeps the three server-owned stages and masked key beside compact model-result rows. The list grows as the server reports started or terminal tests; queued rows remain hidden and skipped explanations appear only after the batch finishes. Each row keeps a stable identity within its `testRunId`, so a sibling result never remounts or removes completed rows. Running rows use the shared clock Spinner, and ModelTestMotion pauses it for reduced motion or a hidden page. Entry motion runs once and respects reduced motion. The total includes every row, including skipped features. Overall success requires a ready receipt and every row verified and applied. A historical ready receipt with skipped or unapplied rows displays incomplete status. Skipped and failed rows explain unavailable models, authorization, preserved legacy configuration, required knowledge-index rebuilding or unsupported consumers without exposing raw provider errors. No inferred percentage, sub-request log, latency or cost is displayed.
- Submitting an action shows immediate local request progress before a receipt exists. Retesting hides the entire old batch, including its success and timestamps, until a different authoritative run is observed. A lost POST followed by the same old run remains unconfirmed and exposes only read recovery; it cannot redisplay old success or admit another test. A read or POST failure preserves confirmed results from the current run, changes visible running rows to unknown and stops their animation. Unknown results remain distinct from failed tests, and alerts stay inside the panel. Legacy receipts without `tests`, `applied` or `testRunId` never imply all default features were applied; they keep the original evidence and offer an explicit test-and-apply action without inventing model rows.
- Once issuance has been dispatched, an uncertain response cannot create another key. Continue setup reuses a safely stored key; Test and apply to features validates the saved key before a new bounded batch and applies each supported, verified feature. Closing the panel never cancels or replays the server operation. Read failures remain errors rather than an empty state that offers another activation. Permission denial clears the visible receipt. Actor, account and runtime-instance changes discard late results and callbacks, including an A-to-B-to-A runtime visit.
- Enterprise policy blocks activation, configuration and testing at the server boundary; safe receipt reads remain available. The activation receipt is owner-scoped, but native providers and model configuration retain the current server's shared configuration scope. This flow does not provide per-user model invocation isolation or expose other users' keys.

- The activity calendar shows today and the previous 364 UTC dates in seven fixed weekday rows and 53 week columns, with 11-pixel square cells, month/weekday labels and horizontal scrolling in narrow panes. Daily counts come from the runtime-owned persisted snapshot and retain integer precision. Each date distinguishes exact coverage, observed lower bounds and unknown history; an unknown date cannot display a confirmed zero. Complete coverage describes the captured cutoff, including today's successfully observed total. Arrow keys move by day or week; Home and End reach the first and latest dates. Saved timestamps and synchronization status share a reserved status line. Only a visible, unpaused calendar whose new-runtime snapshot reports `syncing` reads again after 10 seconds, with no overlapping requests; document hide, offscreen intersection, unmount, read failure, `failed` or `synced` stops the timer. Published v2.7.75 reports without the new metadata are parsed conservatively without claiming local saving or starting synchronization polling. Missing historical dates remain a separate notice. Initial failed or denied reads never become zero-filled calendars, and call counts do not establish charges, BYOK activity or financial settlement.

## Decisions

### Why platform sessions require explicit refresh

Browser login opens externally and provides a refresh action after authorization. In-app login receives only the public account result. Commerce reads on mount and after each explicit action. The only repeated read is the status of an open payment attempt, which the account polls on its own so the customer never has to confirm an internal request; no cross-window token message is needed.

### Why registration retains metadata without a password

A registration response can be lost after account creation. Keeping the original key and public form metadata across remount permits a same-key status recovery; clearing the password limits credential lifetime. Starting another registration while that outcome is unknown could create a duplicate account.

### Why login remembers only successful usernames per runtime

Restoring the last successful username avoids retyping without retaining a password or replacing a working identifier after a typo. Runtime-scoped storage prevents a connected server from displaying another server's login identifier. Browser storage is optional because it does not authorize access.

### Why checkout and wallet purchase remain separate

External checkout uses its own provider receipt and fulfillment state. A purchase from an existing authorized balance rechecks the offer and financial role before debit. Both paths require an explicit confirmation and never create a sandbox recharge or simulated settlement.

### Why identity and navigation have separate places

The user center is opened as a focused dialog. Identity and payer selection stay together outside the tab content. A compact shared row and wrapping navigation keep every destination reachable on narrow windows. Profile holds identity editing and sign-out. Orders shows pending actions and authoritative purchases first, with older payment attempts in a disclosure. Subscribers open buying controls explicitly; new users see the published plans first. Selectable offers show their published price, credits and period before confirmation.


### Why membership and addons have separate choices

Monthly and annual membership fees buy a paid service term with monthly credit
grants. Addons buy one extra credit batch with its own expiry. Separate lists
make that difference visible before checkout; the shared confirmation still
binds one published offer and its exact product wallet. Prices and tiers come
from UniHub, with no inferred annual discount or locally invented price. A missing published catalog remains a truthful empty state.

### Why buying tasks share one detail area

Subscriptions and point add-ons share two main choices. Existing cash top-up is a compatibility task opened by an explicit navigation target. Only the active task shows its catalog or form, with purchase confirmation directly below its selected card. Switching tasks or visiting Orders preserves the selection; switching payer remounts and clears it. A model funding refusal opens the llmrouter cash task without selecting an offer. Unknown-command recovery remains visible even with all buying forms collapsed, and membership status remains visible when the commerce read fails.

An unread wallets-and-orders state keeps the membership summary but disables both purchase entries, so a button cannot appear to work without a catalog. A failed read keeps the previously authoritative account data visible with the explicit failure and refresh action, while disabling purchase entries and hiding the buying task. A failed follow-up read is still a read failure after its financial command has returned, so it follows the same rule. A successful read restores the entries; reopening a task keeps its prior selection.

### Why remaining points use numeric cards

The remaining total comes from the authoritative account projection. Source cards sum only eligible batches and show the earliest expiry among their positive balances. Missing source data retains the total with an unavailable-details notice; explicit empty categories show zero. The response has no original granted-total denominator, so the overview presents exact balances without a percentage. A disclosure groups individual batch expiry dates under the totals. Cash balances and renewal controls belong in Wallet.

### Why consumption leads with credits

The main usage metrics describe credit consumption and call activity. Rare refunds and historical cash/quota totals stay in a collapsed billing disclosure on Consumption records, preserving their true units without occupying the primary metrics. A cash-only history can have zero credit consumption; it does not establish a credit conversion. Native measurements and legacy Token counters share a separate expandable detail area while retaining their coverage and units. Folding either disclosure does not change financial totals or imply that unresolved calls are settled.

### Why the username is read-only or omitted

UniHub currently exposes safe self-service writes for the display name, avatar,
and password. Renaming a login identifier would require a separate trusted
identity flow and could invalidate active sessions, so the user center keeps an
existing login username read-only and omits the username field completely when
the profile does not have one (such as UniHub email/phone accounts).

### Why native usage and token coverage remain separate

Native measurements retain operation, key, unit and provider-unit dimensions with exact scaled decimal display. Request-only billing shows requests; legacy token counters appear only when explicit legacy recorded-call coverage is positive, including real covered zero quantities. Missing coverage is unknown. Billing completeness describes settlement and does not establish provider token recording. Native token measurements remain separate from legacy totals. Runtime, actor and payer remount keys clear the report; failed reads cannot become empty usage.

Unavailable catalog offers remain visible with missing CREDIT-rate guidance and disabled purchase selection. A missing readiness field keeps old-server compatibility and explicitly supplies no confirmed readiness check. Wallets, paid rights, order history and existing intent recovery remain independent. A stale-catalog purchase rejected with the exact pre-admission code is FAILED and shows the rate guidance; its original command is not left pending. Other 409 or lost responses retain original-key recovery.

### Why backend services stay out of account navigation

SuperWagie users manage their wallet, subscription and key without administering
billing or routing services. Purpose names replace infrastructure branding while
authoritative ledgers, permissions and recovery remain intact. Separate balances
are retained because visual simplification does not authorize fund migration.

### Why API Key keeps one durable activation

The issuing service cannot replay an issuance request idempotently or return a
lost plaintext token. A private receipt records dispatch before the request,
retains a safely stored key for configuration recovery, and stops another
issuance when the outcome is unknown. The account panel shows a real masked
key only after the server has received and validated it. Per-model success
describes a confirmed request in the displayed batch; it is not a guarantee
about current balance, later revocation or every available model. A new run
identity separates explicit retests from older receipts, while each completed
row remains useful when another model fails or the next poll is interrupted.


## Direct checkout controls

Membership and add-on cards show the price, grant, and billing period or pack
validity. Add-ons are ordered by credit amount. Shared purchase terms appear
once below the cards. Selecting an offer opens its checkout panel alongside the
catalog. Card positions animate between layouts and the purchase panel fades
in. Reduced motion skips the transition.

The browser remembers the last chosen purchase method for each signed-in user
and runtime. A first purchase or an unavailable saved channel defaults to cash
balance. Selecting a regular offer with a remembered WeChat Pay or Alipay
method creates one checkout on that channel and displays its QR code. Cash
purchases require explicit debit confirmation. When the shared cash balance
is insufficient and recharge is available, the checkout links to the wallet
recharge form. Returning to membership restores the selected offer. An upgrade
quote uses the selected payment source. Users see the exact charge and old-plan
credit or estimated refund before accepting the quote.

The checkout panel shows the offer, payer, amount, method, QR and payment
status together. It restores unresolved checkout records after reopening.
Waiting, unknown, paid-but-activating, completed and original-channel refund
states stay distinct. Changing categories or billing periods keeps a submitted
checkout open and preserves its original offer. Selecting a different eligible
offer requests closure of the unpaid checkout and hides its QR. While closure
is pending, customers can change or cancel the queued selection. The payment
panel shows the original order deadline and can retry closure on the same
order. Polling continues for the active closing order after its deadline.
Reopening restores the original order and leaves a new purchase to the next
explicit selection. A queued offer uses the original checkout's channel after
confirmed closure if that channel is still available. If payment has already
arrived, the original result stays visible. Switching an unpaid QR checkout
to balance uses the same close confirmation and then opens the balance
confirmation for that offer.
Both providers supply merchant QR payloads, encoded locally by the panel.
Expired codes and earlier redirect-only checkouts can be replaced after confirmed closure if the
original purchase intent can be recovered. Switching methods follows the same
rule, and a completed original payment is shown in place. The panel keeps
polling while fulfillment is pending, hides the code after payment and retains
the final result until the user selects another offer. That selection opens a
fresh payment panel. Verified fulfillment refreshes membership and credits.
An unconfirmed submission with no known checkout is retried
only by explicit action with its original key. Closed attempts are in history.
A pending or reviewed refund blocks new purchases and hides refund submission;
users can check a pending refund on the same checkout. Read failure preserves
the last checkout state and surfaces a recovery action. If the read after a
confirmed offer closure fails, refreshing keeps the original checkout receipt
even if the summary omits it. The replacement still requires a usable catalog.
Verified fulfillment refreshes account benefits and never replays a model task.
A `REJECTED` manual refund preserves the confirmed purchase status and shows
that the request was declined without a refund. A paid, fulfilled purchase
remains active. The refund button and any open refund confirmation disappear
on rejection; passive refresh and remount never submit another refund. Other
pending and review refund receipts keep their original explicit recovery.
The server's completed purchase intent permits a later independent purchase;
no wallet balance, credential or original refund identity is changed.

Customer-facing Chinese calls CREDIT benefits 积分; English calls them credits.
Asset identifiers, units, payload fields and legacy cash values are unchanged.

Model calls are billed in credits only, so native key setup always reads and
writes the credits receipt. Issuing, probing and applying still require explicit
actions. Credits readiness comes from the server, and missing readiness keeps
activation unavailable. A funding refusal opens the existing credits target,
which chooses membership or add-ons from the read membership state. That
destination never starts a payment or replays the model request.

## Shared wallet view

When the verified account reports product-credit billing, the Wallet tab
shows shared cash, top-ups, product orders and versioned renewal settings.
The Wallet tab places the cash balance and recharge first. The shared identity
panel shows the payer. The checkout replaces the recharge form in place.
The payment actions scroll into view when the QR image loads.
Its QR, amount, method and cancellation controls stay together on wide and
narrow screens. Renewals are available in a disclosure, and transaction
history follows the payment controls.
Changing a selection has no financial effect until the user confirms it.
Background status checks do not disable cancellation. A confirmed
closure request hides the QR and waits for authoritative closure before
allowing another payment.
Enabling subscription renewal requires the product's current subscription
offer and price. A reported enabled renewal can always be turned off by a
user with billing access.
With a new account, published membership plans appear first. A collapsed
catalog keeps its subscription entry available after a successful read.
Membership and usage shows this product's spendable credit total and original
batch expiry dates. A membership expiry preserves unexpired pack amounts on
screen while the spendable total is zero. An expired-membership model response
opens renewal. An insufficient-credit response opens purchase choices.

## Device-authorized accounts

A signed-in device session opens the user center with its UniHub identity and
authorized payer. Membership, Wallet, API Keys, Usage, Orders and Personal
details share the existing responsive dialog and full-height identity rail.
The original personal profile allows shared name and PNG/JPEG avatar edits.
The sidebar refreshes the same identity and avatar. Local sign-out remains
available. A device session cannot invoke the legacy password endpoint.
A new sign-in or registration selects the payer through UniHub. The sidebar
uses the shared identity's portrait. API keys and usage use the current app,
user and authorized payer, rather than the legacy managed account flow.

The runtime mirrors these UniHub routes under `/api/platform-account/device`.

| Method and path | Behavior |
| --- | --- |
| GET `/store` | Reads the published catalog, profile, current memberships, usable and held product credits, cash, buyer orders and device top-ups. An unavailable section is null and named in `errors`. |
| POST `/checkout` | Confirms the exact catalog version, tier, quantity and UUID retry key. Enterprise subscriptions charge the displayed unit price times seats. Personal upgrades request a quote with `operation: "quote"`, then confirm the old subscription ID and estimated return. |
| POST `/topups` | Creates or recovers a top-up using provider, minor-unit amount and UUID retry key. Enabled and configured WeChat Native and Alipay scan channels return merchant QR payloads. |
| GET `/topups/:id` | Reads the original payment and its QR while pending. A successful settlement credits shared cash. Buying the selected product still requires confirmation. |
| GET and PATCH `/profile` through the existing platform profile route | Reads or edits the shared display name. Other identity fields stay read-only. |
| GET and PUT `/avatar` through the existing platform avatar route | Reads the private shared image or uploads bounded PNG/JPEG content. |
| GET and POST `/keys` | Reads keys for the current grant or creates a key. The complete secret appears once in the create response. |
| POST `/keys/:id/rotate` and DELETE `/keys/:id` | Rotates or revokes a key within the same app, user and payer. |
| GET `/activity` | Returns the user's actual usage, settlement and cash summary for this grant. Read failures remain errors. |

Selecting a card moves keyboard focus and scrolls to its confirmation heading.
Confirmation shows the authorized payer beside the amount. A frozen wallet
explains the disabled purchase action. The purchase requires a separate confirmation. Changing renewal terms and
refreshing store or payment data preserve the user's focus and scroll position.

Membership cards and checkout show the single-term charge from `priceMinor`
and the monthly credit grant. When the catalog publishes `recurringPriceMinor`,
both show that rate for the corresponding month or year. Enterprise cards show
per-seat terms and confirmation totals use the selected seat count. Device
checkout defaults to one term. Opting into automatic renewal charges the
recurring rate immediately and on renewal. Without a separate recurring rate, the standard rate applies.
Renewals draw from the same wallet up to the authorized price. The UniHub
portal manages cancellation. The choice sets the wallet
shortfall, upgrade quote and confirmed debit. Changing terms discards the
previous quote. An uncertain debit retains its original renewal consent and
retry key, including after restart. Credit packs are one-time
purchases. A pack's validity comes from its published rule at selection and
confirmation. `validMonths` counts calendar months and `validDays` counts days.
When a credit pack publishes `memberPriceMinor` lower than `priceMinor`, active
members see and pay the member price while non-members see the member price hint
and pay `priceMinor`.
Personal upgrades debit the full new-plan price and return the calculated
old-plan credit to cash. A confirmed subscription or pack order can still
be awaiting its entitlement grant. The order list shows fulfillment once the
billing worker completes it, and flags a grant that needs review.

The dialog saves the request details before submitting a financial command.
An uncertain response leaves an explicit same-key retry. Runtime, user, payer
and app scope that recovery. Switching accounts clears the displayed offer,
seat count, quote, QR and receipt. Returning to the original account can
recover its own unresolved operation. Refreshes and registration never submit
a purchase. An open QR polls the payment status and stops on read failure.
Pending entitlement orders refresh while the page is visible.
# Platform account authentication

## Ownership

`PlatformAccountAuth` owns the native sign-in and registration flow. Device
account sessions, payer authorization and server-side identity validation stay
in the runtime and UniHub. Legacy browser-device challenges remain isolated in
`DeviceAccountAuth`.

## Invariants

- Passwords, MFA codes and payer choices use SuperWagie controls and runtime
  JSON APIs. The native flow never opens an authorization page.
- A response only publishes identity after the runtime reports `signed-in`.
  Account selection and MFA responses retain their opaque authorization ID and
  keep the workspace closed.
- Payer selection uses the accounts returned by the current authorization.
  Profile sharing is an explicit checkbox and defaults to enabled.
- Authorization and MFA publish identity only when the initiating runtime key
  is still current. Terminal authorization expiry clears the continuation and
  returns to password login.
- A runtime switch remounts the form and discards pending authorization state.

## Decisions

### Why native authentication uses product UI

The user sees one account flow with consistent controls. UniHub authenticates
and authorizes through APIs while SuperWagie owns the interaction and presents
the selected payer and profile-sharing consent directly.
