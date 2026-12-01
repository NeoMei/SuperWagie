import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { EditorView as CodeMirrorView } from '@codemirror/view';
import type { ComposerChange, ComposerEditorHandle } from '../ComposerEditor';
import type { ComposerLanguageContext } from '../../language/tokenize';
import { createComposerEditorViewStore, type ComposerEditorViewStore } from '../viewStore';

// CodeMirror detects Safari at import time. Exercise its real dead-key fallback.
const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const safariVendor = 'Apple Computer, Inc.';
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { vendor: safariVendor, platform: 'MacIntel', userAgent: '' } });
const { isolateHistory, redo, undo } = await import('@codemirror/commands');
const { EditorView } = await import('@codemirror/view');
const { ComposerEditor } = await import('../ComposerEditor');
if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
else Reflect.deleteProperty(globalThis, 'navigator');

const languageContext: ComposerLanguageContext = {
    inputMode: 'normal', knownAgentNames: new Set(), confirmedMentions: new Set(),
    knownSlashNames: new Set(), knownSnippetTriggers: new Set(), attachmentFilenames: [],
};

// The git conflict prompt ends with the `# Conflicts:` lines git writes into
// MERGE_MSG; its last line is a `#` token at the caret.
const conflictPrompt = "Preserve the intent of changes from MERGE_HEAD\n\n# Conflicts:\n#\tnotes.txt";

