import React, { act } from 'react';
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { FormField, FormRequest, Session } from '@/lib/opencode/model';

// React detects input-event support when its DOM renderer is first imported, so the window comes first.
const dom = new Window({ url: 'http://localhost' });
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLTextAreaElement: dom.HTMLTextAreaElement, Node: dom.Node,
  Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent, MutationObserver: dom.MutationObserver,
  ResizeObserver: dom.ResizeObserver, getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
for (const [name, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
  const pathname = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname;
  if (pathname.endsWith('/fs/home')) {
    return Response.json({ home: '/home' });
  }
  if (pathname.endsWith('/location')) {
    return Response.json({ directory: '/repo', project: { id: 'project', directory: '/repo', canonical: '/repo' } });
  }
  if (pathname.endsWith('/session-warming')) {
    return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
  }
  if (pathname.endsWith('/session/active')) {
    return Response.json({});
  }
  return Response.json([]);
}, originalFetch);

const { createRoot } = await import('react-dom/client');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../web/src/api/index');
const { I18nProvider } = await import('@/lib/i18n');
const { TooltipProvider } = await import('@/components/ui/tooltip');
const { SyncProvider } = await import('@/sync/sync-context');
const { OpenCode } = await import('@opencode/client');
const { toast } = await import('@/components/ui');
const { opencodeClient } = await import('@/lib/opencode/client');
const { useGlobalSessionsStore } = await import('@/stores/useGlobalSessionsStore');
const { useConfigStore } = await import('@/stores/useConfigStore');
const { useGlobalSessionStatusStore } = await import('@/sync/global-session-status');
const { applyGlobalBlockingRequestEvents, resetGlobalBlockingRequests } = await import('@/sync/global-blocking-requests');
const { useNodesStore, parseNodeMark } = await import('@/lib/locations/nodes-store');
const { formDraftScope, loadFormDraft } = await import('@/components/chat/formDrafts');
const { resetOverviewFormDrafts } = await import('./overviewFormHelpers');
const { OverviewPage } = await import('./OverviewView');
const sessionActions = await import('@/sync/session-actions');

afterAll(() => { globalThis.fetch = originalFetch; });

const sdk = OpenCode.make({
  baseUrl: 'https://sync.test',
  fetch: async (request) => {
    const path = new URL(request instanceof Request ? request.url : request.toString()).pathname;
    if (path.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    const body = path.endsWith('/location') ? { directory: '/workspace', project: { id: 'project', directory: '/workspace', canonical: '/workspace' } }
      : path.endsWith('/session/active') ? {} : { data: [] };
    return Response.json(body);
  },
});

const NOW = Date.now();
const session = (id: string, title: string, extra: Partial<Session> = {}): Session => ({
  id, directory: '/repo', projectID: 'project', title, cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: NOW - 1000, updated: NOW - 1000 }, ...extra,
});

const ASKED: [FormField, FormField, FormField] = [
  { key: 'q1', type: 'string', title: 'Branch', description: 'Which branch should this go to?', custom: true, options: [{ value: 'main', label: 'main', description: 'Ship it' }, { value: 'next', label: 'next' }] },
  { key: 'q2', type: 'multiselect', title: 'Checks', description: 'Which checks to run?', custom: true, options: [{ value: 'lint', label: 'lint' }, { value: 'test', label: 'test' }] },
  { key: 'q3', type: 'string', title: 'Note', description: 'Anything to add?' },
];
const form = (sessionID: string, id: string, fields: FormRequest['fields'] = [ASKED[0]], extra: Partial<FormRequest> = {}): FormRequest => (
  { id, sessionID, title: 'Questions', metadata: { kind: 'question' }, fields, ...extra }
);

const ask = (value: FormRequest, directory = '/repo') => act(async () => {
  applyGlobalBlockingRequestEvents(directory, [{ type: 'form.created', properties: { form: value } }]);
});
const settle = (sessionID: string, formID: string) => act(async () => {
  applyGlobalBlockingRequestEvents('/repo', [{ type: 'form.settled', properties: { sessionID, formID } }]);
});

let replies: Array<{ sessionID: string; formID: string; answer: unknown }> = [];
let reply: () => Promise<boolean> = async () => true;
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let left: number;
let toasts: string[] = [];

