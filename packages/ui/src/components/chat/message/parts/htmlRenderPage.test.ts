import { beforeEach, describe, expect, test } from 'bun:test';
import { Window, type Element as HappyElement, type Event as HappyEvent, type Node as HappyNode, type Range as HappyRange } from 'happy-dom';

import { locateChatQuote } from '@/lib/chatQuoteAnchor';

import {
    buildHtmlRenderDocument,
    htmlRenderClearSelectionMessage,
    htmlRenderMarksMessage,
    htmlRenderPointerMessage,
    htmlRenderRevealMessage,
    htmlRenderSubmitReply,
    readHtmlRenderFrameMessage,
    type HtmlRenderAnswerState,
    type HtmlRenderTheme,
} from './htmlRender';

/**
 * Runs the bootstrap a page really gets, in a DOM whose parent is a stub, to
 * check what no string match can: that the page measures anchors the way the
 * chat does, finds them again, and answers the host's messages.
 */

const theme: HtmlRenderTheme = { appearance: 'light', variables: { '--background': '#fff' } };

type FrameReport = ReturnType<typeof readHtmlRenderFrameMessage>;

const BODY = '<p>Use <strong>bold</strong> text here.</p><p>fix it now</p><p>then fix it later</p>';

const settle = () => new Promise((resolve) => setTimeout(resolve, 260));

const mountPage = (answerState?: HtmlRenderAnswerState, body = BODY) => {
    const win = new Window({ url: 'http://localhost' });
    // What the page posted, as the host reads it, and as JSON.
    const reports: FrameReport[] = [];
    const sent: string[] = [];
    const parent = new Window({ url: 'http://localhost' });
    parent.postMessage = (data: MessageEvent['data']) => {
        sent.push(JSON.stringify(data));
        reports.push(readHtmlRenderFrameMessage({ data }));
    };
    Object.defineProperty(win, 'parent', { value: parent, configurable: true });
    // happy-dom has no CSS Custom Highlight API; a recording stand-in.
    const highlights = new Map<string, HappyRange[]>();
    class FakeHighlight extends Set<HappyRange> {
        // The real one takes its ranges as arguments.
        constructor(...ranges: HappyRange[]) { super(ranges); }
    }
    const customHighlights = {
        set: (name: string, highlight: Set<HappyRange>) => { highlights.set(name, [...highlight]); },
        delete: (name: string) => { highlights.delete(name); },
    };
    const css = { highlights: customHighlights };
    Object.defineProperty(win, 'Highlight', { value: FakeHighlight, configurable: true });
    Object.defineProperty(win, 'CSS', { value: css, configurable: true });
    const source = buildHtmlRenderDocument(`<!doctype html><html><head></head><body>${BODY}</body></html>`, theme, { answerState });
    // The bootstrap and the answer script, in the order the page runs them.
    const script = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join(';');
    if (!script) throw new Error('no bootstrap');
    const answerJson = /<script type="application\/json" id="oc-html-render-answer">[\s\S]*?<\/script>/.exec(source)?.[0] ?? '';
    win.document.body.innerHTML = body;
    win.document.head.innerHTML = `<style id="oc-html-render-theme"></style>${answerJson}`;
    // happy-dom does not run a script the test appends, so the scripts run
    // with the page's globals passed in by name.
    const globals = {
        window: win,
        document: win.document,
        navigator: win.navigator,
        CSS: css,
        Highlight: FakeHighlight,
        MutationObserver: win.MutationObserver,
        ResizeObserver: win.ResizeObserver,
        getComputedStyle: win.getComputedStyle.bind(win),
        requestAnimationFrame: win.requestAnimationFrame.bind(win),
        setTimeout: win.setTimeout.bind(win),
        clearTimeout: win.clearTimeout.bind(win),
        URL: win.URL,
    };
    const run = (code: string) => new Function(...Object.keys(globals), code)(...Object.values(globals));
    run(script);
    const send = (data: MessageEvent['data']) => {
        win.dispatchEvent(new win.MessageEvent('message', { data, source: parent }));
    };
    const select = (text: string, occurrence = 0) => {
        const body = win.document.body;
        const stream = body.textContent ?? '';
        let start = -1;
        for (let seen = 0; seen <= occurrence; seen += 1) start = stream.indexOf(text, start + 1);
        const walker = win.document.createTreeWalker(body, 4);
        const range = win.document.createRange();
        let offset = 0;
        let node: HappyNode | null;
        let started = false;
        while ((node = walker.nextNode())) {
            const length = node.textContent?.length ?? 0;
            if (!started && start < offset + length) { range.setStart(node, start - offset); started = true; }
            if (started && start + text.length <= offset + length) { range.setEnd(node, start + text.length - offset); break; }
            offset += length;
        }
        const selection = win.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        win.document.dispatchEvent(new win.Event('selectionchange'));
        return { stream, start };
    };
    return { win, reports, sent, highlights, send, select, run };
};

