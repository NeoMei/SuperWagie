import { opencodeClient, type MessagePage } from './client';
import type { Message, Part } from './model';

export type MessagePageItem = { info: Message; parts: Part[] };

export type FindMessagePageItemOptions = {
  /** Page order, when the caller needs oldest-first. */
  order?: 'asc' | 'desc';
  /** Runtime guard; abort the walk when it returns false. */
  isCurrent?: () => boolean;
} & (
  | { requireComplete: true; limit?: never }
  | { requireComplete?: false; limit?: number }
);

/**
 * Finds the first record matching `matches` by walking the session's message
 * cursor pages until it appears or the history runs out.
 *
 * A single page is never the whole history: OpenCode interleaves plumbing
 * roles with conversation records, and a busy session pushes an older target
 * past any fixed window. A repeated cursor ends the walk so a server that
 * echoes the same `next` cannot loop forever.
 */
export async function findMessagePageItem(
  sessionId: string,
  matches: (item: MessagePageItem) => boolean,
  options: FindMessagePageItemOptions = {},
  directory?: string | null,
): Promise<MessagePageItem | null> {
  const seenCursors = new Set<string>();
  const assertCurrent = () => {
    if (options.isCurrent?.() === false) throw new Error('runtime changed');
  };
  let cursor: string | undefined;
  let anchorID: string | undefined;
  for (;;) {
    const page: MessagePage = await opencodeClient.getSessionMessages(
      sessionId,
      cursor ? { cursor } : { limit: options.limit, order: options.order },
      directory,
    );
    assertCurrent();
    const next = page.cursor.next;
    const repeated = next !== undefined && seenCursors.has(next);
    if (options.requireComplete && next !== undefined && (!next || repeated || page.items.length === 0)) {
      throw new Error('Session history pagination made no progress');
    }
    const found = page.items.find(matches);
    if (found) return found;
    if (!next || repeated) {
      if (options.requireComplete && anchorID && page.items.length === 0) {
        await opencodeClient.getSessionMessage(sessionId, anchorID, directory);
        assertCurrent();
      }
      return null;
    }
    seenCursors.add(next);
    cursor = next;
    anchorID = page.items.at(-1)?.info.id;
  }
}
