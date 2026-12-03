import { afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://xuangene-log.test' });
dom.document.write('<!doctype html><html><head></head><body></body></html>');
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator,
  HTMLElement: dom.HTMLElement, HTMLAnchorElement: dom.HTMLAnchorElement, Element: dom.Element, Node: dom.Node,
  Text: dom.Text, Event: dom.Event, CustomEvent: dom.CustomEvent, MouseEvent: dom.MouseEvent, Range: dom.Range,
  SVGElement: dom.SVGElement, MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  IntersectionObserver: dom.IntersectionObserver, DOMParser: dom.DOMParser,
  localStorage: dom.localStorage, sessionStorage: dom.sessionStorage, customElements: dom.customElements,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  TextEncoder,
});

const copied: string[] = [];
Object.defineProperty(dom.navigator, 'clipboard', {
  value: { writeText: async (value: string) => { copied.push(value); } },
  configurable: true,
});

const service = { body: 'first line\nsecond line', calls: 0 };
mock.module('@/lib/guests/service', () => ({
  proxyGuestServiceRequest: async () => {
    service.calls += 1;
    return { ok: true, result: { status: 200, body: service.body } };
  },
  loadGuestServiceStatus: async () => ({ ok: false, code: 'NO_SERVICE', message: 'No service.' }),
}));

const { I18nProvider } = await import('@/lib/i18n');
const { useXuangeneLogDialogStore } = await import('@/lib/guests/xuangene/logDialogStore');
const { XuangeneLogDialog } = await import('./XuangeneLogDialog');

let root: Root | null = null;

const mount = async (): Promise<HTMLElement> => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<I18nProvider><XuangeneLogDialog /></I18nProvider>));
  return host;
};

const waitFor = async <T extends Element>(read: () => T | null): Promise<T | null> => {
  for (let index = 0; index < 150; index += 1) {
    const found = read();
    if (found) return found;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  return read();
};

const sleep = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
};

const logNode = (): HTMLPreElement | null => document.querySelector<HTMLPreElement>('[data-xuangene-log]');

const buttonWith = (label: string): HTMLButtonElement | null => (
  [...document.body.querySelectorAll('button')].find((button) => button.textContent === label) ?? null
);

const openDialog = async (): Promise<void> => {
  document.getSelection()?.removeAllRanges();
  useXuangeneLogDialogStore.getState().open();
  await mount();
  await waitFor(() => logNode());
  await waitFor(() => (logNode()?.textContent?.includes('first line') ? logNode() : null));
};

afterEach(async () => {
  useXuangeneLogDialogStore.getState().close();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  if (root) await act(async () => root!.unmount());
  root = null;
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  copied.length = 0;
  service.body = 'first line\nsecond line';
  service.calls = 0;
});

describe('XuangeneLogDialog', () => {
  test('renders the tail the host reads', async () => {
    await openDialog();
    expect(logNode()?.textContent).toBe('first line\nsecond line');
    expect(service.calls).toBeGreaterThanOrEqual(1);
  });

  test('an empty log says so instead of showing nothing', async () => {
    service.body = '';
    useXuangeneLogDialogStore.getState().open();
    await mount();
    await waitFor(() => (logNode()?.textContent === 'No log file yet' ? logNode() : null));
    expect(logNode()?.textContent).toBe('No log file yet');
  });

  test('identical text keeps the same node, so a selection survives', async () => {
    await openDialog();
    const node = logNode()?.firstChild;
    expect(node).toBeTruthy();
    await sleep(2_300);
    expect(service.calls).toBeGreaterThanOrEqual(2);
    expect(logNode()?.firstChild).toBe(node);
  });

  test('a selection pauses the window and blocks the next read', async () => {
    await openDialog();
    const pre = logNode();
    if (!pre) throw new Error('Missing log body');
    const range = document.createRange();
    range.selectNodeContents(pre);
    const selection = document.getSelection();
    if (!selection) throw new Error('Missing selection');
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await act(async () => { await Promise.resolve(); });

    const before = service.calls;
    service.body = 'replaced while selecting';
    await sleep(2_300);

    expect(logNode()?.textContent).toBe('first line\nsecond line');
    expect(document.body.textContent).toContain('Paused · selecting');
    expect(document.body.textContent).toContain('Paused · last updated');
    expect(service.calls).toBe(before);
  });

  test('follow clears a selection and resumes polling', async () => {
    await openDialog();
    const pre = logNode();
    if (!pre) throw new Error('Missing log body');
    const range = document.createRange();
    range.selectNodeContents(pre);
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).toContain('Paused · selecting');

    const follow = buttonWith('Follow latest');
    if (!follow) throw new Error('Missing follow button');
    await act(async () => { follow.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(document.body.textContent).not.toContain('Paused');
    const before = service.calls;
    await sleep(2_300);
    expect(service.calls).toBeGreaterThan(before);
  });

  test('copy with no selection copies everything and says how much', async () => {
    await openDialog();
    const copy = buttonWith('Copy');
    if (!copy) throw new Error('Missing copy button');
    await act(async () => { copy.click(); });

    expect(copied).toEqual(['first line\nsecond line']);
    expect(document.body.textContent).toContain('Copied all · 22 B');
  });

  test('copy with a selection copies only that part', async () => {
    await openDialog();
    const pre = logNode();
    if (!pre) throw new Error('Missing log body');
    const range = document.createRange();
    range.setStart(pre.firstChild ?? pre, 0);
    range.setEnd(pre.firstChild ?? pre, 10);
    const selection = document.getSelection();
    if (!selection) throw new Error('Missing selection');
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await act(async () => { await Promise.resolve(); });
    const copy = await waitFor(() => buttonWith('Copy selection'));
    if (!copy) throw new Error('Missing copy-selection button');
    await act(async () => { copy.click(); });

    expect(copied).toEqual(['first line']);
    expect(document.body.textContent).toContain('Copied selection · 1 line');
  });

  test('closing stops the polling', async () => {
    await openDialog();
    const before = service.calls;
    await act(async () => { useXuangeneLogDialogStore.getState().close(); });
    await sleep(2_300);
    expect(service.calls).toBe(before);
  });
});