spyOn(opencodeClient, 'replyToForm').mockImplementation(async (sessionID, formID, answer) => {
  replies.push({ sessionID, formID, answer });
  return reply();
});
spyOn(toast, 'info').mockImplementation((message) => { toasts.push(`info ${String(message)}`); return 1; });
spyOn(toast, 'error').mockImplementation((message) => { toasts.push(`error ${String(message)}`); return 1; });

beforeEach(async () => {
  replies = [];
  toasts = [];
  reply = async () => true;
  left = 0;
  useConfigStore.setState({ isConnected: true, settingsMessageStreamTransport: 'sse' });
  useGlobalSessionsStore.getState().applySnapshot([
    session('a', 'Alpha'), session('b', 'Beta'), session('c', 'Gamma'),
    session('a-child', 'Alpha helper', { parentID: 'a' }),
  ], [], 'ready');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetGlobalBlockingRequests();
  resetOverviewFormDrafts();
  useConfigStore.setState({ isConnected: true, settingsMessageStreamTransport: 'sse' });
  useGlobalSessionStatusStore.setState({ activeSessionIds: new Set() });
  useNodesStore.getState().resetForRuntimeSwitch();
});

const inApp = (children: React.ReactNode, apis = createWebAPIs()) => act(async () => root.render(
  <SyncProvider sdk={sdk} directory="/repo">
    <RuntimeAPIContext.Provider value={apis}>
      <I18nProvider>
        <TooltipProvider>{children}</TooltipProvider>
      </I18nProvider>
    </RuntimeAPIContext.Provider>
  </SyncProvider>,
));
const mount = (layout: 'page' | 'mobile' = 'page') => inApp(<OverviewPage layout={layout} onLeave={() => { left += 1; }} />);

