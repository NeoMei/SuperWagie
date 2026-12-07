import { expect, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { SyncProvider } from '@/sync/sync-context';
import { ChatColumnSessionContext } from './chatColumnSession';
import { I18nProvider } from '@/lib/i18n';
import type { ChatMessageEntry } from './lib/turns/types';
import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { getStreamPerfSnapshot, resetStreamPerf, setStreamPerfEnabled } from '@/stores/utils/streamDebug';

const metricCount = (metric: string): number =>
    getStreamPerfSnapshot().entries.find((entry) => entry.metric === metric)?.count ?? 0;

plugin({
    name: 'render-perf-worker-url',
    setup(build) {
        build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
            contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`,
            loader: 'js',
        }));
    },
});

const { default: MessageList } = await import('./MessageList');

const makeTurnMessages = (sessionId: string): ChatMessageEntry[] => [
    {
        info: { id: 'u1', sessionID: sessionId, role: 'user', time: { created: 1 } },
        parts: [{ id: 'u1-p', sessionID: sessionId, messageID: 'u1', type: 'text', text: 'First prompt' }],
    },
    {
        info: {
            id: 'a1', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            finish: 'stop', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 2, completed: 3 },
        },
        parts: [{ id: 'a1-p', sessionID: sessionId, messageID: 'a1', type: 'text', text: 'First answer', time: { start: 2, end: 3 } }],
    },
    {
        info: { id: 'u2', sessionID: sessionId, role: 'user', time: { created: 4 } },
        parts: [{ id: 'u2-p', sessionID: sessionId, messageID: 'u2', type: 'text', text: 'Second prompt' }],
    },
    {
        info: {
            id: 'a2', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 5 },
        },
        parts: [{ id: 'a2-p', sessionID: sessionId, messageID: 'a2', type: 'text', text: 'Streaming reply' }],
    },
];

const makeFoldableTurnMessages = (sessionId: string): ChatMessageEntry[] => [
    {
        info: { id: 'u1', sessionID: sessionId, role: 'user', time: { created: 1 } },
        parts: [{ id: 'u1-p', sessionID: sessionId, messageID: 'u1', type: 'text', text: 'Inspect alpha' }],
    },
    {
        info: {
            id: 'a1-step', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            finish: 'tool-calls', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 2, completed: 3 },
        },
        parts: [{
            id: 'a1-tool', sessionID: sessionId, messageID: 'a1-step', type: 'tool', tool: 'read', callID: 'call-1',
            state: { status: 'completed', input: { filePath: '/repo/a.ts' }, output: 'ok', metadata: {}, time: { start: 2, end: 3 } },
        }],
    },
    {
        info: {
            id: 'a1-final', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            finish: 'stop', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 4, completed: 5 },
        },
        parts: [{ id: 'a1-text', sessionID: sessionId, messageID: 'a1-final', type: 'text', text: 'Alpha done', time: { start: 4, end: 5 } }],
    },
    {
        info: { id: 'u2', sessionID: sessionId, role: 'user', time: { created: 6 } },
        parts: [{ id: 'u2-p', sessionID: sessionId, messageID: 'u2', type: 'text', text: 'Inspect beta' }],
    },
    {
        info: {
            id: 'a2-step', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            finish: 'tool-calls', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 7, completed: 8 },
        },
        parts: [{
            id: 'a2-tool', sessionID: sessionId, messageID: 'a2-step', type: 'tool', tool: 'read', callID: 'call-2',
            state: { status: 'completed', input: { filePath: '/repo/b.ts' }, output: 'ok', metadata: {}, time: { start: 7, end: 8 } },
        }],
    },
    {
        info: {
            id: 'a2-final', sessionID: sessionId, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock',
            finish: 'stop', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 9, completed: 10 },
        },
        parts: [{ id: 'a2-text', sessionID: sessionId, messageID: 'a2-final', type: 'text', text: 'Beta done', time: { start: 9, end: 10 } }],
    },
];

const createHarness = (sessionId: string) => {
    const dom = new Window({ url: 'https://app.test' });
    Object.defineProperties(dom.HTMLElement.prototype, {
        clientHeight: { configurable: true, get: () => 800 },
        clientWidth: { configurable: true, get: () => 800 },
    });
    dom.HTMLElement.prototype.getBoundingClientRect = () => new dom.DOMRect(0, 0, 800, 48);
    const values = {
        window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element,
        Node: dom.Node, DOMRect: dom.DOMRect, Event: dom.Event, MouseEvent: dom.MouseEvent, KeyboardEvent: dom.KeyboardEvent,
        getComputedStyle: dom.getComputedStyle.bind(dom), ResizeObserver: dom.ResizeObserver, MutationObserver: dom.MutationObserver,
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
        localStorage: dom.localStorage, sessionStorage: dom.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => new Promise(() => {});
    const sdk = OpenCode.make({ baseUrl: 'https://timeline.test', fetch: () => new Promise<Response>(() => {}) });
    const directory = '/repo';
    const unavailable = (): never => { throw new Error('Render perf test must work without runtime I/O'); };
    const runtime: RuntimeAPIs = {
        runtime: { platform: 'web', isDesktop: false, isVSCode: false },
        get terminal() { return unavailable(); }, get git() { return unavailable(); },
        get files() { return unavailable(); }, get settings() { return unavailable(); },
        get permissions() { return unavailable(); }, get notifications() { return unavailable(); },
        get sourceControl() { return unavailable(); },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    const renderList = (props: {
        entries: ChatMessageEntry[];
        sessionIsWorking?: boolean;
        activeStreamingMessageId?: string | null;
        activeStreamingPhase?: 'streaming' | 'cooldown' | 'completed' | null;
    }) => act(async () => root.render(
        <RuntimeAPIContext.Provider value={runtime}><ThemeSystemProvider><SyncProvider sdk={sdk} directory={directory}><I18nProvider>
            <ChatColumnSessionContext.Provider value={{ sessionId, directory }}>
                <MessageList
                    sessionKey={sessionId}
                    directory={directory}
                    messages={props.entries}
                    isLoadingOlder={false}
                    sessionIsWorking={props.sessionIsWorking ?? false}
                    activeStreamingMessageId={props.activeStreamingMessageId ?? null}
                    activeStreamingPhase={props.activeStreamingPhase ?? null}
                />
            </ChatColumnSessionContext.Provider>
        </I18nProvider></SyncProvider></ThemeSystemProvider></RuntimeAPIContext.Provider>,
    ));

    const cleanup = async () => {
        setStreamPerfEnabled(false);
        await act(async () => { root.unmount(); });
        globalThis.fetch = originalFetch;
        await dom.happyDOM.abort();
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    };

    return { host, renderList, cleanup };
};

test('live streaming phase updates and unrelated store churn do not re-render historical turns', async () => {
    const sessionId = 'render-perf-session';
    const messages = makeTurnMessages(sessionId);
    const previousProviders = useConfigStore.getState().providers;
    const { renderList, cleanup } = createHarness(sessionId);

    setStreamPerfEnabled(true);
    try {
        await renderList({
            entries: messages,
            sessionIsWorking: true,
            activeStreamingMessageId: 'a2',
            activeStreamingPhase: 'streaming',
        });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
        resetStreamPerf();

        // Transitioning activeStreamingPhase on the live tail must wake only the
        // live assistant row — neither historical turns nor the live turn's prompt.
        await renderList({
            entries: messages,
            sessionIsWorking: true,
            activeStreamingMessageId: 'a2',
            activeStreamingPhase: 'cooldown',
        });
        expect(metricCount('ui.message_list_entry.render')).toBe(1);
        expect(metricCount('ui.chat_message.render')).toBe(1);

        // Unrelated global-session store writes must not re-render mounted messages.
        resetStreamPerf();
        await act(async () => {
            useGlobalSessionsStore.setState((state) => ({
                ...state,
                entityById: new Map(state.entityById).set('unrelated-session', {
                    id: 'unrelated-session',
                    projectID: 'other-project',
                    title: 'Background update',
                    directory: '/other',
                    cost: 0,
                    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                    time: { created: 10, updated: 11 },
                }),
            }));
        });
        expect(metricCount('ui.chat_message.render')).toBe(0);

        // Provider catalog refreshes must not re-render user messages (only the 2 assistant rows).
        resetStreamPerf();
        await act(async () => {
            useConfigStore.setState({ providers: [...previousProviders] });
        });
        expect(metricCount('ui.chat_message.render')).toBe(2);

        // A transcript containing only user messages has zero config-store listeners.
        await renderList({ entries: [messages[0], messages[2]] });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
        resetStreamPerf();
        await act(async () => {
            useConfigStore.setState({ providers: [...previousProviders] });
        });
        expect(metricCount('ui.chat_message.render')).toBe(0);
    } finally {
        await cleanup();
        useConfigStore.setState({ providers: previousProviders });
    }
});

test('toggling one turn activity fold does not re-render other turns', async () => {
    const sessionId = 'render-perf-fold-session';
    const messages = makeFoldableTurnMessages(sessionId);
    const previousMode = useUIStore.getState().activityRenderMode;
    useUIStore.setState({ activityRenderMode: 'collapsed' });
    const { host, renderList, cleanup } = createHarness(sessionId);

    setStreamPerfEnabled(true);
    try {
        await renderList({ entries: messages });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

        const firstFoldToggle = host.querySelector<HTMLButtonElement>('[data-live-turn-activity="u1"] button[aria-controls]');
        const secondFoldToggle = host.querySelector<HTMLButtonElement>('[data-live-turn-activity="u2"] button[aria-controls]');
        expect(firstFoldToggle).not.toBeNull();
        expect(secondFoldToggle).not.toBeNull();
        expect(firstFoldToggle?.getAttribute('aria-expanded')).toBe('false');
        expect(secondFoldToggle?.getAttribute('aria-expanded')).toBe('false');

        resetStreamPerf();
        await act(async () => {
            firstFoldToggle?.click();
        });

        expect(firstFoldToggle?.getAttribute('aria-expanded')).toBe('true');
        expect(secondFoldToggle?.getAttribute('aria-expanded')).toBe('false');
        // Turn 1 has 2 non-head rows (turn-fold + turn-message) plus the newly
        // revealed expanded activity row; turn 2 has 2 more non-head rows plus
        // both turns' head rows (7 rows total). Only turn 1's rows should render.
        expect(metricCount('ui.message_list_entry.render')).toBeLessThanOrEqual(3);
    } finally {
        await cleanup();
        useUIStore.setState({ activityRenderMode: previousMode });
    }
});