describe('composer change reports text set through the value prop', () => {
    let browser: Window;
    let root: Root;
    let host: HTMLDivElement;
    let descriptors: Map<string, PropertyDescriptor | undefined>;
    let changes: ComposerChange[];
    const editor = React.createRef<ComposerEditorHandle>();

    const render = (value: string, historyRevision = 0, viewStore?: ComposerEditorViewStore) => act(async () => root.render(
        <ComposerEditor ref={editor} value={value} historyRevision={historyRevision} viewStore={viewStore} languageContext={languageContext}
            onChange={(change) => { changes.push(change); }} />,
    ));
    const getView = () => {
        const element = host.querySelector<HTMLElement>('.cm-editor');
        const view = element && EditorView.findFromDOM(element);
        if (!view) throw new Error('Composer editor is not mounted');
        return view;
    };
    const endComposition = (view: CodeMirrorView) => act(async () => {
        view.contentDOM.dispatchEvent(new Event('compositionend', { bubbles: true }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    beforeEach(async () => {
        browser = new Window();
        Object.defineProperty(browser.navigator, 'vendor', { value: safariVendor });
        const globals = {
            window: browser, document: browser.document, navigator: browser.navigator,
            HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
            InputEvent: browser.InputEvent,
            MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
            requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
            cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
            getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
        };
        descriptors = new Map(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
        for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
        host = document.createElement('div'); document.body.append(host); root = createRoot(host);
        changes = [];
        await render('');
    });

    afterEach(async () => {
        await act(async () => root.unmount()); browser.close();
        for (const [name, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    });

    test('a prompt handed in through value is marked as set by the app', async () => {
        await render(conflictPrompt);
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ value: conflictPrompt, fromValueProp: true });
    });

    test('text inserted at the caret is not marked', async () => {
        await render(conflictPrompt);
        await act(async () => editor.current?.insertText('\n#'));
        expect(changes).toHaveLength(2);
        expect(changes[1]).toMatchObject({ value: `${conflictPrompt}\n#`, fromValueProp: false });
    });

    test('undo stops at a different draft and still undoes an app edit in the current draft', async () => {
        await act(async () => editor.current?.insertText('draft A'));
        await render('draft B', 1);
        const view = getView();
        expect(undo(view)).toBe(false);
        expect(view.state.doc.toString()).toBe('draft B');

        await render('draft B with a chip', 1);
        expect(undo(view)).toBe(true);
        expect(view.state.doc.toString()).toBe('draft B');
        expect(redo(view)).toBe(true);
        expect(view.state.doc.toString()).toBe('draft B with a chip');
    });

    test('equal text in another draft clears both undo and redo', async () => {
        await act(async () => editor.current?.insertText('shared text'));
        await render('shared text');
        const view = getView();
        view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: 'second edit' },
            annotations: isolateHistory.of('full'),
        });
        expect(undo(view)).toBe(true);
        expect(view.state.doc.toString()).toBe('shared text');

        await render('shared text', 1);
        expect(undo(view)).toBe(false);
        expect(redo(view)).toBe(false);
        expect(view.state.doc.toString()).toBe('shared text');
    });

    test('a retained view keeps same-draft undo and clears it on a switch while detached', async () => {
        const store = createComposerEditorViewStore();
        await act(async () => root.render(null));
        try {
            await render('', 0, store);
            const view = getView();
            await act(async () => editor.current?.insertText('draft A'));
            await act(async () => root.render(null));
            await render('draft A', 0, store);
            expect(getView()).toBe(view);
            expect(undo(view)).toBe(true);
            expect(redo(view)).toBe(true);

            await act(async () => root.render(null));
            await render('draft B', 1, store);
            expect(getView()).toBe(view);
            expect(undo(view)).toBe(false);
            expect(redo(view)).toBe(false);
            expect(view.state.doc.toString()).toBe('draft B');
        } finally {
            await act(async () => root.render(null));
            store.view?.destroy();
        }
    });

    test('skips an ordinary value echo during composition and keeps the composed edit undoable', async () => {
        const view = getView();
        view.contentDOM.dispatchEvent(new Event('compositionstart', { bubbles: true }));
        expect(view.compositionStarted).toBe(true);
        view.dispatch({ changes: { from: 0, insert: '編' }, userEvent: 'input.type.compose' });
        await render('stale echo');
        await endComposition(view);

        expect(view.state.doc.toString()).toBe('編');
        expect(changes.map((change) => change.value)).toEqual(['編']);
        expect(undo(view)).toBe(true);
    });

    test('a draft switch waits for composition and does not report outgoing IME text to the new draft', async () => {
        const view = getView();
        await render('draft A');
        view.contentDOM.dispatchEvent(new Event('compositionstart', { bubbles: true }));
        expect(view.compositionStarted).toBe(true);
        await render('draft B', 1);
        expect(view.state.doc.toString()).toBe('draft A');
        expect(editor.current?.getValue()).toBe('draft B');

        view.dispatch({ changes: { from: view.state.doc.length, insert: '編' }, userEvent: 'input.type.compose' });
        await endComposition(view);
        expect(changes.map((change) => change.value)).toEqual(['draft A', 'draft B']);
        expect(changes.at(-1)).toMatchObject({ value: 'draft B', fromValueProp: true });
        expect(view.state.doc.toString()).toBe('draft B');
        expect(undo(view)).toBe(false);
    });

    test('a retained view can open the new draft after detaching during composition', async () => {
        const store = createComposerEditorViewStore();
        await act(async () => root.render(null));
        try {
            await render('draft A', 0, store);
            const view = getView();
            view.contentDOM.dispatchEvent(new Event('compositionstart', { bubbles: true }));
            expect(view.compositionStarted).toBe(true);
            await render('draft B', 1, store);
            await act(async () => root.render(null));

            // A browser may remove the composing node without ever sending compositionend.
            await render('draft B', 1, store);
            const reattached = getView();
            expect(reattached.state.doc.toString()).toBe('draft B');
            expect(reattached.compositionStarted).toBe(false);
            expect(undo(reattached)).toBe(false);
        } finally {
            await act(async () => root.render(null));
            store.view?.destroy();
        }
    });

    test('a detached composing view keeps undo when it reopens the same draft', async () => {
        const store = createComposerEditorViewStore();
        await act(async () => root.render(null));
        try {
            await render('', 0, store);
            await act(async () => editor.current?.insertText('draft A'));
            const view = getView();
            view.contentDOM.dispatchEvent(new Event('compositionstart', { bubbles: true }));
            expect(view.compositionStarted).toBe(true);
            await act(async () => root.render(null));
            await render('draft A', 0, store);
            const reattached = getView();
            expect(reattached.compositionStarted).toBe(false);
            expect(undo(reattached)).toBe(true);
            expect(reattached.state.doc.toString()).toBe('');
        } finally {
            await act(async () => root.render(null));
            store.view?.destroy();
        }
    });

    test('applies the pending draft when CodeMirror ends Safari composition without a DOM event', async () => {
        const view = getView();
        await render('draft A');
        view.contentDOM.dispatchEvent(new Event('compositionstart', { bubbles: true }));
        expect(view.compositionStarted).toBe(true);
        await render('draft B', 1);
        expect(view.state.doc.toString()).toBe('draft A');

        let compositionEndEvents = 0;
        view.contentDOM.addEventListener('compositionend', () => { compositionEndEvents += 1; });
        await act(async () => {
            view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'é' }));
            // CodeMirror's Safari fallback clears its flag after 20 ms.
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        });
        expect(view.compositionStarted).toBe(false);
        expect(compositionEndEvents).toBe(0);
        expect(changes.map((change) => change.value)).toEqual(['draft A', 'draft B']);
        expect(view.state.doc.toString()).toBe('draft B');
        expect(undo(view)).toBe(false);
    });
});