const area = () => container.querySelector<HTMLElement>('[role="region"]');
const buttons = (text: string, within: Element = container) => [...within.querySelectorAll('button')].filter((item) => item.textContent?.trim() === text && !item.closest('.invisible'));
const button = (text: string, within?: Element) => {
  const found = buttons(text, within)[0];
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
};
const option = (label: string) => {
  const found = [...area()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.startsWith(label));
  if (!found) throw new Error(`Missing option ${label}`);
  return found;
};
const isOptionSelected = (label: string) => option(label).classList.contains('bg-interactive-selection/20');
const click = (target: HTMLElement) => act(async () => target.click());
const typeInto = async (textarea: HTMLTextAreaElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const type = (text: string, box = 0) => typeInto(area()!.querySelectorAll('textarea')[box]!, text);
const row = (title: string) => {
  const found = [...container.querySelectorAll('.group')].find((item) => item.textContent?.includes(title));
  if (!found) throw new Error(`Missing row ${title}`);
  return found;
};
const titles = () => [...container.querySelectorAll('section')][0]?.textContent?.match(/Alpha|Beta|Gamma|Delta/g) ?? null;

test('one question: shown at rest, answered by choice, and nothing is sent before Submit', async () => {
  await ask(form('a', 'f1'));
  await mount();
  expect(row('Alpha').textContent).toContain('Which branch should this go to?');
  expect(buttons('Submit').length).toBe(0);
  const answer = button('Answer');
  expect(answer.getAttribute('aria-expanded')).toBe('false');
  await click(answer);
  expect(answer.getAttribute('aria-expanded')).toBe('true');
  expect(answer.getAttribute('aria-controls')).toBe(area()!.id);
  expect(document.activeElement === area()).toBe(true);
  expect(area()!.textContent).toContain('Ship it');
  expect(area()!.textContent).not.toContain('from a subagent');
  expect(button('Submit').disabled).toBe(true);
  await click(option('next'));
  expect(replies.length).toBe(0);
  await click(button('Submit'));
  expect(replies).toEqual([{ sessionID: 'a', formID: 'f1', answer: { q1: 'next' } }]);
  expect(Boolean(area())).toBe(false);
  expect(container.textContent).not.toContain('Alpha');
});

test('one question answered by free text', async () => {
  await ask(form('a', 'f1'));
  await mount('mobile');
  await click(button('Answer'));
  await click(button('Other'));
  expect(button('Submit').disabled).toBe(true);
  await type('release/2');
  await click(button('Submit'));
  expect(replies).toEqual([{ sessionID: 'a', formID: 'f1', answer: { q1: 'release/2' } }]);
});

test('three questions: all shown, Submit waits for every one, and the answer carries each key', async () => {
  await ask(form('a', 'f1', ASKED));
  await mount();
  expect(row('Alpha').textContent).toContain('3 questions · Which branch should this go to?');
  await click(button('Answer'));
  for (const field of ASKED) expect(area()!.textContent).toContain(field.description);
  await click(option('main'));
  await click(option('lint'));
  await click(option('test'));
  expect(button('Submit').disabled).toBe(true);
  await type('be quick');
  expect(replies.length).toBe(0);
  await click(button('Submit'));
  expect(replies).toEqual([{ sessionID: 'a', formID: 'f1', answer: { q1: 'main', q2: ['lint', 'test'], q3: 'be quick' } }]);
});

test('a subagent\'s form is shown on its root row, says so, and is sent to the subagent', async () => {
  await ask(form('a-child', 'f1'));
  await mount();
  expect(row('Alpha').textContent).toContain('Which branch should this go to?');
  await click(button('Answer'));
  expect(area()!.textContent).toContain('from a subagent');
  await click(option('main'));
  await click(button('Submit'));
  expect(replies).toEqual([{ sessionID: 'a-child', formID: 'f1', answer: { q1: 'main' } }]);
});

test('what the page cannot answer only offers Open', async () => {
  const boolean = { key: 'ok', type: 'boolean' } as const;
  const unanswerable = [
    form('a', 'hidden', [{ ...boolean, hidden: true }]),
    form('a', 'when', [boolean, { key: 'why', type: 'string', when: [{ key: 'ok', op: 'eq', value: true }] }]),
    form('a', 'consent', [{ key: 'provider', type: 'string', options: [{ value: 'x', label: 'x' }] }], { metadata: { kind: 'websearch.provider' } }),
  ];
  await mount();
  for (const value of unanswerable) {
    await ask(value);
    expect(buttons('Answer').length).toBe(0);
    expect(buttons('Open').length).toBe(1);
    await settle('a', value.id);
  }
  await act(async () => applyGlobalBlockingRequestEvents('/repo', [
    { type: 'permission.asked', properties: { id: 'p', sessionID: 'a-child', action: 'shell', resources: ['rm -rf build'], message: 'Held by safety net · deletes_data' } },
  ]));
  expect(row('Alpha').textContent).toContain('deletes data · Run a command: rm -rf build');
  expect(buttons('Answer').length).toBe(0);
  await click(button('Open'));
  expect(left).toBe(1);
  await act(async () => applyGlobalBlockingRequestEvents('/repo', [{ type: 'session.deleted', properties: { sessionID: 'a-child' } }]));
  await act(async () => {
    const { applyWaitingPageEvent } = await import('@/sync/global-blocking-requests');
    applyWaitingPageEvent({ type: 'openchamber.page-waiting', properties: { sessionID: 'b', directory: '/repo', page: { id: 'pg', title: 'Pick a layout' } } }, () => '/repo');
  });
  expect(row('Beta').textContent).toContain('Pick a layout');
  expect(buttons('Answer').length).toBe(0);
  expect(replies.length).toBe(0);
});

const gone = 'Already answered or no longer there';
const escapeArea = () => act(async () => { area()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });

test('a form that settles elsewhere leaves its area standing, off, until it is closed', async () => {
  await ask(form('a', 'f1'));
  await ask(form('b', 'f9'));
  await mount();
  for (const close of [() => click(button('Close', area()!)), () => click(button('Answer', row('Alpha'))), escapeArea]) {
    resetOverviewFormDrafts();
    await ask(form('a', 'f1'));
    await click(button('Answer', row('Alpha')));
    await click(option('next'));
    const [stood, drawn] = [area()!, row('Alpha').textContent];
    await settle('a', 'f1');
    expect(area() === stood).toBe(true);
    expect([titles(), row('Alpha').textContent]).toEqual([['Alpha', 'Beta'], drawn]);
    expect(area()!.textContent).toContain(gone);
    expect(option('next').disabled).toBe(true);
    expect(isOptionSelected('next')).toBe(true);
    expect(button('Submit').disabled).toBe(true);
    await click(button('Submit'));
    await close();
    expect(Boolean(area())).toBe(false);
    expect(titles()).toEqual(['Beta']);
  }
  expect([replies.length, toasts.length]).toEqual([0, 0]);
});

test('a half-typed answer survives closing and is stored in the shared draft map', async () => {
  await ask(form('a', 'f1', [ASKED[2]]));
  await mount();
  await click(button('Answer'));
  await type('half');
  await click(button('Answer'));
  expect(Boolean(area())).toBe(false);
  expect(loadFormDraft(formDraftScope(form('a', 'f1'), '/repo'))).toMatchObject({
    fieldsSignature: 'q3:string',
    values: { q3: { text: 'half' } },
  });
  await click(button('Answer'));
  expect(area()!.querySelector('textarea')!.value).toBe('half');
});

test('Submit is off while the connection is lost or the machine is offline', async () => {
  const ISLAND = 'a1b2c3d4e5f6';
  const directory = `/nodes/${ISLAND}/home/me/repo`;
  const marks = (reach: 'online' | 'unreachable') => {
    const mark = parseNodeMark({
      id: ISLAND, name: 'island', state: 'complete', conflicts: 0, reach, route: 'ssh', slots: null, projects: [],
    });
    useNodesStore.getState().applyMarks(mark ? [mark] : []);
  };
  marks('online');
  await ask(form('a', 'f1'), directory);
  await mount();
  await click(button('Answer'));
  await click(option('main'));
  expect(button('Submit').disabled).toBe(false);
  await act(async () => useConfigStore.setState({ isConnected: false }));
  expect(button('Submit').disabled).toBe(true);
  expect(area()!.textContent).toContain('Reconnect to submit');
  await act(async () => {
    useConfigStore.setState({ isConnected: true, settingsMessageStreamTransport: 'sse' });
    marks('unreachable');
  });
  expect(button('Submit').disabled).toBe(true);
  expect(area()!.textContent).toContain('island (not reachable)');
});

test('Enter in a text box sends only a complete form, and not from the phone layout', async () => {
  await ask(form('a', 'f1', [ASKED[2]]));
  const enter = (shiftKey: boolean) => act(async () => {
    area()!.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true }));
  });
  await mount('mobile');
  await click(button('Answer'));
  await type('line');
  await enter(false);
  expect(replies.length).toBe(0);
  await mount('page');
  await type('');
  await enter(false);
  await type('line');
  await enter(true);
  expect(replies.length).toBe(0);
  await enter(false);
  expect(replies).toEqual([{ sessionID: 'a', formID: 'f1', answer: { q3: 'line' } }]);
});

