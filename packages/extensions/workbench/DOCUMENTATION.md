# Workbench language

## Ownership

The workbench owns its iframe-local English and Simplified Chinese copy. The
host selects the language through SDK ready context; native menus and host
navigation labels belong to the host. `panel/i18n.ts` supplies text and date
locales to the page, rail and background action.

## Invariants

- Repeated ready events update language and theme without bootstrapping again
  or reading task files. Session and directory changes retain their existing
  refresh paths; a repeated unchanged session event does not trigger a read.
- Ready and directory events share one subscription to the host project catalogue
  scoped to the current directory. Session starts wait for confirmed ownership.
  A ready directory with no owner uses the first registered project. Switching
  directories drops the old session list and retires pending subscriptions and reads.
- A language redraw retains composer text, sticky-note drafts, unsaved task
  fields, segmented choices, selection, focus and scroll position. It does not
  write tasks, notes, schedules or sessions.
- The composer is a wrapping multiline textarea (`resize: vertical`) that
  auto-grows with content up to a comfortable cap while preserving any height
  dragged manually by the user across redraws, submits on Enter, and inserts
  newlines on Shift+Enter. It keeps its text in page state across redraws and
  saves committed edits in SDK device storage for the next visit. A late
  restore cannot replace fresh edits. Hosts without device storage retain the
  in-page draft. Redraws preserve focus, caret, and scroll position and wait
  for active IME composition to end. Enter during composition only acts on the
  input method.
- Create task and Start clear a draft only after its prompt is sent and only
  when the user has not edited it during submission. The page stays mounted
  until it can clear the saved draft and open the new session.
- Task titles, notes, session titles, project names and physical file paths are
  user content. Their bytes, task metadata and existing IDs do not change
  with the interface language. Newly created session attachment labels use the
  selected language. Known category labels and the display-only root
  folder caption are translated separately from their paths.
- The date selects a quote index. Both language lists have the same ordering,
  so switching languages changes the wording without choosing another quote.
- Weather translation applies only to known service labels. An unavailable
  weather result remains absent and an unknown condition is preserved.
- The live clock and optional weather share the heading's date/task summary
  row. The row can use the full page width and wrap without splitting the
  clock; unavailable weather leaves no separator or placeholder. The calendar
  retains its title, view switch and dates, and grows with its content.
- Task editor columns and date/time fields follow their available width,
  including when tasks share the main column with sticky notes. Long filter
  groups scroll horizontally without shrinking their option labels.
- Save as task runs in background action mode so the message reaches the
  task-writing handler. Opening the Today panel does not deliver that action.
- Product help opens from the host's question-mark icon in the right context
  rail. The workbench has no duplicate assistant button or text entry in its
  greeting or quote row. Removing that duplicate leaves the host panel available
  without creating a chat or copying task and note content into the assistant.
- Expanded sticky notes use stable note IDs and commit manual order once on
  drop. The drag handle owns pointer and arrow-key reordering; note text remains
  selectable and delete remains independent. Cancel, redraw and page exit clear
  active drag listeners without saving. The collapsed pile uses the same order.
- Posted note bodies are plain-text fields. Focus edits in place and blur saves
  through the same device-storage path, retaining the note ID, creation time and
  manual order. Empty edits restore the prior content and explain why. Failed
  saves keep the edited content visible and a subsequent blur can retry.
  Redraws retain drafts, focus and text selection by note ID without treating
  DOM replacement as an intentional blur. Form-state restoration keys fields
  with IDs independently of their positions, so reordering cannot swap bodies.
  Window blur and page exit submit remaining drafts before SDK disposal;
  frame teardown still cannot promise completion of an unacknowledged write.
- Notes and their array order use SDK device storage when the host advertises
  it. Reads finish before editing starts, failed reads keep current notes
  read-only, and every save is sent to the device host immediately. The host's
  IndexedDB connection queue and readwrite transactions preserve write order;
  the guest reports saving until the newest snapshot is acknowledged. Older
  replies cannot change that status. A failed save keeps the visible notes
  and reports that they are not saved. Legacy localStorage arrays retain their
  saved order and seed device storage only when its key is absent. Older hosts
  retain the existing localStorage or page-lifetime fallback; notes never fall
  back to server instance storage.
- Workbench note sorting runs on web and Electron, including a relayed host.
  VS Code, hosted mobile and Capacitor retain their existing unsupported
  iframe behavior. Hosted mobile can separately read an explicitly selected
  project task snapshot; notes and global tasks stay outside that projection. Narrow web layouts use the same wrapping grid
  and expose long-press dragging through the handle.

## Decisions

### Why sticky-note order uses a DOM controller and device storage

The workbench is a standalone DOM-based guest, so its pointer controller stays
inside the guest and uses two-dimensional card targets without introducing a
React runtime. Device storage preserves the existing on-this-device promise
while the sandbox blocks iframe localStorage. Note timestamps remain metadata;
sorting them on load would discard the user's saved order.

### Why product help stays in the right rail

The maintainer removed the duplicate workbench entry because it disturbed the
daily quote layout. Keep this choice when merging upstream or restoring saved
customizations; the mounted-page test checks its absence in both languages.

### Why language redraw preserves form state

The page already redraws its DOM from local task state. A locale-only redraw
captures and restores in-progress form edits instead of repeating bootstrap or
remounting the iframe, which would discard drafts and issue unnecessary reads.

### Why the composer saves on this device

Navigation can discard the entire iframe. The workbench sends committed edits
to the SDK device store as they happen so an outgoing page has no save timer
to flush. The draft stays in this browser profile and installation namespace.

### Why task paths remain Chinese

Existing work directories and `任务.md` are persisted filesystem contracts.
Translating their names would hide existing work, so only visible category and
navigation copy changes language.

### Why the clock and weather share the heading summary

The calendar sidebar can be only 240 pixels wide. The heading summary gives
the clock and weather the page's available width while keeping them beside
the date and task totals. The quote keeps its own column above that summary.

### Why project creation uses the host dialog

The composer toolbar offers New project between Build a website and Create task whenever the host
advertises project-dialog support. It requires no prompt and preserves the
composer draft on cancellation. The SDK request opens the same directory dialog
as the sidebar, so the host owns folder selection, creation and activation.
The guest cannot supply a path or write a project through this entry.


### Why task cards keep completion separate from session activity

A task's Markdown state belongs to its author. The SDK reports live session activity and OpenCode's unread watermark independently, and labels idle as a turn ending. Neither a session ending nor a phone reading a task writes its Markdown state or accepts a project delivery.
