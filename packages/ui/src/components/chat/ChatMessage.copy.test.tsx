import React, { act } from 'react';
import { expect, spyOn, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { I18nProvider } from '@/lib/i18n';
import { SyncProvider } from '@/sync/sync-context';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { Message, Part } from '@/lib/opencode/model';

plugin({
    name: 'chat-message-copy-worker-url',
    setup(build) {
        build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
            contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`,
            loader: 'js',
        }));
    },
});

const { default: ChatMessage } = await import('./ChatMessage');

const respond = async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input), 'http://copy.test').pathname;
    if (path.endsWith('/event') || path.endsWith('/events')) {
        return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/api/fs/home') return Response.json({ home: '/synthetic', chatsRoot: '/synthetic/chats' });
    if (path === '/api/location') return Response.json({ directory: '/synthetic', project: { id: 'synthetic', directory: '/synthetic', canonical: '/synthetic' } });
    if (path === '/api/project' || path === '/api/config') return Response.json([]);
    if (path === '/api/session/active') return Response.json({ data: {} });
    if (path === '/api/session-warming') return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
    return Response.json({ data: [] });
};

const sdk = OpenCode.make({ baseUrl: 'http://copy.test', fetch: respond });
const unavailable = (): never => { throw new Error('ChatMessage copy test must not invoke native runtime capabilities'); };
const runtime: RuntimeAPIs = {
    runtime: { platform: 'web', isDesktop: false, isVSCode: false },
    get terminal() { return unavailable(); },
    get git() { return unavailable(); },
    get files() { return unavailable(); },
    get settings() { return unavailable(); },
    get permissions() { return unavailable(); },
    get notifications() { return unavailable(); },
    get sourceControl() { return unavailable(); },
};

const defaultTheme = getDefaultTheme(false);
const themeContext: ThemeContextValue = {
    currentTheme: defaultTheme,
    availableThemes: [defaultTheme],
    customThemeIds: [],
    setTheme: () => {},
    customThemesLoading: false,
    reloadCustomThemes: async () => {},
    importTheme: async () => defaultTheme,
    deleteImportedTheme: async () => {},
    isSystemPreference: false,
    setSystemPreference: () => {},
    themeMode: 'light',
    setThemeMode: () => {},
    lightThemeId: defaultTheme.metadata.id,
    darkThemeId: defaultTheme.metadata.id,
    setLightThemePreference: () => {},
    setDarkThemePreference: () => {},
};

const abortedMessage = (parts: Part[]) => ({
    info: {
        id: 'msg_assistant',
        sessionID: 'ses_copy',
        role: 'assistant',
        modelID: 'claude-sonnet',
        providerID: 'anthropic',
        agent: 'build',
        time: { created: 1000, completed: 2000 },
        finish: 'error',
        error: { type: 'MessageAbortedError', message: 'aborted' },
    } satisfies Message,
    parts,
});

async function withDom(check: (host: HTMLElement) => Promise<void>) {
    const dom = new Window({ url: 'http://copy.test' });
    dom.document.write('<!doctype html><html><head></head><body></body></html>');
    class EventSocket extends EventTarget {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        send() {}
        close() { this.readyState = 3; }
    }
    const clipboard = {
        writeText: async (_text: string) => undefined,
    };
    Object.defineProperty(dom.navigator, 'clipboard', { value: clipboard, configurable: true });
    const values = {
        WebSocket: EventSocket,
        window: dom,
        document: dom.document,
        navigator: dom.navigator,
        Node: dom.Node,
        Element: dom.Element,
        HTMLElement: dom.HTMLElement,
        Event: dom.Event,
        CustomEvent: dom.CustomEvent,
        MouseEvent: dom.MouseEvent,
        MutationObserver: dom.MutationObserver,
        ResizeObserver: class {
            observe() {}
            disconnect() {}
        },
        localStorage: dom.localStorage,
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
        cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
        getComputedStyle: dom.getComputedStyle.bind(dom),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(values)) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(respond);
    const host = document.createElement('div');
    document.body.append(host);
    try {
        await check(host);
    } finally {
        fetchSpy.mockRestore();
        host.remove();
        dom.close();
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test('copy prefers answer text over a stop or error notice and falls back when empty', async () => {
    await withDom(async (host) => {
        const copied: string[] = [];
        const writeSpy = spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text: string) => {
            copied.push(text);
        });
        const root = createRoot(host);
        const turnGroupingContext = {
            turnId: 'turn-1',
            isFirstAssistantInTurn: true,
            isLastAssistantInTurn: true,
            isLatestTurn: true,
            isWorking: false,
            hasTools: false,
            hasReasoning: false,
            earlierAssistantText: ['Earlier step.'],
        };
        try {
            const withPartialAnswer = abortedMessage([
                { type: 'text', id: 'p-1', sessionID: 'ses_copy', messageID: 'msg_assistant', text: 'Partial answer.' },
            ]);
            await act(async () => {
                root.render(
                    <RuntimeAPIContext.Provider value={runtime}>
                        <ThemeSystemContext.Provider value={themeContext}>
                            <I18nProvider>
                                <SyncProvider sdk={sdk} directory="">
                                    <ChatMessage
                                        message={withPartialAnswer}
                                        turnGroupingContext={turnGroupingContext}
                                    />
                                </SyncProvider>
                            </I18nProvider>
                        </ThemeSystemContext.Provider>
                    </RuntimeAPIContext.Provider>
                );
            });

            const copyButton = host.querySelector<HTMLButtonElement>('button[aria-label="Copy message text"], button[aria-label="复制消息文本"]');
            expect(copyButton).not.toBeNull();
            await act(async () => {
                copyButton?.click();
                await Promise.resolve();
            });
            expect(copied).toEqual(['Earlier step.\n\nPartial answer.']);

            copied.length = 0;
            const errorOnly = abortedMessage([]);
            await act(async () => {
                root.render(
                    <RuntimeAPIContext.Provider value={runtime}>
                        <ThemeSystemContext.Provider value={themeContext}>
                            <I18nProvider>
                                <SyncProvider sdk={sdk} directory="">
                                    <ChatMessage
                                        message={errorOnly}
                                        turnGroupingContext={{ ...turnGroupingContext, earlierAssistantText: undefined }}
                                    />
                                </SyncProvider>
                            </I18nProvider>
                        </ThemeSystemContext.Provider>
                    </RuntimeAPIContext.Provider>
                );
            });

            const fallbackButton = host.querySelector<HTMLButtonElement>('button[aria-label="Copy message text"], button[aria-label="复制消息文本"]');
            expect(fallbackButton).not.toBeNull();
            await act(async () => {
                fallbackButton?.click();
                await Promise.resolve();
            });
            expect(copied).toHaveLength(1);
            expect(copied[0].length).toBeGreaterThan(0);
            expect(copied[0]).not.toContain('Partial answer.');
        } finally {
            writeSpy.mockRestore();
            await act(async () => root.unmount());
        }
    });
});

test('a server echo replaces history controls until the pending prompt is delivered', async () => {
    await withDom(async (host) => {
        const root = createRoot(host);
        const render = async (pending: boolean) => {
            const info: Message = {
                id: 'msg_user', role: 'user', sessionID: 'ses_copy', time: { created: 1000 },
                ...(pending && { pending: true }),
            };
            const parts: Part[] = [{ type: 'text', id: 'p-1', sessionID: info.sessionID, messageID: info.id, text: 'Follow up' }];
            await act(async () => {
                root.render(
                    <RuntimeAPIContext.Provider value={runtime}>
                        <ThemeSystemContext.Provider value={themeContext}>
                            <I18nProvider>
                                <SyncProvider sdk={sdk} directory="">
                                    <ChatMessage message={{ info, parts }} />
                                </SyncProvider>
                            </I18nProvider>
                        </ThemeSystemContext.Provider>
                    </RuntimeAPIContext.Provider>
                );
            });
        };
        const historyAction = () => host.querySelector('button[aria-label="Revert to this message"],button[aria-label="回退到这条消息"]');
        try {
            await render(false);
            expect(historyAction()).not.toBeNull();
            await render(true);
            expect(historyAction()).toBeNull();
            expect(host.querySelector('button[aria-label="More actions"],button[aria-label="更多操作"]')).not.toBeNull();
            await render(false);
            expect(historyAction()).not.toBeNull();
        } finally {
            await act(async () => root.unmount());
        }
    });
});