const rowButton = (title: string) => row(title).querySelector('button')!;

test('when the answered question was the only one, a tap on the row that moves up does nothing for half a second', async () => {
  let now = Math.ceil(performance.now());
  const clock = spyOn(performance, 'now').mockImplementation(() => now);
  const marked = spyOn(sessionActions, 'setSessionWorkState').mockImplementation(async () => null);
  useGlobalSessionsStore.getState().upsertSession(session('b', 'Beta', { metadata: { openchamber: { work: { state: 'open', openedAt: 1 } } } }));
  await ask(form('a', 'f1'));
  await mount('mobile');
  await click(button('Answer'));
  await click(option('main'));
  await click(button('Submit'));
  expect(container.textContent).not.toContain('Alpha');
  now += 499;
  await click(rowButton('Beta'));
  await click(button('Mark done', row('Beta')));
  expect([left, marked.mock.calls.length]).toEqual([0, 0]);
  now += 1;
  await click(rowButton('Beta'));
  await click(button('Mark done', row('Beta')));
  expect([left, marked.mock.calls.length]).toEqual([1, 1]);
  clock.mockRestore();
  marked.mockRestore();
});

const guessedWait = (id: string, title: string, updated: number, work: Record<string, number | string> = { state: 'open', openedAt: 1 }) => session(id, title, {
  time: { created: NOW - 9000, updated, idle: NOW - 2000, viewed: NOW - 1000 },
  metadata: {
    openchamber: {
      work,
      turnSigns: { forMessageID: 'msg_w', at: NOW - 2000, waits_reader: true },
      assist: { recap: `Recap of ${title}`, forMessageID: 'msg_w', generatedAt: NOW - 2000 },
    },
  },
});

