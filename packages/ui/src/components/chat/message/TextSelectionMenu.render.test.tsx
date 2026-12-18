import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { toast } from '@/components/ui';
import type { Session } from '@/lib/opencode/model';
import { I18nProvider } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { SelectionQuickReply } from '@/lib/selectionQuickReplies';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ChatColumnActionsContext, ChatColumnSessionContext, useChatColumnActions } from '../chatColumnSession';
import { MobileCommentComposerContext } from '../composer/comment/MobileCommentComposerContext';
import { createMobileCommentDraftController, type MobileCommentDraftController } from '../composer/comment/mobileCommentDraft';
import { dispatchFrameSelection } from './frameSelection';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useMessageQueueStore } from '@/stores/messageQueueStore';
import { useUIStore } from '@/stores/useUIStore';
import { findChatQuoteRoots, resolveChatQuoteRanges } from '@/lib/chatQuoteAnchor';

// React DOM probes for a DOM when first imported; give it one, then restore
// the caller's globals.
const importWindow = new Window();
const importGlobals = ['window', 'document'] as const;
const previousImportGlobals = importGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
Object.defineProperty(globalThis, 'window', { value: importWindow, configurable: true, writable: true });
Object.defineProperty(globalThis, 'document', { value: importWindow.document, configurable: true, writable: true });
const { createRoot } = await import('react-dom/client');
const { TextSelectionMenu } = await import('./TextSelectionMenu');
for (const [name, descriptor] of previousImportGlobals) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}
void importWindow.happyDOM.close();

const directory = '/repo';
const sessionId = 'session-1';
const column = { sessionId, directory };
const session = (updated: number, sessionDirectory = directory): Session => ({
  id: sessionId, projectID: 'project', directory: sessionDirectory, title: 'test', cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated },
});
const otherSession = (updated: number): Session => ({ ...session(updated), id: 'session-2' });

const DOM_GLOBAL_NAMES = ['window', 'document', 'navigator', 'Node', 'NodeFilter', 'Text', 'Element', 'HTMLElement', 'CustomEvent', 'DOMRect', 'MutationObserver', 'CSS', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const installDom = () => {
  const win = new Window({ url: 'http://localhost' });
  const previous = DOM_GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const values = { window: win, document: win.document, navigator: win.navigator, Node: win.Node, NodeFilter: win.NodeFilter, Text: win.Text, Element: win.Element,
    HTMLElement: win.HTMLElement, CustomEvent: win.CustomEvent, DOMRect: win.DOMRect, MutationObserver: win.MutationObserver, CSS: win.CSS, localStorage: win.localStorage, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win), IS_REACT_ACT_ENVIRONMENT: true };
  for (const name of DOM_GLOBAL_NAMES) Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  return { container, restore: () => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    void win.happyDOM.close();
  } };
};

