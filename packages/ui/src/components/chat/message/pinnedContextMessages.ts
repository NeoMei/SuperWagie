import React from 'react';

export const EMPTY_PINNED_MESSAGE_IDS: ReadonlySet<string> = new Set();

export type PinnedContextMessageIdsValue = {
    sessionId: string;
    ids: ReadonlySet<string>;
};

/**
 * Set of message IDs pinned into obligatory context for the active session.
 * Provided once by `MessageList` so mounted `ChatMessage` rows do not each
 * subscribe to `useGlobalSessionsStore` (which runs O(mounted messages)
 * allocations on every global session update). Standalone `ChatMessage`
 * callers (e.g. `BtwPanel`) see `null` and fall back to a direct store read.
 */
export const PinnedContextMessageIdsContext = React.createContext<PinnedContextMessageIdsValue | null>(null);
