import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const DOM_GLOBAL_NAMES = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;

const SCREEN = { width: 412, height: 915 };
const HEADER_BOTTOM = 56;
const TITLE_ROW_BOTTOM = 114;
const DIGEST_BOTTOM = 142;
const BODY_BOTTOM = 678;

class ResizeObserverStub {
    static instances: ResizeObserverStub[] = [];
    private readonly callback: () => void;
    readonly observed: Element[] = [];

    constructor(callback: () => void) {
        this.callback = callback;
        ResizeObserverStub.instances.push(this);
    }

    observe(target: Element): void {
        this.observed.push(target);
    }
    unobserve(): void {}
    disconnect(): void {}

    static resize(target: Element): void {
        for (const observer of ResizeObserverStub.instances) {
            if (observer.observed.includes(target)) observer.callback();
        }
    }
}

describe('useMobileAutocompleteMaxHeight', () => {
    let happyWindow: Window;
    let restoreGlobals: () => void;
    let root: { render: (node: React.ReactNode) => void; unmount: () => void } | undefined;

    beforeEach(() => {
        ResizeObserverStub.instances = [];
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
            ResizeObserver: ResizeObserverStub,
            getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
            requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
            cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
            IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const name of DOM_GLOBAL_NAMES) Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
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

    const mountPanel = async ({ chatViewportVisible = true, digestVisible = true, bodyBottom = BODY_BOTTOM, belowLeadDigest = true }: { chatViewportVisible?: boolean; digestVisible?: boolean; bodyBottom?: number; belowLeadDigest?: boolean } = {}) => {
        const { createRoot } = await import('react-dom/client');
        const { useMobileAutocompleteMaxHeight } = await import('./useMobileAutocompleteMaxHeight');

        const main = document.createElement('main');
        const column = document.createElement('div');
        column.setAttribute('data-composer-bound', '');
        const titleRow = document.createElement('div');
        const leadDigest = document.createElement('div');
        leadDigest.setAttribute('data-lead-digest', '');
        const hiddenViewport = document.createElement('div');
        hiddenViewport.setAttribute('data-scrollbar', 'chat');
        const chatViewport = document.createElement('div');
        chatViewport.setAttribute('data-scrollbar', 'chat');
        const composer = document.createElement('div');
        composer.setAttribute('data-composer-slot', 'floating');
        column.append(titleRow, leadDigest, hiddenViewport, chatViewport, composer);
        main.append(column);
        document.body.append(main);

        const panelRoot = document.createElement('div');
        composer.append(panelRoot);
        const rootApi = createRoot(panelRoot);
        root = rootApi;

        const bodyRef = React.createRef<HTMLDivElement>();
        const Panel = () => {
            const available = useMobileAutocompleteMaxHeight(bodyRef, true, 568, 0, belowLeadDigest ? 'btw' : 'default');
            return <div ref={bodyRef}>{available ?? 'none'}</div>;
        };
        await act(async () => rootApi.render(<Panel />));

        const body = bodyRef.current;
        if (!body) throw new Error('panel body did not mount');

        main.getBoundingClientRect = () => new happyWindow.DOMRect(0, HEADER_BOTTOM, SCREEN.width, SCREEN.height - HEADER_BOTTOM);
        titleRow.getBoundingClientRect = () => new happyWindow.DOMRect(0, HEADER_BOTTOM, SCREEN.width, TITLE_ROW_BOTTOM - HEADER_BOTTOM);
        const setDigestVisible = (visible: boolean) => {
            const digestHeight = visible ? DIGEST_BOTTOM - TITLE_ROW_BOTTOM : 0;
            leadDigest.getBoundingClientRect = () => new happyWindow.DOMRect(0, TITLE_ROW_BOTTOM, SCREEN.width, digestHeight);
            chatViewport.getBoundingClientRect = () => new happyWindow.DOMRect(
                0,
                TITLE_ROW_BOTTOM + digestHeight,
                SCREEN.width,
                chatViewportVisible ? SCREEN.height - TITLE_ROW_BOTTOM - digestHeight : 0,
            );
        };
        setDigestVisible(digestVisible);
        hiddenViewport.getBoundingClientRect = () => new happyWindow.DOMRect(0, 0, 0, 0);
        const setBodyBottom = (bottom: number) => {
            body.getBoundingClientRect = () => new happyWindow.DOMRect(0, bottom - 46, SCREEN.width, 46);
        };
        setBodyBottom(bodyBottom);

        return { main, chatViewport, hiddenViewport, composer, body, setBodyBottom, showDigest: () => setDigestVisible(true) };
    };

    test('keeps the panel below the lead digest row', async () => {
        const { body } = await mountPanel();

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });

        expect(body.textContent).toBe('528');
    });

    test('falls back to the app header when no digest is on screen', async () => {
        const { body } = await mountPanel({ chatViewportVisible: false, digestVisible: false, bodyBottom: 500 });

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });

        expect(body.textContent).toBe('436');
    });

    test('re-measures when the lead digest row appears', async () => {
        const { body, chatViewport, showDigest } = await mountPanel({ digestVisible: false });

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(body.textContent).toBe('none');
        const observed = ResizeObserverStub.instances.flatMap((observer) => observer.observed);
        expect(observed).toContain(chatViewport);

        await act(async () => {
            showDigest();
            ResizeObserverStub.resize(chatViewport);
        });

        expect(body.textContent).toBe('528');
    });

    test('re-measures when a growing draft lifts the floating composer', async () => {
        const { body, composer, setBodyBottom } = await mountPanel();

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(body.textContent).toBe('528');

        await act(async () => {
            setBodyBottom(BODY_BOTTOM - 200);
            ResizeObserverStub.resize(composer);
        });

        expect(body.textContent).toBe('328');
    });

    test('keeps the digest bound when the panel has no room left', async () => {
        const { body } = await mountPanel({ bodyBottom: DIGEST_BOTTOM - 2 });

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(body.textContent).toBe('0');
    });

    test('leaves callers without the digest bound at the app header', async () => {
        const { body } = await mountPanel({ belowLeadDigest: false });

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(body.textContent).toBe('none');
        expect(ResizeObserverStub.instances).toHaveLength(0);
    });

    const mountCappedBtwPanel = async (initialAnchorBottom: number) => {
        const HEADER_HEIGHT = 40;
        const SPACER_HEIGHT = 8;
        const NATURAL_FRAME_HEIGHT = 300;
        let anchorBottom = initialAnchorBottom;
        const { createRoot } = await import('react-dom/client');
        const { useMobileAutocompleteMaxHeight } = await import('./useMobileAutocompleteMaxHeight');

        const main = document.createElement('main');
        const column = document.createElement('div');
        column.setAttribute('data-composer-bound', '');
        column.className = 'chat-input-column';
        const panelAnchor = document.createElement('div');
        panelAnchor.className = 'chat-input-column';
        panelAnchor.setAttribute('data-floating-panel-root', 'true');
        column.append(panelAnchor);
        main.append(column);
        document.body.append(main);

        main.getBoundingClientRect = () => new happyWindow.DOMRect(0, HEADER_BOTTOM, SCREEN.width, SCREEN.height - HEADER_BOTTOM);
        column.getBoundingClientRect = () => new happyWindow.DOMRect(0, 0, SCREEN.width, 900);
        panelAnchor.getBoundingClientRect = () => new happyWindow.DOMRect(0, anchorBottom, SCREEN.width, 0);

        const rootApi = createRoot(panelAnchor);
        root = rootApi;

        const bodyRef = React.createRef<HTMLDivElement>();
        const measureBody = (body: HTMLDivElement | null) => {
            bodyRef.current = body;
            if (!body) return;
            const frame = body.parentElement;
            if (!frame) throw new Error('panel frame did not mount');
            body.getBoundingClientRect = () => {
                const cap = frame.style.maxHeight ? Number.parseFloat(frame.style.maxHeight) : NATURAL_FRAME_HEIGHT;
                const top = anchorBottom - cap + HEADER_HEIGHT;
                const height = Math.max(0, cap - HEADER_HEIGHT - SPACER_HEIGHT);
                return new happyWindow.DOMRect(0, top, SCREEN.width, height);
            };
        };
        const Panel = () => {
            const available = useMobileAutocompleteMaxHeight(bodyRef, true, 568, 0, 'btw');
            return (
                <div style={{ maxHeight: available }}>
                    <div ref={measureBody}>{available ?? 'none'}</div>
                </div>
            );
        };
        await act(async () => rootApi.render(<Panel />));

        const body = bodyRef.current;
        if (!body) throw new Error('panel body did not mount');
        const moveAnchor = (bottom: number) => act(async () => {
            anchorBottom = bottom;
            window.dispatchEvent(new Event('resize'));
        });
        return { body, moveAnchor };
    };

    test('collapses the transcript to zero and restores it as space returns', async () => {
        const { body, moveAnchor } = await mountCappedBtwPanel(250);
        expect(body.textContent).toBe('178');

        await moveAnchor(70);
        expect(body.textContent).toBe('0');

        await moveAnchor(250);
        expect(body.textContent).toBe('178');
    });

    test('settles when the body crosses the zero-height boundary', async () => {
        const { body } = await mountCappedBtwPanel(120);
        expect(body.textContent).toBe('48');
    });
});