test('a guessed wait marked done under an open area keeps its place empty, and a second tap there reaches no neighbor', async () => {
  const marked = spyOn(sessionActions, 'setSessionWorkState').mockImplementation(async (id) => {
    useGlobalSessionsStore.getState().upsertSession(guessedWait(id, 'Beta', NOW - 2000, { state: 'done', doneAt: NOW }));
    return null;
  });
  for (const [index, layout] of (['page', 'mobile'] as const).entries()) {
    await act(async () => useGlobalSessionsStore.getState().applySnapshot([
      session('a', 'Alpha'), guessedWait('b', 'Beta', NOW - 2000), guessedWait('c', 'Gamma', NOW - 3000),
    ], [], 'ready'));
    await ask(form('a', 'f1', [ASKED[2]]));
    await mount(layout);
    await click(button('Answer'));
    await type('half');
    const [beta, stood, drawn] = [row('Beta'), area()!, row('Beta').textContent];
    expect(container.textContent).toContain('3 need you');
    await click(button('Mark done', beta));
    expect(marked.mock.calls.map(([id]) => id)).toEqual(Array(index + 1).fill('b'));
    expect([row('Beta') === beta, beta.textContent]).toEqual([true, drawn]);
    expect(beta.classList.contains('invisible')).toBe(true);
    expect(container.textContent).toContain('2 need you');
    expect([buttons('Mark done', beta).length, buttons('Open', beta).length]).toEqual([0, 0]);
    await act(async () => { beta.dispatchEvent(new Event('click', { bubbles: true })); });
    expect([marked.mock.calls.length, left, area() === stood, area()!.querySelector('textarea')!.value]).toEqual([index + 1, 0, true, 'half']);
    expect(buttons('Mark done', row('Gamma')).length).toBe(1);
    await escapeArea();
    expect(titles()).toEqual(['Alpha', 'Gamma', 'Gamma']);
    await settle('a', 'f1');
    resetOverviewFormDrafts();
  }
  marked.mockRestore();
});

test('a held row whose session starts running shows and counts once, and the header button adds no height', async () => {
  await act(async () => useGlobalSessionsStore.getState().applySnapshot([
    session('a', 'Alpha'), guessedWait('b', 'Beta', NOW - 2000), guessedWait('c', 'Gamma', NOW - 3000), session('d', 'Delta'),
  ], [], 'ready'));
  await ask(form('a', 'f1'));
  await ask(form('d', 'f2'));
  await mount('mobile');
  const header = () => button('Mark all done').parentElement!;
  expect(header().classList.contains('h-0')).toBe(true);
  await click(button('Answer', row('Alpha')));
  const open = area();
  const rows = (title: string) => [...container.querySelectorAll('.group')]
    .filter((item) => item.textContent?.includes(title)).map((item) => item.classList.contains('invisible'));
  await settle('d', 'f2');
  await act(async () => useGlobalSessionStatusStore.setState({ activeSessionIds: new Set(['b', 'd']) }));
  expect([rows('Beta'), rows('Delta'), rows('Gamma')]).toEqual([[true, false], [true, false], [false]]);
  expect(container.textContent).toContain('2 need you');
  expect(container.textContent).toContain('2 running');
  expect(area() === open).toBe(true);
});

test('a held row moved into a closed project group stays until that group opens', async () => {
  const work = { openchamber: { work: { state: 'open', openedAt: 1 } } };
  await act(async () => useGlobalSessionsStore.getState().applySnapshot([
    session('a', 'Alpha'), { ...guessedWait('b', 'Beta', NOW - 2000), directory: '/other' }, session('c', 'Gamma', { metadata: work }),
  ], [], 'ready'));
  await ask(form('a', 'f1'));
  await mount();
  await click(button('Answer', row('Alpha')));
  const open = area();
  await act(async () => useGlobalSessionsStore.getState().upsertSession(session('b', 'Beta', { directory: '/other', metadata: work })));
  const betas = () => [...container.querySelectorAll('.group')]
    .filter((item) => item.textContent?.includes('Beta')).map((item) => item.classList.contains('invisible'));
  expect(betas()).toEqual([false]);
  expect(container.textContent).toContain('2 need you');
  await click([...container.querySelectorAll('button')].find((item) => item.textContent === 'other')!);
  expect(betas()).toEqual([true, false]);
  expect(container.textContent).toContain('1 needs you');
  expect(area() === open).toBe(true);
});