describe('the page bootstrap', () => {
    let page: ReturnType<typeof mountPage>;
    beforeEach(() => {
        page = mountPage();
    });

    test('reports a selection with the anchor the chat would measure', async () => {
        const text = 'bold text here.fix';
        const { stream, start } = page.select(text);
        await settle();

        const report = page.reports.filter((message) => message?.kind === 'selection').at(-1);
        // The chat's own capture (lib/chatQuoteAnchor.ts): 32 characters of
        // context either side and the start offset, in the same text stream.
        expect(report).toEqual({
            kind: 'selection',
            text,
            rect: { top: 0, left: 0, width: 0, height: 0 },
            anchor: { text, prefix: stream.slice(Math.max(0, start - 32), start), suffix: stream.slice(start + text.length, start + text.length + 32), start },
        });
        expect(report?.kind === 'selection' && report.anchor ? locateChatQuote(stream, report.anchor) : null).toBe(start);
    });

    test('paints the marks the host posts, finding repeated text by its surroundings', () => {
        const stream = page.win.document.body.textContent ?? '';
        const start = stream.indexOf('then fix it') + 'then '.length;
        const marks = [
            { id: 'a', anchor: { text: 'fix it', prefix: stream.slice(Math.max(0, start - 32), start), suffix: stream.slice(start + 6, start + 38), start }, focused: false },
            { id: 'b', anchor: { text: 'not on the page', prefix: '', suffix: '', start: 0 }, focused: true },
        ];

        page.send(htmlRenderMarksMessage(marks));

        const painted = page.highlights.get('oc-chat-quote') ?? [];
        expect(painted).toHaveLength(1);
        expect(painted[0]?.toString()).toBe('fix it');
        // It is the second occurrence, the one in "then fix it later".
        const before = page.win.document.createRange();
        before.setStart(page.win.document.body, 0);
        if (painted[0]) before.setEnd(painted[0].startContainer, painted[0].startOffset);
        expect(before.toString().length).toBe(start);
        // The unresolvable mark paints nothing, and nothing is drawn stronger.
        expect(page.highlights.get('oc-chat-quote-focus')).toBeUndefined();

        page.send(htmlRenderMarksMessage([]));
        expect(page.highlights.get('oc-chat-quote')).toBeUndefined();
    });

    test('flashes a quote the host asks to reveal', () => {
        const stream = page.win.document.body.textContent ?? '';
        const start = stream.indexOf('bold');
        page.send(htmlRenderRevealMessage({ text: 'bold text', prefix: stream.slice(0, start), suffix: stream.slice(start + 9, start + 41), start }));

        expect(page.highlights.get('oc-chat-quote-flash')?.[0]?.toString()).toBe('bold text');
    });

    test('drops its selection when the host clears it, without reporting that back', async () => {
        page.select('fix it now');
        await settle();
        const before = page.reports.length;

        page.send(htmlRenderClearSelectionMessage());
        page.win.document.dispatchEvent(new page.win.Event('selectionchange'));
        await settle();

        expect(page.win.getSelection().rangeCount).toBe(0);
        expect(page.reports.slice(before).filter((message) => message?.kind === 'selection')).toEqual([]);
    });

    test('passes Escape on only while a reported selection stands and the page left the key alone', async () => {
        const press = () => {
            const event = new page.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            // A key the user pressed; the bootstrap ignores synthetic ones.
            Object.defineProperty(event, 'isTrusted', { value: true });
            page.win.document.body.dispatchEvent(event);
        };
        const escapes = () => page.reports.filter((message) => message?.kind === 'selection-escape').length;

        // No selection: Escape is the page's own.
        press();
        expect(escapes()).toBe(0);

        page.select('fix it now');
        await settle();
        press();
        expect(escapes()).toBe(1);

        // The page's own script took the key.
        const takeIt = (event: HappyEvent) => event.preventDefault();
        page.win.document.addEventListener('keydown', takeIt);
        press();
        expect(escapes()).toBe(1);
        page.win.document.removeEventListener('keydown', takeIt);

        // Once the host clears the selection, Escape is the page's own again.
        page.send(htmlRenderClearSelectionMessage());
        press();
        expect(escapes()).toBe(1);
    });

    test('reports a wheel up and a vertical swipe the page left alone, for the chat around it', () => {
        const { win } = page;
        const user = <T extends HappyEvent>(event: T): T => {
            // A gesture the user made; the bootstrap ignores synthetic ones.
            Object.defineProperty(event, 'isTrusted', { value: true });
            return event;
        };
        const wheel = (target: HappyNode, deltaY: number) => target.dispatchEvent(user(new win.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })));
        const touch = (type: string, x: number, y: number) => {
            const event = user(new win.Event(type, { bubbles: true, cancelable: true }));
            Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: y }] });
            win.document.body.dispatchEvent(event);
        };
        const scrolls = () => page.reports.flatMap((report) => (report?.kind === 'scroll' ? [report.direction] : []));

        wheel(win.document.body, -40);
        wheel(win.document.body, 40);
        expect(scrolls()).toEqual(['up']);

        // A box in the page with room above takes the wheel itself.
        win.document.body.insertAdjacentHTML('beforeend', '<div id="box" style="overflow-y:auto"><p id="inner">rows</p></div>');
        const box = win.document.getElementById('box');
        const inner = win.document.getElementById('inner');
        if (!box || !inner) throw new Error('no box');
        Object.defineProperty(box, 'scrollTop', { value: 30, configurable: true });
        wheel(inner, -40);
        expect(scrolls()).toEqual(['up']);

        // The page's own script took the wheel.
        const takeIt = (event: HappyEvent) => event.preventDefault();
        win.document.addEventListener('wheel', takeIt);
        wheel(win.document.body, -40);
        win.document.removeEventListener('wheel', takeIt);
        expect(scrolls()).toEqual(['up']);

        // A finger dragging down moves toward older content, up toward newer;
        // a sideways swipe is no scroll.
        touch('touchstart', 100, 100);
        touch('touchmove', 101, 130);
        touch('touchmove', 102, 90);
        touch('touchmove', 140, 92);
        expect(scrolls()).toEqual(['up', 'up', 'down']);
    });

    test('ignores host messages that do not come from its parent', () => {
        const stream = page.win.document.body.textContent ?? '';
        const start = stream.indexOf('bold');
        page.win.dispatchEvent(new page.win.MessageEvent('message', {
            data: htmlRenderRevealMessage({ text: 'bold', prefix: stream.slice(0, start), suffix: stream.slice(start + 4, start + 36), start }),
            source: new Window(),
        }));

        expect(page.highlights.size).toBe(0);
    });
});

