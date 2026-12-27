import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { createChatDraftIdentity, readChatDraft } from '@/lib/chatDraftPersistence';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { ComposerEditor, type ComposerEditorHandle } from '../editor/ComposerEditor';
import { useComposerDraft, type ComposerDraftControls } from '../state/useComposerDraft';
import { withInlineInsertionBoundaries } from '../text';

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  dom = new Window({ url: 'http://draft.test' });
  originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Text: dom.Text,
    Range: dom.Range,
    Selection: dom.Selection,
    Event: dom.Event,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    localStorage: dom.localStorage,
    requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  getDeferredSafeStorage().removeItem('openchamber.chatDrafts.v2');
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

const emptyLanguageContext = {
  inputMode: 'normal' as const,
  knownAgentNames: new Set<string>(),
  confirmedMentions: new Set<string>(),
  knownSlashNames: new Set<string>(),
  knownSnippetTriggers: new Set<string>(),
  attachmentFilenames: [],
  attachmentOpen: new Map<string, () => void>(),
  knownSkillNames: new Set<string>(),
  fileIconVariant: 'dark' as const,
  referenceLinkChips: new Map(),
};

describe('reopened draft selection & away-draft updates', () => {
  test('collapsing a reopened draft select-all before inserting a citation keeps the draft text intact', async () => {
    const editorRef = React.createRef<ComposerEditorHandle>();
    let latestValue = 'Please review this regression';

    function Harness() {
      const [val, setVal] = React.useState(latestValue);
      return (
        <ComposerEditor
          ref={editorRef}
          value={val}
          onChange={({ value }) => {
            latestValue = value;
            setVal(value);
          }}
          languageContext={emptyLanguageContext}
        />
      );
    }

    await act(async () => root.render(<Harness />));
    const editor = editorRef.current;
    if (!editor) throw new Error('Editor did not mount');

    // Simulate reopening a saved draft: useComposerDraft selects the whole text.
    await act(async () => {
      editor.selectAll();
    });
    expect(editor.getSelection()).toEqual({ start: 0, end: 'Please review this regression'.length });

    // Attaching a file collapses selection to `end` before inserting the citation.
    await act(async () => {
      const { start, end } = editor.getSelection();
      if (start !== end) editor.setSelection(end);
      const current = editor.getValue();
      const caret = editor.getSelection().end;
      const insertion = withInlineInsertionBoundaries('[trace.log]', current.slice(0, caret), current.slice(caret));
      editor.insertText(insertion);
    });

    expect(editor.getValue()).toBe('Please review this regression [trace.log]');
  });

  test('updateAwayDraft appends an attached reference link with trailing space to a draft that is no longer on screen', async () => {
    const draftA = createChatDraftIdentity('rt', '/repo', 'ses_a')!;
    const draftB = createChatDraftIdentity('rt', '/repo', 'ses_b')!;
    let controls: ComposerDraftControls | null = null;
    let shownValue = '';

    function DraftHarness({ identity }: { identity: typeof draftA }) {
      const [message, setMessage] = React.useState('Investigate');
      const messageRef = React.useRef(message);
      messageRef.current = message;
      shownValue = message;
      const mentionsRef = React.useRef(new Set<string>());
      controls = useComposerDraft({
        message,
        messageRef,
        setMessage,
        confirmedMentionsRef: mentionsRef,
        identity,
        persistEnabled: true,
        initialDraft: { text: 'Investigate', identity: draftA },
      });
      return null;
    }

    await act(async () => root.render(<DraftHarness identity={draftA} />));
    // Switch to draftB while draftA's async reference picker is still resolving.
    await act(async () => root.render(<DraftHarness identity={draftB} />));
    expect(shownValue).toBe('');

    await act(async () => {
      controls!.updateAwayDraft(draftA, (saved) => (
        `${saved}${withInlineInsertionBoundaries('https://github.com/org/repo/issues/99', saved, '', { spaceAtEnd: true })}`
      ));
    });

    expect(readChatDraft(draftA).text).toBe('Investigate https://github.com/org/repo/issues/99 ');

    // Returning to draftA restores the updated text including the link and trailing space.
    await act(async () => root.render(<DraftHarness identity={draftA} />));
    expect(shownValue).toBe('Investigate https://github.com/org/repo/issues/99 ');
  });
});
