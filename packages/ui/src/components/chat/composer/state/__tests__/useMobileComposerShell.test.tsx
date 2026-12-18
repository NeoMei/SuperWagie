import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import type { ComposerEditorHandle } from '../../editor/ComposerEditor';
import { useMobileComposerShell, type MobileComposerShell } from '../useMobileComposerShell';

const DOM_GLOBAL_NAMES = [
    'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement',
    'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT',
] as const;

const createEditorStub = (focusedState: { current: boolean }): ComposerEditorHandle => ({
    focus: () => { focusedState.current = true; },
    blur: () => { focusedState.current = false; },
    isFocused: () => focusedState.current,
    getValue: () => '',
    getSelection: () => ({ start: 0, end: 0 }),
    setSelection: () => {},
    selectAll: () => {},
    insertText: () => {},
    replaceRange: () => {},
    caretCoords: () => null,
    getScrollDOM: () => null,
});

describe('useMobileComposerShell send holds', () => {
    let happyWindow: Window;
    let restoreGlobals: () => void;
    let root: { render: (node: React.ReactNode) => void; unmount: () => void } | undefined;

    beforeEach(() => {
        happyWindow = new Window({ url: 'http://localhost' });
        const previous = DOM_GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
        const values = {
            window: happyWindow,
            document: happyWindow.document,
            navigator: happyWindow.navigator,
            Node: happyWindow.Node,
            Element: happyWindow.Element,
            HTMLElement: happyWindow.HTMLElement,
            Event: happyWindow.Event,
            CustomEvent: happyWindow.CustomEvent,
            MutationObserver: happyWindow.MutationObserver,
            getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
            requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
            cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
            IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const name of DOM_GLOBAL_NAMES) {
            Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
        }
        restoreGlobals = () => {
            for (const [name, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            }
        };
    });

    afterEach(async () => {
        if (root) await act(async () => root?.unmount());
        restoreGlobals();
        void happyWindow.happyDOM.close();
    });

    const mountShell = async () => {
        const { createRoot } = await import('react-dom/client');
        const focusedState = { current: false };
        const editorRef: React.RefObject<ComposerEditorHandle | null> = { current: createEditorStub(focusedState) };
        const formRef: React.RefObject<HTMLFormElement | null> = { current: document.createElement('form') };
        let shell: MobileComposerShell | null = null;
        const expandedInputs: boolean[] = [];

        const Harness = () => {
            shell = useMobileComposerShell({
                isMobile: true,
                editorRef,
                formRef,
                setExpandedInput: (next) => expandedInputs.push(next),
                holders: {
                    controlsPanelOpen: false,
                    attachMenuOpen: false,
                    draftPickerOpen: false,
                    referencePickerOpen: false,
                    isDragging: false,
                },
            });
            return null;
        };

        const host = document.createElement('div');
        document.body.append(host);
        const rootApi = createRoot(host);
        root = rootApi;
        await act(async () => rootApi.render(<Harness />));

        const readShell = (): MobileComposerShell => {
            if (!shell) throw new Error('shell did not mount');
            return shell;
        };
        return { readShell, focusedState, expandedInputs };
    };

    test('defers native keyboard-hide collapse while holdSend is active and collapses after release', async () => {
        const { readShell, focusedState } = await mountShell();
        await act(async () => {
            readShell().expand();
        });
        expect(readShell().expanded).toBe(true);

        // Editor blurs as Send is tapped, while holdSend keeps the composer mounted.
        focusedState.current = false;
        await act(async () => {
            readShell().holdSend(true);
            window.dispatchEvent(new CustomEvent('oc:keyboard-intent', { detail: { open: false } }));
        });
        expect(readShell().expanded).toBe(true);

        // Dictation cleanup cannot release an ordinary send hold.
        await act(async () => {
            readShell().holdDictationSend(false);
        });
        expect(readShell().expanded).toBe(true);

        // Releasing the send hold runs the deferred collapse once the editor is unfocused.
        await act(async () => {
            readShell().holdSend(false);
            await Promise.resolve();
        });
        expect(readShell().expanded).toBe(false);
    });

    test('renewed editor focus cancels a deferred collapse after a send hold releases', async () => {
        const { readShell, focusedState } = await mountShell();
        await act(async () => {
            readShell().expand();
        });

        focusedState.current = false;
        await act(async () => {
            readShell().holdSend(true);
            window.dispatchEvent(new CustomEvent('oc:keyboard-intent', { detail: { open: false } }));
            focusedState.current = true;
            readShell().onEditorFocus();
            readShell().holdSend(false);
            await Promise.resolve();
        });
        expect(readShell().expanded).toBe(true);
    });
});