describe('TextSelectionMenu render subscriptions', () => {
  const Pinned = ({ children }: { children: React.ReactNode }) => {
    const actions = useChatColumnActions();
    return <ChatColumnActionsContext.Provider value={{ ...actions, pinned: true }}>{children}</ChatColumnActionsContext.Provider>;
  };
  let root: Root;
  let dom: ReturnType<typeof installDom>;
  let renders = 0;
  // Bootstrap stays pending, so each test owns the directory store's contents.
  const sdk = OpenCode.make({ baseUrl: 'http://selection.test', fetch: () => new Promise<Response>(() => undefined) });
  const containerRef: React.RefObject<HTMLElement | null> = { current: null };
  const store = () => {
    const result = getSyncChildStores().getChild(directory);
    if (!result) throw new Error('Expected mounted directory store');
    return result;
  };
  const stage = (sessions: Session[]) => act(async () => {
    store().setState({ session: sessions });
  });
  const render = (frameSelections = false, controller: MobileCommentDraftController | null = null, pinned = false) => act(async () => root.render(
    <SyncProvider sdk={sdk} directory={directory}>
      <I18nProvider>
        <MobileCommentComposerContext.Provider value={controller}>
          <ChatColumnSessionContext.Provider value={column}>
            <React.Profiler id="menu" onRender={() => { renders += 1; }}>
              {pinned
                ? <Pinned><TextSelectionMenu containerRef={containerRef} readingKey="message-1" canReadAloud={false} frameSelections={frameSelections} /></Pinned>
                : <TextSelectionMenu containerRef={containerRef} readingKey="message-1" canReadAloud={false} frameSelections={frameSelections} />}
            </React.Profiler>
          </ChatColumnSessionContext.Provider>
        </MobileCommentComposerContext.Provider>
      </I18nProvider>
    </SyncProvider>,
  ));

  beforeEach(() => {
    renders = 0;
    dom = installDom();
    root = createRoot(dom.container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useInlineCommentDraftStore.setState({ drafts: {}, touchedAt: {} });
    dom.restore();
  });

  test('a streamed step that replaces the session list does not re-render the menu', async () => {
    await render();
    await stage([session(1), otherSession(1)]);
    const settled = renders;

    // Every streamed step bumps `time.updated` and replaces the list with one
    // of the same length.
    await stage([session(2), otherSession(1)]);
    await stage([session(3), otherSession(2)]);
    await stage([session(4), otherSession(3)]);

    expect(renders).toBe(settled);
  });

  test('a change of the session directory still re-renders the menu', async () => {
    await render();
    await stage([session(1)]);
    const settled = renders;

    await stage([session(2, '/repo/worktree')]);

    expect(renders).toBeGreaterThan(settled);
  });

  test('a quote from the second grouped source keeps its original message after plain-thinking remount', async () => {
    const scope = document.createElement('div');
    scope.setAttribute('data-scrollbar', 'chat');
    scope.innerHTML = '<div data-message-id="first"><div data-chat-quote-root><div data-chat-source-message-id="first" data-chat-quote-root><p>First thought.</p></div><div data-chat-source-message-id="second" data-chat-quote-root><p>Second thought has quoted words.</p></div></div></div>';
    document.body.appendChild(scope);
    containerRef.current = scope.querySelector('[data-chat-quote-root]');
    const target = { directory, sessionKey: sessionId };
    const draftsBefore = useInlineCommentDraftStore.getState().drafts;
    const touchedBefore = useInlineCommentDraftStore.getState().touchedAt;
    try {
      await render();
      await stage([session(1)]);
      const source = scope.querySelector('[data-chat-source-message-id="second"] p')!;
      const range = document.createRange();
      range.selectNodeContents(source);
      await act(async () => {
        window.getSelection()?.addRange(range);
        document.dispatchEvent(new window.Event('selectionchange'));
      });
      const comment = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Comment');
      expect(comment).toBeDefined();
      await act(async () => { comment?.click(); });
      const attach = document.querySelector<HTMLButtonElement>('button[aria-label="Attach"]');
      expect(attach).not.toBeNull();
      await act(async () => { attach?.click(); });
      const draft = useInlineCommentDraftStore.getState().getDrafts(target).at(-1);
      expect(draft?.fileLabel).toBe('second');
      expect(draft?.anchor?.text).toBe('Second thought has quoted words.');

      scope.innerHTML = '<div data-message-id="second"><div data-chat-quote-root><p>Second thought has quoted words.</p></div></div>';
      expect(draft?.anchor && resolveChatQuoteRanges(findChatQuoteRoots(scope, 'second'), draft.anchor)?.[0]?.toString()).toBe('Second thought has quoted words.');
    } finally {
      containerRef.current = null;
      useInlineCommentDraftStore.setState({ drafts: draftsBefore, touchedAt: touchedBefore });
    }
  });

  test('a selection crossing grouped sources from different messages has no message menu', async () => {
    const host = document.createElement('div');
    host.innerHTML = '<div data-message-id="first"><div data-chat-source-message-id="first"><p>First thought.</p></div><div data-chat-source-message-id="second"><p>Second thought.</p></div></div>';
    document.body.appendChild(host);
    containerRef.current = host;
    try {
      await render();
      const paragraphs = host.querySelectorAll('p');
      const range = document.createRange();
      range.setStart(paragraphs[0].firstChild!, 0);
      range.setEnd(paragraphs[1].firstChild!, 7);
      await act(async () => {
        window.getSelection()?.addRange(range);
        document.dispatchEvent(new window.Event('selectionchange'));
      });
      expect(document.body.textContent).not.toContain('Comment');
    } finally { containerRef.current = null; }
  });

  test('a selection of the whole grouped row cannot assign foreign sources to its owner', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-message-id', 'first');
    host.innerHTML = '<div data-chat-source-message-id="first"><p>First thought.</p></div><div data-chat-source-message-id="second"><p>Second thought.</p></div>';
    document.body.appendChild(host);
    containerRef.current = host;
    try {
      await render();
      const range = document.createRange();
      range.selectNodeContents(host);
      await act(async () => {
        window.getSelection()?.addRange(range);
        document.dispatchEvent(new window.Event('selectionchange'));
      });
      expect(document.body.textContent).not.toContain('Comment');
    } finally { containerRef.current = null; }
  });

  test('a selection a page frame reports opens the menu, and clearing it closes the menu', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.appendChild(frame);
    document.body.appendChild(host);
    containerRef.current = host;
    await render(true);
    const report = (text: string) => act(async () => {
      dispatchFrameSelection(frame, { text, rect: { top: 10, left: 20, width: 80, height: 16 } });
    });

    await report('picked words');
    expect(document.body.textContent).toContain('Comment');

    await report('');
    expect(document.body.textContent).not.toContain('Comment');
    containerRef.current = null;
  });

  test('opening a new-session draft over the chat closes the menu', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.appendChild(frame);
    document.body.appendChild(host);
    containerRef.current = host;
    const draftBefore = useSessionUIStore.getState().newSessionDraft;
    await render(true);
    try {
      await act(async () => {
        dispatchFrameSelection(frame, { text: 'picked words', rect: { top: 10, left: 20, width: 80, height: 16 } });
      });
      expect(document.body.textContent).toContain('Comment');

      // The chat stays mounted behind the draft, and nothing fires a selectionchange.
      await act(async () => useSessionUIStore.setState({ newSessionDraft: { ...draftBefore, open: true } }));
      expect(document.body.textContent).not.toContain('Comment');
    } finally {
      useSessionUIStore.setState({ newSessionDraft: draftBefore });
      containerRef.current = null;
    }
  });

  test('a frame outside the menu\'s message does not open it', async () => {
    const host = document.createElement('div');
    const otherFrame = document.createElement('iframe');
    document.body.append(host, otherFrame);
    containerRef.current = host;
    await render(true);

    await act(async () => {
      dispatchFrameSelection(otherFrame, { text: 'elsewhere', rect: { top: 0, left: 0, width: 10, height: 10 } });
    });

    expect(document.body.textContent).not.toContain('Comment');
    containerRef.current = null;
  });

  describe('a page frame selection held by the menu', () => {
    const rect = { top: 10, left: 20, width: 80, height: 16 };
    let host: HTMLElement;
    let frame: HTMLElement;
    let cleared: number;
    const report = (text: string, extra: { dismiss?: boolean } = {}) => act(async () => {
      dispatchFrameSelection(frame, { text, rect, clear: () => { cleared += 1; }, ...extra });
    });

    beforeEach(async () => {
      cleared = 0;
      host = document.createElement('div');
      frame = document.createElement('iframe');
      host.appendChild(frame);
      document.body.appendChild(host);
      containerRef.current = host;
      await render(true);
    });
    afterEach(() => { containerRef.current = null; });

    test('is cleared in the page when the page reports it gone', async () => {
      await report('picked words');
      expect(cleared).toBe(0);

      await report('');
      expect(cleared).toBe(1);
      expect(document.body.textContent).not.toContain('Comment');
    });

    test('is cleared in the page when a press outside ends it', async () => {
      await report('picked words');

      await act(async () => {
        document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      });

      expect(cleared).toBe(1);
      expect(document.body.textContent).not.toContain('Comment');
    });

    test('closes when another page takes the selection over, once, without a loop', async () => {
      await report('picked words');

      await report('', { dismiss: true });

      expect(cleared).toBe(1);
      expect(document.body.textContent).not.toContain('Comment');
    });

    test('keeps an open comment against an ordinary empty report but not against a takeover', async () => {
      await report('picked words');
      const comment = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Comment');
      await act(async () => { comment?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
      expect(document.querySelector('textarea, [contenteditable]')).not.toBeNull();

      await report('');
      expect(document.querySelector('textarea, [contenteditable]')).not.toBeNull();
      expect(cleared).toBe(0);

      await report('', { dismiss: true });
      expect(document.querySelector('textarea, [contenteditable]')).toBeNull();
      expect(cleared).toBe(1);
    });
  });

  test('a menu without frameSelections ignores frame reports, so a message holds one menu per selection', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.appendChild(frame);
    document.body.appendChild(host);
    containerRef.current = host;
    await render(false);

    await act(async () => {
      dispatchFrameSelection(frame, { text: 'picked words', rect: { top: 1, left: 1, width: 5, height: 5 } });
    });

    expect(document.body.textContent).not.toContain('Comment');
    containerRef.current = null;
  });

  test('a page shown in a dialog gets its menu inside the dialog, where it stays usable', async () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('data-slot', 'dialog-content');
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.appendChild(frame);
    dialog.appendChild(host);
    document.body.appendChild(dialog);
    containerRef.current = host;
    await render(true);

    await act(async () => {
      dispatchFrameSelection(frame, { text: 'picked words', rect: { top: 1, left: 1, width: 5, height: 5 } });
    });

    expect(dialog.textContent).toContain('Comment');
    containerRef.current = null;
  });

  test('desktop quick reply adds one anchored quote with its own prompt to its pinned composer and preserves pending input', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.append(frame);
    document.body.append(host);
    containerRef.current = host;
    const input = document.createElement('div');
    input.dataset.chatInput = 'true';
    const editor = document.createElement('div');
    editor.className = 'cm-content';
    input.append(editor);
    document.body.append(input);
    const focus = spyOn(editor, 'focus');
    const settings = useUIStore.getState();
    const send = spyOn(useSessionUIStore.getState(), 'sendMessage').mockImplementation(async () => {});
    const queue = spyOn(useMessageQueueStore.getState(), 'addToQueue').mockImplementation(async () => {});
    const target = { directory, sessionKey: 'pinned-fork' };
    const previousFiles = useInputStore.getState().attachedFiles;
    const controller = createMobileCommentDraftController();
    try {
      useUIStore.setState({
        isMobile: false,
        selectionQuickReplies: [{ icon: 'thumb-up', prompt: 'Sounds good' }, { icon: 'question-mark', prompt: '  What changed?  ' }],
      });
      await render(true, controller, true);
      controller.setScope({ runtimeKey: getRuntimeKey(), ...target });
      useInputStore.getState().setPendingInputText('Keep my draft', 'append', target.sessionKey);
      useInputStore.getState().addRestoredAttachment({ url: 'data:text/plain;base64,aGk=', mimeType: 'text/plain', filename: 'keep.txt' });
      const files = useInputStore.getState().attachedFiles;
      useInlineCommentDraftStore.getState().addDraft(target, { source: 'chat-quote', fileLabel: 'earlier-message', code: 'Earlier quote', text: 'Existing comment', startLine: 1, endLine: 1, language: '' });
      const existing = useInlineCommentDraftStore.getState().getDrafts(target)[0];
      const anchor = { text: 'picked', prefix: 'before ', suffix: ' after', start: 7 };
      await act(async () => dispatchFrameSelection(frame, { text: 'picked', anchor, rect: { top: 40, left: 80, width: 100, height: 20 } }));
      const button = document.querySelector<HTMLButtonElement>('[aria-label="What changed?"]');
      if (!button) throw new Error('Missing quick reply action');
      await act(async () => { button.click(); button.click(); });
      const quotes = useInlineCommentDraftStore.getState().getDrafts(target);
      expect(quotes).toHaveLength(2);
      expect(quotes[0]).toBe(existing);
      expect(quotes[1]).toMatchObject({ source: 'chat-quote', sessionKey: target.sessionKey, fileLabel: 'message-1', code: 'picked', text: 'What changed?', anchor });
      expect(useInlineCommentDraftStore.getState().getDrafts({ directory, sessionKey: column.sessionId })).toEqual([]);
      expect(useInputStore.getState().pendingInputText).toBe('Keep my draft');
      expect(useInputStore.getState().attachedFiles).toBe(files);
      expect(focus.mock.calls).toHaveLength(1);
      expect(send.mock.calls).toEqual([]);
      expect(queue.mock.calls).toEqual([]);
      expect(document.querySelector('[aria-label="What changed?"]')).toBeNull();
    } finally {
      focus.mockRestore();
      send.mockRestore();
      queue.mockRestore();
      useInputStore.setState({ attachedFiles: previousFiles });
      await act(async () => useUIStore.setState({ isMobile: settings.isMobile, selectionQuickReplies: settings.selectionQuickReplies }));
      containerRef.current = null;
    }
  });

  test('a quick reply preserves the selection when the composer target or attachment is unavailable', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.append(frame);
    document.body.append(host);
    containerRef.current = host;
    const settings = useUIStore.getState();
    const controller = createMobileCommentDraftController();
    const target = { directory, sessionKey: 'approval-target' };
    const addDraft = useInlineCommentDraftStore.getState().addDraft;
    const error = spyOn(toast, 'error').mockImplementation(() => 'toast');
    let cleared = 0;
    try {
      useUIStore.setState({ isMobile: false });
      await render(true, controller);
      await act(async () => dispatchFrameSelection(frame, {
        text: 'picked', rect: { top: 40, left: 80, width: 100, height: 20 }, clear: () => { cleared += 1; },
      }));
      const button = document.querySelector<HTMLButtonElement>('[aria-label="Sounds good"]');
      if (!button) throw new Error('Missing quick reply action');

      await act(async () => button.click());
      controller.setScope({ runtimeKey: 'another-runtime', ...target });
      await act(async () => button.click());
      controller.setScope({ runtimeKey: getRuntimeKey(), ...target });
      useInlineCommentDraftStore.setState({ addDraft: () => null });
      await act(async () => button.click());

      expect(error.mock.calls).toHaveLength(3);
      expect(cleared).toBe(0);
      expect(document.querySelector('[aria-label="Sounds good"]')).not.toBeNull();
      expect(useInlineCommentDraftStore.getState().getDrafts(target)).toEqual([]);

      useInlineCommentDraftStore.setState({ addDraft });
      await act(async () => button.click());
      expect(useInlineCommentDraftStore.getState().getDrafts(target)).toHaveLength(1);
      expect(cleared).toBe(1);
      expect(document.querySelector('[aria-label="Sounds good"]')).toBeNull();
    } finally {
      useInlineCommentDraftStore.setState({ addDraft });
      error.mockRestore();
      await act(async () => useUIStore.setState({ isMobile: settings.isMobile }));
      containerRef.current = null;
    }
  });

  test('mobile quick reply attaches its custom text to its BTW composer without sending or focusing the editor', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.append(frame);
    document.body.append(host);
    containerRef.current = host;
    const input = document.createElement('div');
    input.dataset.chatInput = 'true';
    const editor = document.createElement('div');
    editor.className = 'cm-content';
    input.append(editor);
    document.body.append(input);
    const focus = spyOn(editor, 'focus');
    const settings = useUIStore.getState();
    const send = spyOn(useSessionUIStore.getState(), 'sendMessage').mockImplementation(async () => {});
    const queue = spyOn(useMessageQueueStore.getState(), 'addToQueue').mockImplementation(async () => {});
    const controller = createMobileCommentDraftController();
    const target = { directory, sessionKey: 'mobile-btw' };
    try {
      useUIStore.setState({ isMobile: true, selectionQuickReplies: [{ icon: 'thumb-up', prompt: '  Ship this  ' }] });
      await render(true, controller);
      controller.setScope({ runtimeKey: getRuntimeKey(), ...target });
      await act(async () => store().setState({ session_status: { [sessionId]: { type: 'busy' } } }));
      const anchor = { text: 'picked', prefix: '', suffix: '', start: 0, page: { partId: 'page-1' } };
      await act(async () => dispatchFrameSelection(frame, { text: 'picked', anchor, rect: { top: 40, left: 80, width: 100, height: 20 } }));
      const button = document.querySelector<HTMLButtonElement>('[aria-label="Ship this"]');
      if (!button) throw new Error('Missing quick reply action');
      expect(button.textContent).toBe('Ship this');
      await act(async () => button.click());
      const quotes = useInlineCommentDraftStore.getState().getDrafts(target);
      expect(quotes).toHaveLength(1);
      expect(quotes[0]).toMatchObject({ source: 'chat-quote', fileLabel: 'message-1', code: 'picked', text: 'Ship this', anchor });
      expect(useInlineCommentDraftStore.getState().getDrafts({ directory, sessionKey: column.sessionId })).toEqual([]);
      expect(controller.getState()).toEqual({ status: 'closed' });
      expect(focus.mock.calls).toEqual([]);
      expect(send.mock.calls).toEqual([]);
      expect(queue.mock.calls).toEqual([]);
      expect(document.querySelector('[aria-label="Ship this"]')).toBeNull();
    } finally {
      focus.mockRestore();
      send.mockRestore();
      queue.mockRestore();
      await act(async () => useUIStore.setState({ isMobile: settings.isMobile, selectionQuickReplies: settings.selectionQuickReplies }));
      containerRef.current = null;
    }
  });

  test('the phone sheet shows the text of one or two quick replies, and lays three or more out as one row of icons', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    host.append(frame);
    document.body.append(host);
    containerRef.current = host;
    const settings = useUIStore.getState();
    const icons: SelectionQuickReply['icon'][] = ['thumb-up', 'question-mark', 'check', 'lightbulb', 'bug'];
    const replies: SelectionQuickReply[] = icons.map((icon, index) => ({ icon, prompt: `reply ${index}` }));
    const row = () => {
      const element = document.querySelector('[aria-label="reply 0"]')?.parentElement;
      if (!element) throw new Error('Missing quick reply row');
      return element;
    };
    try {
      useUIStore.setState({ isMobile: true, selectionQuickReplies: replies.slice(0, 2) });
      await render(true, createMobileCommentDraftController());
      await act(async () => store().setState({ session_status: { [sessionId]: { type: 'busy' } } }));
      const anchor = { text: 'picked', prefix: '', suffix: '', start: 0, page: { partId: 'page-1' } };
      await act(async () => dispatchFrameSelection(frame, { text: 'picked', anchor, rect: { top: 40, left: 80, width: 100, height: 20 } }));
      expect([...row().querySelectorAll('button')].map((button) => button.textContent)).toEqual(['reply 0', 'reply 1']);
      useUIStore.setState({ selectionQuickReplies: replies });
      await act(async () => {});
      expect([...row().querySelectorAll('button')].map((button) => button.textContent)).toEqual(['', '', '', '', '']);
      expect(row().classList.contains('flex-wrap')).toBe(false);
      for (const button of row().querySelectorAll('button')) expect(button.classList.contains('flex-1')).toBe(true);
    } finally {
      await act(async () => useUIStore.setState({ isMobile: settings.isMobile, selectionQuickReplies: settings.selectionQuickReplies }));
      containerRef.current = null;
    }
  });
});
