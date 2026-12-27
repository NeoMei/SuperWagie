import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import { useUIStore } from '@/stores/useUIStore';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { WorkStatusRecapSection } from './WorkStatusRecapSection';

const sdk = OpenCode.make({ baseUrl: 'http://recap.test', fetch: () => new Promise<Response>(() => undefined) });
const idle = 1_000;

const buildSession = (overrides: Partial<Session> = {}): Session => ({
  id: 'ses_a',
  projectID: 'project',
  directory: '/repo',
  title: 'a',
  cost: 0,
  time: { created: 100, updated: 100, idle },
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  ...overrides,
});

let dom: Window;
let originals: Map<string, PropertyDescriptor | undefined>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  dom = new Window({ url: 'http://recap.test' });
  originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    localStorage: dom.localStorage,
    PointerEvent: dom.PointerEvent,
    MouseEvent: dom.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  useUIStore.setState({ sessionRecapEnabled: true, workStatusExpandedSections: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useUIStore.setState({ sessionRecapEnabled: true, workStatusExpandedSections: {} });
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('keeps the latest recap across new turns, folds cleanly, and hides reverted or inherited fork recaps', async () => {
  const render = (sessionId: string) => act(async () => root.render(
    <SyncProvider sdk={sdk} directory="/repo">
      <I18nProvider>
        <WorkStatusRecapSection sessionId={sessionId} directory="/repo" />
      </I18nProvider>
    </SyncProvider>,
  ));
  const show = (record: Session) => act(async () => {
    getSyncChildStores()?.ensureChild('/repo', { bootstrap: false }).setState({ session: [record] });
  });

  await render('ses_a');
  expect(host.innerHTML).toBe('');

  await show(buildSession({
    metadata: { openchamber: { assist: { recap: 'Fixed `parser` **edge** case.', forMessageID: 'msg_1', generatedAt: idle } } },
  }));
  expect(host.textContent).toContain('Fixed parser edge case.');

  // When a new turn clears assist and moves it into lastRecap, the recap stays visible.
  await show(buildSession({
    metadata: { openchamber: { assist: null, lastRecap: { recap: 'Fixed parser edge case.', generatedAt: idle } } },
  }));
  expect(host.textContent).toContain('Fixed parser edge case.');

  const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]');
  if (!toggle) throw new Error('Missing recap toggle');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.textContent).not.toContain('parser');

  await show(buildSession({
    metadata: { openchamber: { assist: { recap: 'Tests passed.', forMessageID: 'msg_2', generatedAt: idle } } },
  }));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.textContent).not.toContain('Tests passed.');

  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(host.textContent).toContain('Tests passed.');

  // Reverted sessions hide the recap.
  await show(buildSession({
    revert: { messageID: 'msg_1' },
    metadata: { openchamber: { assist: { recap: 'Tests passed.', forMessageID: 'msg_2', generatedAt: idle } } },
  }));
  expect(host.innerHTML).toBe('');

  // Forks ignore recaps generated before the fork was created.
  await show(buildSession({
    fork: { sessionID: 'ses_parent', boundary: { type: 'through', messageID: 'msg_1' } },
    time: { created: 2_000, updated: 2_000, idle: 2_000 },
    metadata: { openchamber: { lastRecap: { recap: 'Inherited recap.', generatedAt: 1_500 } } },
  }));
  expect(host.innerHTML).toBe('');

  await show(buildSession({
    fork: { sessionID: 'ses_parent', boundary: { type: 'through', messageID: 'msg_1' } },
    time: { created: 2_000, updated: 2_000, idle: 2_000 },
    metadata: { openchamber: { assist: { recap: 'Fork recap.', forMessageID: 'msg_3', generatedAt: 2_500 } } },
  }));
  expect(host.textContent).toContain('Fork recap.');

  await act(async () => { useUIStore.setState({ sessionRecapEnabled: false }); });
  expect(host.innerHTML).toBe('');
});
