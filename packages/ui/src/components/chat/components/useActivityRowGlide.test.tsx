import React, { act } from 'react';
import { expect, test } from 'bun:test';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { useActivityRowGlide } from './useActivityRowGlide';

const withDom = async (
    reducedMotion: boolean,
    run: (ctx: {
        container: HTMLDivElement;
        render: (node: React.ReactNode) => Promise<void>;
    }) => Promise<void>,
) => {
    const win = new Window({
        url: 'http://localhost',
        settings: { device: { prefersReducedMotion: reducedMotion ? 'reduce' : 'no-preference' } },
    });
    const globals = {
        window: win,
        document: win.document,
        HTMLElement: win.HTMLElement,
        Element: win.Element,
        Node: win.Node,
        getComputedStyle: win.getComputedStyle.bind(win),
        DOMMatrixReadOnly: win.DOMMatrixReadOnly,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await run({
            container,
            render: (node) => act(async () => { root.render(node); }),
        });
    } finally {
        await act(async () => { root.unmount(); });
        await win.happyDOM.abort();
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
};

const requireElement = (element: Element | null, label: string): HTMLElement => {
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Expected HTMLElement for ${label}`);
    }
    return element;
};

test('useActivityRowGlide skips layout measurement when inactive or reduced motion is preferred', async () => {
    let rectCalls = 0;

    const Harness = ({ active, hiddenRows }: { active: boolean; hiddenRows: number }) => {
        const ref = React.useRef<HTMLDivElement>(null);
        useActivityRowGlide(ref, hiddenRows, active);
        return (
            <div ref={ref}>
                <div data-anchor="true">row</div>
            </div>
        );
    };

    await withDom(false, async ({ container, render }) => {
        await render(<Harness active={false} hiddenRows={0} />);
        const rows = requireElement(container.firstElementChild, 'rows');
        const anchor = requireElement(rows.firstElementChild, 'anchor');
        rows.getBoundingClientRect = () => { rectCalls += 1; return new window.DOMRect(0, 0, 100, 32); };
        anchor.getBoundingClientRect = () => { rectCalls += 1; return new window.DOMRect(0, 0, 100, 32); };
        await render(<Harness active={false} hiddenRows={1} />);
        await render(<Harness active={false} hiddenRows={2} />);
        expect(rectCalls).toBe(0);
    });

    await withDom(true, async ({ container, render }) => {
        await render(<Harness active hiddenRows={0} />);
        const rows = requireElement(container.firstElementChild, 'rows');
        const anchor = requireElement(rows.firstElementChild, 'anchor');
        rows.getBoundingClientRect = () => { rectCalls += 1; return new window.DOMRect(0, 0, 100, 32); };
        anchor.getBoundingClientRect = () => { rectCalls += 1; return new window.DOMRect(0, 0, 100, 32); };
        await render(<Harness active hiddenRows={1} />);
        expect(rectCalls).toBe(0);
    });
});

test('useActivityRowGlide animates when active and hiddenRows increases', async () => {
    await withDom(false, async ({ container, render }) => {
        let anchorTop = 64;
        const animations: unknown[] = [];

        const Harness = ({ active, hiddenRows }: { active: boolean; hiddenRows: number }) => {
            const ref = React.useRef<HTMLDivElement>(null);
            useActivityRowGlide(ref, hiddenRows, active);
            return (
                <div ref={ref}>
                    <div data-anchor="true">row</div>
                </div>
            );
        };

        await render(<Harness active={false} hiddenRows={0} />);
        const rows = requireElement(container.firstElementChild, 'rows');
        const anchor = requireElement(rows.firstElementChild, 'anchor');
        rows.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 100);
        anchor.getBoundingClientRect = () => new window.DOMRect(0, anchorTop, 100, 32);
        rows.getAnimations = () => [];
        Object.defineProperty(rows, 'animate', {
            configurable: true,
            value: (keyframes: Keyframe[]) => {
                animations.push(keyframes);
                return {};
            },
        });

        await render(<Harness active hiddenRows={0} />);
        anchorTop = 32;
        await render(<Harness active hiddenRows={1} />);

        expect(animations).toHaveLength(1);
        expect(animations[0]).toEqual([
            { transform: 'translateY(32px)' },
            { transform: 'translateY(0)' },
        ]);
    });
});
