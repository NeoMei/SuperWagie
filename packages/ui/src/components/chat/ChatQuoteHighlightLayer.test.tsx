import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { I18nProvider } from '@/lib/i18n';
import { legacyChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { useChatQuoteHighlightStore, type ChatQuoteHighlightStore } from './hooks/chatQuoteHighlightStore';
import { ChatQuoteHighlightLayer } from './message/ChatQuoteHighlightLayer';

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  dom = new Window({ url: 'http://quotes.test' });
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
    DOMRect: dom.DOMRect,
    Range: dom.Range,
    CSS: dom.CSS,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    localStorage: dom.localStorage,
    PointerEvent: dom.PointerEvent,
    MouseEvent: dom.MouseEvent,
    requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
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

describe('ChatQuoteHighlightLayer', () => {
  test('keeps the active quote popover open when moving across another quote inside the corridor and ignores question highlights for popovers', async () => {
    class FakeHighlight {
      ranges: Range[];
      priority = 0;
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    const highlights = new Map<string, FakeHighlight>();
    Object.defineProperty(window, 'Highlight', { configurable: true, writable: true, value: FakeHighlight });
    Object.defineProperty(globalThis, 'Highlight', { configurable: true, writable: true, value: FakeHighlight });
    Object.defineProperty(CSS, 'highlights', { configurable: true, writable: true, value: highlights });

    let storeRef: ChatQuoteHighlightStore | null = null;
    let scrollEl: HTMLDivElement | null = null;

    function Harness() {
      const store = useChatQuoteHighlightStore();
      storeRef = store;
      const [node, setNode] = React.useState<HTMLDivElement | null>(null);
      scrollEl = node;
      return (
        <I18nProvider>
          <TooltipProvider>
            <div ref={setNode}>
              <div data-message-id="msg_1">
                <div data-chat-quote-root="true">
                  First quoted phrase. Second quoted phrase. Should we ship today?
                </div>
              </div>
            </div>
            <ChatQuoteHighlightLayer
              store={store}
              scrollNode={node}
              loadHistoryUntilMessage={async () => true}
              scrollToMessage={async () => true}
            />
          </TooltipProvider>
        </I18nProvider>
      );
    }

    // Rects arranged vertically so the corridor from Quote 1 (y: 10..30) to its
    // popover (y: 80..120) passes directly over Quote 2 (y: 45..65).
    const makeRectList = (rect: DOMRect): DOMRectList => Object.assign([rect], {
      item: (index: number) => (index === 0 ? rect : null),
    });
    const rangeProto = Range.prototype;
    const originalGetClientRects = rangeProto.getClientRects;
    const originalGetBoundingClientRect = rangeProto.getBoundingClientRect;
    rangeProto.getClientRects = function (this: Range): DOMRectList {
      const text = this.toString();
      const top = text.includes('First') ? 10 : text.includes('Second') ? 45 : 150;
      return makeRectList(new DOMRect(20, top, 160, 20));
    };
    rangeProto.getBoundingClientRect = function (this: Range) {
      const text = this.toString();
      const top = text.includes('First') ? 10 : text.includes('Second') ? 45 : 150;
      return new DOMRect(20, top, 160, 20);
    };

    try {
      await act(async () => root.render(<Harness />));
      if (!storeRef || !scrollEl) throw new Error('Harness did not mount');

      await act(async () => {
        storeRef!.publishMarks('test', [
          {
            id: 'q1',
            messageId: 'msg_1',
            anchor: legacyChatQuoteAnchor('First quoted phrase.'),
            comment: 'Comment on first quote',
            updateComment: () => undefined,
            remove: () => undefined,
          },
          {
            id: 'q2',
            messageId: 'msg_1',
            anchor: legacyChatQuoteAnchor('Second quoted phrase.'),
            comment: 'Comment on second quote',
            updateComment: () => undefined,
            remove: () => undefined,
          },
          {
            id: 'question:msg_1',
            messageId: 'msg_1',
            anchor: legacyChatQuoteAnchor('Should we ship today?'),
            comment: '',
            readOnly: true,
            tone: 'question',
          },
        ]);
      });

      // Question highlight paints into CSS.highlights under `oc-chat-question` and injects its style tag.
      expect(highlights.has('oc-chat-question')).toBe(true);
      expect(document.head.querySelector('style[data-oc-chat-question-highlight]')).not.toBeNull();

      // Hovering the question highlight does NOT open a comment popover.
      const makePointerMove = (clientX: number, clientY: number): Event => new PointerEvent('pointermove', {
        bubbles: true,
        pointerType: 'mouse',
        buttons: 0,
        clientX,
        clientY,
      });

      await act(async () => {
        scrollEl!.dispatchEvent(makePointerMove(40, 160));
        await new Promise((resolve) => setTimeout(resolve, 450));
      });
      expect(document.body.textContent).not.toContain('Comment on');

      // Hover Quote 1 to open its popover.
      await act(async () => {
        scrollEl!.dispatchEvent(makePointerMove(40, 20));
        await new Promise((resolve) => setTimeout(resolve, 450));
      });
      expect(document.body.textContent).toContain('Comment on first quote');

      // Give the mounted popover element a bounding box below Quote 2 so Quote 2 sits inside the corridor.
      const popoverNode = Array.from(document.body.querySelectorAll<HTMLElement>('div'))
        .find((el) => el.textContent?.includes('Comment on first quote') && el.parentElement === document.body);
      if (popoverNode) {
        popoverNode.getBoundingClientRect = () => new DOMRect(20, 80, 200, 40);
      }

      // Cross Quote 2 (starts openTimer for q2 in scrollNode listener) and land inside the corridor / popover:
      // capture-phase document pointermove calls clearTimers(), cancelling q2's openTimer!
      await act(async () => {
        scrollEl!.dispatchEvent(makePointerMove(50, 55));
        if (popoverNode) {
          popoverNode.dispatchEvent(makePointerMove(50, 95));
        }
        await new Promise((resolve) => setTimeout(resolve, 460));
      });

      expect(document.body.textContent).toContain('Comment on first quote');
      expect(document.body.textContent).not.toContain('Comment on second quote');
    } finally {
      rangeProto.getClientRects = originalGetClientRects;
      rangeProto.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });
});