describe('the page height', () => {
    test('settles on one height with a tooltip parked below the page\'s last block', () => {
        // The page from #4940: its tooltip, hidden and positioned absolutely
        // with no offsets, sits at the end of the page and reaches past the
        // root's box. happy-dom has no layout, so the boxes are given: the
        // root is 492 px tall, the tooltip ends at 509 px, and like a real
        // root the scroll height never drops below the frame's own height.
        // The tooltip is the body's child: happy-dom computes no `overflow`,
        // so a wrapper around it would count as a box that clips.
        const page = mountPage(undefined, '<p>Chart and table</p><div id="tip" style="position:absolute"></div>');
        const { win } = page;
        const root = win.document.documentElement;
        let frameHeight = 48;
        const box = (top: number, height: number) => new win.DOMRect(0, top, 600, height);
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(frameHeight, 509), configurable: true });
        root.getBoundingClientRect = () => box(0, 492);
        const tip = win.document.getElementById('tip');
        if (!tip) throw new Error('no tooltip');
        tip.getBoundingClientRect = () => box(491, 18);

        // The host gives the frame each height the page reports, and the
        // page measures again when its frame resizes.
        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }

        expect(sizes()).toEqual([509]);
    });

    test('settles on one height with a block taller than the box it sits in', () => {
        // A sketch from a real session: a 16:9 picture 237 px tall inside a
        // 200 px box ran 4 px past the root's 300 px box. The body's own
        // scroll height reaches the picture's end whatever the frame's height.
        const page = mountPage(undefined, '<div style="height:200px"><div style="height:237px"></div></div>');
        const { win } = page;
        const root = win.document.documentElement;
        const body = win.document.body;
        let frameHeight = 48;
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(frameHeight, 304), configurable: true });
        Object.defineProperty(body, 'scrollHeight', { get: () => 304, configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, 300);
        body.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, 300);

        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }

        expect(sizes()).toEqual([304]);
    });

    test('counts the body\'s scroll height at the page\'s own zoom', () => {
        // `body{zoom:.5}` around a 400 px block: the body is drawn 200 px
        // tall, while its layout and scroll heights stay at 400.
        const page = mountPage(undefined, '<div style="height:400px"></div>');
        const { win } = page;
        const root = win.document.documentElement;
        const body = win.document.body;
        let frameHeight = 48;
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(frameHeight, 200), configurable: true });
        Object.defineProperty(body, 'scrollHeight', { get: () => 400, configurable: true });
        Object.defineProperty(body, 'offsetHeight', { get: () => 400, configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, 200);
        body.getBoundingClientRect = () => new win.DOMRect(0, 0, 300, 200);

        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }

        expect(sizes()).toEqual([200]);
    });

    test('adds the horizontal scrollbar\'s height under a page wider than its frame', () => {
        // A 300 px page wider than its frame: the bar takes 10 px off the
        // root's client height whatever the frame's height.
        const page = mountPage(undefined, '<div style="width:1100px;height:300px"></div>');
        const { win } = page;
        const root = win.document.documentElement;
        let frameHeight = 48;
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight - 10, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(frameHeight - 10, 300), configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, 300);

        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }

        expect(sizes()).toEqual([310]);
        expect(root.style.overflowY).toBe('hidden');
    });

    test('settles on one height with a wide page sized to its frame', () => {
        // `body{min-height:100vh}` around 80 px of content wider than the
        // frame: the body is as tall as the frame, scrollbar room included,
        // so each bar height added under it grew the page by as much.
        const page = mountPage(undefined, '<div style="width:1100px;height:80px"></div>');
        const { win } = page;
        const root = win.document.documentElement;
        let frameHeight = 48;
        const pageHeight = () => Math.max(frameHeight, 80);
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight - 10, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => pageHeight(), configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, pageHeight());

        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }

        expect(sizes()).toEqual([90]);
    });

    test('sizes again when the scrollbar appears without the root resizing', async () => {
        const page = mountPage(undefined, '<div id="row" style="height:300px"></div>');
        const { win } = page;
        const root = win.document.documentElement;
        let bar = 0;
        Object.defineProperty(win, 'innerHeight', { get: () => 300, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => 300 - bar, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => 300, configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, 300);
        win.dispatchEvent(new win.Event('resize'));

        // The page's script makes a row wider than the frame.
        bar = 10;
        win.document.getElementById('row')?.setAttribute('style', 'width:1100px;height:300px');
        await settle();

        const sizes = page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        expect(sizes).toEqual([300, 310]);
    });

    // A box as tall as the frame (`height:100vh;overflow:auto`) holding 349 px
    // of content, or one of a fixed 200 px height around the same content.
    const mountScroller = (fixedHeight?: number) => {
        const page = mountPage(undefined, '<div id="screen" style="overflow-y:auto"><div style="height:349px"></div></div>');
        const { win } = page;
        const root = win.document.documentElement;
        const screen = win.document.getElementById('screen');
        if (!screen) throw new Error('no scroller');
        let frameHeight = 48;
        const boxHeight = () => fixedHeight ?? frameHeight;
        Object.defineProperty(win, 'innerHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'clientHeight', { get: () => frameHeight, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(frameHeight, boxHeight()), configurable: true });
        root.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, boxHeight());
        Object.defineProperty(screen, 'clientHeight', { get: () => boxHeight(), configurable: true });
        Object.defineProperty(screen, 'scrollHeight', { get: () => Math.max(boxHeight(), 349), configurable: true });
        screen.getBoundingClientRect = () => new win.DOMRect(0, 0, 600, boxHeight());

        const sizes = () => page.reports.flatMap((report) => (report?.kind === 'size' ? [report.height] : []));
        win.dispatchEvent(new win.Event('resize'));
        for (let round = 0; round < 6; round += 1) {
            frameHeight = sizes().at(-1) ?? frameHeight;
            win.dispatchEvent(new win.Event('resize'));
        }
        return { sizes: sizes(), root };
    };

    test('grows to the content of a box that scrolls the whole frame', () => {
        const { sizes, root } = mountScroller();
        expect(sizes).toEqual([349]);
        expect(root.style.overflowY).toBe('hidden');
    });

    test('keeps a fixed-height scroll box at its own height', () => {
        const { sizes } = mountScroller(200);
        // The box spans the frame once the frame fits it; grown past that
        // once, it does not follow, and the frame goes back for good.
        expect(sizes).toEqual([200, 349, 200]);
    });
});

