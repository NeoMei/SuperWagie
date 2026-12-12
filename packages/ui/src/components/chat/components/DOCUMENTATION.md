# Chat turn controls

## Ownership

This module owns turn headers, activity-fold presentation and motion, prompt navigation, and the scroll-to-bottom pill. [Turn projection](../lib/turns/DOCUMENTATION.md) owns row construction and final-answer selection. [Chat scroll](../lib/scroll/DOCUMENTATION.md) owns viewport positioning.

## Invariants

- Pinned navigators leave the main chat's shortcut state unchanged. An open navigator retains browsing history because loading earlier prompts can otherwise trigger trimming while the reader uses the list.
- Opening the navigator centers the current prompt once. Later active-prompt updates leave the open list stationary, and prepending history preserves the previous first row's screen position and the highlighted prompt.
- Above 20 prompts the panel pins a search field at its top. It filters on the full prompt text rather than the truncated preview, and rows, the highlight, and the active prompt all index the filtered list while a query is live; the highlight sits on the first match, and the keystroke handler repeats the filter once to place it. While the field holds focus it is the combobox that owns navigation, carrying the active-descendant pointer and controlling the listbox; it takes the arrow keys and Ctrl+N/P like the list, and ignores keys during IME composition so the Enter that confirms composed text selects nothing. Loading earlier prompts keeps the highlight on the same prompt when it still matches. The query clears on every close, whoever caused it. Below the threshold the effective query is empty, so a hidden field can never leave the list filtered.
- Navigator row offsets are relative to its positioned list. Keyboard movement scrolls that list directly because `scrollIntoView` can also move the chat; loading earlier prompts preserves focus within the panel.
- Picking a prompt suppresses hover reopening until the pointer leaves the corner. Pointer departure leaves a keyboard-opened panel available until selection, Escape, or focus leaving the panel; focus moving between the search field and the list stays inside it.
- The navigator overlay lets pointer events through outside its indicator and panel so unused navigation space cannot block the transcript.
- The scroll pill shares the composer's input column and replaces the hidden status row away from the live edge. Its background-work action remains a sibling of the scroll button so the actions remain separate buttons, and both status presentations share the action label and shortcut.

## Decisions

### Why filter over the full text and show plain previews, not snippets

The row is a jump target: it is one truncated line whose title tooltip already carries the full text, and the timeline dialog remains the place that shows matched snippets. Filtering still reads the full prompt text so a match past the 160-character preview is found and its row is selectable.

### Why the input appears only above 20 prompts

Below that count the whole list fits one screen of scanning, so the field would cost a row of height and a keyboard-open focus target for no benefit. The named constant makes the cutoff greppable, and forcing the effective query empty while the field is hidden keeps a stale query from filtering the list when the loaded window shrinks below the threshold.

### Why hover-open never focuses the input

Hovering is a pointer gesture; stealing focus would interrupt wherever the user was typing. Only the keyboard-open path, which is itself a keyboard gesture, moves focus into the field.
