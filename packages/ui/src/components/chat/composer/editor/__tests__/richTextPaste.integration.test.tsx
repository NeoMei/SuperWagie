import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { ComposerEditor, type ComposerChange, type ComposerEditorHandle } from '../ComposerEditor';
import { createPastedContextFile, isLargePlainTextPaste, LargeTextPasteGesture } from '../../largeTextPaste';
import { beginLargeTextPasteOffer, resolveLargeTextPasteOffer } from '../../largeTextPasteOffer';
import { richTextFromClipboard } from '../../richTextPaste';
import { findSessionLinks } from '@/lib/sessionLinks';
import type { ComposerLanguageContext } from '../../language/tokenize';
import type { LargeTextPasteBehavior } from '@/stores/useUIStore';

const languageContext: ComposerLanguageContext = {
    inputMode: 'normal', knownAgentNames: new Set(), confirmedMentions: new Set(),
    knownSlashNames: new Set(), knownSnippetTriggers: new Set(), attachmentFilenames: [],
};

type Offer = { resolve: (action: 'attach' | 'inline', explicit: boolean) => void };

describe('rich paste in a mounted composer', () => {
    let browser: Window;
    let root: Root;
    let host: HTMLDivElement;
    let descriptors: Map<string, PropertyDescriptor | undefined>;
    let behavior: LargeTextPasteBehavior;
    let changes: ComposerChange[];
    let mentionSuppressions: number;
    let mode: 'normal' | 'shell';
    let attached: File[];
    let offer: Offer | null;
    let offerIdRef: number;
    let gesture: LargeTextPasteGesture;
    // The editor's own paste handler prevents the event too, so read it right after our handler ran.
    let hookPrevented: boolean;
    const editor = React.createRef<ComposerEditorHandle>();

    function Harness() {
        const scope = 'draft';
        const read = () => (editor.current
            ? { value: editor.current.getValue(), selection: editor.current.getSelection(), scope }
            : null);

        const handlePaste = async (event: ClipboardEvent) => {
            const clipboardData = event.clipboardData;
            if (!clipboardData) return;
            const clipboardPlainText = clipboardData.getData('text');
            const richText = mode === 'normal'
                ? richTextFromClipboard(clipboardData, {
                    isReferenceLink: (url) => findSessionLinks(url, ['https://app.test']).length > 0,
                })
                : null;
            const pastedText = richText ?? clipboardPlainText;

            const conversion = behavior === 'inline-double-paste'
                ? (() => {
                    const snapshot = read();
                    return snapshot && mode === 'normal' ? gesture.beginPaste(pastedText, snapshot) : null;
                })()
                : null;

            const shouldOfferLargePaste = mode === 'normal'
                && behavior !== 'inline'
                && (behavior !== 'inline-double-paste' || conversion !== null)
                && isLargePlainTextPaste(pastedText);

            if (!shouldOfferLargePaste) {
                if (pastedText.includes('@')) mentionSuppressions += 1;
                const currentEditor = editor.current;
                if (richText !== null && currentEditor && richText !== clipboardPlainText.replace(/\r\n?/g, '\n')) {
                    event.preventDefault();
                    currentEditor.insertText(richText, { paste: true });
                }
                return;
            }

            event.preventDefault();
            const pasteInline = () => {
                if (pastedText.includes('@')) mentionSuppressions += 1;
                editor.current?.insertText(pastedText);
            };
            const attachAsFile = async () => {
                const file = createPastedContextFile(pastedText, 'pasted-context-1.txt');
                if (conversion) {
                    await gesture.convert(
                        conversion,
                        async () => { attached.push(file); return true; },
                        read,
                        (from, to, citation) => editor.current?.replaceRange(from, to, citation),
                        '[pasted-context-1.txt]',
                    );
                    return;
                }
                attached.push(file);
                editor.current?.insertText('[pasted-context-1.txt]');
            };

            if (conversion || behavior === 'attach') {
                await attachAsFile();
                return;
            }

            const offerId = beginLargeTextPasteOffer(offerIdRef);
            offerIdRef = offerId;
            offer = {
                resolve: (action, explicitlyChosen) => {
                    const resolution = resolveLargeTextPasteOffer(offerIdRef, offerId, { explicitlyChosen });
                    offerIdRef = resolution.nextOfferId;
                    if (!resolution.accepted) return;
                    offer = null;
                    if (action === 'attach') void attachAsFile();
                    else pasteInline();
                },
            };
        };

        return (
            <form>
                <ComposerEditor ref={editor} value="before  after" languageContext={languageContext}
                    onKeyDown={(event) => { gesture.keyDown(event); return false; }}
                    onKeyUp={(event) => gesture.keyUp(event)}
                    onSelectionChange={() => gesture.invalidate()}
                    onChange={(change) => {
                        changes.push(change);
                        if (change.value.startsWith('!')) mode = 'shell';
                        if (behavior === 'inline-double-paste') gesture.change({ ...change, scope });
                    }}
                    onPaste={(event) => { void handlePaste(event); hookPrevented = event.defaultPrevented; }}
                />
            </form>
        );
    }

    beforeEach(async () => {
        browser = new Window({ url: 'http://localhost' });
        const globals = {
            window: browser, Window: browser.Window, document: browser.document, navigator: browser.navigator,
            HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
            MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
            Event: browser.Event, CustomEvent: browser.CustomEvent, DOMParser: browser.DOMParser, File: browser.File,
            requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
            cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
            getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
        };
        descriptors = new Map(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
        for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
        host = document.createElement('div'); document.body.append(host); root = createRoot(host);
        behavior = 'inline'; changes = []; hookPrevented = false; mentionSuppressions = 0; mode = 'normal'; attached = []; offer = null; offerIdRef = 0;
        gesture = new LargeTextPasteGesture();
        await act(async () => root.render(<Harness />));
        await act(async () => { editor.current?.focus(); editor.current?.setSelection(7); });
        changes = [];
    });

    afterEach(async () => {
        gesture.invalidate();
        await act(async () => root.unmount());
        browser.close();
        for (const [name, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    });

    async function pasteFlavours(flavours: Record<string, string>, keyboard = false) {
        const content = browser.document.querySelector('.cm-content');
        if (!content) throw new Error('Composer not mounted');
        const clipboardData = new browser.DataTransfer();
        for (const [type, data] of Object.entries(flavours)) clipboardData.setData(type, data);
        const event = new browser.ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
        hookPrevented = false;
        await act(async () => {
            if (keyboard) content.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true, cancelable: true }));
            content.dispatchEvent(event);
            if (keyboard) content.dispatchEvent(new browser.KeyboardEvent('keyup', { key: 'v', code: 'KeyV', bubbles: true }));
        });
    }

    const rows = Array.from({ length: 30 }, (_, i) => `<p><b>row ${i}</b></p>`).join('');
    const rowsPlain = Array.from({ length: 30 }, (_, i) => `row ${i}`).join('\n');
    const rowsMarkdown = Array.from({ length: 30 }, (_, i) => `**row ${i}**`).join('\n\n');

    test('a rich paste is one paste edit and one undo step', async () => {
        await pasteFlavours({ 'text/plain': 'bold word', 'text/html': '<p><b>bold</b> word</p>' });
        expect(hookPrevented).toBe(true);
        expect(editor.current?.getValue()).toBe('before **bold** word after');
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ fromPaste: true, insertedText: '**bold** word' });
        const editorEl = host.querySelector<HTMLElement>('.cm-editor');
        const view = editorEl ? EditorView.findFromDOM(editorEl) : null;
        if (!view) throw new Error('Missing editor view');
        await act(async () => { undo(view); });
        expect(editor.current?.getValue()).toBe('before  after');
    });

    test('an @ inside a rich paste still suppresses mention completion', async () => {
        await pasteFlavours({ 'text/plain': 'mail me @home', 'text/html': '<p>mail <b>me</b> @home</p>' });
        expect(mentionSuppressions).toBe(1);
        expect(changes.at(-1)).toMatchObject({ fromPaste: true });
    });

    test('a plain-text-only paste is left to the editor, as before', async () => {
        await pasteFlavours({ 'text/plain': 'just text' });
        expect(hookPrevented).toBe(false);
        expect(editor.current?.getValue()).toBe('before just text after');
        expect(changes[0]?.fromPaste).toBe(true);
    });

    test('marked copied prose pastes as its text/plain', async () => {
        await pasteFlavours({ 'text/plain': '**kept** source', 'text/html': '<span data-openchamber-copy=""><strong>kept</strong> source</span>' });
        expect(hookPrevented).toBe(false);
        expect(editor.current?.getValue()).toBe('before **kept** source after');
    });

    test('a second paste of a large rich paste attaches the Markdown as pasted-context-1.txt', async () => {
        behavior = 'inline-double-paste';
        await act(async () => root.render(<Harness />));
        const flavours = { 'text/plain': rowsPlain, 'text/html': rows };
        await pasteFlavours(flavours, true);
        expect(editor.current?.getValue()).toBe(`before ${rowsMarkdown} after`);
        expect(changes.at(-1)?.fromPaste).toBe(true);
        await pasteFlavours(flavours, true);
        expect(attached.map((file) => file.name)).toEqual(['pasted-context-1.txt']);
        expect(await attached[0]?.text()).toBe(rowsMarkdown);
        expect(editor.current?.getValue()).toBe('before [pasted-context-1.txt] after');
    });

    test('a large rich paste goes through the offer and keeps the Markdown either way', async () => {
        behavior = 'ask';
        await act(async () => root.render(<Harness />));
        await pasteFlavours({ 'text/plain': rowsPlain, 'text/html': rows });
        expect(hookPrevented).toBe(true);
        expect(offer).not.toBeNull();
        await act(async () => offer?.resolve('attach', true));
        expect(await attached[0]?.text()).toBe(rowsMarkdown);
        expect(editor.current?.getValue()).toBe('before [pasted-context-1.txt] after');
        await pasteFlavours({ 'text/plain': rowsPlain, 'text/html': rows });
        await act(async () => offer?.resolve('inline', true));
        expect(editor.current?.getValue()).toContain(rowsMarkdown);
    });

    test('a labelled session link alone on an HTML-only clipboard pastes the bare link', async () => {
        const sessionLink = 'https://app.test/?session=ses_abc123';
        await pasteFlavours({ 'text/html': `<a href="${sessionLink}">Previous session</a>` });
        expect(hookPrevented).toBe(true);
        expect(editor.current?.getValue()).toBe(`before ${sessionLink} after`);
    });

    test('a rich paste that would start with ! never moves the draft into shell mode, a plain one still does', async () => {
        const clipboard = { 'text/plain': ' !note bold', 'text/html': '<p> !note <b>bold</b></p>' };
        await act(async () => { editor.current?.setSelection(0); });
        await pasteFlavours(clipboard);
        expect(hookPrevented).toBe(false);
        expect(editor.current?.getValue()).toBe(' !note boldbefore  after');
        expect(mode).toBe('normal');
        await act(async () => { editor.current?.replaceRange(0, editor.current.getValue().length, ''); });
        await pasteFlavours({ 'text/plain': '!note bold' });
        expect(editor.current?.getValue()).toBe('!note bold');
        expect(mode).toBe('shell');
    });

    test('a shell command copied with formatting keeps its exact plain text, partly or wholly bold', async () => {
        for (const html of ['<p>!echo <b>hello</b> world</p>', '<p><b>!echo hello world</b></p>']) {
            await act(async () => { editor.current?.replaceRange(0, editor.current.getValue().length, ''); });
            mode = 'normal';
            await pasteFlavours({ 'text/plain': '!echo hello world', 'text/html': html });
            expect(hookPrevented).toBe(false);
            expect(editor.current?.getValue()).toBe('!echo hello world');
            expect(mode).toBe('shell');
        }
    });

    test('a large rich paste placed inline from the offer keeps the plain text when the rich text would start with !', async () => {
        behavior = 'ask';
        await act(async () => root.render(<Harness />));
        await act(async () => { editor.current?.setSelection(0); });
        const html = `<p> !note <b>bold</b></p>${rows}`;
        const plain = ` !note bold\n${rowsPlain}`;
        await pasteFlavours({ 'text/plain': plain, 'text/html': html });
        await act(async () => offer?.resolve('inline', true));
        expect(editor.current?.getValue().startsWith(' !note bold')).toBe(true);
        expect(mode).toBe('normal');
    });
});