describe('the page scrollbar', () => {
    test('is marked shown while the host says the pointer is over the frame', () => {
        const page = mountPage();
        const root = page.win.document.documentElement;

        page.send(htmlRenderPointerMessage(true));
        expect(root.hasAttribute('data-oc-pointer')).toBe(true);
        page.send(htmlRenderPointerMessage(false));
        expect(root.hasAttribute('data-oc-pointer')).toBe(false);
    });
});

describe('clicking images inside a rendered page', () => {
    const markLoaded = (img: HappyElement | null, loaded: boolean) => {
        if (!img) return;
        Object.defineProperty(img, 'complete', { value: loaded, configurable: true });
        Object.defineProperty(img, 'naturalWidth', { value: loaded ? 800 : 0, configurable: true });
    };

    test('opens the clicked raster data image with the page gallery, skipping interactive, remote, hidden, and unloaded images', () => {
        const body = [
            '<img id="a" src="data:image/png;base64,AA==" alt="First shot" />',
            '<a href="https://example.test"><img id="linked" src="data:image/png;base64,AA==" alt="Link" /></a>',
            '<button type="button"><img id="btn" src="data:image/png;base64,AA==" alt="Btn" /></button>',
            '<div class="oc-option"><img id="opt" src="data:image/png;base64,AA==" alt="Opt" /></div>',
            '<div role="option"><img id="aria-opt" src="data:image/png;base64,AA==" alt="Picker" /></div>',
            '<div role="radio"><img id="aria-radio" src="data:image/png;base64,AA==" alt="Radio" /></div>',
            '<div role="tab"><img id="aria-tab" src="data:image/png;base64,AA==" alt="Tab" /></div>',
            '<div tabindex="0"><img id="focus-card" src="data:image/png;base64,AA==" alt="Card" /></div>',
            '<img id="remote" src="https://example.test/remote.png" alt="Remote" />',
            '<img id="hidden" aria-hidden="true" src="data:image/png;base64,AA==" alt="Hidden" />',
            '<img id="broken" src="data:image/png;base64,AA==" alt="Broken" />',
            '<img id="b" src="data:image/webp;base64,UklGRg==" title="Second shot" />',
        ].join('');
        const page = mountPage(undefined, body);
        const { win } = page;
        for (const id of ['a', 'linked', 'btn', 'opt', 'aria-opt', 'aria-radio', 'aria-tab', 'focus-card', 'remote', 'hidden', 'b']) {
            markLoaded(win.document.getElementById(id), true);
        }
        markLoaded(win.document.getElementById('broken'), false);

        const openImageReports = () => page.reports.filter((report) => report?.kind === 'open-image');

        for (const id of ['linked', 'btn', 'opt', 'aria-opt', 'aria-radio', 'aria-tab', 'focus-card', 'remote', 'hidden', 'broken']) {
            win.document.getElementById(id)?.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        }
        expect(openImageReports()).toEqual([]);

        win.document.getElementById('b')?.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        expect(openImageReports()).toEqual([{
            kind: 'open-image',
            images: [
                { src: 'data:image/png;base64,AA==', title: 'First shot' },
                { src: 'data:image/webp;base64,UklGRg==', title: 'Second shot' },
            ],
            index: 1,
        }]);
    });

    test('respects defaultPrevented from page click handlers on img, document, and window, and stopPropagation', () => {
        const page = mountPage(undefined, '<img id="pic" src="data:image/png;base64,AA==" alt="Custom" />');
        const { win } = page;
        const pic = win.document.getElementById('pic');
        markLoaded(pic, true);
        expect(win.document.documentElement.hasAttribute('data-oc-image-preview')).toBe(true);

        const openReports = () => page.reports.filter((report) => report?.kind === 'open-image');
        const clickPic = () => pic?.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));

        const prevent = (event: HappyEvent) => event.preventDefault();
        const stop = (event: HappyEvent) => event.stopPropagation();

        pic?.addEventListener('click', prevent);
        clickPic();
        pic?.removeEventListener('click', prevent);
        expect(openReports()).toEqual([]);

        win.document.addEventListener('click', prevent);
        clickPic();
        win.document.removeEventListener('click', prevent);
        expect(openReports()).toEqual([]);

        win.addEventListener('click', prevent);
        clickPic();
        win.removeEventListener('click', prevent);
        expect(openReports()).toEqual([]);

        pic?.addEventListener('click', stop);
        clickPic();
        pic?.removeEventListener('click', stop);
        expect(openReports()).toEqual([]);

        clickPic();
        expect(openReports()).toHaveLength(1);
    });

    test('does not open a clicked image removed by the page click handler', () => {
        const page = mountPage(undefined, '<img id="pic" src="data:image/png;base64,AA==" />');
        const { win } = page;
        const pic = win.document.getElementById('pic');
        if (!pic) throw new Error('Expected image');
        markLoaded(pic, true);
        pic.addEventListener('click', () => pic.remove());

        pic.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));

        expect(page.reports.filter((report) => report?.kind === 'open-image')).toEqual([]);
    });

    test('registers a direct click listener on initial and dynamically loaded images for Mobile WebKit taps', () => {
        const page = mountPage(undefined, '<img id="init" src="data:image/png;base64,AA==" alt="Initial" />');
        const { win } = page;
        const registered: string[] = [];
        const proto = win.HTMLImageElement.prototype;
        const originalAdd = proto.addEventListener;
        const addSpy: typeof originalAdd = function addSpy(this: typeof proto, type, listener, options) {
            if (type === 'click') registered.push(this.id);
            return originalAdd.call(this, type, listener, options);
        };
        proto.addEventListener = addSpy;
        try {
            win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
            const dynamicImg = win.document.createElement('img');
            dynamicImg.id = 'dyn';
            dynamicImg.setAttribute('src', 'data:image/png;base64,AA==');
            win.document.body.append(dynamicImg);
            dynamicImg.dispatchEvent(new win.Event('load'));
            expect(registered).toContain('init');
            expect(registered).toContain('dyn');
        } finally {
            proto.addEventListener = originalAdd;
        }
    });
});

describe('a page that waits for an answer', () => {
    test('still submits beside the selection bootstrap, and settles on the host\'s reply', async () => {
        const page = mountPage({ waiting: true, answer: null });

        // The page's own script, as an option's click handler would run it.
        page.run('window.openchamber.submit({layout:"b"},"Layout B").then(function(){window.parent.postMessage({type:"test:sent",answer:window.openchamber.answer},"*");});');
        expect(page.reports.at(-1)).toEqual({ kind: 'submit', id: 1, submission: { summary: 'Layout B', data: { layout: 'b' } } });

        page.send(htmlRenderSubmitReply(1));
        await settle();
        expect(page.sent).toContain(JSON.stringify({ type: 'test:sent', answer: { layout: 'b' } }));
    });
});
