import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { I18nProvider } from '@/lib/i18n';
import type { Metadata, Session } from '@/lib/opencode/model';
import { useUIStore } from '@/stores/useUIStore';
import * as sessionActions from '@/sync/session-actions';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { ChatQuoteHighlightContext, useChatQuoteHighlightStore, type ChatQuoteHighlightStore } from './hooks/chatQuoteHighlightStore';
import type { JsonValue } from '@opencode/client';
import { SessionReplyOptions } from './SessionReplyOptions';

const sdk = OpenCode.make({ baseUrl: 'http://replies.test', fetch: () => new Promise<Response>(() => undefined) });
const idleAt = 1_000;

const buildSession = (assist: Record<string, JsonValue>): Session => ({
  id: 'ses_reply',
  projectID: 'project',
  directory: '/repo',
  title: 'Reply test',
  cost: 0,
  time: { created: 100, updated: 100, idle: idleAt },
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  metadata: { openchamber: { assist } },
});

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  dom = new Window({ url: 'http://replies.test' });
  originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    localStorage: dom.localStorage,
    PointerEvent: dom.PointerEvent,
    MouseEvent: dom.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  useUIStore.setState({ sessionSuggestionEnabled: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe('SessionReplyOptions', () => {
  test('publishes the quoted question highlight, sends clicked reply once while holding siblings disabled, and dismisses cleanly', async () => {
    let quoteStore: ChatQuoteHighlightStore | null = null;
    const sent: string[] = [];
    let releaseSend: (() => void) | null = null;

    const onSend = (text: string) => new Promise<void>((resolve) => {
      sent.push(text);
      releaseSend = resolve;
    });

    const patches: Metadata[] = [];
    const patchSpy = spyOn(sessionActions, 'patchSessionMetadata').mockImplementation(async (_id, _dir, updater) => {
      const next = updater({
        openchamber: {
          assist: {
            recap: 'Kept recap.',
            suggestion: 'Ship today.',
            replies: ['Ship today.', 'Wait for review.'],
            quote: 'Ship today or wait for review?',
            asked: true,
            forMessageID: 'msg_a',
            generatedAt: idleAt,
          },
        },
      });
      patches.push(next);
      return { ...buildSession({}), metadata: next };
    });

    function Harness() {
      const store = useChatQuoteHighlightStore();
      quoteStore = store;
      return (
        <SyncProvider sdk={sdk} directory="/repo">
          <I18nProvider>
            <TooltipProvider>
              <ChatQuoteHighlightContext.Provider value={store}>
                <SessionReplyOptions
                  sessionId="ses_reply"
                  directory="/repo"
                  hidden={false}
                  onSend={onSend}
                />
              </ChatQuoteHighlightContext.Provider>
            </TooltipProvider>
          </I18nProvider>
        </SyncProvider>
      );
    }

    try {
      await act(async () => root.render(<Harness />));
      await act(async () => {
        getSyncChildStores()?.ensureChild('/repo', { bootstrap: false }).setState({
          session: [buildSession({
            recap: 'Kept recap.',
            replies: ['Ship today.', 'Wait for review.'],
            quote: 'Ship today or wait for review?',
            asked: true,
            forMessageID: 'msg_a',
            generatedAt: idleAt,
          })],
          session_status: { ses_reply: { type: 'idle' } },
        });
      });

      // Question mark is published with tone: 'question' and readOnly: true.
      expect(quoteStore!.getMarks()).toMatchObject([
        {
          id: 'question:msg_a',
          messageId: 'msg_a',
          readOnly: true,
          tone: 'question',
        },
      ]);

      const group = host.querySelector('[role="group"]');
      expect(group?.getAttribute('aria-label')).toBe('Suggested replies');
      const replyButtons = Array.from(group?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      expect(replyButtons.map((btn) => btn.textContent)).toEqual(['Ship today.', 'Wait for review.']);

      // Clicking the first reply disables all reply buttons until the send settles.
      await act(async () => {
        replyButtons[0].click();
      });
      expect(sent).toEqual(['Ship today.']);
      expect(replyButtons[0].disabled).toBe(true);
      expect(replyButtons[1].disabled).toBe(true);

      // Clicking again while in flight does nothing.
      await act(async () => {
        replyButtons[1].click();
      });
      expect(sent).toEqual(['Ship today.']);

      await act(async () => {
        releaseSend?.();
      });
      expect(replyButtons[0].disabled).toBe(false);

      // Dismiss removes suggestion, replies, quote, and asked while preserving recap.
      const dismissButton = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss suggestion"]');
      if (!dismissButton) throw new Error('Expected dismiss button');
      await act(async () => {
        dismissButton.click();
      });
      expect(patches).toEqual([{
        openchamber: {
          assist: {
            recap: 'Kept recap.',
            forMessageID: 'msg_a',
            generatedAt: idleAt,
          },
        },
      }]);

      // An open question with quote only and empty replies still highlights the question while rendering no reply row.
      await act(async () => {
        getSyncChildStores()?.ensureChild('/repo', { bootstrap: false }).setState({
          session: [buildSession({
            recap: '',
            replies: [],
            quote: 'What port did you see on your screen?',
            asked: true,
            forMessageID: 'msg_b',
            generatedAt: idleAt,
          })],
        });
      });
      expect(host.querySelector('[data-reply-options]')).toBeNull();
      expect(quoteStore!.getMarks()).toMatchObject([
        { id: 'question:msg_b', tone: 'question' },
      ]);
    } finally {
      patchSpy.mockRestore();
    }
  });
});
