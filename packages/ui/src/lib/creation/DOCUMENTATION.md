# Creation starts and artifact opening

## Ownership

`start.ts` owns creation project/session setup and serializes creation intents while a start is in progress. `openWorkArtifact` discovers and opens a work's latest deliverable. Session artifact extraction owns named paths; RuntimeAPIs owns filesystem access; FilesView owns rendering and its existing permissions. Creation directory setup and SourceBoard navigation are separate callers.

## Invariants

- Top-level sessions inside a creation project directory (`/Documents/SuperWagie/{文档,PPT,视频,网页}/...`) resolve a `作品` shortcut whether created from a creation entry or via a folder's new-session action; child subagent sessions do not. In the left sidebar (session rows, row tooltips, and group headers), the `作品` link stays hidden until `hasFinalWorkArtifactFile` confirms a final (non-intermediate) deliverable exists in the work root or under `交付/` / `导出/`, and re-checks when a session turn settles (`session.time.idle`).
- Prefer the newest existing assistant-named artifact from the session's full history (loading cold or older pages through `SessionMessageLoader` when available and prioritizing `交付`/`导出` deliverables over previews), then fall back to output-folder search with real `statFile` modification-time ordering while always excluding internal engine/archive trees (`SKIP_FOLDERS` and `supervideo-*`, even inside `交付`/`导出`). Work directories need not be registered projects; guest `open-file` has a separate registered-owner gate.
- Open absolute targets under the main chat's current effective tab directory, without changing its session, draft, active project, or global directory.
- Derive the actual content root with the same pending-space state and `panelContentDirectory` as FilesView. A preparing space has no root. Source directories and discovered targets must match this root's space ID before stat/list or opening; null space IDs mean the same host, not permission to cross into a space.
- Named-artifact stat explicitly uses the source work directory as its workspace, not the visible panel's content directory. Recheck runtime, tab directory, and content root after asynchronous discovery and before further reads or opening. Refusal leaves tabs and overlays unchanged.
- Results distinguish `opened`, `refused`, and `not-found`. Only `not-found` permits SourceBoard's existing folder fallback, with a captured `canOpenFolder` check before the native operation and again before a delayed file-surface fallback. This check becomes false after runtime, tab-directory, or content-root changes. Space directories never go to the host's file manager.
- If the native folder open is unavailable, the internal tree can open only when the source equals the captured actual content root (using existing Windows path equivalence). Its tab uses the captured panel key, including ready space drafts. Open the tab idempotently and reveal the tree; do not toggle an already-open panel closed. A different root remains unopened with the overlay intact: file tabs and the tree have no independent root override, and changing navigation or pretending the current tree shows another folder would violate their contract.
- No new outside-workspace grant, HTML CSP exception, or containment bypass is introduced.
- Every creation intent enqueued while another creation is starting runs once, in order, after the active start completes.
- The host routes document, presentation, video and website entries to
  `superwriter`, `superppt`, `supervideo` and `superweb`. It checks project
  skill policy and records the skill in the new session before sending the
  opening prompt or opening the chat. Failed activation stops the start.
  A failed first prompt after activation leaves the user in the prepared chat.
- The first visible user message carries the user's own request directly when
  provided (or a concise intent opening when empty), without boilerplate
  workflow wrappers. Skill workflow guidance (step-by-step questioning without
  re-asking already stated facts, and `superweb start --dir .` initialization
  for websites) travels as hidden host-side synthetic context
  (`<system-reminder>`). Direct creation starts do not write a duplicate
  `需求.md` file; the server creates the category folder and activates it.

## Decisions

### Why tab ownership differs from file ownership

Selecting the artifact's project cannot change which session or draft the context panel follows. Keep the visible tab key and validate the content route separately, including ready pending spaces whose content root differs from that key.

### Why named-artifact stat uses the source work directory

The source workspace owns the existence check. Passing the visible chat's workspace can reject an existing file in another same-host project with HTTP 400 and incorrectly fall back to another deliverable. Keep the source directory explicit without adding an outside-workspace grant; the content-root same-side checks still run before and after stat, and the tab still belongs to the visible chat.

### Why discovery rechecks its captured panel

A file stat or folder listing may complete after navigation or a pending-space transition. Discard that result rather than opening into a different panel or continuing discovery on another runtime.

### Why missing artifacts and refused opens are separate outcomes

Both used to return false, so SourceBoard opened a folder even when the artifact was rejected. An explicit reason preserves ordinary no-artifact navigation without turning a security or readiness refusal into a second opening attempt.

### Why creation intents are queued

The UI clears the consumed intent before the network and session work completes. Keeping later intents in a small in-memory queue preserves clicks during that interval and avoids starting multiple creation projects concurrently.

### Why the skill is recorded before the prompt

The entry determines the skill. OpenCode stores the explicit invocation as a
skill message before the editable user message, allowing the user to replace
the first prompt without changing the workflow loaded in the session.
